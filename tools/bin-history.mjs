// Hourly lowest BIN history and the 1-day and 3-day averages the mod shows (docs/prices.md in the
// mod repo). The prices workflow keeps history.json on the "prices" release: for each price key one
// value per hour (the latest lowest BIN seen in that hour), the last 72 hours. From it,
// averages.json holds per key the median of the last 24 and 72 hourly values. A median, not a
// mean: one underpriced snipe or a manipulated listing barely moves it.
//   history.json:  { "hours": [<epoch hour>, ...], "prices": { "<key>": [<coins or null>, ...] } }
//   averages.json: { "updated": <ms>, "day": { "<key>": <coins> }, "three_days": { "<key>": <coins> } }
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const KEEP_HOURS = 72;
/** Fewer hourly values than this and a key gets no average for that window. */
export const MIN_SAMPLES = { day: 6, three_days: 18 };

/** Puts this run's lowest BINs into the hour of nowMs; drops hours older than KEEP_HOURS. */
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
  const order = hours.map((h, i) => [h, i]).filter(([h]) => h > hour - KEEP_HOURS).sort((a, b) => a[0] - b[0]);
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

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const value = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(value * 10) / 10;
}

/** Median of the last 24 and 72 hourly values per key, where there are enough of them. */
export function averages(history, nowMs) {
  const hour = Math.floor(nowMs / 3_600_000);
  const day = {};
  const threeDays = {};
  for (const [key, values] of Object.entries(history.prices)) {
    const lastDay = [];
    const all = [];
    values.forEach((value, i) => {
      if (value === null) return;
      const age = hour - history.hours[i];
      if (age < 24) lastDay.push(value);
      if (age < 72) all.push(value);
    });
    if (lastDay.length >= MIN_SAMPLES.day) day[key] = median(lastDay);
    if (all.length >= MIN_SAMPLES.three_days) threeDays[key] = median(all);
  }
  return { updated: nowMs, day, three_days: threeDays };
}

// node tools/bin-history.mjs: reads dist/lowest_bin.json and dist/history.json (if downloaded),
// writes dist/history.json and dist/averages.json.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const latest = JSON.parse(readFileSync('dist/lowest_bin.json', 'utf8'));
  let history = { hours: [], prices: {} };
  if (existsSync('dist/history.json')) {
    try {
      history = JSON.parse(readFileSync('dist/history.json', 'utf8'));
    } catch (error) {
      console.warn(`history.json unreadable, starting over: ${error.message}`);
    }
  }
  const now = Date.now();
  const next = updateHistory(history, latest.prices, now);
  const result = averages(next, now);
  writeFileSync('dist/history.json', JSON.stringify(next));
  writeFileSync('dist/averages.json', JSON.stringify(result));
  console.log(`${next.hours.length} hours kept; averages for ${Object.keys(result.day).length} (1 day) and `
    + `${Object.keys(result.three_days).length} (3 days) keys`);
}
