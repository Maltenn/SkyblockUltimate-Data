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
/** Largest packed bundle the mod downloads (DataLimits.MAX_BUNDLE_DOWNLOAD). */
export const MAX_BUNDLE_DOWNLOAD = 2 * 1024 * 1024;

/**
 * Public keys that released mods trust (data-keys.txt in the mod; not secret). Publishing with any
 * other key gives players data that every mod refuses. New key: add it here only after a mod
 * release that trusts it.
 */
export const MOD_PUBLIC_KEYS = [
  'MCowBQYDK2VwAyEA+r+T+L9NKerx1aKchgPkf9YwQsoxnaH3CYngnwh94Z0=', // key 1, 2026-12-14
];

/** File names the mod reads (GameDataParser.PATH). It skips any other file without a word. */
const FILE_NAME = /^[A-Za-z0-9_.-]+\.json$/;

/**
 * Lists every data file as { path, dataset, version, json }. path uses forward slashes and is
 * relative to the repository root, for example datasets/islands/v1/islands.json.
 */
export function readDatasets(root) {
  const files = [];
  const problems = [];
  const base = join(root, 'datasets');
  for (const dataset of Object.keys(DATASETS)) {
    // Without a file the mod keeps its previous copy, so for example an old kill could never be lifted.
    let names = [];
    try {
      names = readdirSync(join(base, dataset, 'v1'));
    } catch {
      // no folder: reported below
    }
    if (!names.length) problems.push(`datasets/${dataset}/v1: no data file; keep one with an empty list`);
  }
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
        if (!FILE_NAME.test(name)) {
          problems.push(`${path}: the mod only reads file names made of A-Z a-z 0-9 _ . -`);
          continue;
        }
        const bytes = readFileSync(full);
        if (bytes.length > MAX_FILE_BYTES) {
          problems.push(`${path}: ${bytes.length} bytes, limit ${MAX_FILE_BYTES}`);
          continue;
        }
        try {
          const text = bytes.toString('utf8');
          files.push({ path, dataset, version: Number(match[1]), json: JSON.parse(text) });
          for (const key of duplicateKeys(text)) {
            problems.push(`${path}: "${key}" is written twice in one object; only the last one would count`);
          }
        } catch (e) {
          problems.push(`${path}: not valid JSON: ${e.message}`);
        }
      }
    }
  }
  return { files, problems };
}

/** Keys that appear twice in one object of this (valid) JSON text. JSON.parse drops the first silently. */
export function duplicateKeys(text) {
  const found = [];
  const open = []; // one set of seen keys per open object or array
  for (const [token, string, colon] of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}[\]]/g)) {
    if (token === '{' || token === '[') open.push(new Set());
    else if (token === '}' || token === ']') open.pop();
    else if (colon) {
      const key = JSON.parse(string);
      if (open.at(-1).has(key)) found.push(key);
      open.at(-1).add(key);
    }
  }
  return found;
}

/** True for a YYYY-MM-DD day that exists. The mod refuses a data set with a day like 2026-02-30. */
export function isRealDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const [year, month, day] = m.slice(1).map(Number);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= (days[month - 1] ?? 0);
}

/**
 * What to do with this build, given the releases on GitHub as { tag, draft, body }: 'publish', or
 * 'done' if this very commit is out already (a run started again). Throws if its number is not above
 * the newest release: it would become "latest", and players would miss newer data, or never see
 * this one. That happens when an older run is started again, or after a force-push on main.
 */
export function publishState(sequence, commit, releases) {
  const published = releases
    .filter((r) => !r.draft && /^data-[0-9]+$/.test(r.tag))
    .map((r) => ({ ...r, sequence: Number(r.tag.slice(5)) }))
    .sort((a, b) => b.sequence - a.sequence);
  const newest = published[0];
  if (!newest || sequence > newest.sequence) return 'publish';
  if (sequence === newest.sequence && (newest.body ?? '').includes(commit)) return 'done';
  throw new Error(`${newest.tag} is already published; refusing to publish data-${sequence} from ${commit}`);
}

/** Parses "1.2.3" or "1.2.3-alpha.4" into { numbers, suffix }; suffix is [] without one. */
export function parseVersion(text) {
  const m = /^([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9A-Za-z.-]+))?$/.exec(text);
  if (!m) throw new Error(`not a version: ${text}`);
  return { numbers: [Number(m[1]), Number(m[2]), Number(m[3])], suffix: m[4]?.split('.') ?? [] };
}

/** By major.minor.patch alone, as mods up to 0.1.0-alpha.21 compare. */
function byNumbers(a, b) {
  for (let i = 0; i < 3; i++) if (a.numbers[i] !== b.numbers[i]) return a.numbers[i] - b.numbers[i];
  return 0;
}

/** SemVer order, except that an end without suffix stands before all pre-releases of its number (the mod's VersionRange). */
function bySuffixToo(a, b) {
  const numbers = byNumbers(a, b);
  if (numbers !== 0) return numbers;
  for (let i = 0; i < Math.min(a.suffix.length, b.suffix.length); i++) {
    const [x, y] = [a.suffix[i], b.suffix[i]];
    if (x === y) continue;
    const [nx, ny] = [/^[0-9]+$/.test(x), /^[0-9]+$/.test(y)];
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return a.suffix.length - b.suffix.length;
}

const ZERO = { numbers: [0, 0, 0], suffix: [] };

/** True if two modVersions ranges (since inclusive, until exclusive) share any version, for new mods or for old ones. */
export function rangesOverlap(a = {}, b = {}) {
  return [byNumbers, bySuffixToo].some((compare) => {
    const lo = [a.since, b.since].filter(Boolean).map(parseVersion).sort(compare).pop() ?? ZERO;
    const highs = [a.until, b.until].filter(Boolean).map(parseVersion).sort(compare);
    return highs.length === 0 || compare(lo, highs[0]) < 0;
  });
}

/**
 * False if the range can never match. By the numbers alone: mods up to 0.1.0-alpha.21 ignore suffixes, and one range
 * whose two ends have the same number makes them refuse the whole file, every other kill switch in it included.
 */
export function rangeIsValid(r = {}) {
  return !(r.since && r.until) || byNumbers(parseVersion(r.since), parseVersion(r.until)) < 0;
}
