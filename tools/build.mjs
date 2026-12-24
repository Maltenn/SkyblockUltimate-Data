// Builds what the mod downloads, into dist/:
//   bundle.json.gz   every data file, packed: { format, sequence, files: { path: content } }
//   index.json       sequence, commit, sha256 and size of the bundle, data set versions
//   index.json.sig   Ed25519 signature of the exact bytes of index.json (base64), if a key is set
// The key is read from the SBU_DATA_SIGNING_KEY environment variable (PEM, PKCS#8).
// Usage: node tools/build.mjs [--sequence N] [--commit SHA] [--any-key] [--releases FILE]
//   --any-key    sign with a key that released mods do not trust (only for a local test)
//   --releases   one JSON object { tag, draft, body } per line, the releases on GitHub: refuse a number
//                that is not new, and tell the workflow whether there is anything to publish
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MAX_BUNDLE_BYTES, MAX_BUNDLE_DOWNLOAD, MOD_PUBLIC_KEYS, publishState } from './lib.mjs';
import { validate } from './validate.mjs';

export function build(root, { sequence, commit, published, signingKeyPem, trustedKeys }) {
  const { files, problems } = validate(root);
  if (problems.length) throw new Error(`data is invalid, run npm run validate:\n${problems.join('\n')}`);

  const packed = { format: 1, sequence, files: {} };
  const datasets = {};
  for (const file of files) {
    packed.files[file.path] = file.json;
    datasets[file.dataset] = [...new Set([...(datasets[file.dataset] ?? []), file.version])].sort();
  }
  const raw = Buffer.from(JSON.stringify(packed), 'utf8');
  if (raw.length > MAX_BUNDLE_BYTES) throw new Error(`bundle is ${raw.length} bytes, limit ${MAX_BUNDLE_BYTES}`);
  const bundle = gzipSync(raw, { level: 9 });
  if (bundle.length > MAX_BUNDLE_DOWNLOAD) {
    throw new Error(`packed bundle is ${bundle.length} bytes, the mod downloads at most ${MAX_BUNDLE_DOWNLOAD}`);
  }

  const index = {
    format: 1,
    sequence,
    published,
    commit,
    bundle: { name: 'bundle.json.gz', sha256: createHash('sha256').update(bundle).digest('hex'), size: bundle.length },
    datasets,
  };
  const indexBytes = Buffer.from(JSON.stringify(index, null, 2) + '\n', 'utf8');
  const signature = signingKeyPem
    ? sign(null, indexBytes, createPrivateKey(signingKeyPem)).toString('base64') + '\n'
    : null;
  if (signature && trustedKeys) {
    // The same check the mod makes. A wrong secret must fail here, not on every player's PC.
    const trusted = trustedKeys.some((key) => verify(null, indexBytes,
      createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }),
      Buffer.from(signature.trim(), 'base64')));
    if (!trusted) throw new Error('the signing key is one no released mod trusts (MOD_PUBLIC_KEYS in tools/lib.mjs)');
  }
  return { bundle, indexBytes, signature, index };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : fallback;
  };
  const sequence = Number(arg('--sequence', '1'));
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('--sequence must be a positive integer');
  const commit = arg('--commit', 'local');
  const releases = arg('--releases', null);
  if (releases) {
    const lines = readFileSync(releases, 'utf8').split('\n').filter(Boolean);
    const state = publishState(sequence, commit, lines.map((line) => JSON.parse(line)));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `state=${state}\n`);
    if (state === 'done') {
      console.log(`data-${sequence} is already published from this commit; nothing to do.`);
      process.exit(0);
    }
  }
  const result = build(root, {
    sequence,
    commit,
    published: new Date().toISOString(),
    signingKeyPem: process.env.SBU_DATA_SIGNING_KEY || null,
    trustedKeys: process.argv.includes('--any-key') ? null : MOD_PUBLIC_KEYS,
  });
  const out = join(root, 'dist');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'bundle.json.gz'), result.bundle);
  writeFileSync(join(out, 'index.json'), result.indexBytes);
  if (result.signature) writeFileSync(join(out, 'index.json.sig'), result.signature);
  console.log(`Built sequence ${sequence}: ${result.bundle.length} bytes, ` +
    (result.signature ? 'signed.' : 'NOT signed (SBU_DATA_SIGNING_KEY is not set).'));
}
