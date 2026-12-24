// Hourly lowest BIN history and the 1-day and 3-day averages the mod shows (docs/prices.md in the
// mod repo). The prices workflow keeps history.json on the "prices" release: for each price key one
// value per hour (the latest lowest BIN seen in that hour), the last 72 hours. From it,
// averages.json holds per key the median over the last 24 and 72 hours. A median, not a mean: one
// underpriced snipe or a manipulated listing barely moves it. Runs come at uneven times, so each value
// counts for the hours until the next run, HOLD_HOURS at most.
//   history.json:  { "hours": [<epoch hour>, ...], "prices": { "<key>": [<coins or null>, ...] } }
//   averages.json: { "updated": <ms>, "day": { "<key>": <coins> }, "three_days": { "<key>": <coins> } }
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fail } from './http.mjs';

export const KEEP_HOURS = 72;
/** One value counts for this long at most, however late the next run is. */
export const HOLD_HOURS = 6;
/**
 * What a key needs for an average: this many values, standing for this many hours. Twice HOLD_HOURS is the
 * least that keeps a single value from deciding the median.
 */
export const NEEDED = { day: { values: 3, hours: 12 }, three_days: { values: 6, hours: 36 } };

/**
 * Checks a downloaded history.json. Three days of values cannot be collected again, so a file we do not understand
 * throws: starting a new one is for a person to decide. A few broken rows or values are left out.
 */
export function checkHistory(history) {
  const { hours, prices } = history ?? {};
  if (!Array.isArray(hours) || !hours.every((h, i) => Number.isInteger(h) && (i === 0 || h > hours[i - 1]))
      || prices === null || typeof prices !== 'object' || Array.isArray(prices)) {
    throw new Error('hours or prices are not as expected');
  }
  const rows = Object.entries(prices);
  const good = rows.filter(([, values]) => Array.isArray(values) && values.length === hours.length);
  if (good.length * 2 < rows.length) throw new Error(`${rows.length - good.length} of ${rows.length} rows do not fit the hours`);
  return { hours, prices: Object.fromEntries(good.map(([key, values]) =>
    [key, values.map((v) => (Number.isFinite(v) && v > 0 ? v : null))])) };
}

/**
 * Puts this run's lowest BINs into the hour of nowMs; drops hours older than KEEP_HOURS, and hours that have not
 * come yet (from a run whose clock was wrong: they would count as today's for days).
 */
export function updateHistory(history, prices, nowMs) {
  const hour = Math.floor(nowMs / 3_600_000);
  const hours = Array.isArray(history?.hours) ? [...history.hours] : [];
  const old = history?.prices ?? {};
  let column = hours.indexOf(hour);
  if (column < 0) {
    hours.push(hour);
    column = hours.length - 1;
  }
  // Keep only the last KEEP_HOURS hours, in order.
  const order = hours.map((h, i) => [h, i]).filter(([h]) => h > hour - KEEP_HOURS && h <= hour).sort((a, b) => a[0] - b[0]);
  const next = { hours: order.map(([h]) => h), prices: {} };
  const keys = new Set([...Object.keys(old), ...Object.keys(prices)]);
  for (const key of keys) {
    const values = order.map(([, i]) => (i === column ? null : (old[key]?.[i] ?? null)));
    const at = order.findIndex(([, i]) => i === column);
    values[at] = key in prices ? prices[key] : (old[key]?.[column] ?? null);
    if (values.some((v) => v !== null)) next.prices[key] = values;
  }
  return next;
}

/** The median of [value, hours] pairs, each value counting for its hours; undefined without enough of them. */
function median(pairs, needed) {
  const total = pairs.reduce((sum, [, hours]) => sum + hours, 0);
  if (pairs.length < needed.values || total < needed.hours) return undefined;
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  let seen = 0;
  for (let i = 0; i < sorted.length; i++) {
    seen += sorted[i][1];
    if (seen * 2 < total) continue;
    const value = seen * 2 === total ? (sorted[i][0] + sorted[i + 1][0]) / 2 : sorted[i][0];
    return Math.round(value * 10) / 10;
  }
  return undefined;
}

/** Median over the last 24 and 72 hours per key, where there is enough to go by. */
export function averages(history, nowMs) {
  const hour = Math.floor(nowMs / 3_600_000);
  const day = {};
  const threeDays = {};
  const held = history.hours.map((h, i) => Math.min(HOLD_HOURS, (history.hours[i + 1] ?? Math.max(hour, h) + 1) - h));
  for (const [key, values] of Object.entries(history.prices)) {
    const lastDay = [];
    const all = [];
    values.forEach((value, i) => {
      if (value === null) return;
      const age = hour - history.hours[i];
      if (age < 24) lastDay.push([value, held[i]]);
      if (age < 72) all.push([value, held[i]]);
    });
    const one = median(lastDay, NEEDED.day);
    const three = median(all, NEEDED.three_days);
    if (one !== undefined) day[key] = one;
    if (three !== undefined) threeDays[key] = three;
  }
  return { updated: nowMs, day, three_days: threeDays };
}

// node tools/bin-history.mjs: reads dist/lowest_bin.json and dist/published/history.json (tools/prices-release.mjs
// puts it there if it exists), writes dist/history.json and dist/averages.json.
function main() {
  const latest = JSON.parse(readFileSync('dist/lowest_bin.json', 'utf8'));
  let history = { hours: [], prices: {} };
  if (existsSync('dist/published/history.json')) {
    try {
      history = checkHistory(JSON.parse(readFileSync('dist/published/history.json', 'utf8')));
    } catch (error) {
      throw new Error(`The published history.json is damaged (${error.message}). It and averages.json stay as they are. `
        + 'Repair it, or delete it from the release "prices" to start a new one.');
    }
  } else {
    console.log('no history published yet: starting one');
  }
  // The hour the prices are from. tools/auctions.mjs has checked it against our own clock.
  const next = updateHistory(history, latest.prices, latest.updated);
  const result = averages(next, latest.updated);
  result.updated = Date.now();
  writeFileSync('dist/history.json', JSON.stringify(next));
  writeFileSync('dist/averages.json', JSON.stringify(result));
  console.log(`${next.hours.length} hours kept; averages for ${Object.keys(result.day).length} (1 day) and `
    + `${Object.keys(result.three_days).length} (3 days) keys`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (error) {
    fail(error);
  }
}
