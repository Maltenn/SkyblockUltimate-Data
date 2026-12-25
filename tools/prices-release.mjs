// The release "prices": downloads what is published and replaces it without a moment of damage.
//   node tools/prices-release.mjs download   into dist/published/; first finishes what a stopped run left behind
//   node tools/prices-release.mjs publish    replaces the files with those in dist/
// GitHub cannot replace a file of a release in one step: `gh release upload --clobber` deletes the old one and
// then uploads, so players find no file meanwhile, and none for hours if the upload fails. Here every new file is
// first uploaded as next-<name> and checked. Only when all are there does each change places with the old one:
//   <name> becomes old-<name>, next-<name> becomes <name>, and at the end old-<name> is deleted.
// Between the two renames a file is missing for one API call. A run that stops at any point has lost nothing: the
// names left behind say how far it came, and settle() finishes or undoes it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fail, request, wait } from './http.mjs';

export const FILES = ['history.json', 'averages.json', 'clean_bin.json', 'lowest_bin.json'];
const TAG = 'prices';
/** The mod refuses price files above 32 MB (PriceService.MAX_BYTES). */
const MOST_BYTES = 32 * 1024 * 1024;

const digest = (body) => `sha256:${createHash('sha256').update(body).digest('hex')}`;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The GitHub calls this needs. `token` may be missing: reading a public repository works without. */
export function github(repository, token, options = {}) {
  const root = `https://api.github.com/repos/${repository}`;
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'SkyblockUltimate-Data', 'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const call = async (what, url, init, allowed, more = {}) => {
    const answer = await request(url, { ...init, headers: { ...headers, ...init.headers } }, { timeoutMs: 60_000, ...options, ...more });
    if (!allowed.includes(answer.status)) {
      throw new Error(`GitHub: ${what} failed with HTTP ${answer.status}: ${answer.body.toString('utf8').slice(0, 300)}`);
    }
    return answer;
  };
  const json = (answer) => JSON.parse(answer.body.toString('utf8'));
  const send = (method, body) => ({ method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  return {
    /** The release, or undefined if there is none. Any other failure throws. */
    async release() {
      const answer = await call('finding the release', `${root}/releases/tags/${TAG}`, {}, [200, 404]);
      return answer.status === 404 ? undefined : json(answer);
    },
    async createRelease() {
      // Never "latest": that is the signed data release. 422: a lost answer, it exists already.
      await call('creating the release', `${root}/releases`, send('POST', { tag_name: TAG, name: 'Prices', make_latest: 'false',
        body: 'Lowest BIN prices, replaced by each run of the prices workflow. Not a data release.' }), [201, 422]);
      return this.release();
    },
    async assets(release) {
      return json(await call('listing the files', `${root}/releases/${release.id}/assets?per_page=100`, {}, [200]));
    },
    async download(asset) {
      const { body } = await call(`downloading ${asset.name}`, `${root}/releases/assets/${asset.id}`,
        { headers: { Accept: 'application/octet-stream' } }, [200]);
      return body;
    },
    /** One attempt only: what a failed one leaves behind has to be deleted before the next. */
    async upload(release, name, body) {
      return json(await call(`uploading ${name}`,
        `https://uploads.github.com/repos/${repository}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,
        { method: 'POST', body, headers: { 'Content-Type': 'application/json' } }, [201], { attempts: 1 }));
    },
    async rename(asset, name) {
      await call(`renaming ${asset.name} to ${name}`, `${root}/releases/assets/${asset.id}`, send('PATCH', { name }), [200]);
    },
    async remove(asset) {
      await call(`deleting ${asset.name}`, `${root}/releases/assets/${asset.id}`, { method: 'DELETE' }, [204, 404]);
    },
  };
}

const whole = (asset) => asset !== undefined && asset.state === 'uploaded' && asset.size > 0;

/** Puts next-<name> in the place of <name>. If that fails halfway, the old file gets its name back. */
async function swap(api, name, { live, next }) {
  if (live) await api.rename(live, `old-${name}`);
  try {
    await api.rename(next, name);
  } catch (error) {
    if (live) await api.rename(live, name).catch(() => {}); // settle() tries again
    throw error;
  }
}

/**
 * Brings the release back to whole files under their own names, wherever an earlier run stopped, and returns its files.
 * An old-<name>, or a missing <name>, shows that places were being changed, so all new files had arrived: finish it.
 * Otherwise the upload had stopped, and the published files stay as they are.
 */
export async function settle(api, release, log = console.log) {
  const assets = await api.assets(release);
  const find = (name) => assets.find((asset) => asset.name === name);
  const started = FILES.some((name) => find(`old-${name}`) || !whole(find(name)));
  let changed = false;
  for (const name of FILES) {
    const next = find(`next-${name}`);
    const old = find(`old-${name}`);
    let live = find(name);
    if (live && !whole(live)) {
      await api.remove(live);
      live = undefined;
      changed = true;
    }
    if (started && whole(next)) {
      log(`finishing the replacement of ${name} that an earlier run began`);
      if (live && old) await api.remove(old);
      await swap(api, name, { live, next });
      if (live) await api.remove(live);
      else if (old) await api.remove(old);
      changed = true;
      continue;
    }
    if (next) await api.remove(next);
    if (!live && whole(old)) {
      log(`bringing back the old ${name}`);
      await api.rename(old, name);
    } else if (old) {
      await api.remove(old);
    }
    changed ||= Boolean(next || old);
  }
  return changed ? api.assets(release) : assets;
}

/** Downloads the published files: a Map of name to bytes, without those that do not exist. Throws if one cannot be had. */
export async function download(api, { repair = true, log = console.log } = {}) {
  const files = new Map();
  const release = await api.release();
  if (!release) {
    log('no prices release yet');
    return files;
  }
  const assets = repair ? await settle(api, release, log) : await api.assets(release);
  for (const name of FILES) {
    const asset = assets.find((a) => a.name === name);
    if (!asset) {
      log(`${name} is not published`);
      continue;
    }
    const body = await api.download(asset);
    if (body.length !== asset.size || (asset.digest && asset.digest !== digest(body))) {
      throw new Error(`${name} did not arrive whole (${body.length} of ${asset.size} bytes)`);
    }
    files.set(name, body);
  }
  return files;
}

/** Throws unless these are files the mod can read. history.json and averages.json may both be left out. */
export function check(files) {
  const parsed = {};
  for (const [name, body] of files) {
    if (body.length > MOST_BYTES) throw new Error(`${name} is larger than the mod accepts`);
    parsed[name] = JSON.parse(body.toString('utf8'));
  }
  const { 'lowest_bin.json': lowest, 'clean_bin.json': clean, 'averages.json': averages, 'history.json': history } = parsed;
  if (!object(lowest?.prices) || !Object.keys(lowest.prices).length || !(lowest.updated > 0)) throw new Error('lowest_bin.json has no prices');
  if (!object(clean?.prices) || !object(clean.listings)) throw new Error('clean_bin.json has no prices or listings');
  if (clean.updated !== lowest.updated) throw new Error('lowest_bin.json and clean_bin.json are from different runs');
  if (Boolean(averages) !== Boolean(history)) throw new Error('averages.json and history.json belong together');
  if (averages && (!object(averages.day) || !object(averages.three_days))) throw new Error('averages.json has no averages');
  if (history && (!Array.isArray(history.hours) || !history.hours.length || !object(history.prices))) throw new Error('history.json has no hours');
}

async function upload(api, release, name, body, sleep) {
  for (let attempt = 1; ; attempt++) {
    try {
      const asset = await api.upload(release, name, body);
      if (!whole(asset) || asset.size !== body.length || (asset.digest && asset.digest !== digest(body))) {
        throw new Error(`${name} did not arrive whole at GitHub`);
      }
      return asset;
    } catch (error) {
      if (attempt >= 4) throw error;
      await sleep(3000 * attempt);
      // GitHub may keep an empty file after a failed upload, or the whole one if only its answer was lost.
      for (const asset of await api.assets(release)) if (asset.name === name) await api.remove(asset);
    }
  }
}

/** Replaces the published files with these (a Map of name to bytes) and checks the result. */
export async function publish(api, files, { sleep = wait, log = console.log } = {}) {
  check(files);
  const release = await api.release() ?? await api.createRelease();
  const before = await settle(api, release, log);
  const names = FILES.filter((name) => files.has(name));
  const fresh = new Map();
  for (const name of names) fresh.set(name, await upload(api, release, `next-${name}`, files.get(name), sleep));
  const old = names.map((name) => before.find((asset) => asset.name === name)).filter(Boolean);
  let after;
  try {
    for (const name of names) await swap(api, name, { live: old.find((asset) => asset.name === name), next: fresh.get(name) });
    // Deleted by their number, not by what a list says: a list may still show the names from before, and by those
    // names the new files would look like leftovers.
    for (const asset of old) await api.remove(asset);
    after = await api.assets(release);
  } catch (error) {
    log(`changing places failed, trying to finish it: ${error.message}`);
    await sleep(10_000);
    after = await settle(api, release, log);
  }
  for (let attempt = 1; ; attempt++) {
    const wrong = wrongFiles(after, names, fresh);
    if (!wrong) return after;
    if (attempt >= 5) throw new Error(wrong);
    await sleep(3000);
    after = await api.assets(release);
  }
}

/** What is not as it should be after a publish, or undefined. */
function wrongFiles(assets, names, fresh) {
  for (const name of names) {
    const asset = assets.find((a) => a.name === name);
    if (!whole(asset) || asset.id !== fresh.get(name).id) return `${name} on the release is not the new one`;
  }
  const lost = FILES.filter((name) => !assets.some((asset) => asset.name === name));
  return lost.length ? `missing on the release: ${lost.join(', ')}` : undefined;
}

/** Reads the files as a player does, by their public address. GitHub gets a moment to notice the new names. */
export async function checkPublic(repository, files, { sleep = wait, ...options } = {}) {
  for (const [name, body] of files) {
    for (let attempt = 1; ; attempt++) {
      const answer = await request(`https://github.com/${repository}/releases/download/${TAG}/${name}`, {}, { sleep, ...options });
      if (answer.status === 200 && digest(answer.body) === digest(body)) break;
      if (attempt >= 5) {
        throw new Error(`${name} is on the release, but its public address gives `
          + (answer.status === 200 ? 'another copy' : `HTTP ${answer.status}`));
      }
      await sleep(3000);
    }
  }
}

async function main(command) {
  const repository = process.env.GITHUB_REPOSITORY || 'Maltenn/SkyblockUltimate-Data';
  const token = process.env.GH_TOKEN;
  if (command === 'download') {
    // Without a token only look: repairing needs write access.
    const files = await download(github(repository, token), { repair: Boolean(token) });
    rmSync('dist/published', { recursive: true, force: true });
    mkdirSync('dist/published', { recursive: true });
    for (const [name, body] of files) writeFileSync(`dist/published/${name}`, body);
    console.log(`${files.size} published files downloaded`);
  } else if (command === 'publish') {
    if (!token) throw new Error('GH_TOKEN is not set');
    const files = new Map(FILES.filter((name) => existsSync(`dist/${name}`)).map((name) => [name, readFileSync(`dist/${name}`)]));
    await publish(github(repository, token), files);
    await checkPublic(repository, files);
    console.log(`published ${[...files.keys()].join(', ')}`);
  } else {
    throw new Error('usage: node tools/prices-release.mjs download|publish');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv[2]).catch(fail);
