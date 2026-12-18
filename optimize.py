# /// script
# requires-python = ">=3.13"
# dependencies = ["numpy", "scipy"]
# ///
"""Search independent six-leg RUS geometry over a fixed-center tilt disk."""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.optimize import minimize
from scipy.spatial.transform import Rotation
from scipy.special import logsumexp

ROOT = Path(__file__).resolve().parent
LENGTH = 100.0
TILT = 15.0
TAU = 2 * np.pi


def vectors(azimuth, elevation):
    c = np.cos(elevation)
    return np.stack((c * np.cos(azimuth), c * np.sin(azimuth), np.sin(elevation)), axis=-1)


def angles(v):
    return np.stack((np.arctan2(v[:, 1], v[:, 0]), np.arctan2(v[:, 2], np.hypot(v[:, 0], v[:, 1]))), axis=-1)


def basis(azimuth, elevation):
    axis = vectors(azimuth, elevation)
    e = vectors(azimuth + np.pi / 2, np.zeros_like(azimuth))
    return axis, e, np.cross(axis, e)


def unpack(x):
    p = np.reshape(x, (6, 10))
    upper = p[:, :3]
    rod_direction = vectors(p[:, 3], p[:, 4])
    rod, crank = np.exp(p[:, 5:7]).T
    axis, e, f = basis(p[:, 7], p[:, 8])
    arm = np.cos(p[:, 9, None]) * e + np.sin(p[:, 9, None]) * f
    tip = upper - rod[:, None] * rod_direction
    pivot = tip - crank[:, None] * arm
    return upper, pivot, axis, arm, crank, rod


def pack(legs, center):
    upper = np.array([leg["upper"] for leg in legs]) / LENGTH
    pivot = (np.array([leg["pivot"] for leg in legs]) - center) / LENGTH
    arm = np.array([leg["armDirection"] for leg in legs])
    crank = np.array([leg["crank"] for leg in legs]) / LENGTH
    rod = np.array([leg["rod"] for leg in legs]) / LENGTH
    axis = np.array([leg["axis"] for leg in legs])
    rod_direction = upper - pivot - crank[:, None] * arm
    axis_angles = angles(axis)
    _, e, f = basis(*axis_angles.T)
    phase = np.arctan2(np.sum(arm * f, axis=1), np.sum(arm * e, axis=1))
    return np.column_stack((upper, angles(rod_direction), np.log(rod), np.log(crank), axis_angles, phase)).ravel()


def double_ring():
    sign = np.tile([-1, 1], 3)
    angle = np.deg2rad(np.repeat([90, 210, 330], 2) + 15 * sign)
    radial = vectors(angle, np.zeros(6))
    tangent = vectors(angle + np.pi / 2, np.zeros(6))
    vertical = np.array([0., 0., 1.])
    direction = sign[:, None] * (radial / np.sqrt(2) + tangent / np.sqrt(6)) + vertical / np.sqrt(3)
    upper = np.sqrt(2) * radial
    tip = upper - direction
    pivot = tip - 0.6 * radial
    axis = np.cross(radial, vertical)
    return make_legs(upper, pivot, axis, radial, np.full(6, 0.6), np.ones(6), 1 / np.sqrt(3))


def make_legs(upper, pivot, axis, arm, crank, rod, height):
    return [
        dict(upper=(u * LENGTH).tolist(), pivot=((p + [0, 0, height]) * LENGTH).tolist(),
             axis=a.tolist(), armDirection=e.tolist(), crank=float(c * LENGTH), rod=float(l * LENGTH))
        for u, p, a, e, c, l in zip(upper, pivot, axis, arm, crank, rod, strict=True)
    ]


def rotation(tilt, heading):
    axis = vectors(heading, np.zeros_like(heading))
    return Rotation.from_rotvec(np.deg2rad(tilt)[..., None] * axis).as_matrix()


def grid(rings, headings, offset=0.):
    t, h = np.meshgrid(np.linspace(TILT / rings, TILT, rings), (np.arange(headings) + offset) * TAU / headings)
    return np.r_[0., t.ravel()], np.r_[0., h.ravel()]


def measures(x, rotations):
    upper, pivot, axis, arm, crank, rod = unpack(x)
    tangent = np.cross(axis, arm)
    moving = rotations @ upper.T
    moving = moving.swapaxes(-2, -1)
    rel = moving - pivot
    a = np.sum(rel * arm, axis=-1)
    b = np.sum(rel * tangent, axis=-1)
    h = np.hypot(a, b)
    target = (np.sum(rel**2, axis=-1) + crank**2 - rod**2) / (2 * crank)
    # A positive branch gap prevents changing assembly mode anywhere sampled.
    gap = h - np.abs(target)
    branch = -np.where(np.sum((upper - pivot) * tangent, axis=-1) >= 0., 1., -1.)
    q = np.arctan2(b, a) + branch * np.arccos(np.clip(target / np.maximum(h, 1e-10), -1., 1.))
    c, s = np.cos(q)[..., None], np.sin(q)[..., None]
    rod_direction = (rel - crank[:, None] * (c * arm + s * tangent)) / rod[:, None]
    speed = np.sum(rod_direction * (c * tangent - s * arm), axis=-1) * crank
    denominator = np.copysign(np.maximum(np.abs(speed), 1e-8), speed)
    jacobian = np.concatenate((rod_direction, np.cross(moving, rod_direction)), axis=-1) / denominator[..., None]
    singular = np.linalg.svd(jacobian, compute_uv=False)
    condition = singular[:, 0] / np.maximum(singular[:, -1], 1e-12)
    return condition, gap.min(axis=1), np.max(np.abs(np.arctan2(s[..., 0], c[..., 0])), axis=1)


def search(seeds, iterations):
    tilts, headings = grid(3, 16)
    rotations = rotation(tilts, headings)
    best = None
    # All six legs have the same broad search bounds, but no geometry is tied between them.
    limits = [(-3, 3)] * 3 + [(-4 * np.pi, 4 * np.pi), (-np.pi / 2, np.pi / 2)]
    limits += [(np.log(.1), np.log(12)), (np.log(.05), np.log(12))]
    limits += [(-4 * np.pi, 4 * np.pi), (-np.pi / 2, np.pi / 2), (-4 * np.pi, 4 * np.pi)]
    limits *= 6
    rng = np.random.default_rng(20261218)

    def score(x, sharpness, rotations):
        condition, gap, _ = measures(x, rotations)
        return logsumexp(sharpness * np.log(condition)) / sharpness + 100 * np.maximum(.005 - gap, 0).max()**2

    validation = rotation(*grid(30, 180, .5))
    for n, seed in enumerate(seeds):
        x = seed if n < 2 else seed + rng.normal(0, .055, len(seed))
        fit = minimize(score, x, args=(45., rotations), method="L-BFGS-B", bounds=limits,
                       options={"maxiter": iterations, "ftol": 1e-10, "maxfun": (iterations + 25) * 120})
        worst, gap, _ = measures(fit.x, validation)
        print(f"start {n+1}: sampled κ={worst.max():.6f}, gap={gap.min()*LENGTH:.3f} mm", flush=True)
        if gap.min() > 0 and (best is None or worst.max() < best[0]):
            best = worst.max(), fit.x
    if best is None:
        raise RuntimeError("No candidate covered the validation grid")

    # Refine on the training disk plus the dense grid's hardest poses.
    values, _, _ = measures(best[1], validation)
    difficult = validation[np.argsort(values)[-32:]]
    fit = minimize(score, best[1], args=(160., np.concatenate((rotations, difficult))),
                   method="L-BFGS-B", bounds=limits, options={"maxiter": iterations, "ftol": 1e-11})
    worst, gap, _ = measures(fit.x, validation)
    if gap.min() > 0 and worst.max() < best[0]:
        return fit.x
    return best[1]


def report(x):
    rings, headings_count = 60, 360
    t, h = grid(rings, headings_count, .5)
    condition, gap, stroke = measures(x, rotation(t, h))
    if gap.min() < 0:
        first = float(t[gap < 0].min())
        low, high = first - TILT / 60, first
        headings = (np.arange(1440) + .5) * TAU / 1440
        for _ in range(20):
            mid = (low + high) / 2
            _, clearance, _ = measures(x, rotation(np.full_like(headings, mid), headings))
            if clearance.min() < 0:
                high = mid
            else:
                low = mid
        i = int(np.argmin(gap))
        at = rotation(t[i:i + 1], h[i:i + 1])
        return dict(condition=None, neutral=float(condition[0]), gap=float(gap[i] * LENGTH),
                    firstFailureTilt=high, tilt=float(t[i]), heading=float(np.rad2deg(h[i]) % 360),
                    euler=Rotation.from_matrix(at).as_euler("xyz", degrees=True)[0].tolist(), samples=len(t))
    idx = int(np.argmax(condition))
    pose = [t[idx], h[idx]]
    worst = float(condition[idx])
    for i in np.argsort(condition)[-12:]:
        def negative_score(p):
            rot = rotation(np.array([p[0]]), np.array([p[1]]))
            return -float(measures(x, rot)[0][0])

        step = minimize(negative_score, [t[i], h[i]], bounds=[(0, TILT), (h[i] - .15, h[i] + .15)],
                        method="L-BFGS-B")
        if -step.fun > worst:
            worst, pose = -float(step.fun), step.x
    at = rotation(np.array([pose[0]]), np.array([pose[1]]))
    # Bound endpoint displacement from the nearest grid pose using the rotation
    # vector distance. For skew matrices, exp is 1-Lipschitz in operator norm.
    upper, pivot, _, _, crank, _ = unpack(x)
    upper_radius = np.linalg.norm(upper, axis=1)
    delta = upper_radius * np.deg2rad(TILT) * (1 / (2 * rings) + np.pi / headings_count)
    max_rel = upper_radius + np.linalg.norm(pivot, axis=1)
    # h is 1-Lipschitz in rel; the target changes by at most the variation of
    # squared distance divided by 2*crank. A positive bound certifies closure.
    loss = delta * (1 + (max_rel + delta / 2) / crank)
    return dict(condition=worst, neutral=float(condition[0]), gap=float(gap.min() * LENGTH),
                closureBound=float((gap.min() - loss.max()) * LENGTH),
                crankDegrees=float(np.max(np.rad2deg(stroke))), tilt=float(pose[0]),
                heading=float(np.rad2deg(pose[1]) % 360),
                euler=Rotation.from_matrix(at).as_euler("xyz", degrees=True)[0].tolist(), samples=len(t))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--iterations", type=int, default=160)
    parser.add_argument("--output", type=Path, default=ROOT / "candidates.js")
    args = parser.parse_args()
    baseline = json.loads((ROOT / "preset.js").read_text().split("const preset = ", 1)[1].strip().removesuffix(";"))
    double = double_ring()
    first = pack(baseline["legs"], np.array(baseline["center"]))
    second = pack(double, np.array([0, 0, LENGTH / np.sqrt(3)]))
    if args.iterations:
        result = search([first, second, second, second], args.iterations)
        upper, pivot, axis, arm, crank, rod = unpack(result)
        height = -float(pivot[:, 2].min())
        candidate = make_legs(upper, pivot, axis, arm, crank, rod, height)
        center = [0, 0, LENGTH * height]
    else:
        saved = json.loads(args.output.read_text().split("const candidates = ", 1)[1].strip().removesuffix(";"))
        center, candidate = saved["optimized"]["center"], saved["optimized"]["legs"]
        result = pack(candidate, np.array(center))
    records = dict(
        baseline=dict(summary=report(first)),
        double=dict(center=[0, 0, LENGTH / np.sqrt(3)], legs=double, summary=report(second)),
        optimized=dict(center=center, legs=candidate, summary=report(result)),
    )
    for name, record in records.items():
        print(name, record["summary"], flush=True)
    args.output.write_text("// Generated by optimize.py.\nconst candidates = " + json.dumps(records, indent=2) + ";\n")


if __name__ == "__main__":
    main()
