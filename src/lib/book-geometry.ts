export const EDGE_SLOPE = .46;

export type Face = number | "lining" | "blank";

// PDF numbers stay stable for bookmarks, the index and downloads. Only the
// reader knows about the boards and an unprinted reverse on an odd last leaf.
export function bookLayout(count: number, hasCover: boolean) {
  const front = hasCover ? 1 : 0;
  const leaves = Math.ceil((count - front) / 2);
  const back = count + 2;
  function spread(index: number) {
    const turned = Math.max(0, Math.min(index - 1, leaves));
    const left = front + 2 * turned;
    const faces: [Face, Face] = [
      turned === 0 ? "lining" : left > count ? "blank" : left,
      turned === leaves ? "lining" : left + 1,
    ];
    const closed = index === 0 ? "front" : index === leaves + 2 ? "back" : null;
    const page = closed === "front" ? front : closed === "back" ? back : Math.max(front + 1, left);
    const first = Math.min(count, Math.max(1, page));
    const last = !closed && typeof faces[1] === "number" ? faces[1] : first;
    return { index, turned, faces, closed, page, first, last };
  }
  function at(page: number) {
    if (page <= front) return spread(0);
    if (page >= back) return spread(leaves + 2);
    return spread(1 + Math.floor((page - front) / 2));
  }
  return { front, back, leaves, spread, at };
}
export type BookLayout = ReturnType<typeof bookLayout>;
export type Spread = ReturnType<BookLayout["at"]>;

export function bookGeometry(leaves: number, turned: number, availableWidth: number) {
  // Reserve a little over 10% of a narrow viewport for very long books.
  const pitch = Math.min(.18, Math.max(0, availableWidth) * .11 / Math.max(250, leaves));
  return {
    leaves, turned, pitch,
    foot: Math.ceil(leaves * pitch * EDGE_SLOPE) + 4,
    left: turned * pitch, right: (leaves - turned) * pitch, total: leaves * pitch,
  };
}

export type BookGeometry = ReturnType<typeof bookGeometry>;

// By the first quarter of the turn the whole bundle is clear of its stack.
// The reverse motion settles it during the last quarter. Using the original
// depths for both phases makes dragging backwards exactly reversible.
export function turningStacks(start: BookGeometry, forward: boolean, sheets: number, progress: number) {
  function lift(p: number) {
    const t = Math.max(0, Math.min(1, 4 * p));
    return t * t * (3 - 2 * t);
  }
  const depth = Math.min(forward ? start.right : start.left, sheets * start.pitch);
  const removed = depth * lift(progress);
  const landed = depth * (1 - lift(1 - progress));
  const left = forward ? start.left + landed : start.left - removed;
  const right = forward ? start.right - removed : start.right + landed;
  return { left, right, airborne: removed - landed };
}

export function sheetsAtDepth(distance: number, available: number, pitch: number) {
  if (distance <= 0 || pitch <= 0) return 1;
  return Math.max(1, Math.min(available, Math.ceil(distance / pitch)));
}

// The live sheet and all cut edges use the same profile, measured outward
// from the gutter. The two Béziers meet the flat paper tangentially.
export function leafOutline(width: number, height: number, foot: number, depth: number) {
  const bottom = height - depth * EDGE_SLOPE;
  const top = foot - depth * EDGE_SLOPE;
  const bend = Math.min(74, width * .16);
  const arc = (y: number, hinge: number) =>
    `H${bend} C${bend*.32} ${y} ${bend*.22} ${hinge} 0 ${hinge}`;
  return `M${width} ${top} ${arc(top, foot)} V${height}
    C${bend*.22} ${height} ${bend*.32} ${bottom} ${bend} ${bottom} H${width} Z`;
}
