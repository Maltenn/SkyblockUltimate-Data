// Computes lowest Buy It Now prices from Hypixel's keyless auction list
// (https://api.hypixel.net/v2/skyblock/auctions, every page) and writes dist/lowest_bin.json:
//   { "updated": <ms>, "auctions": <BIN auctions read>, "prices": { "<price key>": <coins per item> } }
// The price keys are the mod's (PriceService.key in core/price): the SkyBlock id; enchanted books
// with one enchantment ENCHANTMENT_<NAME>_<LEVEL>; pets <TYPE>;<tier index>; runes
// <NAME>_RUNE;<level>; potions POTION_<NAME>;<level>.
// Pets at a high level also count towards <TYPE>;<tier index>+100 and, for the dragons that go to
// level 200, +200: the cheapest pet that is at least that level. The plain pet key stays any level.
// Also dist/clean_bin.json, the same for copies without upgrades (isClean), the base of the mod's
// estimated value: { "updated": <ms>, "prices": { "<id>": <coins> }, "listings": { "<id>": <count> } }
// Run by .github/workflows/prices.yml every 15 minutes. No API key: this endpoint is public.
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readItemBytes } from './nbt.mjs';

const AUCTIONS = 'https://api.hypixel.net/v2/skyblock/auctions';
/** Every rarity in the mod's order (Rarity.java): the place in this list is the number in a pet's key. */
const TIERS = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC', 'DIVINE', 'SPECIAL', 'VERY_SPECIAL',
  'ULTIMATE', 'ADMIN'];
const tierIndex = (tier) => TIERS.indexOf(String(tier).trim().toUpperCase().replaceAll(' ', '_'));
/** A level as the mod reads it: whole, and 0 when it is no number, so no key ever says NaN. */
const level = (value) => Math.trunc(Number(value)) || 0;
const MAX_PAGES = 200;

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

/** Whether this copy has no upgrade a buyer pays for. An attribute we do not know counts as one. */
export function isClean(extra) {
  if (!extra) return false;
  // Farming tools level up with use; at level 1 they are as new.
  const newTool = 'levelable_lvl' in extra && Number(extra.levelable_lvl) <= 1;
  for (const key of Object.keys(extra)) {
    const plain = PLAIN.has(key) || (COUNTED.has(key) && Number(extra[key]) === 0)
      || (newTool && (key === 'levelable_lvl' || key === 'levelable_exp'));
    if (!plain) return false;
  }
  if (extra.modifier && !BASIC_REFORGES.has(String(extra.modifier).toLowerCase())) return false;
  const builtIn = BUILT_IN.get(String(extra.id).toUpperCase());
  return Object.entries(extra.enchantments ?? {}).every(([name, top]) => {
    const enchant = name.toLowerCase();
    return Number(top) <= Math.max(TABLE[enchant] ?? 0, builtIn?.[enchant] ?? 0);
  });
}

/**
 * Adds one page's BIN auctions to the running minimums. Returns how many it read.
 * @param clean optional { prices, listings } for copies without upgrades
 */
export function addPage(page, prices, clean) {
  let read = 0;
  for (const auction of page.auctions ?? []) {
    if (!auction.bin || auction.claimed || typeof auction.item_bytes !== 'string') continue;
    let items;
    try {
      items = readItemBytes(auction.item_bytes).i;
    } catch {
      continue;
    }
    const item = Array.isArray(items) ? items[0] : null;
    const extra = item?.tag?.ExtraAttributes;
    const key = priceKey(extra);
    if (!key) continue;
    const count = Math.max(1, Number(item.Count ?? 1));
    const each = Number(auction.starting_bid) / count;
    if (!(each > 0)) continue;
    read++;
    for (const priced of [key, ...petLevelKeys(extra)]) {
      if (!(priced in prices) || each < prices[priced]) prices[priced] = each;
    }
    if (clean && count === 1 && key === String(extra.id).toUpperCase() && isClean(extra)) {
      clean.listings[key] = (clean.listings[key] ?? 0) + 1;
      if (!(key in clean.prices) || each < clean.prices[key]) clean.prices[key] = each;
    }
  }
  return read;
}

async function fetchPage(page) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${AUCTIONS}?page=${page}`, { headers: { 'User-Agent': 'SkyblockUltimate-Data' } });
      if (!response.ok) throw new Error(`HTTP ${response.status} for page ${page}`);
      const json = await response.json();
      if (!json.success) throw new Error(`page ${page} answered success=false`);
      return json;
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
}

export async function computeLowestBin() {
  const first = await fetchPage(0);
  const pages = Math.min(Number(first.totalPages) || 1, MAX_PAGES);
  const prices = {};
  const clean = { prices: {}, listings: {} };
  let auctions = addPage(first, prices, clean);
  // A few pages at a time: the list is rebuilt about once a minute, so stay quick but polite.
  for (let start = 1; start < pages; start += 4) {
    const batch = [];
    for (let page = start; page < Math.min(start + 4, pages); page++) batch.push(fetchPage(page));
    for (const page of await Promise.all(batch)) auctions += addPage(page, prices, clean);
  }
  for (const key of Object.keys(prices)) prices[key] = Math.round(prices[key] * 10) / 10;
  for (const key of Object.keys(clean.prices)) clean.prices[key] = Math.round(clean.prices[key] * 10) / 10;
  return { updated: Number(first.lastUpdated) || Date.now(), auctions, prices, clean };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { clean, ...result } = await computeLowestBin();
  if (result.auctions < 1000) throw new Error(`only ${result.auctions} BIN auctions read; not publishing`);
  mkdirSync('dist', { recursive: true });
  writeFileSync('dist/lowest_bin.json', JSON.stringify(result));
  writeFileSync('dist/clean_bin.json', JSON.stringify({ updated: result.updated, ...clean }));
  console.log(`${Object.keys(clean.prices).length} items with a copy without upgrades`);
  console.log(`${Object.keys(result.prices).length} prices from ${result.auctions} BIN auctions`);
}
