import assert from 'node:assert/strict';
import test from 'node:test';
import { curlPoint, curlProfile, bundleThickness } from '../src/lib/page-curl.ts';
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('a turned sheet lands flat, unmirrored in geometry, on the opposite side', () => {
  for (const u of [0, .2, .5, 1]) for (const v of [0, .5, 1]) {
    const start = curlPoint(u, v, 0, 1.4), end = curlPoint(u, v, 1, 1.4);
    near(start.x, u); near(end.x, -u);
    near(start.y, v * 1.4); near(end.y, v * 1.4);
    near(start.z, 0); near(end.z, 0);
  }
});
test('the hinge stays fixed and paper never passes below the book', () => {
  for (let p = 0; p <= 1; p += .025) for (let v = 0; v <= 1; v += .1) {
    const hinge = curlPoint(0, v, p, 1.4);
    near(hinge.x, 0); near(hinge.z, 0);
    for (let u = 0; u <= 1; u += .025) {
      const point = curlPoint(u, v, p, 1.4);
      assert.ok(Object.values(point).every(Number.isFinite));
      assert.ok(point.z >= -1e-9);
    }
  }
});
test('mid-turn paper has a curved cross-section and a diagonal fold', () => {
  const a = curlPoint(.2, .5, .5, 1.4), b = curlPoint(.5, .5, .5, 1.4), c = curlPoint(.8, .5, .5, 1.4);
  assert.ok(Math.abs((b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x)) > .01);
  assert.notEqual(curlPoint(.5, 0, .5, 1.4).angle, curlPoint(.5, 1, .5, 1.4).angle);
});

test("a bottom grab reflects the fold without flipping the page texture", () => {
  for (const p of [.1, .4, .6, .9]) for (const v of [0, .2, .75, 1]) {
    const top = curlPoint(.75, v, p, 1.4);
    const bottom = curlPoint(.75, 1-v, p, 1.4, true);
    near(top.x, bottom.x);
    near(top.y + bottom.y, 1.4);
    near(top.z, bottom.z);
    near(top.angle, bottom.angle);
  }
  assert.ok(curlPoint(1, 1, .12, 1.4, true).z > curlPoint(1, 0, .12, 1.4, true).z);
});

test("a stack turns as one continuous arc without stretching or leaving the hinge", () => {
  for (const sheets of [2, 7, 60, 250]) for (const bottom of [false, true]) {
    for (const v of [0, .5, 1]) for (const p of [0, .15, .45, .5, .7, .92, 1]) {
      const sample = curlProfile(v, p, 1.4, bottom, sheets);
      let previous = sample(0);
      near(previous.x, 0);
      near(previous.y, 1.4 * v);
      near(previous.z, 0);
      let length = 0;
      for (let i = 1; i <= 240; i++) {
        const point = sample(i / 240);
        assert.ok(point.z >= -1e-9 && point.z <= 1);
        assert.ok(point.angle >= previous.angle - 1e-9);
        length += Math.hypot(point.x - previous.x, point.z - previous.z);
        previous = point;
      }
      assert.ok(Math.abs(length - 1) < .00001);
      if (p === 0 || p === 1) {
        near(previous.x, p === 0 ? 1 : -1);
        near(previous.y, v * 1.4);
        near(previous.z, 0);
      }
    }
  }
});

test("thicker bundles flex less and expose one wider cut edge in flight", () => {
  const bend = sheets => curlPoint(.5, .5, .5, 1.4, false, sheets).x;
  assert.ok(bend(2) > bend(7) && bend(7) > bend(50));
  const edge = sheets => bundleThickness(sheets, 500, .5);
  assert.equal(edge(1), 0);
  assert.ok(edge(7) > edge(2) && edge(50) > edge(7));
  near(bundleThickness(50, 500, 0), 0);
  near(bundleThickness(50, 500, 1), 0);
});

test("the bend travels from the loose edge to the spine without flattening heavy bundles", () => {
  for (const sheets of [2, 7, 50, 250]) {
    const early = curlProfile(.5, .3, 1.4, false, sheets);
    const late = curlProfile(.5, .7, 1.4, false, sheets);
    assert.ok(early(.5).angle - early(0).angle < early(1).angle - early(.5).angle);
    assert.ok(late(.5).angle - late(0).angle > late(1).angle - late(.5).angle);
    assert.ok(curlPoint(.5, .5, .5, 1.4, false, sheets).x > .16);
    near(early(.5).angle, early(.5 + 1e-12).angle);
    near(curlPoint(1, 0, .3, 1.4, false, sheets).x, curlPoint(1, 1, .3, 1.4, true, sheets).x);
  }
});
