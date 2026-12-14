// Validates every data file: JSON Schema, then rules a schema cannot express (unique ids across
// files, version ranges, folder version = file version). Exit code 1 on any problem.
// Regular expressions are checked separately with Java (tools/CheckPatterns.java), because the
// mod runs them with Java's regex engine, which differs from JavaScript's.
import Ajv2020 from 'ajv/dist/2020.js';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATASETS, rangeIsValid, rangesOverlap, readDatasets } from './lib.mjs';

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
        problems.push(`${path}: ${entry.id ?? entry.key}: modVersions.until must be above since`);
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
      if (dataset === 'notices' && entry.expires && !/^\d{4}-\d{2}-\d{2}$/.test(entry.expires)) {
        problems.push(`${path}: ${entry.id}: expires must be YYYY-MM-DD`);
      }
    }
  }
  return { files, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { files, problems } = validate(root);
  if (problems.length) {
    console.error(`${problems.length} problem(s):\n` + problems.map((p) => `  - ${p}`).join('\n'));
    process.exit(1);
  }
  console.log(`OK: ${files.length} data file(s) valid.`);
}
