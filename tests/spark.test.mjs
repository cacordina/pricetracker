import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sparkline } from '../site/lib/spark.js';

const dates = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05'];
const draw = (...lists) => sparkline(dates, lists.map((values, i) => ({ values, className: `s${i}` })), { width: 104, height: 24 });

test('petite courbe : même échelle pour toutes, dates à leur place, la première par-dessus', () => {
  const svg = draw([100, 200, 300, 300], [300, 300, 300, 100]);
  assert.match(svg, /class="s1".*class="s0"/);
  assert.match(svg, /s0" d="M2\.0 22\.0L27\.0 12\.0L52\.0 2\.0L102\.0 2\.0"/);
});
test('petite courbe : un jour sans relevé reste un trou', () => {
  assert.match(draw([100, 200, null, 300]), /d="M2\.0 22\.0L27\.0 12\.0M102\.0 2\.0"/);
});
test('petite courbe : prix constant au milieu, rien sans deux relevés à relier', () => {
  assert.match(draw([100, 100, 100, 100]), /M2\.0 12\.0/);
  assert.equal(draw([100, null, 100, null]), '');
  assert.equal(sparkline([], [{ values: [], className: 'a' }]), '');
});
