// Computes lowest Buy It Now prices from Hypixel's keyless auction list
// (https://api.hypixel.net/v2/skyblock/auctions, every page) and writes dist/lowest_bin.json:
//   { "updated": <ms>, "auctions": <BIN auctions read>, "prices": { "<price key>": <coins per item> } }
// The price keys are the mod's (PriceService.key in core/price): the SkyBlock id; enchanted books
// with one enchantment ENCHANTMENT_<NAME>_<LEVEL>; pets <TYPE>;<tier index>; runes
// <NAME>_RUNE;<level>; potions POTION_<NAME>;<level>.
// Pets at a high level also count towards <TYPE>;<tier index>+100 and, for the dragons that go to
// level 200, +200: the cheapest pet that is at least that level. The plain pet key stays any level.
// Run by .github/workflows/prices.yml every 15 minutes. No API key: this endpoint is public.
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readItemBytes } from './nbt.mjs';

const AUCTIONS = 'https://api.hypixel.net/v2/skyblock/auctions';
const TIERS = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC', 'DIVINE'];
const MAX_PAGES = 200;

/** The mod's price key for one item's ExtraAttributes. Null if it has no SkyBlock id. */
export function priceKey(extra) {
  const id = typeof extra?.id === 'string' ? extra.id.toUpperCase() : null;
  if (!id) return null;
  if (extra.petInfo) {
    let pet = extra.petInfo;
    if (typeof pet === 'string') {
      try { pet = JSON.parse(pet); } catch { pet = null; }
    }
    const tier = pet && TIERS.indexOf(String(pet.tier).toUpperCase());
    if (pet && typeof pet.type === 'string' && tier >= 0) return `${pet.type.toUpperCase()};${tier}`;
  }
  const enchants = extra.enchantments && Object.entries(extra.enchantments);
  if (id === 'ENCHANTED_BOOK' && enchants?.length === 1) {
    return `ENCHANTMENT_${enchants[0][0].toUpperCase()}_${Number(enchants[0][1])}`;
  }
  const runes = extra.runes && Object.entries(extra.runes);
  if ((id === 'RUNE' || id === 'UNIQUE_RUNE') && runes?.length === 1) {
    return `${runes[0][0].toUpperCase()}_RUNE;${Number(runes[0][1])}`;
  }
  if (id === 'POTION' && typeof extra.potion === 'string') {
    return `POTION_${extra.potion.toUpperCase()};${Number(extra.potion_level ?? 0)}`;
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
  const tier = TIERS.indexOf(String(pet?.tier).toUpperCase());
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

/** Adds one page's BIN auctions to the running minimums. Returns how many it read. */
export function addPage(page, prices) {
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
  let auctions = addPage(first, prices);
  // A few pages at a time: the list is rebuilt about once a minute, so stay quick but polite.
  for (let start = 1; start < pages; start += 4) {
    const batch = [];
    for (let page = start; page < Math.min(start + 4, pages); page++) batch.push(fetchPage(page));
    for (const page of await Promise.all(batch)) auctions += addPage(page, prices);
  }
  for (const key of Object.keys(prices)) prices[key] = Math.round(prices[key] * 10) / 10;
  return { updated: Number(first.lastUpdated) || Date.now(), auctions, prices };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await computeLowestBin();
  if (result.auctions < 1000) throw new Error(`only ${result.auctions} BIN auctions read; not publishing`);
  mkdirSync('dist', { recursive: true });
  writeFileSync('dist/lowest_bin.json', JSON.stringify(result));
  console.log(`${Object.keys(result.prices).length} prices from ${result.auctions} BIN auctions`);
}
