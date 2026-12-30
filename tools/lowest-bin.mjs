// Computes lowest Buy It Now prices from Hypixel's keyless auction list
// (https://api.hypixel.net/v2/skyblock/auctions, every page) and writes dist/lowest_bin.json:
//   { "updated": <ms>, "auctions": <BIN auctions read>, "prices": { "<price key>": <coins per item> } }
// The price keys are the mod's (PriceService.key in core/price): the SkyBlock id; enchanted books
// with one enchantment ENCHANTMENT_<NAME>_<LEVEL>; pets <TYPE>;<tier index>; runes
// <NAME>_RUNE;<level>; potions POTION_<NAME>;<level>.
// Pets at a high level also count towards <TYPE>;<tier index>+100 and, for the dragons that go to
// level 200, +200: the cheapest pet that is at least that level. The plain pet key stays any level.
// New Year Cakes also count towards NEW_YEAR_CAKE;<year>, and pets with a skin towards <pet key>@<SKIN> (with
// +100 and +200 after it as above). The keys without year or skin stay: older mods know only those.
// Copies with a Recombobulator also count towards <id>+RECOMB, with five or ten stars towards <id>+5STAR and
// <id>+10STAR, with both towards <id>+5STAR+RECOMB: the cheapest copy that has at least that much.
// Also dist/clean_bin.json, the same for copies without upgrades (isClean), the base of the mod's
// estimated value: { "updated": <ms>, "prices": { "<id>": <coins> }, "listings": { "<id>": <count> } }
// Run by .github/workflows/prices.yml. No API key: this endpoint is public.
// The list is read by tools/auctions.mjs; tools/price-guard.mjs decides whether the result may be published.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readAuctions } from './auctions.mjs';
import { fail } from './http.mjs';
import { readItemBytes } from './nbt.mjs';
import { COMPARE_FOR, refusals } from './price-guard.mjs';

/** Every rarity in the mod's order (Rarity.java): the place in this list is the number in a pet's key. */
const TIERS = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC', 'DIVINE', 'SPECIAL', 'VERY_SPECIAL',
  'ULTIMATE', 'ADMIN'];
const tierIndex = (tier) => TIERS.indexOf(String(tier).trim().toUpperCase().replaceAll(' ', '_'));
/** A level as the mod reads it: whole, and 0 when it is no number, so no key ever says NaN. */
const level = (value) => Math.trunc(Number(value)) || 0;

/** The mod's price key for one item's ExtraAttributes. Null if it has no SkyBlock id. */
export function priceKey(extra) {
  const id = typeof extra?.id === 'string' && extra.id.trim() ? extra.id.toUpperCase() : null;
  if (!id) return null;
  if (extra.petInfo) {
    let pet = extra.petInfo;
    if (typeof pet === 'string') {
      try { pet = JSON.parse(pet); } catch { pet = null; }
    }
    const tier = pet && tierIndex(pet.tier);
    if (pet && typeof pet.type === 'string' && tier >= 0) return `${pet.type.toUpperCase()};${tier}`;
  }
  const enchants = extra.enchantments && Object.entries(extra.enchantments);
  if (id === 'ENCHANTED_BOOK' && enchants?.length === 1) {
    return `ENCHANTMENT_${enchants[0][0].toUpperCase()}_${level(enchants[0][1])}`;
  }
  const runes = extra.runes && Object.entries(extra.runes);
  if ((id === 'RUNE' || id === 'UNIQUE_RUNE') && runes?.length === 1) {
    return `${runes[0][0].toUpperCase()}_RUNE;${level(runes[0][1])}`;
  }
  if (id === 'POTION' && typeof extra.potion === 'string') {
    return `POTION_${extra.potion.toUpperCase()};${level(extra.potion_level)}`;
  }
  return id;
}

/** A year or skin that can stand in a key: item data is not ours, and these become keys in files the mod reads. */
const SKIN = /^[A-Z0-9_]{1,64}$/;

/** The key for copies just like this one, with the cake's year or the pet's skin. Null for anything else. */
export function exactKey(extra) {
  const key = priceKey(extra);
  if (key === 'NEW_YEAR_CAKE') {
    const year = level(extra.new_years_cake);
    return year > 0 ? `${key};${year}` : null;
  }
  // Only a pet that priceKey could read has a ";" here.
  if (!key?.includes(';') || !extra.petInfo) return null;
  const { skin } = typeof extra.petInfo === 'string' ? JSON.parse(extra.petInfo) : extra.petInfo;
  const name = typeof skin === 'string' ? skin.toUpperCase() : '';
  return SKIN.test(name) ? `${key}@${name}` : null;
}

/** Total pet XP for level 100 by tier (the mod's pet-xp.txt); tiers above LEGENDARY use its curve. */
const LEVEL_100_XP = [5_624_785, 8_644_220, 12_626_665, 18_608_500, 25_353_230];
/** Total pet XP for level 200, and the pets that can reach it. */
const LEVEL_200_XP = 210_255_385;
const LEVEL_200_PETS = new Set(['GOLDEN_DRAGON', 'JADE_DRAGON', 'ROSE_DRAGON']);

/** The extra price keys of a high-level pet, from its stored XP. Empty for anything else. */
export function petLevelKeys(extra) {
  let pet = extra?.petInfo;
  if (typeof pet === 'string') {
    try { pet = JSON.parse(pet); } catch { return []; }
  }
  const base = pet && priceKey(extra);
  const exp = Number(pet?.exp);
  const tier = tierIndex(pet?.tier);
  if (!base || tier < 0 || typeof pet.type !== 'string' || !Number.isFinite(exp)) return [];
  // A boosted pet's tier says nothing certain about its XP curve, and its price includes the boost.
  if (pet.heldItem === 'PET_ITEM_TIER_BOOST') return [];
  const type = pet.type.toUpperCase();
  const keys = [];
  // Bingo pets level on the common curve at every tier.
  if (exp >= LEVEL_100_XP[type === 'BINGO' ? 0 : Math.min(tier, 4)]) keys.push(`${base}+100`);
  if (LEVEL_200_PETS.has(type) && exp >= LEVEL_200_XP) keys.push(`${base}+200`);
  return keys;
}

/** The extra price keys of a copy with a Recombobulator or many stars. Empty for anything else, pets and books included. */
export function upgradeKeys(extra) {
  const id = priceKey(extra);
  if (!id || extra.petInfo || id !== extra.id.toUpperCase()) return [];
  // The stars as the mod reads them (ItemReader.java): the newer field, else the older one.
  const count = level(extra.upgrade_level) || level(extra.dungeon_item_level);
  const recombobulated = level(extra.rarity_upgrades) > 0;
  const keys = recombobulated ? [`${id}+RECOMB`] : [];
  for (const stars of [5, 10]) {
    if (count < stars) continue;
    keys.push(`${id}+${stars}STAR`);
    if (recombobulated) keys.push(`${id}+${stars}STAR+RECOMB`);
  }
  return keys;
}

/** What an unmodified item may carry. Anything else (stars, gems, scrolls, parts, dyes, skins) is an upgrade. */
const PLAIN = new Set(['id', 'uuid', 'timestamp', 'originTag', 'dungeon_item', 'item_tier', 'baseStatBoostPercentage',
  'bossId', 'spawnedFor', 'boss_tier', 'drill_fuel', 'modifier', 'enchantments', 'donated_museum', 'color',
  // What it takes to wear or buy it, and where it came from.
  'dungeon_skill_req', 'shop_dungeon_floor_completion_required', 'historic_dungeon_score', 'raffle_year', 'raffle_win',
  'yearObtained', 'anvil_uses', 'backpack_color']);
/** Upgrades that some items list with a zero: only a count above it is an upgrade. */
const COUNTED = new Set(['rarity_upgrades', 'upgrade_level', 'dungeon_item_level', 'hot_potato_count', 'art_of_war_count']);
/** Reforges from the Blacksmith, which cost next to nothing; a reforge stone's is an upgrade. */
const BASIC_REFORGES = new Set(['gentle', 'odd', 'fast', 'fair', 'epic', 'sharp', 'heroic', 'spicy', 'legendary', 'deadly',
  'fine', 'grand', 'hasty', 'neat', 'rapid', 'unreal', 'awkward', 'rich', 'clean', 'fierce', 'heavy', 'light', 'mythic',
  'pure', 'smart', 'titanic', 'wise',
  // The names items really carry for Odd and Rich; "none" is an item without a reforge.
  'odd_sword', 'rich_bow', 'none',
  // Tools and equipment.
  'astute', 'blended', 'brilliant', 'colossal', 'double_bit', 'excellent', 'fortunate', 'great', 'green_thumb', 'hefty',
  'honored', 'lumberjack', 'lush', 'menacing', 'peasant', 'prospector', 'robust', 'rugged', 'soft', 'stained', 'sturdy',
  'unyielding', 'zooming',
  // Left on old accessories.
  'strange', 'godly', 'strong']);
/** Highest levels of the enchanting table, worth nothing on a sold item. Names in lower case. */
const TABLE = { telekinesis: 1, sharpness: 5, critical: 5, ender_slayer: 5, giant_killer: 5, first_strike: 4, cubism: 5,
  smite: 5, bane_of_arthropods: 5, looting: 3, scavenger: 3, luck: 5, lethality: 5, execute: 5, vampirism: 5, life_steal: 3,
  venomous: 5, knockback: 2, fire_aspect: 2, impaling: 3, cleave: 5, thunderlord: 5, protection: 5, growth: 5, thorns: 3,
  fire_protection: 5, blast_protection: 5, projectile_protection: 5, feather_falling: 5, depth_strider: 3, respiration: 3,
  aqua_affinity: 1, efficiency: 5, fortune: 3, silk_touch: 1, smelting_touch: 1, experience: 3, power: 5, punch: 2,
  flame: 1, infinite_quiver: 5, snipe: 3, piercing: 1, aiming: 5, chance: 3,
  // Items store today's Looting as looting_new and Prosecute in capitals.
  looting_new: 3, prosecute: 5, thunderbolt: 5, titan_killer: 5, triple_strike: 4, syphon: 3, frost_walker: 2,
  harvesting: 5, angler: 5, caster: 5, frail: 5, lure: 5, luck_of_the_sea: 5, magnet: 5, piscary: 5, spiked_hook: 5 };
/** Enchantments above the table that every copy of an item is made with (NotEnoughUpdates-REPO, MIT). */
const BUILT_IN = new Map(Object.entries({
  STONK_PICKAXE: { efficiency: 6 },
  ADVANCED_GARDENING_AXE: { replenish: 1 },
  ADVANCED_GARDENING_HOE: { replenish: 1 },
  ASPECT_OF_THE_JERRY_SIGNATURE: { sharpness: 10 },
  SPRING_BOOTS: { feather_falling: 20 },
  PUFFERFISH_HAT_CELEBRATION: { thorns: 5 },
}));

/** The attributes that keep this copy from counting as clean. An attribute we do not know is one of them. */
export function upgrades(extra) {
  // Farming tools level up with use; at level 1 they are as new.
  const newTool = 'levelable_lvl' in extra && Number(extra.levelable_lvl) <= 1;
  const found = Object.keys(extra).filter((key) => !(PLAIN.has(key) || (COUNTED.has(key) && Number(extra[key]) === 0)
    || (newTool && (key === 'levelable_lvl' || key === 'levelable_exp'))));
  if (extra.modifier && !BASIC_REFORGES.has(String(extra.modifier).toLowerCase())) found.push('modifier');
  const builtIn = BUILT_IN.get(String(extra.id).toUpperCase());
  const plainEnchantments = Object.entries(extra.enchantments ?? {}).every(([name, top]) => {
    const enchant = name.toLowerCase();
    return Number(top) <= Math.max(TABLE[enchant] ?? 0, builtIn?.[enchant] ?? 0);
  });
  if (!plainEnchantments) found.push('enchantments');
  return found;
}

/** Whether this copy has no upgrade a buyer pays for. */
export function isClean(extra) {
  return Boolean(extra) && upgrades(extra).length === 0;
}

/**
 * Adds one page's BIN auctions to the running minimums. Returns how many it read.
 * @param clean optional { prices, listings } for copies without upgrades
 * @param run what lasts over all pages: `seen` uuids, so that an auction on two pages counts once, and
 *     `bin` and `unreadable`, how many could be bought and how many of those we could not read. `alone` and `petTiers`
 *     are only for the log: attributes that alone kept a copy from counting as clean, and rarities we do not know
 */
export function addPage(page, prices, clean, run = newRun()) {
  let read = 0;
  for (const auction of page.auctions ?? []) {
    if (!auction.bin || typeof auction.item_bytes !== 'string') continue;
    if (auction.uuid) {
      if (run.seen.has(auction.uuid)) continue;
      run.seen.add(auction.uuid);
    }
    // Sold (a BIN's only bid is its buyer's) or run out: nobody can buy it at this price any more.
    if (auction.claimed || auction.highest_bid_amount > 0 || auction.end <= page.lastUpdated) continue;
    run.bin++;
    let extra;
    let key;
    let count;
    try {
      const item = readItemBytes(auction.item_bytes).i[0];
      extra = item.tag.ExtraAttributes;
      key = priceKey(extra);
      count = Math.max(1, Number(item.Count ?? 1));
    } catch {
      key = null;
    }
    if (!key) {
      run.unreadable++;
      continue;
    }
    if (!Number.isSafeInteger(auction.starting_bid) || auction.starting_bid <= 0) continue;
    const each = auction.starting_bid / count;
    read++;
    const levels = petLevelKeys(extra);
    const exact = exactKey(extra);
    const same = exact ? [exact, ...levels.map((k) => exact + k.slice(key.length))] : [];
    for (const priced of [key, ...levels, ...same, ...upgradeKeys(extra)]) {
      if (!(priced in prices) || each < prices[priced]) prices[priced] = each;
    }
    if (key === 'PET') tally(run.petTiers, rawTier(extra));
    if (clean && key === String(extra.id).toUpperCase()) {
      const found = upgrades(extra);
      if (found.length === 1 && key !== 'PET') tally(run.alone, found[0]);
      if (found.length) continue;
      clean.listings[key] = (clean.listings[key] ?? 0) + 1;
      if (!(key in clean.prices) || each < clean.prices[key]) clean.prices[key] = each;
    }
  }
  return read;
}

export const newRun = () => ({ seen: new Set(), bin: 0, unreadable: 0, alone: new Map(), petTiers: new Map() });

const tally = (counts, name) => counts.set(name, (counts.get(name) ?? 0) + 1);

/** The rarity as the item says it, for a pet that priceKey could not place. */
function rawTier(extra) {
  try {
    const pet = typeof extra.petInfo === 'string' ? JSON.parse(extra.petInfo) : extra.petInfo;
    return pet?.tier === undefined ? 'none' : String(pet.tier);
  } catch {
    return 'unreadable';
  }
}

/** The most common names with their counts in one line. Quoted and cut: they come from item data. */
const most = (counts, limit) => [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit)
  .map(([name, count]) => `${JSON.stringify(name.slice(0, 40))} ${count}`).join(', ') || 'none';

/** Lines for the log of a run, which show what the lists above still miss. */
export function gaps(run) {
  return [`only this attribute keeps a copy from counting as clean: ${most(run.alone, 20)}`,
    `rarities of pets without a pet key: ${most(run.petTiers, 20)}`];
}

/** One decimal, but never 0: a stack of 64 for 1 coin has a price, and the mod reads 0 as "none". */
const round = (coins) => Math.max(0.1, Math.round(coins * 10) / 10);

/** Reads the auction list and works out the prices. `options`: see readAuctions. */
export async function computeLowestBin(options) {
  const list = await readAuctions(options);
  const prices = {};
  const clean = { prices: {}, listings: {} };
  const stats = newRun();
  let auctions = 0;
  // Newest pages first: of an auction that is on two pages, the newer state counts.
  for (const page of list.pages) auctions += addPage(page, prices, clean, stats);
  for (const key of Object.keys(prices)) prices[key] = round(prices[key]);
  for (const key of Object.keys(clean.prices)) clean.prices[key] = round(clean.prices[key]);
  return { updated: list.updated, auctions, prices, clean, stats };
}

/** A published file that tools/prices-release.mjs downloaded; undefined if there is none or it is damaged. */
function published(name) {
  const path = `dist/published/${name}`;
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    console.warn(`the published ${name} is damaged and will be replaced: ${error.message}`);
    return undefined;
  }
}

async function main() {
  const { clean, stats, ...result } = await computeLowestBin();
  const before = { lowest: published('lowest_bin.json'), clean: published('clean_bin.json') };
  if (before.lowest?.updated > 0) {
    console.log(`the published prices are ${((Date.now() - before.lowest.updated) / 3_600_000).toFixed(1)} hours old`);
  }
  const faults = refusals({ ...result, clean, stats }, before, Date.now(), process.env.ACCEPT_CHANGES === 'true');
  if (faults.length) {
    for (const line of gaps(stats)) console.log(line);
    throw new Error(`Not publishing, the old prices stay: ${faults.join('; ')}. If the published prices are right to change `
      + `this much, start the workflow by hand with accept_changes; after ${COMPARE_FOR / 3_600_000} hours only an absurd result is refused.`);
  }
  mkdirSync('dist', { recursive: true });
  writeFileSync('dist/lowest_bin.json', JSON.stringify(result));
  writeFileSync('dist/clean_bin.json', JSON.stringify({ updated: result.updated, ...clean }));
  console.log(`${Object.keys(clean.prices).length} items with a copy without upgrades`);
  console.log(`${Object.keys(result.prices).length} prices from ${result.auctions} BIN auctions; ${stats.unreadable} could not be read`);
  for (const line of gaps(stats)) console.log(line);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main().catch(fail);
