// Validates every data file: JSON Schema, then rules a schema cannot express (unique ids across
// files, version ranges, folder version = file version). Exit code 1 on any problem.
// Regular expressions are checked separately with Java (tools/CheckPatterns.java), because the
// mod runs them with Java's regex engine, which differs from JavaScript's.
// Everything the mod refuses (core/data/GameDataParser.java) must fail here: the mod drops a whole
// data set when one of its entries is bad.
//
//   node tools/validate.mjs [--mod ../SkyblockUltimate]
// With a copy of the mod's repository it also shows what each kill switch target and pattern key
// hits there. A wrong name is only a warning: an entry may be meant for an older mod version.
import Ajv2020 from 'ajv/dist/2020.js';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATASETS, isRealDate, rangeIsValid, rangesOverlap, readDatasets } from './lib.mjs';

/** What the mod takes for a link in player text (GameDataParser.URL). Notices must never send players anywhere. */
const LINK = /:\/\/|\bwww\.|\b[a-z0-9-]+\.[a-z]{2,}\b/i;

/**
 * Longest texts, counted as Java's String.length() does. JSON Schema counts an emoji as one
 * character, Java as two, so a text could pass the schema and still be refused by the mod.
 */
const MAX_LENGTH = { name: 300, areas: 300, reason: 300, title: 80, text: 300, regex: 1000, examples: 512 };

/** Rules for single entries that a schema cannot express. */
function entryProblems(entry) {
  const problems = [];
  for (const [field, max] of Object.entries(MAX_LENGTH)) {
    for (const value of [entry[field] ?? []].flat()) {
      if (value.length > max) problems.push(`${field} is longer than ${max} characters (an emoji counts as two)`);
    }
  }
  for (const field of ['issued', 'expires']) {
    if (entry[field] && !isRealDate(entry[field])) problems.push(`${field}: ${entry[field]} is not a real date`);
  }
  return problems;
}

export function validate(root) {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  for (const name of readdirSync(join(root, 'schemas'))) {
    ajv.addSchema(JSON.parse(readFileSync(join(root, 'schemas', name), 'utf8')), name);
  }
  const { files, problems } = readDatasets(root);
  const entriesByDataset = new Map();

  for (const file of files) {
    const schemaName = `${file.dataset}.v${file.version}.schema.json`;
    const check = ajv.getSchema(schemaName);
    if (!check) {
      problems.push(`${file.path}: no schema ${schemaName} in schemas/`);
      continue;
    }
    if (!check(file.json)) {
      for (const e of check.errors) problems.push(`${file.path}${e.instancePath}: ${e.message}`);
      continue;
    }
    const key = `${file.dataset}/v${file.version}`;
    const list = entriesByDataset.get(key) ?? [];
    for (const entry of file.json[DATASETS[file.dataset]]) list.push({ entry, path: file.path });
    entriesByDataset.set(key, list);
  }

  for (const [key, list] of entriesByDataset) {
    const dataset = key.split('/')[0];
    const seen = new Map();
    const modes = new Map();
    for (const { entry, path } of list) {
      if (entry.modVersions && !rangeIsValid(entry.modVersions)) {
        problems.push(`${path}: ${entry.id ?? entry.key}: modVersions.until must have a higher major.minor.patch than since (older mods ignore the suffix)`);
      }
      for (const problem of entryProblems(entry)) problems.push(`${path}: ${entry.id ?? entry.key}: ${problem}`);
      if (dataset === 'notices' || dataset === 'killswitch') {
        for (const field of ['title', 'text', 'reason']) {
          if (LINK.test(entry[field] ?? '')) problems.push(`${path}: ${entry.id}: ${field} has a link; players see it as plain text`);
        }
      }
      if (dataset === 'patterns') {
        // Several overrides of one key are fine if their version ranges do not overlap.
        for (const other of seen.get(entry.key) ?? []) {
          if (rangesOverlap(entry.modVersions, other.entry.modVersions)) {
            problems.push(`${path}: two overrides of ${entry.key} apply to the same mod version (also in ${other.path})`);
          }
        }
        seen.set(entry.key, [...(seen.get(entry.key) ?? []), { entry, path }]);
        continue;
      }
      if (seen.has(entry.id)) problems.push(`${path}: id ${entry.id} is used twice (also in ${seen.get(entry.id)})`);
      seen.set(entry.id, path);
      if (dataset === 'islands') {
        for (const mode of entry.modes) {
          if (modes.has(mode)) problems.push(`${path}: mode ${mode} belongs to ${modes.get(mode)} and ${entry.id}`);
          modes.set(mode, entry.id);
        }
      }
    }
  }
  return { files, problems };
}

/**
 * Compares kill switch targets and pattern keys with the names in a copy of the mod's repository.
 * Reads its text only: features from @RegisterFeature, patterns from TextPattern and the list in
 * docs/game-state.md. Returns { name, kind, hits } for each entry.
 */
export function targetHits(files, modRoot) {
  const names = { feature: new Set(), pattern: new Set() };
  const collect = (text, kind, regex) => {
    for (const m of text.matchAll(regex)) names[kind].add(m[1]);
  };
  for (const name of readdirSync(modRoot, { recursive: true })) {
    if (!name.endsWith('.java') || !/[\\/]src[\\/]main[\\/]/.test(name)) continue;
    const text = readFileSync(join(modRoot, name), 'utf8');
    collect(text, 'feature', /@RegisterFeature\(\s*id = "([^"]+)"/g);
    collect(text, 'pattern', /TextPattern\s*\.(?:of|anchored)\(\s*"([^"]+)"/g);
  }
  collect(readFileSync(join(modRoot, 'docs', 'game-state.md'), 'utf8'), 'pattern', /`([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+)`/g);

  const entries = files.flatMap((file) => {
    if (file.dataset === 'killswitch') return file.json.entries.map((e) => ({ name: e.target, kind: e.kind }));
    if (file.dataset === 'patterns') return file.json.overrides.map((o) => ({ name: o.key, kind: 'pattern' }));
    return [];
  });
  return entries.map(({ name, kind }) => ({ name, kind, hits: [...names[kind]].filter((known) =>
    name.endsWith('.*') ? known.startsWith(name.slice(0, -1)) : known === name) }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { files, problems } = validate(root);
  if (problems.length) {
    console.error(`${problems.length} problem(s):\n` + problems.map((p) => `  - ${p}`).join('\n'));
    process.exit(1);
  }
  console.log(`OK: ${files.length} data file(s) valid.`);
  const mod = process.argv.indexOf('--mod');
  if (mod >= 0) {
    for (const { name, kind, hits } of targetHits(files, process.argv[mod + 1])) {
      console.log(hits.length ? `${kind} ${name}: ${hits.length} in this copy of the mod`
        : `WARNING: ${kind} ${name} is not in this copy of the mod (typing mistake, or only in an older version?)`);
    }
  }
}
