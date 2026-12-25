// Reads Hypixel's whole public auction list. Hypixel rebuilds the list about once a minute; while we read,
// auctions then move between pages, so some would be read twice and others never. Every page says in
// `lastUpdated` which list it is from. So: read all pages, and read those from another list again until all
// are from the same one.
import { request, wait } from './http.mjs';

const AUCTIONS = 'https://api.hypixel.net/v2/skyblock/auctions';
/** Far above the real list (about 60 pages). More means the answer is wrong, and is never cut off quietly. */
export const MAX_PAGES = 500;
/** So many times the whole list may be gone through, and for so long, to get all pages from one list. */
const ROUNDS = 6;
const TIME_LIMIT = 5 * 60_000;
const AT_ONCE = 4;
/**
 * One page in this many may be missing at the end. Without that page about 2 % of the listings are missing;
 * without a new file all prices stay hours older, and in that time a quarter of them move by 4 % or more.
 */
export const MISSING_ONE_IN = 40;
/** The list must be this fresh, or Hypixel has stopped updating it and our prices would look newer than they are. */
export const OLDEST_LIST = 3_600_000;
const CLOCK_SLACK = 5 * 60_000;

/** Why an answer cannot be used, or undefined. */
function fault(page, json, now) {
  if (json?.success !== true) return `success is not true (${json?.cause ?? 'no cause given'})`;
  if (!Array.isArray(json.auctions)) return 'it has no list of auctions';
  if (json.page !== undefined && json.page !== page) return `it is page ${json.page}`;
  if (!Number.isInteger(json.totalPages) || json.totalPages < 1) return `totalPages is ${json.totalPages}`;
  if (json.totalPages > MAX_PAGES) return `totalPages is ${json.totalPages}, more than ${MAX_PAGES}`;
  if (!Number.isFinite(json.lastUpdated) || json.lastUpdated <= 0) return `lastUpdated is ${json.lastUpdated}`;
  if (json.lastUpdated > now + CLOCK_SLACK) return 'lastUpdated is in the future';
  if (json.auctions.length === 0 && (page === 0 || page < json.totalPages - 1)) return 'it is empty';
  return undefined;
}

/** One page, 'gone' if the list has become shorter than that, or throws. */
async function readPage(page, options) {
  const answer = await request(`${AUCTIONS}?page=${page}`, { headers: { 'User-Agent': 'SkyblockUltimate-Data' } }, options);
  let json;
  try {
    json = JSON.parse(answer.body.toString('utf8'));
  } catch {
    json = undefined;
  }
  if (page > 0 && (answer.status === 404 || (json?.success === false && /page not found/i.test(json.cause ?? '')))) return 'gone';
  if (answer.status !== 200) throw new Error(`page ${page}: HTTP ${answer.status}`);
  if (!json) throw new Error(`page ${page}: not JSON`);
  const wrong = fault(page, json, options.now());
  if (wrong) throw new Error(`page ${page}: ${wrong}`);
  // The texts of 60 000 items are not needed, so do not keep them in memory.
  const auctions = json.auctions.filter((auction) => auction && typeof auction === 'object')
    .map(({ uuid, bin, claimed, end, starting_bid, highest_bid_amount, item_bytes }) =>
      ({ uuid, bin, claimed, end, starting_bid, highest_bid_amount, item_bytes }));
  return { lastUpdated: json.lastUpdated, totalPages: json.totalPages, auctions };
}

/**
 * The whole list: { updated, pages: [{ lastUpdated, auctions }], missing, mixed }. `updated` is the time of the oldest page
 * used, newest pages come first. Throws when the list cannot be read well enough to publish prices from it.
 */
export async function readAuctions({ fetch = globalThis.fetch, sleep = wait, now = Date.now, log = console.log } = {}) {
  const deadline = now() + TIME_LIMIT;
  const options = { fetch, sleep, now, deadline };
  const pages = new Map();
  let total = 0;
  let trouble;
  for (let round = 1; round <= ROUNDS; round++) {
    if (round > 1) {
      if (now() >= deadline) break;
      await sleep(3000);
    }
    let first;
    try {
      first = await readPage(0, options);
    } catch (error) {
      trouble = error;
      log(error.message);
      continue;
    }
    pages.set(0, first);
    total = first.totalPages;
    const newest = first.lastUpdated;
    const wanted = [];
    for (let page = 1; page < total; page++) if (pages.get(page)?.lastUpdated !== newest) wanted.push(page);
    while (wanted.length && now() < deadline) {
      await Promise.all(wanted.splice(0, AT_ONCE).map(async (page) => {
        try {
          const read = await readPage(page, options);
          if (read === 'gone') pages.delete(page);
          // Maybe from a newer list than page 0. The next round then finds only the older pages to read again.
          else pages.set(page, read);
        } catch (error) {
          trouble = error;
          log(error.message);
        }
      }));
    }
    if ([...Array(total).keys()].every((page) => pages.get(page)?.lastUpdated === newest)) break;
  }
  if (!total) throw new Error(`Hypixel's auction list could not be read (${trouble?.message}); not publishing`);
  const used = [...pages].filter(([page]) => page < total).map(([, page]) => page).sort((a, b) => b.lastUpdated - a.lastUpdated);
  const missing = total - used.length;
  if (missing > Math.floor(total / MISSING_ONE_IN)) {
    throw new Error(`${missing} of ${total} auction pages could not be read (${trouble?.message ?? 'the list kept changing'}); not publishing`);
  }
  const updated = used.at(-1).lastUpdated;
  if (updated < now() - OLDEST_LIST) {
    throw new Error(`Hypixel's auction list is from ${new Date(updated).toISOString()}, too old; not publishing`);
  }
  const mixed = used[0].lastUpdated !== updated;
  if (missing) log(`${missing} of ${total} pages missing: ${trouble?.message}`);
  if (mixed) log('the pages are from more than one list; each auction still counts once');
  return { updated, pages: used, missing, mixed };
}
