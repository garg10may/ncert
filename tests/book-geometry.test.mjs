import assert from "node:assert/strict";
import test from "node:test";
import { bookGeometry, bookLayout, leafOutline, sheetsAtDepth, turningStacks } from "../src/lib/book-geometry.ts";

test("double the printed pages gives double the paper at the same viewport size", () => {
  for (const width of [320, 600, 1000, 1400]) {
    const thin = bookGeometry(125, 1, width);
    const thick = bookGeometry(250, 1, width);
    assert.equal(thick.total, thin.total * 2);
    assert.equal(thick.left, thin.left);
    assert.equal(thick.left, thick.pitch);
  }
});

test("every sheet moves from right to left exactly once, with no minimum stack", () => {
  for (const count of [2, 233, 250, 500]) {
    assert.equal(bookGeometry(Math.ceil(count/2), 0, 900).left, 0);
    for (let first = 2; first <= count; first += 2) {
      const g = bookGeometry(Math.ceil(count/2), first/2, 900);
      assert.ok(Math.abs(g.left + g.right - g.total) < 1e-8);
      assert.equal(g.turned, first / 2);
      assert.equal(g.right, Math.ceil((count - first) / 2) * g.pitch);
    }
  }
});

test("paper surface grabs a single sheet and deeper grabs stay in range", () => {
  const { pitch } = bookGeometry(250, 1, 1000);
  assert.equal(sheetsAtDepth(-20, 249, pitch), 1);
  assert.equal(sheetsAtDepth(9, 249, pitch), 50);
  assert.equal(sheetsAtDepth(10, 3, pitch), 3);
  const book = bookLayout(501, true);
  const start = book.at(2);
  const jump = book.spread(start.index + 50);
  assert.deepEqual(jump.faces, [101, 102]);
  assert.deepEqual(book.spread(jump.index - 50), start);
});

test("unequal stacks share both hinge points and move the outer corners together", () => {
  const { left, right, foot } = bookGeometry(250, 1, 1000);
  for (const depth of [left, right]) {
    const path = leafOutline(440, 700, foot, depth);
    assert.ok(path.includes(`0 ${foot} V700`));
    assert.ok(path.startsWith(`M440 ${foot - depth * .46} `));
    assert.ok(path.endsWith(` ${700 - depth * .46} H440 Z`));
  }
});

test("both boards are separate and every PDF page appears once, with or without a jacket", () => {
  for (const hasCover of [false, true]) for (const count of [2, 3, 4, 137, 200]) {
    const book = bookLayout(count, hasCover);
    assert.equal(book.at(book.front).closed, "front");
    assert.equal(book.at(book.back).closed, "back");
    assert.deepEqual(book.spread(1).faces, ["lining", book.front + 1]);
    const pages = [];
    for (let i = 1; i <= book.leaves + 1; i++) {
      const spread = book.spread(i);
      assert.equal(spread.closed, null);
      assert.deepEqual(book.at(spread.page), spread);
      for (const face of spread.faces) if (typeof face === "number") {
        pages.push(face);
        assert.deepEqual(book.at(face), spread);
      }
    }
    assert.deepEqual(pages, Array.from({ length: count - book.front }, (_, i) => book.front + i + 1));
    const final = book.spread(book.leaves + 1);
    assert.deepEqual(final.faces, [(count - book.front) % 2 ? "blank" : count, "lining"]);
    assert.equal(book.spread(final.index + 1).page, book.back);
  }
});

test("a 200-page turn removes 100 leaves from the source before landing on the other side", () => {
  for (const width of [320, 1000]) for (const forward of [true, false]) {
    const start = bookGeometry(250, 125, width);
    const end = bookGeometry(250, forward ? 225 : 25, width);
    const stack = progress => turningStacks(start, forward, 100, progress);
    const source = forward ? "right" : "left";
    const destination = forward ? "left" : "right";
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8);
    near(stack(0)[source], start[source]);
    assert.ok(stack(.1)[source] < start[source]);
    for (const progress of [.25, .5, .75]) {
      near(stack(progress)[source], end[source]);
      near(stack(progress)[destination], start[destination]);
      near(stack(progress).airborne, start.pitch * 100);
    }
    assert.ok(stack(.9)[destination] > start[destination]);
    near(stack(1)[destination], end[destination]);
    for (let i = 0; i <= 100; i++) {
      const { left, right, airborne } = stack(i / 100);
      near(left + right + airborne, start.total);
      const reverse = turningStacks(end, !forward, 100, 1 - i / 100);
      near(left, reverse.left);
      near(right, reverse.right);
    }
  }
});

test("lifting the entire stack leaves no paper on either board until it lands", () => {
  const start = bookGeometry(150, 0, 1000);
  assert.deepEqual(turningStacks(start, true, 150, .5), { left: 0, right: 0, airborne: start.total });
  assert.deepEqual(turningStacks(start, true, 150, 0), { left: 0, right: start.total, airborne: 0 });
});
