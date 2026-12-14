// Shared helpers for the data tools. Plain Node, one dependency (ajv) for JSON Schema.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Data sets the repository may contain, and the array field that holds their entries. */
export const DATASETS = {
  islands: 'islands',
  patterns: 'overrides',
  killswitch: 'entries',
  notices: 'notices',
};

/** Per-file and whole-bundle size limits, the same as the mod enforces (core/data/DataLimits). */
export const MAX_FILE_BYTES = 512 * 1024;
export const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;

/**
 * Lists every data file as { path, dataset, version, json }. path uses forward slashes and is
 * relative to the repository root, for example datasets/islands/v1/islands.json.
 */
export function readDatasets(root) {
  const files = [];
  const problems = [];
  const base = join(root, 'datasets');
  for (const dataset of readdirSync(base).sort()) {
    if (!(dataset in DATASETS)) {
      problems.push(`datasets/${dataset}: unknown data set (known: ${Object.keys(DATASETS).join(', ')})`);
      continue;
    }
    for (const versionDir of readdirSync(join(base, dataset)).sort()) {
      const match = /^v([1-9][0-9]*)$/.exec(versionDir);
      if (!match) {
        problems.push(`datasets/${dataset}/${versionDir}: folder must be named v<number>`);
        continue;
      }
      for (const name of readdirSync(join(base, dataset, versionDir)).sort()) {
        const full = join(base, dataset, versionDir, name);
        const path = relative(root, full).split(sep).join('/');
        if (!name.endsWith('.json') || !statSync(full).isFile()) {
          problems.push(`${path}: only .json files belong in a data set folder`);
          continue;
        }
        const bytes = readFileSync(full);
        if (bytes.length > MAX_FILE_BYTES) {
          problems.push(`${path}: ${bytes.length} bytes, limit ${MAX_FILE_BYTES}`);
          continue;
        }
        try {
          files.push({ path, dataset, version: Number(match[1]), json: JSON.parse(bytes.toString('utf8')) });
        } catch (e) {
          problems.push(`${path}: not valid JSON: ${e.message}`);
        }
      }
    }
  }
  return { files, problems };
}

/** Parses "1.2.3" (a -suffix is ignored) into a comparable array. */
export function parseVersion(text) {
  const m = /^([0-9]+)\.([0-9]+)\.([0-9]+)/.exec(text);
  if (!m) throw new Error(`not a version: ${text}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** True if two modVersions ranges (since inclusive, until exclusive) share any version. */
export function rangesOverlap(a = {}, b = {}) {
  const lo = [a.since, b.since].filter(Boolean).map(parseVersion).sort(compare).pop() ?? [0, 0, 0];
  const highs = [a.until, b.until].filter(Boolean).map(parseVersion).sort(compare);
  return highs.length === 0 || compare(lo, highs[0]) < 0;
}

/** False if the range can never match (until not above since). */
export function rangeIsValid(r = {}) {
  return !(r.since && r.until) || compare(parseVersion(r.since), parseVersion(r.until)) < 0;
}
