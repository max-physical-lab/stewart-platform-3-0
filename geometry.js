const geometry = (() => {
  const rad = Math.PI / 180;
  const add = (a, b) => a.map((x, i) => x + b[i]);
  const sub = (a, b) => a.map((x, i) => x - b[i]);
  const scale = (a, k) => a.map(x => x * k);
  const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
  const cross = ([x, y, z], [a, b, c]) => [y*c-z*b, z*a-x*c, x*b-y*a];
  const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
  const vertical = [0, 0, 1];

  function pairSide(point) {
    const bearing = Math.atan2(point[1], point[0]);
    const pair = (bearing / rad - 90) / 120;
    return Math.sign(pair - Math.round(pair));
  }

  function lean(vector, hinge, angle) {
    const c = Math.cos(angle * rad), s = Math.sin(angle * rad);
    return add(add(scale(vector, c), scale(cross(hinge, vector), s)),
      scale(hinge, dot(hinge, vector) * (1 - c)));
  }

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
    const orbit = degrees => {
      const theta = degrees * rad;
      return add(pivot, scale(add(scale(leg.armDirection, Math.cos(theta)), scale(tangent, Math.sin(theta))), crank));
    };
    const tip = orbit(angle / rad);
    return { pivot, tip, upper, orbit, reachable, free, angle: angle / rad, gap: Math.abs(Math.hypot(...sub(upper, tip)) - rod) };
  }

  function solve(source, dimensions, pose) {
    const baseline = source.dimensions;
    const center = add(source.center, [pose.x, pose.y, dimensions.height - baseline.height + pose.z]);
    const rotatePlate = rotation(pose.roll, pose.pitch, pose.yaw);
    const toWorld = point => add(center, rotatePlate(point));
    const legs = source.legs.map(leg => {
      const [x, y, z] = leg.upper;
      const turn = rotation(0, 0, dimensions.plateClocking - baseline.plateClocking
        + pairSide(leg.upper) * (dimensions.upperHalfAngle - baseline.upperHalfAngle));
      const ratio = dimensions.upperRadius / baseline.upperRadius;
      const upper = toWorld(turn([x * ratio, y * ratio, z]));
      const baseRatio = dimensions.baseRadius / baseline.baseRadius;
      const baseSide = pairSide(leg.pivot);
      const baseTurn = baseSide * (dimensions.baseHalfAngle - baseline.baseHalfAngle);
      const pivot = rotation(0, 0, baseTurn)([leg.pivot[0] * baseRatio, leg.pivot[1] * baseRatio, leg.pivot[2]]);
      const turnAxis = rotation(0, 0, baseTurn + baseSide * (dimensions.crankPlaneYaw - baseline.crankPlaneYaw));
      const axis = turnAxis(leg.axis);
      const azimuth = Math.atan2(axis[1], axis[0]);
      const hinge = cross([Math.cos(azimuth), Math.sin(azimuth), 0], vertical);
      const tilt = dimensions.crankPlaneLean - baseline.crankPlaneLean;
      const oriented = { axis: lean(axis, hinge, tilt), armDirection: lean(turnAxis(leg.armDirection), hinge, tilt) };
      const crank = leg.crank * dimensions.crankLength / baseline.crankLength;
      const rod = leg.rod * dimensions.rodLength / baseline.rodLength;
      const reference = add(source.center, leg.upper);
      const minus = legAt(leg, leg.pivot, reference, leg.crank, leg.rod, -1);
      const plus = legAt(leg, leg.pivot, reference, leg.crank, leg.rod, 1);
      const branch = Math.abs(minus.angle) <= Math.abs(plus.angle) ? -1 : 1;
      return legAt(oriented, pivot, upper, crank, rod, branch);
    });
    return { legs, center, toWorld };
  }

  return { solve };
})();
