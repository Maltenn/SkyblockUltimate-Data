// Tests for the lowest BIN tool: run with npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { addPage, exactKey, isClean, petLevelKeys, priceKey, upgradeKeys } from './lowest-bin.mjs';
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

const pet = (type, tier, exp, more = {}) => ({ id: 'PET', petInfo: JSON.stringify({ type, tier, exp, ...more }) });

test('a pet counts as level 100 or 200 from its XP', () => {
  assert.deepEqual(petLevelKeys(pet('BLUE_WHALE', 'LEGENDARY', 25_353_229.9)), []);
  assert.deepEqual(petLevelKeys(pet('BLUE_WHALE', 'LEGENDARY', 25_353_230)), ['BLUE_WHALE;4+100']);
  assert.deepEqual(petLevelKeys(pet('BLUE_WHALE', 'LEGENDARY', 300_000_000)), ['BLUE_WHALE;4+100']);
  assert.deepEqual(petLevelKeys(pet('ROCK', 'COMMON', 5_624_785)), ['ROCK;0+100']);
  assert.deepEqual(petLevelKeys(pet('ROCK', 'EPIC', 5_624_785)), []);
  assert.deepEqual(petLevelKeys(pet('BAT', 'MYTHIC', 25_353_230)), ['BAT;5+100']);
  assert.deepEqual(petLevelKeys(pet('BINGO', 'LEGENDARY', 5_624_785)), ['BINGO;4+100']);
  assert.deepEqual(petLevelKeys(pet('GOLDEN_DRAGON', 'LEGENDARY', 210_255_384)), ['GOLDEN_DRAGON;4+100']);
  assert.deepEqual(petLevelKeys(pet('GOLDEN_DRAGON', 'LEGENDARY', 210_255_385)),
    ['GOLDEN_DRAGON;4+100', 'GOLDEN_DRAGON;4+200']);
});

test('no level key for boosted, unreadable or missing pets', () => {
  assert.deepEqual(petLevelKeys(pet('BAT', 'LEGENDARY', 3e7, { heldItem: 'PET_ITEM_TIER_BOOST' })), []);
  for (const extra of [undefined, {}, { id: 'HYPERION' }, { id: 'PET', petInfo: '{' }, { id: 'PET', petInfo: 'null' },
    { id: 'PET', petInfo: '{"type":"BAT","tier":"LEGENDARY"}' }, pet('BAT', 'UNHEARD_OF', 3e7)]) {
    assert.deepEqual(petLevelKeys(extra), []);
  }
});

test('level prices are kept apart from the any-level price', () => {
  const prices = {};
  const sale = (starting_bid, exp) =>
    ({ bin: true, starting_bid, item_bytes: itemBytes(pet('GOLDEN_DRAGON', 'LEGENDARY', exp)) });
  const read = addPage({ auctions: [sale(900, 3e8), sale(500, 0), sale(700, 3e7), sale(650, 25_353_229)] }, prices);
  assert.equal(read, 4);
  assert.deepEqual(prices, { 'GOLDEN_DRAGON;4': 500, 'GOLDEN_DRAGON;4+100': 700, 'GOLDEN_DRAGON;4+200': 900 });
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
  assert.deepEqual(clean, { prices: { HYPERION: 1000, ENCHANTED_DIAMOND: 1 }, listings: { HYPERION: 2, ENCHANTED_DIAMOND: 1 } });
});

test('a stack counts per piece in both lists, as one listing', () => {
  const prices = {};
  const clean = { prices: {}, listings: {} };
  const bag = (starting_bid, count) => ({ bin: true, starting_bid, item_bytes: itemBytes({ id: 'SEAL_TREAT_BAG' }, count) });
  addPage({ auctions: [bag(30_000_000, 1), bag(11_700_000, 10)] }, prices, clean);
  assert.deepEqual(prices, { SEAL_TREAT_BAG: 1_170_000 });
  assert.deepEqual(clean, { prices: { SEAL_TREAT_BAG: 1_170_000 }, listings: { SEAL_TREAT_BAG: 2 } });
});

test('New Year Cakes have a price per year, beside the one of any year', () => {
  const prices = {};
  const cake = (starting_bid, year) => ({ bin: true, starting_bid, item_bytes: itemBytes({ id: 'NEW_YEAR_CAKE', new_years_cake: year }) });
  addPage({ auctions: [cake(900, 12), cake(300, 441), cake(800, 12)] }, prices);
  assert.deepEqual(prices, { NEW_YEAR_CAKE: 300, 'NEW_YEAR_CAKE;12': 800, 'NEW_YEAR_CAKE;441': 300 });
  assert.equal(exactKey({ id: 'NEW_YEAR_CAKE' }), null);
  assert.equal(exactKey({ id: 'HYPERION', new_years_cake: 5 }), null);
});

test('pets with a skin have a price per skin, beside the one of any copy', () => {
  const prices = {};
  const sale = (starting_bid, exp, more) => ({ bin: true, starting_bid, item_bytes: itemBytes(pet('LION', 'LEGENDARY', exp, more)) });
  addPage({ auctions: [sale(500, 0), sale(5000, 0, { skin: 'LION_WHITE' }), sale(9000, 3e7, { skin: 'lion_white' })] }, prices);
  assert.deepEqual(prices, { 'LION;4': 500, 'LION;4@LION_WHITE': 5000, 'LION;4+100': 9000, 'LION;4@LION_WHITE+100': 9000 });
  for (const skin of [null, '', 7, 'A;B', 'x'.repeat(65)]) assert.equal(exactKey(pet('LION', 'LEGENDARY', 0, { skin })), null);
  assert.equal(exactKey({ id: 'ODD', petInfo: '{' }), null);
  assert.equal(exactKey(pet('LION', 'UNHEARD_OF', 0, { skin: 'LION_WHITE' })), null);
});

test('recombobulated and starred copies have prices of their own, beside the one of any copy', () => {
  const prices = {};
  const orb = (starting_bid, more) => ({ bin: true, starting_bid, item_bytes: itemBytes({ id: 'REAPER_ORB', ...more }) });
  addPage({ auctions: [orb(508), orb(689, { rarity_upgrades: 1 }), orb(656, { rarity_upgrades: 1 })] }, prices);
  assert.deepEqual(prices, { REAPER_ORB: 508, 'REAPER_ORB+RECOMB': 656 });
  assert.deepEqual(upgradeKeys({ id: 'A', upgrade_level: 10, rarity_upgrades: 1 }),
    ['A+RECOMB', 'A+5STAR', 'A+5STAR+RECOMB', 'A+10STAR', 'A+10STAR+RECOMB']);
  assert.deepEqual(upgradeKeys({ id: 'A', dungeon_item_level: 7 }), ['A+5STAR']);
  for (const extra of [{}, { id: 'A' }, { id: 'A', upgrade_level: 4, rarity_upgrades: 0 }, { id: 'A', upgrade_level: '7b' },
    { ...pet('BAT', 'LEGENDARY', 0), rarity_upgrades: 1 },
    { id: 'ENCHANTED_BOOK', enchantments: { growth: 5 }, rarity_upgrades: 1 }]) {
    assert.deepEqual(upgradeKeys(extra), []);
  }
});

test('what counts as an upgrade', () => {
  assert.ok(isClean({ id: 'A', uuid: 'x', enchantments: { telekinesis: 1 } }));
  for (const extra of [{ rarity_upgrades: 1 }, { hot_potato_count: 1 }, { modifier: 'withered' }, { ability_scroll: ['A'] },
    { enchantments: { sharpness: 6 } }, { enchantments: { ultimate_wise: 1 } }, { gems: {} }, { something_new: 1 }]) {
    assert.ok(!isClean({ id: 'A', ...extra }), JSON.stringify(extra));
  }
});
