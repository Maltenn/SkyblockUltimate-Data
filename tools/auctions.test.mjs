// Tests for reading the auction list, with made-up answers: run with npm test.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { MAX_PAGES, readAuctions } from './auctions.mjs';
import { request, retryAfter } from './http.mjs';
import { addPage, computeLowestBin, newRun } from './lowest-bin.mjs';

const START = 1_798_144_810_000;
const MINUTE = 60_000;

/** The least NBT that is an item: { i: [{ Count, tag: { ExtraAttributes: { id } } }] }. */
function itemBytes(id, count = 1) {
  const name = (type, text) => Buffer.concat([Buffer.from([type, 0, text.length]), Buffer.from(text)]);
  const end = Buffer.from([0]);
  return gzipSync(Buffer.concat([name(10, ''), name(9, 'i'), Buffer.from([10, 0, 0, 0, 1]), name(1, 'Count'), Buffer.from([count]),
    name(10, 'tag'), name(10, 'ExtraAttributes'), name(8, 'id'), Buffer.from([0, id.length]), Buffer.from(id),
    end, end, end, end])).toString('base64');
}
const sale = (uuid, coins, more = {}) => ({ uuid, bin: true, starting_bid: coins, item_bytes: itemBytes('SWORD'), ...more });

/**
 * A made-up Hypixel. `answer(page, state)` gives { status, json, headers } or throws; its clock moves by `each`
 * per request and by what the reader sleeps.
 */
function hypixel(answer, each = 100) {
  const state = { now: START, asked: [], slept: [] };
  return {
    state,
    options: {
      now: () => state.now,
      sleep: async (ms) => { state.slept.push(ms); state.now += ms; },
      log: () => {},
      fetch: async (url, init) => {
        assert.ok(init.signal, 'every request has a time limit');
        const page = Number(new URL(url).searchParams.get('page'));
        state.asked.push(page);
        state.now += each;
        const { status = 200, json, headers } = answer(page, state);
        return new Response(typeof json === 'string' ? json : JSON.stringify(json), { status, headers });
      },
    },
  };
}
const page = (number, totalPages, lastUpdated, auctions = [sale(`p${number}`, 100 + number)]) =>
  ({ json: { success: true, page: number, totalPages, lastUpdated, auctions } });
const uuids = (list) => list.pages.flatMap((p) => p.auctions.map((a) => a.uuid)).sort();

test('a quiet list is read once', async () => {
  const { options, state } = hypixel((n) => page(n, 6, START));
  const list = await readAuctions(options);
  assert.deepEqual(uuids(list), ['p0', 'p1', 'p2', 'p3', 'p4', 'p5']);
  assert.equal(list.updated, START);
  assert.equal(state.asked.length, 6);
});

test('a list rebuilt while reading is read again until all pages are from the same one', async () => {
  // The rebuild puts a new auction in front, which moves "b" from page 0 to page 1 and "d" to page 2.
  const old = [['a', 'b'], ['c', 'd'], ['e', 'f']];
  const next = [['new', 'a'], ['b', 'c'], ['d', 'e'], ['f']];
  const { options, state } = hypixel((n, s) => {
    const [pages, at] = s.asked.length <= 2 ? [old, START] : [next, START + MINUTE];
    return page(n, pages.length, at, pages[n].map((id) => sale(id, 100)));
  });
  const list = await readAuctions(options);
  assert.deepEqual(uuids(list), ['a', 'b', 'c', 'd', 'e', 'f', 'new']);
  assert.equal(list.updated, START + MINUTE);
  assert.equal(list.mixed, false);
  assert.ok(state.asked.length < 10, 'pages of the new list are not read again');
});

test('a list that never holds still is used, with the time of its oldest page and each auction once', async () => {
  // Every request is answered from another list, and "twice" is on every page.
  const { options } = hypixel((n, s) => page(n, 4, START + s.asked.length, [sale(`p${n}`, 100), sale('twice', 50 + s.asked.length)]));
  const list = await readAuctions(options);
  assert.equal(list.mixed, true);
  assert.equal(list.updated, Math.min(...list.pages.map((p) => p.lastUpdated)));
  assert.ok(list.pages[0].lastUpdated > list.updated, 'newest first');
  const clean = { prices: {}, listings: {} };
  const run = newRun();
  const read = list.pages.reduce((sum, p) => sum + addPage(p, {}, clean, run), 0);
  assert.equal(read, 5);
  assert.deepEqual(clean.listings, { SWORD: 5 });
});

test('a list that became shorter ends at its new last page', async () => {
  for (const gone of [{ status: 404, json: { success: false, cause: 'Page not found' } }, { json: { success: false, cause: 'Page not found' } }]) {
    const { options } = hypixel((n, s) => (s.asked.length < 4 ? page(n, 4, START) : n >= 3 ? gone : page(n, 3, START + 1)));
    const list = await readAuctions(options);
    assert.deepEqual(uuids(list), ['p0', 'p1', 'p2']);
    assert.equal(list.missing, 0);
  }
});

test('a page that fails for a while is asked for again later', async () => {
  const bad = [() => ({ status: 502, json: 'Bad Gateway' }), () => { throw new Error('connection reset'); }, () => ({ json: '{"success":tr' }),
    () => page(2, 5, START, []), () => ({ json: { success: true, auctions: [] } })];
  for (const answer of bad) {
    let left = 5;
    const { options } = hypixel((n) => (n === 2 && left-- > 0 ? answer() : page(n, 5, START)));
    const list = await readAuctions(options);
    assert.equal(list.missing, 0);
    assert.equal(uuids(list).length, 5);
  }
});

test('one page of many may stay away, more may not', async () => {
  const without = (...lost) => hypixel((n) => (lost.includes(n) ? { status: 500, json: '' } : page(n, 60, START))).options;
  const list = await readAuctions(without(7));
  assert.equal(list.missing, 1);
  await assert.rejects(readAuctions(without(7, 8)), /2 of 60 auction pages could not be read \(page [78]: HTTP 500\); not publishing/);
  await assert.rejects(readAuctions(hypixel((n) => (n === 1 ? { status: 500, json: '' } : page(n, 10, START))).options), /1 of 10/);
});

test('answers that make no sense are never cut off or guessed quietly', async () => {
  const only = (json) => readAuctions(hypixel(() => ({ json: { success: true, page: 0, totalPages: 1, lastUpdated: START, auctions: [sale('a', 1)], ...json } })).options);
  await assert.rejects(only({ totalPages: undefined }), /totalPages is undefined/);
  await assert.rejects(only({ totalPages: MAX_PAGES + 1 }), /more than 500/);
  await assert.rejects(only({ lastUpdated: undefined }), /lastUpdated is undefined/);
  await assert.rejects(only({ lastUpdated: START * 1000 }), /in the future/);
  await assert.rejects(only({ auctions: [] }), /empty/);
  await assert.rejects(only({ success: false, cause: 'Leeches' }), /Leeches/);
  await assert.rejects(only({ lastUpdated: START - 2 * 60 * MINUTE }), /too old/);
});

test('a server that is down ends the run in time', async () => {
  const { options, state } = hypixel(() => ({ status: 503, json: '', headers: { 'Retry-After': '3600' } }), 20_000);
  await assert.rejects(readAuctions(options), /could not be read/);
  assert.ok(state.now - START < 7 * MINUTE, `${state.now - START} ms`);
});

test('Retry-After is followed', async () => {
  const { options, state } = hypixel((n, s) => (s.asked.length === 1 ? { status: 429, json: '', headers: { 'Retry-After': '17' } } : page(n, 1, START)));
  await readAuctions(options);
  assert.deepEqual(state.slept, [17_000]);
  assert.equal(retryAfter(new Headers({ 'Retry-After': new Date(START + 5000).toUTCString() }), START), 5000);
  assert.equal(retryAfter(new Headers({ 'Retry-After': 'soon' }), START), undefined);
  assert.equal(retryAfter(new Headers({ 'Retry-After': '86400' }), START), 60_000);
});

test('a connection that hangs, also in the middle of an answer, is given up', async () => {
  const server = createServer((req, res) => { if (req.url === '/half') res.write('{'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    for (const path of ['none', 'half']) {
      await assert.rejects(request(`http://127.0.0.1:${server.address().port}/${path}`, {},
        { attempts: 2, timeoutMs: 100, sleep: async () => {} }), /no answer from 127\.0\.0\.1/);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('only what can still be bought counts', () => {
  const prices = {};
  const run = newRun();
  const read = addPage({ lastUpdated: START, auctions: [
    sale('sold', 1, { claimed: true }), sale('bought', 2, { highest_bid_amount: 2 }), sale('over', 3, { end: START - 1 }),
    sale('zero', 0), sale('below', -5), sale('text', '7'), sale('huge', 1e300), sale('good', 500, { end: START + 1, highest_bid_amount: 0 }),
    sale('broken', 1, { item_bytes: 'xx' })] }, prices, undefined, run);
  assert.equal(read, 1);
  assert.deepEqual(prices, { SWORD: 500 });
  assert.equal(run.unreadable, 1);
});

test('a stack for almost nothing still has a price', async () => {
  const { options } = hypixel((n) => page(n, 1, START, [sale('a', 1, { item_bytes: itemBytes('DIRT', 64) })]));
  assert.deepEqual((await computeLowestBin(options)).prices, { DIRT: 0.1 });
});
