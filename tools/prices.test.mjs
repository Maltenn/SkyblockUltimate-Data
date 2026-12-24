// Tests for the lowest BIN tool: run with npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { addPage, isClean, priceKey } from './lowest-bin.mjs';
import { readNbt } from './nbt.mjs';

// A tiny NBT writer for the tests: enough for compounds, lists of compounds, strings, bytes, ints.
function writeNbt(root) {
  const parts = [];
  const u8 = (v) => parts.push(Buffer.from([v & 0xff]));
  const str = (s) => { const b = Buffer.from(s, 'utf8'); const n = Buffer.alloc(2); n.writeUInt16BE(b.length); parts.push(n, b); };
  const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(v); parts.push(b); };
  const type = (v) => (typeof v === 'string' ? 8 : Array.isArray(v) ? 9 : typeof v === 'object' ? 10 : Number.isInteger(v) && v < 128 && v >= -128 ? 1 : 3);
  function payload(v) {
    switch (type(v)) {
      case 8: return str(v);
      case 1: return u8(v);
      case 3: return i32(v);
      case 9: u8(v.length ? type(v[0]) : 0); i32(v.length); v.forEach(payload); return undefined;
      default: for (const [k, x] of Object.entries(v)) { u8(type(x)); str(k); payload(x); } u8(0); return undefined;
    }
  }
  u8(10); str(''); payload(root);
  return Buffer.concat(parts);
}

const itemBytes = (extra, count = 1) =>
  gzipSync(writeNbt({ i: [{ id: 276, Count: count, tag: { ExtraAttributes: extra } }] })).toString('base64');

test('NBT round trip', () => {
  const value = { a: 'x', b: 5, c: { d: [{ e: 300 }] } };
  assert.deepEqual(readNbt(writeNbt(value)), value);
});

test('price keys match the mod', () => {
  assert.equal(priceKey({ id: 'HYPERION' }), 'HYPERION');
  assert.equal(priceKey({ id: 'PET', petInfo: '{"type":"ENDER_DRAGON","tier":"LEGENDARY"}' }), 'ENDER_DRAGON;4');
  assert.equal(priceKey({ id: 'ENCHANTED_BOOK', enchantments: { ultimate_wise: 5 } }), 'ENCHANTMENT_ULTIMATE_WISE_5');
  assert.equal(priceKey({ id: 'ENCHANTED_BOOK', enchantments: { sharpness: 5, smite: 5 } }), 'ENCHANTED_BOOK');
  assert.equal(priceKey({ id: 'RUNE', runes: { MUSIC: 3 } }), 'MUSIC_RUNE;3');
  assert.equal(priceKey({ id: 'POTION', potion: 'critical', potion_level: 4 }), 'POTION_CRITICAL;4');
  assert.equal(priceKey({}), null);
});

test('the lowest BIN per item wins, divided by the stack size', () => {
  const prices = {};
  const read = addPage({
    auctions: [
      { bin: true, starting_bid: 1000, item_bytes: itemBytes({ id: 'HYPERION' }) },
      { bin: true, starting_bid: 900, item_bytes: itemBytes({ id: 'HYPERION' }) },
      { bin: false, starting_bid: 1, item_bytes: itemBytes({ id: 'HYPERION' }) },
      { bin: true, starting_bid: 640, item_bytes: itemBytes({ id: 'ENCHANTED_DIAMOND' }, 64) },
      { bin: true, starting_bid: 5, item_bytes: 'not nbt' },
    ],
  }, prices);
  assert.equal(read, 3);
  assert.deepEqual(prices, { HYPERION: 900, ENCHANTED_DIAMOND: 10 });
});

test('copies without upgrades are counted apart', () => {
  const prices = {};
  const clean = { prices: {}, listings: {} };
  const sword = (starting_bid, extra) => ({ bin: true, starting_bid, item_bytes: itemBytes({ id: 'HYPERION', ...extra }) });
  addPage({
    auctions: [sword(900, { upgrade_level: 5 }), sword(1100, { modifier: 'heroic' }), sword(1000, { enchantments: { sharpness: 5 } }),
      { bin: true, starting_bid: 64, item_bytes: itemBytes({ id: 'ENCHANTED_DIAMOND' }, 64) }],
  }, prices, clean);
  assert.equal(prices.HYPERION, 900);
  assert.deepEqual(clean, { prices: { HYPERION: 1000 }, listings: { HYPERION: 2 } });
});

test('what counts as an upgrade', () => {
  assert.ok(isClean({ id: 'A', uuid: 'x', enchantments: { telekinesis: 1 } }));
  for (const extra of [{ rarity_upgrades: 1 }, { hot_potato_count: 1 }, { modifier: 'withered' }, { ability_scroll: ['A'] },
    { enchantments: { sharpness: 6 } }, { enchantments: { ultimate_wise: 1 } }, { gems: {} }, { something_new: 1 }]) {
    assert.ok(!isClean({ id: 'A', ...extra }), JSON.stringify(extra));
  }
});
