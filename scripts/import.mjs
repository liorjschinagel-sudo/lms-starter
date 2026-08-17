#!/usr/bin/env node
// import.mjs
//
// Parses course markdown files, runs the preflight gate, then imports into
// Postgres. The gate is all or nothing: any failure aborts with a report and
// nothing is written.
//
// Usage:
//   node scripts/import.mjs --dry-run            full preflight, no database
//   DATABASE_URL=... node scripts/import.mjs     preflight, then import
//   node scripts/import.mjs --dry-run --courses <dir>   check another directory
//
// Built-ins only. The pg client is loaded dynamically, and only when an
// import actually reaches the database step.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

main().catch((err) => {
  console.error(`Import failed: ${err.message}`);
  process.exit(1);
});

async function main() {
  const args = parseArgs(process.argv);
  const { courses, problems } = preflight(args.coursesDir);

  if (problems.length > 0) {
    console.error('PREFLIGHT FAILED. Nothing was written.\n');
    for (const p of problems) {
      console.error(`  [${p.check}] ${p.file}: ${p.detail}`);
    }
    console.error(`\n${problems.length} problem(s). Fix all of them and run again.`);
    console.error('The gate does not import partial batches.');
    process.exit(1);
  }

  console.log('Preflight passed.');
  for (const c of courses) {
    const questions = c.modules.reduce((n, m) => n + m.quiz.length, 0);
    console.log(
      `  ${c.title} (${c.slug}): ${c.modules.length} modules, ` +
      `${questions} quiz questions, ${c.media.length} media files`
    );
  }

  if (args.dryRun) {
    console.log('\nDry run. The database was not touched.');
    return;
  }

  if (!process.env.DATABASE_URL) {
    console.error('\nDATABASE_URL is not set.');
    console.error('Set it to import, or pass --dry-run to only run the gate.');
    process.exit(2);
  }

  await importToDatabase(courses);
}

function parseArgs(argv) {
  const args = { dryRun: false, coursesDir: join(ROOT, 'courses') };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') {
      args.dryRun = true;
    } else if (a === '--courses') {
      const dir = argv[++i];
      if (!dir) {
        console.error('--courses needs a directory argument');
        process.exit(2);
      }
      args.coursesDir = resolve(dir);
    } else {
      console.error(`Unknown argument: ${a}`);
      process.exit(2);
    }
  }
  return args;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function parseFrontMatter(lines, file, problems) {
  if (lines[0] !== '---') {
    problems.push({ file, check: 'front-matter', detail: 'missing front matter block at the top of the file' });
    return { meta: {}, bodyStart: 0 };
  }
  const meta = {};
  let i = 1;
  let closed = false;
  for (; i < lines.length; i++) {
    if (lines[i] === '---') {
      closed = true;
      i++;
      break;
    }
    const m = lines[i].match(/^([a-z_]+):\s*(.*)$/);
    if (m) {
      const value = m[2].trim();
      if (value.startsWith('[') && value.endsWith(']')) {
        meta[m[1]] = value.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
      } else {
        meta[m[1]] = value;
      }
    }
  }
  if (!closed) {
    problems.push({ file, check: 'front-matter', detail: 'front matter block is never closed with ---' });
  }
  return { meta, bodyStart: i };
}

function parseCourse(file, text, problems) {
  const lines = text.split(/\r?\n/);
  const { meta, bodyStart } = parseFrontMatter(lines, file, problems);

  if (!meta.title) {
    problems.push({ file, check: 'front-matter', detail: 'front matter has no title' });
  }
  if (!Array.isArray(meta.audience) || meta.audience.length === 0) {
    problems.push({ file, check: 'front-matter', detail: 'front matter has no audience roles, use audience: [role-a, role-b]' });
  }
  let passThreshold = 80;
  if (meta.pass_threshold !== undefined) {
    passThreshold = Number(meta.pass_threshold);
    if (!Number.isInteger(passThreshold) || passThreshold < 0 || passThreshold > 100) {
      problems.push({ file, check: 'front-matter', detail: `pass_threshold must be an integer from 0 to 100, got: ${meta.pass_threshold}` });
      passThreshold = 80;
    }
  }

  const modules = [];
  const introLines = [];
  let current = null;
  let inQuiz = false;
  let question = null;

  const flushQuestion = () => {
    if (question && current) current.quiz.push(question);
    question = null;
  };

  for (let i = bodyStart; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('## ')) {
      flushQuestion();
      current = { title: line.slice(3).trim(), lines: [], quiz: [] };
      modules.push(current);
      inQuiz = false;
    } else if (current && /^### Quiz\s*$/.test(line)) {
      flushQuestion();
      inQuiz = true;
    } else if (current && line.startsWith('### ')) {
      flushQuestion();
      inQuiz = false;
      current.lines.push(line);
    } else if (inQuiz) {
      if (line.startsWith('Q: ')) {
        flushQuestion();
        question = { prompt: line.slice(3).trim(), options: [] };
      } else {
        const opt = line.match(/^- \[([ x])\] (.+)$/);
        if (opt && question) {
          question.options.push({ text: opt[2].trim(), correct: opt[1] === 'x' });
        }
      }
    } else if (current) {
      current.lines.push(line);
    } else {
      introLines.push(line);
    }
  }
  flushQuestion();

  for (const mod of modules) {
    mod.body = mod.lines.join('\n').trim();
    delete mod.lines;
  }

  const media = [];
  for (const m of text.matchAll(/MEDIA\[([^\]]*)\]/g)) {
    media.push(m[1].trim());
  }

  return {
    file,
    title: meta.title || '(untitled)',
    audience: Array.isArray(meta.audience) ? meta.audience : [],
    passThreshold,
    intro: introLines.join('\n').trim(),
    modules,
    media,
  };
}

// ---------------------------------------------------------------------------
// The preflight gate
// ---------------------------------------------------------------------------

function preflight(coursesDir) {
  const problems = [];
  const courses = [];

  if (!existsSync(coursesDir)) {
    problems.push({ file: coursesDir, check: 'setup', detail: 'courses directory does not exist' });
    return { courses, problems };
  }

  let registry = { courses: [] };
  const registryPath = join(coursesDir, 'registry.json');
  if (!existsSync(registryPath)) {
    problems.push({ file: 'registry.json', check: 'setup', detail: 'course registry is missing from the courses directory' });
  } else {
    try {
      registry = JSON.parse(readFileSync(registryPath, 'utf8'));
    } catch (err) {
      problems.push({ file: 'registry.json', check: 'setup', detail: `registry is not valid json: ${err.message}` });
    }
  }
  const registryByTitle = new Map(
    (registry.courses || []).map((c) => [c.title, c.slug])
  );

  const files = readdirSync(coursesDir).filter((f) => f.endsWith('.md')).sort();
  if (files.length === 0) {
    problems.push({ file: coursesDir, check: 'setup', detail: 'no .md course files found' });
  }

  for (const file of files) {
    const text = readFileSync(join(coursesDir, file), 'utf8');
    courses.push(parseCourse(file, text, problems));
  }

  // Duplicate titles across files. Two files claiming one title means the
  // importer cannot know which one is the course.
  const byTitle = new Map();
  for (const c of courses) {
    if (!byTitle.has(c.title)) byTitle.set(c.title, []);
    byTitle.get(c.title).push(c.file);
  }
  for (const [title, inFiles] of byTitle) {
    if (inFiles.length > 1) {
      problems.push({
        file: inFiles.join(', '),
        check: 'duplicate-title',
        detail: `title "${title}" appears in ${inFiles.length} files, the importer cannot pick one`,
      });
    }
  }

  for (const c of courses) {
    // Unknown new titles. The registry is the deliberate list of courses that
    // exist. A title not on it is either a typo or a new course that was not
    // registered on purpose. Either way the gate refuses to guess.
    if (registryByTitle.has(c.title)) {
      c.slug = registryByTitle.get(c.title);
    } else {
      problems.push({
        file: c.file,
        check: 'unknown-title',
        detail: `title "${c.title}" is not in registry.json, register it in the same commit if it is a real new course`,
      });
    }

    if (c.modules.length === 0) {
      problems.push({ file: c.file, check: 'empty-course', detail: 'course has no modules (no ## headings found)' });
    }

    // Ambiguous module matches. Module ids are preserved by matching on the
    // module title within the course, so two modules with one title would
    // make in place matching a coin flip.
    const seen = new Map();
    for (const mod of c.modules) {
      seen.set(mod.title, (seen.get(mod.title) || 0) + 1);
    }
    for (const [title, count] of seen) {
      if (count > 1) {
        problems.push({
          file: c.file,
          check: 'ambiguous-module',
          detail: `${count} modules share the title "${title}", in place id matching cannot tell them apart`,
        });
      }
    }

    // Media markers. A resolved marker points at a file that exists. An
    // unreplaced marker still carries the author's TODO placeholder.
    for (const marker of c.media) {
      if (/^TODO\b/i.test(marker)) {
        problems.push({
          file: c.file,
          check: 'unreplaced-media',
          detail: `MEDIA[${marker}] is still a placeholder, replace it with a real asset path before import`,
        });
      } else if (!existsSync(join(coursesDir, marker))) {
        problems.push({
          file: c.file,
          check: 'missing-asset',
          detail: `MEDIA[${marker}] points at a file that does not exist under the courses directory`,
        });
      }
    }

    // Quiz shape. A question with no correct answer, several correct answers,
    // or a single option cannot be scored honestly.
    for (const mod of c.modules) {
      for (const q of mod.quiz) {
        const correct = q.options.filter((o) => o.correct).length;
        if (q.options.length < 2) {
          problems.push({
            file: c.file,
            check: 'quiz-shape',
            detail: `question "${q.prompt}" in module "${mod.title}" has fewer than 2 options`,
          });
        } else if (correct !== 1) {
          problems.push({
            file: c.file,
            check: 'quiz-shape',
            detail: `question "${q.prompt}" in module "${mod.title}" has ${correct} correct options, it needs exactly 1`,
          });
        }
      }
    }
  }

  return { courses, problems };
}

// ---------------------------------------------------------------------------
// Database import. Reached only after a clean preflight.
// ---------------------------------------------------------------------------

function moduleHash(mod) {
  const h = createHash('sha256');
  h.update(mod.body);
  h.update(' ');
  h.update(JSON.stringify(mod.quiz));
  return h.digest('hex');
}

async function importToDatabase(courses) {
  let pg;
  try {
    pg = (await import('pg')).default;
  } catch {
    console.error('The pg package is not installed. Run: npm install');
    process.exit(2);
  }

  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();

  try {
    await client.query('begin');

    for (const course of courses) {
      const courseRes = await client.query(
        `insert into courses (slug, title, audience, pass_threshold)
         values ($1, $2, $3, $4)
         on conflict (slug) do update
           set title = excluded.title,
               audience = excluded.audience,
               pass_threshold = excluded.pass_threshold,
               updated_at = now()
         returning id`,
        [course.slug, course.title, course.audience, course.passThreshold]
      );
      const courseId = courseRes.rows[0].id;

      const existing = await client.query(
        'select id, title, content_hash from modules where course_id = $1',
        [courseId]
      );
      const existingByTitle = new Map(existing.rows.map((r) => [r.title, r]));

      let contentChanged = false;
      const keptIds = new Set();

      for (let i = 0; i < course.modules.length; i++) {
        const mod = course.modules[i];
        const hash = moduleHash(mod);
        const match = existingByTitle.get(mod.title);
        let moduleId;

        if (match) {
          // In place match: the id survives, so learner progress rows keep
          // pointing at the same module. updated_at moves only when the
          // content actually changed, because updated_at is what decides
          // invalidation later.
          moduleId = match.id;
          if (match.content_hash !== hash) {
            await client.query(
              `update modules
               set position = $1, body_md = $2, content_hash = $3, updated_at = now()
               where id = $4`,
              [i + 1, mod.body, hash, moduleId]
            );
            contentChanged = true;
          } else {
            await client.query(
              'update modules set position = $1 where id = $2',
              [i + 1, moduleId]
            );
          }
        } else {
          const ins = await client.query(
            `insert into modules (course_id, title, position, body_md, content_hash)
             values ($1, $2, $3, $4, $5)
             returning id`,
            [courseId, mod.title, i + 1, mod.body, hash]
          );
          moduleId = ins.rows[0].id;
          contentChanged = true;
        }
        keptIds.add(moduleId);

        await client.query('delete from quiz_questions where module_id = $1', [moduleId]);
        for (let q = 0; q < mod.quiz.length; q++) {
          const question = mod.quiz[q];
          await client.query(
            `insert into quiz_questions (module_id, position, prompt, options, correct_index)
             values ($1, $2, $3, $4, $5)`,
            [
              moduleId,
              q + 1,
              question.prompt,
              JSON.stringify(question.options.map((o) => o.text)),
              question.options.findIndex((o) => o.correct),
            ]
          );
        }
      }

      const removed = existing.rows.filter((r) => !keptIds.has(r.id));
      if (removed.length > 0) {
        await client.query('delete from modules where id = any($1)', [
          removed.map((r) => r.id),
        ]);
      }

      if (contentChanged) {
        const inv = await client.query(
          'select invalidate_certifications_for_course($1) as affected',
          [courseId]
        );
        console.log(
          `  ${course.slug}: content changed, ${inv.rows[0].affected} learner(s) sent back to the changed modules`
        );
      } else {
        console.log(`  ${course.slug}: no content changes`);
      }
    }

    await client.query('commit');
    console.log('Import complete. The content is live, there is no deploy step.');
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    await client.end();
  }
}
