# /// script
# requires-python = ">=3.13"
# dependencies = ["numpy", "scipy"]
# ///
"""Search a compact, mirror-paired RUS mechanism over a fixed-center tilt disk."""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.optimize import differential_evolution, minimize
from scipy.spatial.transform import Rotation
from scipy.special import logsumexp

ROOT = Path(__file__).resolve().parent
LENGTH = 100.0
TILT = 15.0
TAU = 2 * np.pi
PAIR_ROTATIONS = Rotation.from_rotvec(np.deg2rad([0., 120., 240.])[:, None] * [0, 0, 1]).as_matrix()


def vectors(azimuth, elevation):
    c = np.cos(elevation)
    return np.stack((c * np.cos(azimuth), c * np.sin(azimuth), np.sin(elevation)), axis=-1)


def read_geometry(legs, center):
    upper = np.array([leg["upper"] for leg in legs]) / LENGTH
    pivot = (np.array([leg["pivot"] for leg in legs]) - center) / LENGTH
    axis = np.array([leg["axis"] for leg in legs])
    arm = np.array([leg["armDirection"] for leg in legs])
    crank = np.array([leg["crank"] for leg in legs]) / LENGTH
    rod = np.array([leg["rod"] for leg in legs]) / LENGTH
    return upper, pivot, axis, arm, crank, rod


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


def measures(model, rotations):
    upper, pivot, axis, arm, crank, rod = model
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
    tip = pivot + crank[:, None] * (c * arm + s * tangent)
    stroke = np.max(np.abs(np.arctan2(s[..., 0], c[..., 0])), axis=1)
    return condition, gap.min(axis=1), stroke, tip


def paired(parameters):
    """Three copies of one mirrored pair. The two attachment planes remain parallel at zero."""
    upper_r, base_r, upper_beta, base_beta, crank, height, skew, lean, rest = parameters
    beta_u, beta_b, skew, lean, rest = np.deg2rad([upper_beta, base_beta, skew, lean, rest])
    angle = np.pi / 2 - beta_b
    axis = vectors(angle + skew, lean)
    horizontal_arm = vectors(angle + skew - np.pi / 2, 0.)
    arm = np.cos(rest) * horizontal_arm + np.sin(rest) * np.cross(horizontal_arm, axis)
    upper = upper_r * vectors(np.pi / 2 - beta_u, 0.)
    pivot = base_r * vectors(angle, 0.) + [0, 0, -height]
    rod = np.linalg.norm(upper - pivot - crank * arm)
    mirror = [-1, 1, 1]

    def replicate(vector):
        return (PAIR_ROTATIONS @ np.column_stack((vector, vector * mirror))).transpose(0, 2, 1).reshape(6, 3)

    return replicate(upper), replicate(pivot), replicate(axis), replicate(arm), np.full(6, crank), np.full(6, rod)


def search(baseline, dimensions, iterations):
    t, h = grid(60, 360, .5)
    baseline_tip = measures(baseline, rotation(t, h))[3]
    footprint = np.ceil(np.hypot(baseline_tip[..., 0], baseline_tip[..., 1]).max() * LENGTH) / LENGTH
    # Keep the moving hardware envelope close to 2.0. Mounts may move within it.
    # 2.0's 22.5 mm rim allowance is retained on the top disk.
    bounds = np.array([
        (.70, dimensions["upperRadius"] / LENGTH),
        (.95, dimensions["baseRadius"] / LENGTH),
        (8., 31.), (14., 38.), (.30, 1.20), (.55, 1.90),
        (-45., 45.), (-30., 30.), (4., 70.),
    ])
    low, high = bounds.T

    def decode(unit_coordinates):
        return low + unit_coordinates * (high - low)

    # A common horizontal axis-center plane is the datum for the tip-height guard.
    def metrics(unit_coordinates, rotations):
        parameters = decode(unit_coordinates)
        condition, gap, _, tip = measures(paired(parameters), rotations)
        return condition, np.array([
            np.hypot(tip[..., 0], tip[..., 1]).max() - footprint,
            -(tip[..., 2].min() + parameters[5]),
            .02 - gap.min(),
        ])

    def score(unit_coordinates, rotations, sharpness):
        condition, violations = metrics(unit_coordinates, rotations)
        return logsumexp(sharpness * np.log(condition)) / sharpness + 25 * np.maximum(violations, 0).sum()

    coarse = rotation(*grid(3, 16))
    dense = rotation(*grid(30, 180, .5))
    initial = np.array([
        dimensions["upperRadius"] / LENGTH, dimensions["baseRadius"] / LENGTH,
        dimensions["upperHalfAngle"], dimensions["baseHalfAngle"], dimensions["crankLength"] / LENGTH,
        dimensions["height"] / LENGTH, -dimensions["crankPlaneYaw"], 0., 16.,
    ])
    start = (initial - low) / (high - low)
    cube = [(0, 1)] * len(start)
    seeds = [start]
    for seed in [20261218, 314159, 271828]:
        fit = differential_evolution(score, cube, args=(coarse, 55.), x0=start, seed=seed,
                                     maxiter=iterations, popsize=8, polish=False, tol=.005)
        seeds.append(fit.x)
    best = None
    for seed in seeds:
        fit = minimize(score, seed, args=(coarse, 100.), method="L-BFGS-B", bounds=cube,
                       options={"maxiter": 180, "ftol": 1e-11})
        condition, violation = metrics(fit.x, dense)
        print(f"candidate κ={condition.max():.6f}, guards={violation * LENGTH} mm", flush=True)
        for point in [seed, fit.x]:
            condition, violation = metrics(point, dense)
            if violation.max() <= 0 and (best is None or condition.max() < best[0]):
                best = condition.max(), point
    if best is None:
        raise RuntimeError("No mirror-paired candidate fit the envelope")
    point = best[1]
    for _ in range(3):
        condition, _, _, tip = measures(paired(decode(point)), dense)
        radial = np.hypot(tip[..., 0], tip[..., 1]).max(axis=1)
        height = tip[..., 2].min(axis=1)
        sampled = np.r_[np.argsort(condition)[-24:], np.argsort(radial)[-12:], np.argsort(height)[:12]]
        refine = np.concatenate((coarse, dense[sampled]))
        fit = minimize(score, point, args=(refine, 200.), method="L-BFGS-B", bounds=cube,
                       options={"maxiter": 140, "ftol": 1e-12})
        condition, violations = metrics(fit.x, dense)
        if violations.max() <= 0 and condition.max() < best[0]:
            best = condition.max(), fit.x
        point = fit.x
    parameters = decode(best[1])
    print("paired design:", parameters, "crank endpoint radius cap:", footprint * LENGTH, flush=True)
    return parameters


def report(model):
    rings, headings_count = 60, 360
    t, h = grid(rings, headings_count, .5)
    condition, gap, stroke, tip = measures(model, rotation(t, h))
    if gap.min() < 0:
        first = float(t[gap < 0].min())
        low, high = first - TILT / 60, first
        headings = (np.arange(1440) + .5) * TAU / 1440
        for _ in range(20):
            mid = (low + high) / 2
            _, clearance, _, _ = measures(model, rotation(np.full_like(headings, mid), headings))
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
            return -float(measures(model, rot)[0][0])

        step = minimize(negative_score, [t[i], h[i]], bounds=[(0, TILT), (h[i] - .15, h[i] + .15)],
                        method="L-BFGS-B")
        if -step.fun > worst:
            worst, pose = -float(step.fun), step.x
    at = rotation(np.array([pose[0]]), np.array([pose[1]]))
    # Bound endpoint displacement from the nearest grid pose using the rotation
    # vector distance. For skew matrices, exp is 1-Lipschitz in operator norm.
    upper, pivot, _, _, crank, _ = model
    upper_radius = np.linalg.norm(upper, axis=1)
    delta = upper_radius * np.deg2rad(TILT) * (1 / (2 * rings) + np.pi / headings_count)
    max_rel = upper_radius + np.linalg.norm(pivot, axis=1)
    # h is 1-Lipschitz in rel; the target changes by at most the variation of
    # squared distance divided by 2*crank. A positive bound certifies closure.
    loss = delta * (1 + (max_rel + delta / 2) / crank)
    return dict(condition=worst, neutral=float(condition[0]), gap=float(gap.min() * LENGTH),
                closureBound=float((gap.min() - loss.max()) * LENGTH),
                tipRadius=float(np.hypot(tip[..., 0], tip[..., 1]).max() * LENGTH),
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
    first = read_geometry(baseline["legs"], np.array(baseline["center"]))
    second = read_geometry(double, np.array([0, 0, LENGTH / np.sqrt(3)]))
    parameters = search(first, baseline["dimensions"], args.iterations)
    upper, pivot, axis, arm, crank, rod = paired(parameters)
    floor_to_axes = float(baseline["legs"][0]["pivot"][2])
    height = parameters[5] + floor_to_axes / LENGTH
    candidate = make_legs(upper, pivot, axis, arm, crank, rod, height)
    center = [0, 0, LENGTH * height]
    result = read_geometry(candidate, np.array(center))
    dimensions = dict(zip(
        ["upperRadius", "baseRadius", "upperHalfAngle", "baseHalfAngle", "crankLength", "height",
         "crankPlaneYaw", "crankPlaneLean", "neutralCrankAngle"],
        map(float, parameters), strict=True,
    ))
    for key in ["upperRadius", "baseRadius", "crankLength", "height"]:
        dimensions[key] *= LENGTH
    dimensions["crankPlaneYaw"] *= -1
    dimensions["rodLength"] = float(rod[0] * LENGTH)
    dimensions["plateDiameter"] = 2 * (dimensions["upperRadius"] + 22.5)
    dimensions["plateClocking"] = 0.
    records = dict(
        baseline=dict(summary=report(first)),
        double=dict(center=[0, 0, LENGTH / np.sqrt(3)], legs=double, summary=report(second)),
        optimized=dict(center=center, legs=candidate, dimensions=dimensions, summary=report(result)),
    )
    for name, record in records.items():
        print(name, record["summary"], flush=True)
    args.output.write_text("// Generated by optimize.py.\nconst candidates = " + json.dumps(records, indent=2) + ";\n")


if __name__ == "__main__":
    main()
