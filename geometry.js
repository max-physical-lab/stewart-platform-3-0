const geometry = (() => {
  const rad = Math.PI / 180;
  const add = (a, b) => a.map((x, i) => x + b[i]);
  const sub = (a, b) => a.map((x, i) => x - b[i]);
  const scale = (a, k) => a.map(x => x * k);
  const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
  const cross = ([x, y, z], [a, b, c]) => [y*c-z*b, z*a-x*c, x*b-y*a];
  const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

  function rotation(roll, pitch, yaw) {
    const [sr, sp, sy] = [roll, pitch, yaw].map(deg => Math.sin(deg * rad));
    const [cr, cp, cy] = [roll, pitch, yaw].map(deg => Math.cos(deg * rad));
    return ([x, y, z]) => {
      const y1 = cr*y - sr*z;
      const z1 = sr*y + cr*z;
      const x2 = cp*x + sp*z1;
      return [cy*x2 - sy*y1, sy*x2 + cy*y1, cp*z1 - sp*x];
    };
  }

  function legAt(leg, pivot, upper, crank, rod, branch) {
    const tangent = cross(leg.axis, leg.armDirection);
    const d = sub(upper, pivot);
    const a = dot(d, leg.armDirection);
    const b = dot(d, tangent);
    const h = Math.hypot(a, b);
    const target = (dot(d, d) + crank**2 - rod**2) / (2 * crank);
    const tolerance = 1e-9;
    const base = Math.atan2(b, a);
    const free = h <= tolerance && Math.abs(target) <= tolerance;
    const reachable = Math.abs(target) <= h + tolerance;
    // When no exact solution exists, draw the closest end of the crank circle.
    const delta = h <= tolerance ? 0 : Math.acos(Math.max(-1, Math.min(1, target / h)));
    const angle = free ? 0 : wrap(base + branch * delta);
    const tip = add(pivot, scale(add(scale(leg.armDirection, Math.cos(angle)), scale(tangent, Math.sin(angle))), crank));
    return { pivot, tip, upper, reachable, free, angle: angle / rad, gap: Math.abs(Math.hypot(...sub(upper, tip)) - rod) };
  }

  function solve(source, dimensions, pose) {
    const baseline = source.dimensions;
    const center = add(source.center, [pose.x, pose.y, dimensions.height - baseline.height + pose.z]);
    const rotatePlate = rotation(pose.roll, pose.pitch, pose.yaw);
    const toWorld = point => add(center, rotatePlate(point));
    const legs = source.legs.map(leg => {
      const [x, y, z] = leg.upper;
      const bearing = Math.atan2(y, x);
      const clocking = (bearing / rad - 90) / 120;
      const side = Math.sign(clocking - Math.round(clocking));
      const turn = rotation(0, 0, side * (dimensions.upperHalfAngle - baseline.upperHalfAngle));
      const ratio = dimensions.upperRadius / baseline.upperRadius;
      const upper = toWorld(turn([x * ratio, y * ratio, z]));
      const baseRatio = dimensions.baseRadius / baseline.baseRadius;
      const pivot = [leg.pivot[0] * baseRatio, leg.pivot[1] * baseRatio, leg.pivot[2]];
      const crank = leg.crank * dimensions.crankLength / baseline.crankLength;
      const rod = leg.rod * dimensions.rodLength / baseline.rodLength;
      const reference = add(source.center, leg.upper);
      const minus = legAt(leg, leg.pivot, reference, leg.crank, leg.rod, -1);
      const plus = legAt(leg, leg.pivot, reference, leg.crank, leg.rod, 1);
      const branch = Math.abs(minus.angle) <= Math.abs(plus.angle) ? -1 : 1;
      return legAt(leg, pivot, upper, crank, rod, branch);
    });
    return { legs, center, toWorld };
  }

  return { solve };
})();
