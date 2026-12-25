// Tests for price keys, copies without upgrades and hostile item data: run with npm test.
// The item data below is shaped like real items in NotEnoughUpdates-REPO and SkyHelper-Networth (both MIT).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { addPage, gaps, isClean, newRun, petLevelKeys, priceKey } from './lowest-bin.mjs';
import { readItemBytes, readNbt } from './nbt.mjs';

const pet = (tier, more = {}) => ({ id: 'PET', petInfo: JSON.stringify({ type: 'BAT', tier, exp: 3e7, ...more }) });

test('a pet of any rarity gets the tier number the mod uses (Rarity.java)', () => {
  const tiers = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC', 'DIVINE', 'SPECIAL', 'VERY_SPECIAL',
    'ULTIMATE', 'ADMIN'];
  tiers.forEach((tier, index) => assert.equal(priceKey(pet(tier)), `BAT;${index}`));
  assert.equal(priceKey(pet('VERY SPECIAL')), 'BAT;8');
  assert.deepEqual(petLevelKeys(pet('SPECIAL')), ['BAT;7+100']);
  assert.equal(priceKey(pet('NEW_TIER')), 'PET');
});

test('a level that is no number never ends up in a key', () => {
  assert.equal(priceKey({ id: 'POTION', potion: 'speed', potion_level: 'x' }), 'POTION_SPEED;0');
  assert.equal(priceKey({ id: 'POTION', potion: 'speed', potion_level: '3' }), 'POTION_SPEED;3');
  assert.equal(priceKey({ id: 'RUNE', runes: { MUSIC: {} } }), 'MUSIC_RUNE;0');
  assert.equal(priceKey({ id: 'ENCHANTED_BOOK', enchantments: { growth: 'x' } }), 'ENCHANTMENT_GROWTH_0');
  assert.equal(priceKey({ id: 'ENCHANTED_BOOK', enchantments: { growth: 5.5 } }), 'ENCHANTMENT_GROWTH_5');
  assert.equal(priceKey({ id: '  ' }), null);
});

test('notes about where an item comes from are no upgrades', () => {
  // A dungeon drop: every one of them carries the Catacombs level it needs.
  assert.ok(isClean({ dungeon_skill_req: 'CATACOMBS:1', baseStatBoostPercentage: 42, modifier: 'pure',
    id: 'SKELETON_SOLDIER_HELMET', enchantments: { thorns: 3, protection: 5, growth: 5 }, item_tier: 1 }));
  assert.ok(isClean({ id: 'WITHER_GOGGLES', originTag: 'SHOP_PURCHASE', shop_dungeon_floor_completion_required: 6,
    historic_dungeon_score: 300 }));
  assert.ok(isClean({ id: 'PET_ITEM_FLYING_PIG', raffle_year: 400, raffle_win: 'year_400_small_39' }));
  assert.ok(isClean({ id: 'EPOCH_CAKE_RED', yearObtained: 500 }));
  assert.ok(isClean({ id: 'BAT_PERSON_HELMET', anvil_uses: 1, modifier: 'wise' }));
  assert.ok(isClean({ id: 'GREATER_BACKPACK', backpack_color: 'BLACK' }));
});

test('an upgrade counted zero times is no upgrade', () => {
  assert.ok(isClean({ id: 'YOUNG_DRAGON_BOOTS', color: '221:228:240', dungeon_item_level: 0 }));
  assert.ok(isClean({ id: 'A', rarity_upgrades: 0, upgrade_level: 0, hot_potato_count: 0, art_of_war_count: 0 }));
  for (const key of ['rarity_upgrades', 'upgrade_level', 'dungeon_item_level', 'hot_potato_count', 'art_of_war_count']) {
    assert.ok(!isClean({ id: 'A', [key]: 1 }), key);
    assert.ok(!isClean({ id: 'A', [key]: '3b' }), key);
  }
});

test('a farming tool is as new at level 1 only', () => {
  assert.ok(isClean({ id: 'CACTUS_KNIFE', levelable_lvl: 1, levelable_exp: 0 }));
  assert.ok(!isClean({ id: 'CACTUS_KNIFE', levelable_lvl: 12, levelable_exp: 0 }));
  assert.ok(!isClean({ id: 'CACTUS_KNIFE', levelable_exp: 5000 }));
});

test('Blacksmith reforges by the names items carry', () => {
  for (const modifier of ['odd_sword', 'rich_bow', 'none', 'strange', 'godly', 'strong', 'great', 'double_bit',
    'lumberjack', 'green_thumb', 'peasant', 'prospector', 'Menacing']) {
    assert.ok(isClean({ id: 'A', modifier }), modifier);
  }
  for (const modifier of ['aote_stone', 'dirty', 'fabled', 'renowned', 'necrotic', 'ancient', 'jerry_stone']) {
    assert.ok(!isClean({ id: 'A', modifier }), modifier);
  }
});

test('table enchantments of fishing rods, hoes and swords are worth nothing', () => {
  assert.ok(isClean({ id: 'ROD_OF_THE_SEA', enchantments: { angler: 5, caster: 5, frail: 5, lure: 5, magnet: 5,
    luck_of_the_sea: 5, spiked_hook: 5, piscary: 5 } }));
  assert.ok(isClean({ id: 'A', enchantments: { looting_new: 3, PROSECUTE: 5, thunderbolt: 5, titan_killer: 5,
    triple_strike: 4, syphon: 3, frost_walker: 2, harvesting: 5 } }));
  for (const enchantments of [{ angler: 6 }, { looting_new: 4 }, { PROSECUTE: 6 }, { syphon: 4 }, { triple_strike: 5 }]) {
    assert.ok(!isClean({ id: 'A', enchantments }), JSON.stringify(enchantments));
  }
});

test('an enchantment every copy is made with is no upgrade on that item', () => {
  assert.ok(isClean({ id: 'STONK_PICKAXE', enchantments: { efficiency: 6 } }));
  assert.ok(isClean({ id: 'ADVANCED_GARDENING_HOE', enchantments: { replenish: 1 }, levelable_lvl: 1 }));
  assert.ok(!isClean({ id: 'STONK_PICKAXE', enchantments: { efficiency: 7 } }));
  assert.ok(!isClean({ id: 'DIAMOND_PICKAXE', enchantments: { efficiency: 6 } }));
  assert.ok(!isClean({ id: 'constructor', enchantments: { name: 1 } }));
});

const name = (text) => Buffer.concat([Buffer.from([0, text.length]), Buffer.from(text)]);
const compound = (...parts) => Buffer.concat([Buffer.from([10, 0, 0]), ...parts, Buffer.from([0])]);

test('a huge count in broken data fails at once and takes no memory', () => {
  for (const [tag, inner] of [[7, []], [9, [0]], [9, [1]], [9, [10]], [11, []], [12, []]]) {
    const data = compound(Buffer.from([tag]), name('a'), Buffer.from([...inner, 0x7f, 0xff, 0xff, 0xff]), Buffer.alloc(1_000_000));
    const before = process.memoryUsage().heapUsed;
    assert.throws(() => readNbt(data), /ends early|unknown NBT tag/);
    assert.ok(process.memoryUsage().heapUsed - before < 8_000_000, `tag ${tag}`);
  }
});

test('a small packet that unpacks to a huge one is refused', () => {
  const bomb = gzipSync(Buffer.alloc(64 * 1024 * 1024)).toString('base64');
  assert.throws(() => readItemBytes(bomb), { code: 'ERR_BUFFER_TOO_LARGE' });
  const large = compound(Buffer.from([7]), name('a'), Buffer.from([0, 0x10, 0, 0]), Buffer.alloc(0x100000));
  assert.equal(readItemBytes(gzipSync(large).toString('base64')).a.length, 0x100000);
});

test('the log shows what alone keeps copies from counting as clean, and unknown pet rarities', () => {
  const string = (key, value) => Buffer.concat([Buffer.from([8]), name(key), name(value)]);
  const bytes = (...fields) => gzipSync(compound(Buffer.from([9]), name('i'), Buffer.from([10, 0, 0, 0, 1]),
    Buffer.from([10]), name('tag'), Buffer.from([10]), name('ExtraAttributes'), ...fields, Buffer.from([0, 0, 0]))).toString('base64');
  const sale = (...fields) => ({ bin: true, starting_bid: 5, item_bytes: bytes(...fields) });
  const id = string('id', 'A');
  const pets = (info) => sale(string('id', 'PET'), string('petInfo', info));
  const run = newRun();
  const clean = { prices: {}, listings: {} };
  addPage({ auctions: [sale(id), sale(id, string('new_thing', 'x')), sale(id, string('new_thing', 'y')),
    sale(id, string('modifier', 'fabled')), sale(id, string('new_thing', 'x'), string('other', 'y')), sale(id, string('::error::\n::x', '1')),
    pets('{"type":"BAT","tier":"NEW"}'), pets('{"type":"BAT"}'), pets('{')] }, {}, clean, run);
  assert.equal(clean.listings.A, 1);
  const [alone, tiers] = gaps(run);
  assert.ok(alone.endsWith(': "new_thing" 2, "modifier" 1, "::error::\\n::x" 1'), alone);
  assert.match(tiers, /: "NEW" 1, "none" 1, "unreadable" 1$/);
  assert.match(gaps(newRun()).join(), /clean: none,.*: none/);
});

test('a field called __proto__ stays an ordinary field', () => {
  const data = compound(Buffer.from([10]), name('__proto__'), Buffer.from([1]), name('id'), Buffer.from([5, 0]));
  const read = readNbt(data);
  assert.deepEqual(Object.keys(read), ['__proto__']);
  assert.equal(read.id, undefined);
  assert.equal(Object.getPrototypeOf(read), Object.prototype);
});
