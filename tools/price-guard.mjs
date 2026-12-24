// The last check before prices are published: does this run look like a real auction house? A broken answer
// from Hypixel, or a mistake in our own code, must not replace good prices.
/** Fewer Buy It Now auctions than this are never published. */
export const FEWEST_AUCTIONS = 1000;
/** At most this share of the auctions may be unreadable. Above it Hypixel has changed its format: fix tools/nbt.mjs. */
export const MOST_UNREADABLE = 0.2;
/**
 * Compared with the last published files. Between real runs (3 to 10 hours apart) the typical price does not
 * move at all, the number of prices moves by 5 % and that of auctions by 8 % (40 093 to 44 679 in the 42 runs up to
 * 2026-12-24), so these limits are far outside normal days. Only the number of auctions shows that a part of the
 * list is missing: with half of it gone 90 % of the prices are still there, and most are the same.
 */
export const LIMITS = { auctions: [0.7, 2], keys: [0.7, 1.5], price: [0.67, 1.5] };
/** What no true change does. Beyond these a result is broken, however old the published prices are. */
export const ABSURD = { auctions: [0.25, 5], keys: [0.4, 3], price: [0.05, 20] };
/**
 * Published prices older than this are compared only with the ABSURD limits. A true change is then held back for a
 * few runs, each of which fails and says why, and not for ever.
 */
export const COMPARE_FOR = 12 * 3_600_000;

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const outside = (value, [low, high]) => value < low || value > high;

/** The middle of new price / old price, over the keys both have. Unlike a median price it ignores new items. */
function typicalChange(before, after) {
  const ratios = Object.keys(after).filter((key) => before[key] > 0).map((key) => after[key] / before[key]).sort((a, b) => a - b);
  return ratios.length ? ratios[ratios.length >> 1] : undefined;
}

function compare(name, before, after, limits) {
  const faults = [];
  const had = Object.keys(before).length;
  const has = Object.keys(after).length;
  if (had && outside(has / had, limits.keys)) faults.push(`${name} has ${has} prices, the published one ${had}`);
  const change = typicalChange(before, after);
  if (change !== undefined && outside(change, limits.price)) faults.push(`the typical price in ${name} is ${change.toFixed(2)} times the published one`);
  return faults;
}

/**
 * Why this run must not be published; empty if it may.
 * @param result { updated, auctions, prices, clean: { prices }, stats: { bin, unreadable } }
 * @param published { lowest, clean }: the parsed published files, undefined where there is none
 * @param accept a person has looked and wants the change: only skips the comparison with the published files
 */
export function refusals(result, published, nowMs, accept = false) {
  const faults = [];
  if (result.auctions < FEWEST_AUCTIONS) faults.push(`only ${result.auctions} BIN auctions read`);
  const { bin, unreadable } = result.stats;
  if (bin && unreadable / bin > MOST_UNREADABLE) faults.push(`${unreadable} of ${bin} BIN auctions could not be read`);
  const { lowest, clean } = published;
  // A damaged file, or one from the future, says nothing about today.
  if (!object(lowest?.prices) || !(lowest.updated > 0) || lowest.updated > nowMs + 300_000) return faults;
  if (result.updated < lowest.updated) faults.push('the auction list is older than the published prices');
  if (accept) return faults;
  const limits = nowMs - lowest.updated > COMPARE_FOR ? ABSURD : LIMITS;
  if (lowest.auctions > 0 && outside(result.auctions / lowest.auctions, limits.auctions)) {
    faults.push(`${result.auctions} BIN auctions, ${lowest.auctions} at the last publish`);
  }
  faults.push(...compare('lowest_bin.json', lowest.prices, result.prices, limits));
  if (object(clean?.prices)) faults.push(...compare('clean_bin.json', clean.prices, result.clean.prices, limits));
  return faults;
}
