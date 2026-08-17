#!/usr/bin/env node
// drift-sync.mjs
//
// Notices when the product drifts away from the training. Reads a list of
// changed files from a product repo (CI writes it as json) and a course map
// that says which paths are taught by which course modules, then emits a
// stale-training report naming exactly which modules to review.
//
// Usage:
//   node scripts/drift-sync.mjs
//   node scripts/drift-sync.mjs --changed path/to/changed-files.json --map path/to/course-map.json
//   node scripts/drift-sync.mjs --fail-on-stale     exit 1 when anything is stale, for CI
//
// Built-ins only.

import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

main();

function main() {
  const args = parseArgs(process.argv);
  const changed = loadJson(args.changedPath, 'changed files');
  const map = loadJson(args.mapPath, 'course map');

  if (!Array.isArray(changed.changed)) {
    fail(`${args.changedPath} has no "changed" array`);
  }
  if (!Array.isArray(map.rules)) {
    fail(`${args.mapPath} has no "rules" array`);
  }

  // course slug, then module title, then the changed files that hit it
  const stale = new Map();
  const unmapped = [];

  for (const path of changed.changed) {
    let matched = false;
    for (const rule of map.rules) {
      if (!rule.paths.some((prefix) => path.startsWith(prefix))) continue;
      matched = true;
      if (!stale.has(rule.course)) stale.set(rule.course, new Map());
      const modules = stale.get(rule.course);
      for (const title of rule.modules) {
        if (!modules.has(title)) modules.set(title, []);
        modules.get(title).push(path);
      }
    }
    if (!matched) unmapped.push(path);
  }

  const matchedCount = changed.changed.length - unmapped.length;
  console.log('Stale training report');
  console.log(`Product repo: ${changed.repo || '(unnamed)'}, range: ${changed.range || '(unspecified)'}`);
  console.log(`${changed.changed.length} changed file(s), ${matchedCount} matched a mapping rule.\n`);

  if (stale.size === 0) {
    console.log('No training is affected by this change set.');
  } else {
    for (const [course, modules] of stale) {
      console.log(`Course: ${course}`);
      for (const [title, files] of modules) {
        console.log(`  Module: ${title}`);
        for (const f of files) console.log(`    ${f}`);
      }
      console.log('');
    }
    console.log('Review the modules above. If the content needs an update, edit the');
    console.log('markdown and reimport: learners who completed a module before it');
    console.log('changed are sent back to it automatically.');
  }

  if (unmapped.length > 0) {
    console.log('\nUnmapped changed files (no rule covers them):');
    for (const f of unmapped) console.log(`  ${f}`);
    console.log('If any of these are learner facing, extend the course map.');
  }

  if (args.failOnStale && stale.size > 0) {
    process.exit(1);
  }
}

function parseArgs(argv) {
  const args = {
    changedPath: join(ROOT, 'examples', 'changed-files.json'),
    mapPath: join(ROOT, 'examples', 'course-map.json'),
    failOnStale: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--changed') args.changedPath = resolve(requireValue(argv, ++i, a));
    else if (a === '--map') args.mapPath = resolve(requireValue(argv, ++i, a));
    else if (a === '--fail-on-stale') args.failOnStale = true;
    else fail(`Unknown argument: ${a}`);
  }
  return args;
}

function requireValue(argv, i, flag) {
  if (!argv[i]) fail(`${flag} needs a file argument`);
  return argv[i];
}

function loadJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    fail(`Could not read ${label} from ${path}: ${err.message}`);
  }
}

function fail(message) {
  console.error(message);
  process.exit(2);
}
