// Tests for the data tools: run with npm test.
import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { build } from './build.mjs';
import { rangesOverlap } from './lib.mjs';
import { validate } from './validate.mjs';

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
