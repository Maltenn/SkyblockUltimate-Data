// Tests for the BIN history and averages: run with npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEEP_HOURS, averages, updateHistory } from './bin-history.mjs';

const HOUR = 3_600_000;

test('one value per hour, the latest run in an hour wins', () => {
  let history = updateHistory(undefined, { A: 10 }, 0);
  history = updateHistory(history, { A: 12, B: 5 }, 10 * 60_000);
  assert.deepEqual(history, { hours: [0], prices: { A: [12], B: [5] } });
  history = updateHistory(history, { A: 20 }, HOUR);
  assert.deepEqual(history, { hours: [0, 1], prices: { A: [12, 20], B: [5, null] } });
});

test('hours older than three days are dropped, and keys with nothing left', () => {
  let history = updateHistory(undefined, { OLD: 1 }, 0);
  history = updateHistory(history, { NEW: 2 }, KEEP_HOURS * HOUR);
  assert.deepEqual(history, { hours: [KEEP_HOURS], prices: { NEW: [2] } });
});

test('medians need enough hours and shrug off a snipe', () => {
  let history;
  for (let h = 0; h < 72; h++) {
    history = updateHistory(history, { A: h === 70 ? 1 : 100 + (h % 3), FEW: 7 }, h * HOUR);
    if (h > 3) delete history.prices.FEW;
  }
  const result = averages(history, 71 * HOUR);
  assert.equal(result.day.A, 101, 'the 1-coin snipe does not drag the median');
  assert.equal(result.three_days.A, 101);
  assert.equal(result.day.FEW, undefined);
});

/** A history of runs at these hours, one price each. */
const runs = (at, prices) => ({ hours: at, prices: { A: prices } });

test('a few uneven runs a day are enough', () => {
  // The hours of the real runs up to 2026-12-24.
  const at = [2, 12, 18, 23, 30, 37, 42, 46, 53, 60, 65, 69, 72];
  const result = averages(runs(at, at.map(() => 50)), 72 * HOUR);
  assert.equal(result.day.A, 50);
  assert.equal(result.three_days.A, 50);
});

test('a price counts for as long as it stood', () => {
  // 100 for six hours twice; 300 in three runs within three hours.
  assert.equal(averages(runs([0, 6, 12, 13, 14], [100, 100, 300, 300, 300]), 14 * HOUR).day.A, 100);
});

test('one value never decides alone, however long the gap after it', () => {
  const result = averages(runs([0, 20, 21, 22, 23], [1, 100, 100, 100, 100]), 23 * HOUR);
  assert.equal(result.day.A, undefined, 'ten hours of data are too few');
  assert.equal(averages(runs([0, 6, 12], [1, 100, 100]), 12 * HOUR).day.A, 100);
});

test('hours without the item do not count for it', () => {
  assert.equal(averages(runs([0, 6, 12, 18], [100, null, null, 100]), 18 * HOUR).day.A, undefined);
});
