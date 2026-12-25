// Tests for the check before publishing: run with npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMPARE_FOR, refusals } from './price-guard.mjs';

const NOW = 1_798_144_810_000;
const HOUR = 3_600_000;
const table = (keys, coins) => Object.fromEntries(Array.from({ length: keys }, (_, i) => [`ITEM_${i}`, coins * (i + 1)]));
const run = (more = {}) => ({ updated: NOW, auctions: 40_000, prices: table(3000, 10), clean: { prices: table(2000, 12) },
  stats: { bin: 40_000, unreadable: 10 }, ...more });
const published = (age = 5 * HOUR) => ({ lowest: { updated: NOW - age, auctions: 41_000, prices: table(2900, 10) },
  clean: { updated: NOW - age, prices: table(2100, 12) } });

test('a normal run passes, and so does the first one', () => {
  assert.deepEqual(refusals(run(), published(), NOW), []);
  assert.deepEqual(refusals(run(), {}, NOW), []);
});

test('too few or unreadable auctions are never published', () => {
  assert.match(refusals(run({ auctions: 999 }), {}, NOW, true).join(), /only 999/);
  assert.match(refusals(run({ stats: { bin: 40_000, unreadable: 30_000 } }), {}, NOW, true).join(), /30000 of 40000/);
});

test('a run far from the published one is refused', () => {
  const faults = (more) => refusals(run(more), published(), NOW).join();
  assert.match(faults({ auctions: 15_000 }), /15000 BIN auctions, 41000/);
  assert.match(faults({ prices: table(1500, 10) }), /lowest_bin.json has 1500 prices/);
  assert.match(faults({ prices: table(3000, 100) }), /typical price in lowest_bin.json is 10.00 times/);
  assert.match(faults({ clean: { prices: table(300, 12) } }), /clean_bin.json has 300/);
});

test('a true change is held back for some hours only, or until a person accepts it', () => {
  const changed = run({ prices: table(3000, 100) });
  assert.equal(refusals(changed, published(COMPARE_FOR - 1), NOW).length, 1);
  assert.deepEqual(refusals(changed, published(COMPARE_FOR + 1), NOW), []);
  assert.deepEqual(refusals(changed, published(), NOW, true), []);
});

test('one absurd listing and new items do not stop a run', () => {
  assert.deepEqual(refusals(run({ prices: { ...table(3000, 10), ITEM_5: 1, ITEM_6: 9e15, ...Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`NEW_${i}`, 1e9])) } }), published(), NOW), []);
});

test('older prices never replace newer ones, but a damaged file blocks nothing', () => {
  assert.match(refusals(run({ updated: NOW - 6 * HOUR }), published(), NOW).join(), /older than the published/);
  const changed = run({ prices: table(3000, 100) });
  for (const lowest of [null, [], {}, { updated: NOW - 1 }, { updated: NOW * 1000, prices: table(9, 1) }]) {
    assert.deepEqual(refusals(changed, { lowest }, NOW), []);
  }
});

test('nonsense is never published just because the published prices are old', () => {
  const faults = (more) => refusals(run(more), published(100 * HOUR), NOW).join();
  assert.match(faults({ clean: { prices: {} } }), /clean_bin.json has 0/);
  assert.match(faults({ prices: table(300, 10) }), /lowest_bin.json has 300/);
  assert.match(faults({ prices: table(3000, 0.001) }), /typical price/);
  assert.match(faults({ auctions: 1200 }), /1200 BIN auctions/);
  // A person may still decide so.
  assert.deepEqual(refusals(run({ clean: { prices: {} } }), published(100 * HOUR), NOW, true), []);
});

test('a list with a third of its auctions missing is refused', () => {
  // Fewer listings hardly move the number of prices or the typical price, so only their count can tell.
  assert.match(refusals(run({ auctions: 27_000 }), published(), NOW).join(), /27000 BIN auctions/);
});
