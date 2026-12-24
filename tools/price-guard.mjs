// The last check before prices are published: does this run look like a real auction house? A broken answer
// from Hypixel, or a mistake in our own code, must not replace good prices.
/** Fewer Buy It Now auctions than this are never published. */
export const FEWEST_AUCTIONS = 1000;
/** At most this share of the auctions may be unreadable. Above it Hypixel has changed its format: fix tools/nbt.mjs. */
export const MOST_UNREADABLE = 0.2;
/**
 * Compared with the last published files. Between real runs (3 to 10 hours apart) the typical price does not
 * move at all and the number of prices moves by 5 %, so these limits are far outside normal days.
 */
export const LIMITS = { auctions: [0.5, 2], keys: [0.7, 1.5], price: [0.67, 1.5] };
/**
 * Published prices older than this are no longer compared with. A true change is then held back for a few runs,
 * each of which fails and says why, and not for ever.
 */
export const COMPARE_FOR = 12 * 3_600_000;

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const outside = (value, [low, high]) => value < low || value > high;

/** The middle of new price / old price, over the keys both have. Unlike a median price it ignores new items. */
function typicalChange(before, after) {
  const ratios = Object.keys(after).filter((key) => before[key] > 0).map((key) => after[key] / before[key]).sort((a, b) => a - b);
  return ratios.length ? ratios[ratios.length >> 1] : undefined;
}

function compare(name, before, after) {
  const faults = [];
  const had = Object.keys(before).length;
  const has = Object.keys(after).length;
  if (had && outside(has / had, LIMITS.keys)) faults.push(`${name} has ${has} prices, the published one ${had}`);
  const change = typicalChange(before, after);
  if (change !== undefined && outside(change, LIMITS.price)) faults.push(`the typical price in ${name} is ${change.toFixed(2)} times the published one`);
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
  if (accept || nowMs - lowest.updated > COMPARE_FOR) return faults;
  if (lowest.auctions > 0 && outside(result.auctions / lowest.auctions, LIMITS.auctions)) {
    faults.push(`${result.auctions} BIN auctions, ${lowest.auctions} at the last publish`);
  }
  faults.push(...compare('lowest_bin.json', lowest.prices, result.prices));
  if (object(clean?.prices)) faults.push(...compare('clean_bin.json', clean.prices, result.clean.prices));
  return faults;
}
