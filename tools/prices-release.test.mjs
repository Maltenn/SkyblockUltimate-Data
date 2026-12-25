// Tests for replacing the files on the release, against a made-up GitHub: run with npm test.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { FILES, check, checkPublic, download, github, publish } from './prices-release.mjs';

const REPO = 'someone/data';
const quick = { sleep: async () => {}, log: () => {} };

/** The files of one run; `mark` tells runs apart. */
const run = (mark) => new Map(Object.entries({
  'history.json': { hours: [mark], prices: { A: [mark] } },
  'averages.json': { updated: mark, day: { A: mark }, three_days: {} },
  'clean_bin.json': { updated: mark, prices: { A: mark }, listings: { A: 1 } },
  'lowest_bin.json': { updated: mark, auctions: 5000, prices: { A: mark } },
}).map(([name, json]) => [name, Buffer.from(JSON.stringify(json))]));

/**
 * GitHub as its documentation describes it: names are unique (422), a failed upload can leave an empty "starter"
 * file. `trouble(call, number)` may return 'fail' (nothing done, 502), 'lost' (done, but the answer is lost) or
 * 'half' (an upload that leaves a starter file). After every call `see` gets the files a player can download.
 */
function fakeGithub({ files = run(1), trouble = () => undefined, see = () => {} } = {}) {
  const sha = (body) => `sha256:${createHash('sha256').update(body).digest('hex')}`;
  const state = { release: files ? { id: 7 } : undefined, assets: [], calls: [], ids: 100, trouble };
  const add = (name, body, whole = true) => {
    const asset = { id: state.ids++, name, state: whole ? 'uploaded' : 'starter', size: whole ? body.length : 0, digest: whole ? sha(body) : null };
    Object.defineProperty(asset, 'body', { value: body });
    state.assets.push(asset);
    return asset;
  };
  for (const [name, body] of files ?? []) add(name, body);
  const act = (method, url, init) => {
    const path = url.pathname.replace(`/repos/${REPO}`, '');
    const taken = (name) => state.assets.some((a) => a.name === name);
    if (url.host === 'github.com') {
      const asset = state.assets.find((a) => a.name === path.split('/').at(-1) && a.state === 'uploaded');
      return asset ? [200, asset.body] : [404];
    }
    if (path === '/releases/tags/prices') return state.release ? [200, state.release] : [404];
    if (path === '/releases') {
      state.created = JSON.parse(init.body);
      state.release = { id: 7 };
      return [201, state.release];
    }
    if (path === '/releases/7/assets' && method === 'GET') return [200, state.assets];
    if (path === '/releases/7/assets') {
      const name = url.searchParams.get('name');
      return taken(name) ? [422, { message: 'already_exists' }] : [201, add(name, init.body)];
    }
    const asset = state.assets.find((a) => a.id === Number(path.split('/').at(-1)));
    if (!asset) return [404];
    if (method === 'GET') return [200, asset.body];
    if (method === 'DELETE') {
      state.assets = state.assets.filter((a) => a !== asset);
      return [204];
    }
    const { name } = JSON.parse(init.body);
    if (asset.name !== name && taken(name)) return [422, { message: 'already_exists' }];
    asset.name = name;
    return [200, asset];
  };
  const fetch = async (address, init = {}) => {
    const url = new URL(address);
    const method = init.method ?? 'GET';
    const call = `${method} ${url.pathname.split('/').at(-1)}${url.search}`;
    state.calls.push(call);
    const what = state.trouble(call, state.calls.length);
    if (what === 'fail') return new Response('Bad Gateway', { status: 502 });
    if (what === 'half') {
      add(url.searchParams.get('name'), Buffer.alloc(0), false);
      return new Response('Bad Gateway', { status: 502 });
    }
    const [status, body] = act(method, url, init);
    see(state);
    if (what === 'lost') throw new Error('connection reset');
    return new Response(body === undefined ? null : Buffer.isBuffer(body) ? body : JSON.stringify(body), { status });
  };
  return { state, fetch, api: github(REPO, 'token', { fetch, sleep: quick.sleep }) };
}
const live = (state) => Object.fromEntries(state.assets.map((a) => [a.name, a.body.toString()]));
const expected = (files) => Object.fromEntries([...files].map(([name, body]) => [name, body.toString()]));

test('all four files are replaced, and at most one is away for one call', async () => {
  let gaps = 0;
  const { api, state, fetch } = fakeGithub({ see: ({ assets }) => {
    const away = FILES.filter((name) => !assets.some((a) => a.name === name));
    assert.ok(away.length <= 1);
    gaps += away.length;
  } });
  await publish(api, run(2), quick);
  assert.deepEqual(live(state), expected(run(2)));
  assert.equal(gaps, 4, 'each file is away between its two renames only');
  await checkPublic(REPO, run(2), { fetch, sleep: quick.sleep });
  await assert.rejects(checkPublic(REPO, run(3), { fetch, sleep: quick.sleep }), /another copy/);
});

test('the first publish makes a release that is not the latest one', async () => {
  const { api, state } = fakeGithub({ files: null });
  assert.equal((await download(api, quick)).size, 0);
  await publish(api, run(2), quick);
  assert.equal(state.created.make_latest, 'false');
  assert.deepEqual(live(state), expected(run(2)));
});

test('passing trouble at any single call does no harm', async () => {
  const { api, state } = fakeGithub();
  await publish(api, run(2), quick);
  const count = state.calls.length;
  for (const kind of ['fail', 'lost', 'half']) {
    for (let at = 1; at <= count; at++) {
      const fake = fakeGithub({ trouble: (call, n) => (n === at && (kind !== 'half' || call.startsWith('POST')) ? kind : undefined) });
      await publish(fake.api, run(2), quick);
      assert.deepEqual(live(fake.state), expected(run(2)), `${kind} at call ${at}`);
    }
  }
});

test('a run that dies at any call loses nothing: the next one finds whole files of one run', async () => {
  const { api, state } = fakeGithub();
  await publish(api, run(2), quick);
  for (let at = 1; at <= state.calls.length; at++) {
    const fake = fakeGithub({ trouble: (call, n) => (n >= at ? 'fail' : undefined) });
    await assert.rejects(publish(fake.api, run(2), quick));
    fake.state.trouble = () => undefined;
    const found = await download(fake.api, quick);
    const mark = JSON.parse(found.get('lowest_bin.json')).updated;
    assert.deepEqual(live(fake.state), expected(run(mark)), `died at call ${at}`);
    assert.deepEqual([...found.keys()], FILES);
    await publish(fake.api, run(3), quick);
    assert.deepEqual(live(fake.state), expected(run(3)));
  }
});

test('a failed download is not the same as a file that does not exist', async () => {
  const missing = fakeGithub({ files: new Map([...run(1)].slice(1)) });
  assert.equal((await download(missing.api, quick)).has('history.json'), false);
  for (const broken of [/^GET prices/, /^GET assets/, /^GET 100/]) {
    const { api } = fakeGithub({ trouble: (call) => (broken.test(call) ? 'fail' : undefined) });
    await assert.rejects(download(api, quick), /HTTP 502/);
  }
  const damaged = fakeGithub();
  damaged.state.assets[0].size++;
  await assert.rejects(download(damaged.api, quick), /history.json did not arrive whole/);
});

test('without a token nothing on the release is changed', async () => {
  const { api, state } = fakeGithub({ files: new Map([...run(1), ['next-history.json', Buffer.from('{}')]]) });
  await download(api, { ...quick, repair: false });
  assert.ok(state.calls.every((call) => call.startsWith('GET')));
});

test('a list of files from before the replacement does not make us delete the new ones', async () => {
  const { api, state } = fakeGithub();
  // GitHub answers from copies that can be behind: twice we still get the files as they were before the first rename.
  let before;
  let left = 2;
  const behind = { ...api,
    rename: async (asset, name) => {
      before ??= state.assets.map((a) => ({ ...a }));
      await api.rename(asset, name);
    },
    assets: async (release) => (before && left-- > 0 ? before : api.assets(release)) };
  await publish(behind, run(2), quick);
  assert.deepEqual(live(state), expected(run(2)));
});

test('a damaged history leaves the published history and averages alone', async () => {
  const { api, state } = fakeGithub();
  await publish(api, new Map([...run(2)].slice(2)), quick);
  assert.deepEqual(live(state), { ...expected(run(2)), 'history.json': expected(run(1))['history.json'], 'averages.json': expected(run(1))['averages.json'] });
});

test('files the mod cannot use are not uploaded', async () => {
  const wrong = (name, body) => () => check(new Map([...run(2), [name, Buffer.from(body)]]));
  assert.throws(wrong('lowest_bin.json', '{"updated":2,"prices":{}}'), /no prices/);
  assert.throws(wrong('lowest_bin.json', '{"upd'), SyntaxError);
  assert.throws(wrong('clean_bin.json', '{"updated":1,"prices":{},"listings":{}}'), /different runs/);
  assert.throws(wrong('history.json', '{"hours":[],"prices":{}}'), /no hours/);
  assert.throws(() => check(new Map([...run(2)].slice(1))), /belong together/);
  const { api, state } = fakeGithub();
  await assert.rejects(publish(api, new Map(), quick));
  assert.equal(state.calls.length, 0);
});
