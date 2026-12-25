// Tests for the data tools: run with npm test.
import assert from 'node:assert/strict';
import Ajv2020 from 'ajv/dist/2020.js';
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { build } from './build.mjs';
import { MOD_PUBLIC_KEYS, publishState, rangeIsValid, rangesOverlap } from './lib.mjs';
import { targetHits, validate } from './validate.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');

function copyRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'sbu-data-'));
  cpSync(join(repo, 'schemas'), join(dir, 'schemas'), { recursive: true });
  cpSync(join(repo, 'datasets'), join(dir, 'datasets'), { recursive: true });
  return dir;
}

function edit(dir, path, change) {
  const file = join(dir, path);
  const json = JSON.parse(readFileSync(file, 'utf8'));
  change(json);
  writeFileSync(file, JSON.stringify(json));
}

test('the committed data is valid', () => {
  assert.deepEqual(validate(repo).problems, []);
});

test('a duplicate island id is rejected', () => {
  const dir = copyRepo();
  edit(dir, 'datasets/islands/v1/islands.json', (j) => j.islands.push({ ...j.islands[0], modes: ['other'] }));
  assert.match(validate(dir).problems.join('\n'), /used twice/);
});

test('a notice with a colour code is rejected', () => {
  const dir = copyRepo();
  edit(dir, 'datasets/notices/v1/notices.json', (j) =>
    j.notices.push({ id: 'n', severity: 'info', title: 'Hi', text: '§cRed' }));
  assert.ok(validate(dir).problems.length > 0);
});

test('a kill switch cannot carry unknown fields such as enable', () => {
  const dir = copyRepo();
  edit(dir, 'datasets/killswitch/v1/killswitch.json', (j) => j.entries.push(
    { id: 'k', kind: 'feature', target: 'garden.*', reason: 'Test', issued: '2026-12-14', enable: true }));
  assert.match(validate(dir).problems.join('\n'), /additional properties/);
});

test('two overrides of one key for overlapping versions are rejected', () => {
  const dir = copyRepo();
  const o = { key: 'a.b', regex: 'x', groups: [], examples: ['x'], reason: 'test' };
  edit(dir, 'datasets/patterns/v1/overrides.json', (j) => j.overrides.push(
    { ...o, modVersions: { until: '0.3.0' } }, { ...o, modVersions: { since: '0.2.0' } }));
  assert.match(validate(dir).problems.join('\n'), /same mod version/);
});

test('version ranges overlap as documented', () => {
  assert.equal(rangesOverlap({ until: '0.2.0' }, { since: '0.2.0' }), false);
  assert.equal(rangesOverlap({ until: '0.2.1' }, { since: '0.2.0' }), true);
  assert.equal(rangesOverlap({}, { since: '9.0.0' }), true);
});

test('versions with a suffix follow the mod: SemVer order, and an end without one comes before its pre-releases', () => {
  // Old mods read both as 0.1.0, so these two entries both miss them, and new mods meet at alpha 7: no overlap.
  assert.equal(rangesOverlap({ until: '0.1.0-alpha.7' }, { since: '0.1.0-alpha.7' }), false);
  assert.equal(rangesOverlap({ until: '0.1.0-alpha.10' }, { since: '0.1.0-alpha.9' }), true);
  assert.equal(rangesOverlap({ until: '0.1.0-alpha.7' }, { since: '0.1.0', until: '0.1.1' }), true);
  assert.equal(rangesOverlap({ until: '0.1.0-alpha.9' }, { since: '0.1.0-alpha.10' }), false);
});

test('a range inside one number is refused, because released alphas would drop the whole file', () => {
  assert.equal(rangeIsValid({ since: '0.1.0-alpha.3', until: '0.1.0-alpha.5' }), false);
  assert.equal(rangeIsValid({ since: '0.1.0', until: '0.1.0-alpha.5' }), false);
  assert.equal(rangeIsValid({ since: '0.1.0-zzz', until: '0.1.1' }), true);
});

test('the schema takes a suffix the mod can read and no other', () => {
  const problems = (until) => {
    const dir = copyRepo();
    edit(dir, 'datasets/killswitch/v1/killswitch.json', (j) => j.entries.push(
      { id: 'k', kind: 'feature', target: 'garden.timer', reason: 'Test', issued: '2026-12-14', modVersions: { until } }));
    return validate(dir).problems;
  };
  assert.deepEqual(problems('0.1.0-alpha.7'), []);
  for (const bad of ['0.1.0-alpha.05', '0.1.0-my_build', '0.1.0-', '0.1.0+x']) assert.ok(problems(bad).length > 0, bad);
});

test('the build packs every file and signs the index', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const out = build(repo, { sequence: 7, commit: 'abcdef1', published: '2026-12-14T00:00:00Z', signingKeyPem: pem });
  const packed = JSON.parse(gunzipSync(out.bundle).toString('utf8'));
  assert.equal(packed.sequence, 7);
  assert.ok(packed.files['datasets/islands/v1/islands.json']);
  assert.equal(out.index.bundle.size, out.bundle.length);
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const key = createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' });
  assert.ok(verify(null, out.indexBytes, key, Buffer.from(out.signature.trim(), 'base64')));
});

// --- What the mod refuses must not pass here. The mod drops the WHOLE data set when one entry is
// bad (GameDataParser), so one slip in the kill switch would leave every kill unread.

const KILL = { id: 'k', kind: 'feature', target: 'garden.timer', reason: 'Test', issued: '2026-12-14' };
const NOTICE = { id: 'n', severity: 'info', title: 'Hi', text: 'Hello' };
const OVERRIDE = { key: 'a.b', regex: 'x', groups: [], examples: ['x'], reason: 'test' };

function problemsWith(dataset, change) {
  const files = { killswitch: 'killswitch', notices: 'notices', patterns: 'overrides', islands: 'islands' };
  const dir = copyRepo();
  edit(dir, `datasets/${dataset}/v1/${files[dataset]}.json`, change);
  return validate(dir).problems.join('\n');
}

test('the entries used in the tests below are fine as they are', () => {
  assert.equal(problemsWith('killswitch', (j) => j.entries.push(KILL)), '');
  assert.equal(problemsWith('notices', (j) => j.notices.push({ ...NOTICE, expires: '2028-02-29' })), '');
  assert.equal(problemsWith('patterns', (j) => j.overrides.push(OVERRIDE)), '');
});

test('a date that does not exist is rejected', () => {
  for (const date of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-04-31', '2027-02-29', '2100-02-29']) {
    assert.match(problemsWith('killswitch', (j) => j.entries.push({ ...KILL, issued: date })), /not a real date/, date);
    assert.match(problemsWith('notices', (j) => j.notices.push({ ...NOTICE, expires: date })), /not a real date/, date);
  }
});

test('text length is counted as Java counts it', () => {
  // One emoji is one character for JSON Schema and two for Java's String.length().
  assert.match(problemsWith('notices', (j) => j.notices.push({ ...NOTICE, title: '\u{1F600}'.repeat(41) })), /80 characters/);
  assert.equal(problemsWith('notices', (j) => j.notices.push({ ...NOTICE, title: '\u{1F600}'.repeat(40) })), '');
  assert.match(problemsWith('killswitch', (j) => j.entries.push({ ...KILL, reason: '\u{1F600}'.repeat(151) })), /300 characters/);
});

test('a link in text for players is rejected', () => {
  for (const text of ['Get it at https://example.com', 'See www.example', 'Visit example.com now']) {
    assert.match(problemsWith('notices', (j) => j.notices.push({ ...NOTICE, text })), /link/, text);
    assert.match(problemsWith('killswitch', (j) => j.entries.push({ ...KILL, reason: text })), /link/, text);
  }
  assert.equal(problemsWith('notices', (j) => j.notices.push({ ...NOTICE, text: 'Version 0.1.0 is broken. Use /sbu update.' })), '');
});

test('a key written twice in one object is rejected', () => {
  // JSON.parse keeps the last one without a word: here the first kill would be lost.
  const dir = copyRepo();
  const kill = JSON.stringify(KILL);
  writeFileSync(join(dir, 'datasets/killswitch/v1/killswitch.json'),
    `{"schema":1,"entries":[${kill}],"entries":[${kill.replace('"k"', '"k2"')}]}`);
  assert.match(validate(dir).problems.join('\n'), /"entries" is written twice/);
  writeFileSync(join(dir, 'datasets/killswitch/v1/killswitch.json'),
    `{"schema":1,"entries":[${kill.replace('"reason":"Test"', '"reason":"a \\"id\\": {", "re\\u0061son":"b"')}]}`);
  assert.match(validate(dir).problems.join('\n'), /"reason" is written twice/);
});

test('a file name the mod skips is rejected', () => {
  const dir = copyRepo();
  cpSync(join(dir, 'datasets/killswitch/v1/killswitch.json'), join(dir, 'datasets/killswitch/v1/kill switch.json'));
  assert.match(validate(dir).problems.join('\n'), /kill switch\.json: the mod only reads/);
});

test('a data set that lost its last file is rejected', () => {
  // The mod keeps its previous copy of a missing data set, so old kills could never be lifted.
  const dir = copyRepo();
  rmSync(join(dir, 'datasets/killswitch'), { recursive: true });
  assert.match(validate(dir).problems.join('\n'), /datasets\/killswitch\/v1: no data file/);
});

test('a range between two alphas of one number is rejected, because released mods ignore suffixes', () => {
  // To the mod 0.1.0-alpha.20 and 0.1.0-alpha.21 are both 0.1.0. A range between them would be empty,
  // which makes the mod refuse the whole data set.
  const modVersions = { since: '0.1.0-alpha.20', until: '0.1.0-alpha.21' };
  assert.match(problemsWith('killswitch', (j) => j.entries.push({ ...KILL, modVersions })), /higher major.minor.patch/);
  assert.match(problemsWith('killswitch', (j) => j.entries.push({ ...KILL, modVersions: { since: '0.1.0', until: '0.1.0' } })),
    /higher major.minor.patch/);
});

test('a kill switch target can never be everything', () => {
  for (const target of ['*', '.*', '', 'garden.', 'garden*', 'Garden.*']) {
    assert.notEqual(problemsWith('killswitch', (j) => j.entries.push({ ...KILL, target })), '', target);
  }
});

test('islands of the first release keep their id and modes', () => {
  // Saved waypoints, quests and features of released mods use these ids. Add islands, never rename one.
  const first = { private_island: 'dynamic', hub: 'hub', garden: 'garden', farming_islands: 'farming_1',
    the_park: 'foraging_1', galatea: 'foraging_2', torrhus_canyon: 'foraging_3', gold_mine: 'mining_1',
    deep_caverns: 'mining_2', dwarven_mines: 'mining_3', crystal_hollows: 'crystal_hollows',
    glacite_mineshafts: 'mineshaft', spiders_den: 'combat_1', the_end: 'combat_3', crimson_isle: 'crimson_isle',
    kuudras_hollow: 'kuudra', backwater_bayou: 'fishing_1', dungeon_hub: 'dungeon_hub', dungeon: 'dungeon',
    jerrys_workshop: 'winter', the_rift: 'rift', dark_auction: 'dark_auction', safari: 'safari',
    lotus_atoll: 'lotus_atoll' };
  const { islands } = JSON.parse(readFileSync(join(repo, 'datasets/islands/v1/islands.json'), 'utf8'));
  for (const [id, mode] of Object.entries(first)) {
    assert.ok(islands.find((i) => i.id === id)?.modes.includes(mode), `${id} lost its id or its mode ${mode}`);
  }
});

test('a confirmed island names the recording that shows it', () => {
  const { islands } = JSON.parse(readFileSync(join(repo, 'datasets/islands/v1/islands.json'), 'utf8'));
  for (const i of islands.filter((i) => i.confirmed)) assert.match(i.source ?? '', /recording 2026-\d\d-\d\d-/, i.id);
});

test('names are compared with a copy of the mod', () => {
  const mod = mkdtempSync(join(tmpdir(), 'sbu-mod-'));
  mkdirSync(join(mod, 'features/garden/src/main/java'), { recursive: true });
  writeFileSync(join(mod, 'features/garden/src/main/java/A.java'),
    '@RegisterFeature(id = "garden.timer") class A { static final TextPattern P = TextPattern.anchored("chat.garden.hi", "x"); }');
  mkdirSync(join(mod, 'docs'));
  writeFileSync(join(mod, 'docs/game-state.md'), '| `chat.garden.built` | verified |');
  const dir = copyRepo();
  edit(dir, 'datasets/killswitch/v1/killswitch.json', (j) => j.entries.push(
    KILL, { ...KILL, id: 'k2', target: 'gardn.*' }, { ...KILL, id: 'k3', kind: 'pattern', target: 'chat.garden.*' }));
  edit(dir, 'datasets/patterns/v1/overrides.json', (j) => j.overrides.push(OVERRIDE));
  const hits = Object.fromEntries(targetHits(validate(dir).files, mod).map((h) => [h.name, h.hits.length]));
  assert.deepEqual(hits, { 'garden.timer': 1, 'gardn.*': 0, 'chat.garden.*': 2, 'a.b': 0 });
});

// --- Publishing ---

test('the build refuses a key that no released mod trusts', () => {
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => build(repo, { sequence: 7, commit: 'abcdef1', published: 'now', signingKeyPem: pem,
    trustedKeys: MOD_PUBLIC_KEYS }), /no released mod trusts/);
  const pair = generateKeyPairSync('ed25519');
  const trusted = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  assert.ok(build(repo, { sequence: 7, commit: 'abcdef1', published: 'now', trustedKeys: [trusted],
    signingKeyPem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) }).signature);
});

test('the build refuses a bundle larger than the mod downloads', () => {
  const dir = copyRepo();
  // Text that does not compress: 5 files of about 500 KB stay under the unpacked limit of 4 MiB.
  let n = 0;
  const noise = (length) => {
    let out = '';
    while (out.length < length) out += createHash('sha512').update(String(n++)).digest('base64');
    return out.slice(0, length);
  };
  for (let f = 0; f < 7; f++) {
    const overrides = Array.from({ length: 100 }, (_, i) => ({ ...OVERRIDE, key: `a${f}.b${i}`,
      examples: Array.from({ length: 9 }, () => noise(500)) }));
    writeFileSync(join(dir, `datasets/patterns/v1/big${f}.json`), JSON.stringify({ schema: 1, overrides }));
  }
  assert.throws(() => build(dir, { sequence: 1, commit: 'local', published: 'now' }), /packed bundle is \d+ bytes/);
});

test('the index matches its schema', () => {
  const ajv = new Ajv2020({ strict: true });
  const { index } = build(repo, { sequence: 7, commit: 'abcdef1', published: '2026-12-14T00:00:00Z' });
  const check = ajv.compile(JSON.parse(readFileSync(join(repo, 'schemas/index.v1.schema.json'), 'utf8')));
  assert.ok(check(index), JSON.stringify(check.errors));
});

test('only a higher sequence is published, and a repeated run does nothing', () => {
  const releases = [
    { tag: 'prices', draft: false, body: 'x' },
    { tag: 'data-9', draft: false, body: 'Data from commit aaaaaaa' },
    { tag: 'data-10', draft: false, body: 'Data from commit bbbbbbb' },
    { tag: 'data-12', draft: true, body: 'left over from a broken upload' },
  ];
  assert.equal(publishState(11, 'ccccccc', releases), 'publish');
  assert.equal(publishState(12, 'ccccccc', releases), 'publish');
  assert.equal(publishState(10, 'bbbbbbb', releases), 'done');
  // An older run started again would become "latest" and hide newer kills from new players.
  assert.throws(() => publishState(9, 'aaaaaaa', releases), /data-10 is already published/);
  // Same number, other commit: main was rewritten.
  assert.throws(() => publishState(10, 'ccccccc', releases), /data-10 is already published/);
  assert.equal(publishState(1, 'aaaaaaa', []), 'publish');
});

// --- Pattern check in Java. Needs Java and Gson: CI sets GSON_JAR (see validate.yml).

const gson = process.env.GSON_JAR;

function checkPatterns(override) {
  const dir = copyRepo();
  edit(dir, 'datasets/patterns/v1/overrides.json', (j) => j.overrides.push({ ...OVERRIDE, ...override }));
  const run = spawnSync('java', ['-cp', gson, join(repo, 'tools/CheckPatterns.java')], { cwd: dir, encoding: 'utf8' });
  return { status: run.status, output: run.stdout + run.stderr };
}

test('Java accepts a good pattern and rejects a wrong one', { skip: !gson && 'GSON_JAR is not set' }, () => {
  const good = { regex: 'You found (?<count>[0-9,]+) (?<item>.+)!', groups: ['item', 'count'], examples: ['You found 1,024 Wheat Seeds!'] };
  assert.equal(checkPatterns(good).status, 0, checkPatterns(good).output);
  assert.match(checkPatterns({ ...good, groups: ['item'] }).output, /groups lists/);
  assert.match(checkPatterns({ ...good, examples: ['You lost 3 Wheat!'] }).output, /does not match its example/);
  assert.match(checkPatterns({ regex: '(' }).output, /not a valid Java expression/);
});

test('Java rejects a pattern that makes the game stutter', { skip: !gson && 'GSON_JAR is not set' }, () => {
  const slow = { regex: 'Loot: .*.*.*.*!', examples: ['Loot: wheat seeds!'] };
  const result = checkPatterns(slow);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /too slow/);
});
