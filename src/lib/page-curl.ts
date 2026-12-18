// Integrate the tangent over a length of paper. Joining arcs with the same
// tangent lets the bend travel from the free edge to the spine without a kink.
function arc(length: number, start: number, curvature: number) {
  const half = curvature * length / 2;
  const chord = length * (Math.abs(half) < 1e-6 ? 1 : Math.sin(half) / half);
  return { x: chord * Math.cos(start + half), z: chord * Math.sin(start + half) };
}

/** A horizontal section of the moving paper, in page-width units. */
export function curlProfile(v: number, progress: number, aspect: number, bottom: boolean, sheets: number) {
  const p = Math.max(0, Math.min(1, progress));
  const lift = Math.sin(Math.PI * p);
  const corner = bottom ? v - .5 : .5 - v;
  if (sheets > 1) {
    // The pulled edge lifts before the bound edge. Keep a gentle bow even
    // for thick stacks, with a little more twist near the grabbed corner.
    const flex = 1 / (1 + .22 * Math.log2(sheets / 2));
    const phase = p + corner * (.11 + .09 * flex) * lift;
    const exponent = 1.65 + 1.75 * flex;
    const start = Math.PI * phase ** exponent;
    const end = Math.PI * (1 - (1 - phase) ** exponent);
    const middle = start + (end - start) * (.30 + .40 * phase);
    const inner = 2 * (middle - start), outer = 2 * (end - middle);
    const joint = arc(.5, start, inner);
    return (u: number) => {
      const outside = u > .5;
      const length = outside ? u - .5 : u;
      const angle = outside ? middle : start;
      const curvature = outside ? outer : inner;
      const point = arc(length, angle, curvature);
      const x = point.x + (outside ? joint.x : 0);
      const z = point.z + (outside ? joint.z : 0);
      return { x, y: aspect * (.5 + (v - .5) * (1 - .08 * z)), z, angle: angle + length * curvature };
    };
  }
  const radius = .08 + .10 * lift;
  const fold = 1 - p - Math.PI * radius * p - .24 * corner * lift;
  const bend = (s: number) => {
    const distance = s - fold;
    const angle = Math.max(0, Math.min(Math.PI, distance / radius));
    return {
      x: distance <= 0 ? s : fold + radius * Math.sin(angle) - Math.max(0, distance - Math.PI * radius),
      z: radius * (1 - Math.cos(angle)),
      angle,
    };
  };
  const hinge = bend(0);
  return (u: number) => {
    const point = bend(u);
    const z = point.z - hinge.z;
    return { x: point.x - hinge.x, y: aspect * (.5 + (v - .5) * (1 - .12 * z)), z, angle: point.angle };
  };
}

export function curlPoint(u: number, v: number, progress: number, aspect: number, bottom = false, sheets = 1) {
  return curlProfile(v, progress, aspect, bottom, sheets)(u);
}

// Thickness in screen pixels, including a small allowance for air between
// leaves. The cut edge merges into the resting stack at either end.
export function bundleThickness(sheets: number, width: number, progress: number) {
  if (sheets <= 1) return 0;
  return Math.min(width * .07, .75 + (sheets - 1) * .3) * Math.sin(Math.PI * progress);
}
