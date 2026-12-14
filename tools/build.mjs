// Builds what the mod downloads, into dist/:
//   bundle.json.gz   every data file, packed: { format, sequence, files: { path: content } }
//   index.json       sequence, commit, sha256 and size of the bundle, data set versions
//   index.json.sig   Ed25519 signature of the exact bytes of index.json (base64), if a key is set
// The key is read from the SBU_DATA_SIGNING_KEY environment variable (PEM, PKCS#8).
// Usage: node tools/build.mjs [--sequence N] [--commit SHA]
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MAX_BUNDLE_BYTES } from './lib.mjs';
import { validate } from './validate.mjs';

export function build(root, { sequence, commit, published, signingKeyPem }) {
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
  const result = build(root, {
    sequence,
    commit: arg('--commit', 'local'),
    published: new Date().toISOString(),
    signingKeyPem: process.env.SBU_DATA_SIGNING_KEY || null,
  });
  const out = join(root, 'dist');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'bundle.json.gz'), result.bundle);
  writeFileSync(join(out, 'index.json'), result.indexBytes);
  if (result.signature) writeFileSync(join(out, 'index.json.sig'), result.signature);
  console.log(`Built sequence ${sequence}: ${result.bundle.length} bytes, ` +
    (result.signature ? 'signed.' : 'NOT signed (SBU_DATA_SIGNING_KEY is not set).'));
}
