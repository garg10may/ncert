export const EDGE_SLOPE = .46;

// A spread starts on the reverse of the last leaf turned. A cover occupies
// page 1 and an even final page stands alone on the left.
export function bookGeometry(pageCount: number, first: number, availableWidth: number) {
  const leaves = Math.ceil(pageCount / 2);
  const turned = Math.min(leaves, Math.floor(first / 2));
  // Reserve a little over 10% of a narrow viewport for very long books.
  const pitch = Math.min(.18, Math.max(0, availableWidth) * .11 / Math.max(250, leaves));
  return {
    leaves, turned, pitch,
    foot: Math.ceil(leaves * pitch * EDGE_SLOPE) + 4,
    left: turned * pitch, right: (leaves - turned) * pitch, total: leaves * pitch,
  };
}

export function dragDestination(first: number, count: number, forward: boolean, sheets: number) {
  const start = Math.floor(first / 2);
  return Math.max(1, Math.min(count, (start + (forward ? sheets : -sheets)) * 2));
}

export function sheetsAtDepth(distance: number, available: number, pitch: number) {
  if (distance <= 0 || pitch <= 0) return 1;
  return Math.max(1, Math.min(available, Math.ceil(distance / pitch)));
}

// The live sheet and all cut edges use the same profile, measured outward
// from the gutter. The two Béziers meet the flat paper tangentially.
export function leafOutline(width: number, height: number, foot: number, depth: number, closed: boolean) {
  const bottom = height - depth * EDGE_SLOPE;
  const top = foot - depth * EDGE_SLOPE;
  if (closed) return `M0 ${top} H${width} V${bottom} H0 Z`;
  const bend = Math.min(74, width * .16);
  const arc = (y: number, hinge: number) =>
    `H${bend} C${bend*.32} ${y} ${bend*.22} ${hinge} 0 ${hinge}`;
  return `M${width} ${top} ${arc(top, foot)} V${height}
    C${bend*.22} ${height} ${bend*.32} ${bottom} ${bend} ${bottom} H${width} Z`;
}
