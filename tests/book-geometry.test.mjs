import assert from "node:assert/strict";
import test from "node:test";
import { bookGeometry, dragDestination, leafOutline, sheetsAtDepth } from "../src/lib/book-geometry.ts";

test("double the printed pages gives double the paper at the same viewport size", () => {
  for (const width of [320, 600, 1000, 1400]) {
    const thin = bookGeometry(250, 2, width);
    const thick = bookGeometry(500, 2, width);
    assert.equal(thick.total, thin.total * 2);
    assert.equal(thick.left, thin.left);
    assert.equal(thick.left, thick.pitch);
  }
});

test("every sheet moves from right to left exactly once, with no minimum stack", () => {
  for (const count of [2, 233, 250, 500]) {
    assert.equal(bookGeometry(count, 1, 900).left, 0);
    for (let first = 2; first <= count; first += 2) {
      const g = bookGeometry(count, first, 900);
      assert.ok(Math.abs(g.left + g.right - g.total) < 1e-8);
      assert.equal(g.turned, first / 2);
      assert.equal(g.right, Math.ceil((count - first) / 2) * g.pitch);
    }
  }
});

test("paper surface grabs a single sheet and deeper grabs stay in range", () => {
  const { pitch } = bookGeometry(500, 2, 1000);
  assert.equal(sheetsAtDepth(-20, 249, pitch), 1);
  assert.equal(sheetsAtDepth(9, 249, pitch), 50);
  assert.equal(sheetsAtDepth(10, 3, pitch), 3);
  assert.equal(dragDestination(1, 500, true, 1), 2);
  assert.equal(dragDestination(2, 500, true, 50), 102);
  assert.equal(dragDestination(102, 500, false, 50), 2);
  assert.equal(dragDestination(2, 500, false, 1), 1);
});

test("unequal stacks share both hinge points and move the outer corners together", () => {
  const { left, right, foot } = bookGeometry(500, 2, 1000);
  for (const depth of [left, right]) {
    const path = leafOutline(440, 700, foot, depth, false);
    assert.ok(path.includes(`0 ${foot} V700`));
    assert.ok(path.startsWith(`M440 ${foot - depth * .46} `));
    assert.ok(path.endsWith(` ${700 - depth * .46} H440 Z`));
  }
});
