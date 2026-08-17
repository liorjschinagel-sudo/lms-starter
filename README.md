# lms-starter

(The example course trains people on "Acme Desk", a support tool invented for this repo; every brand and path in the examples is fictional.)

I build internal training systems, and this is the skeleton of one I keep
coming back to: courses live as markdown in git, an import gate refuses
anything ambiguous before a single row is written, the database certifies
people itself on every progress write, and a small sync job notices when the
product drifts away from the training that teaches it. Rebuilt generic from a
real system I built; the original stays private.

There is no app server here, on purpose. The blueprint is in
[ARCHITECTURE.md](ARCHITECTURE.md), and the seeds (the import gate, the
schema with its triggers, the drift sync) actually run.

## Quickstart

You need Node 18 or newer. The checks need no install step.

Run the preflight gate on the example course:

    node scripts/import.mjs --dry-run

Break something to watch the gate work. Copy `courses/` somewhere, add a
`MEDIA[TODO: some screenshot]` line or a second file with the same title,
then point the importer at it:

    node scripts/import.mjs --dry-run --courses /path/to/broken-copy

Run the drift sync against the bundled example change set:

    node scripts/drift-sync.mjs

Import into Postgres (optional):

    createdb lms_starter
    psql lms_starter -f sql/schema.sql
    npm install
    DATABASE_URL=postgres://localhost/lms_starter node scripts/import.mjs

An honest note: before publishing, the dry run, the broken-course failure
cases, and the drift sync were exercised directly, and the Postgres path
(schema load, import, certification trigger, surgical invalidation) was
verified once against Postgres 16.

## How it works

The full walkthrough is in [ARCHITECTURE.md](ARCHITECTURE.md). The short
version:

Content is markdown in git. One file per course, front matter for title and
audience roles, `##` headings for modules, quiz blocks with one correct
answer and distractors written from real misconceptions, `MEDIA[...]`
markers for assets. See [courses/example-course.md](courses/example-course.md).

Import is deploy. `scripts/import.mjs` parses the courses, runs a preflight
gate, and upserts into Postgres. When the import finishes the content is
live; there is no app deploy. The gate aborts the whole batch on duplicate
titles, titles missing from the course registry, unreplaced media
placeholders, missing assets, ambiguous module matches, and broken quizzes.
Any failure means nothing is written and the author gets the complete list
of problems. `--dry-run` runs the entire gate with no database, which is
what CI runs on every pull request (see .github/workflows/check.yml).

The database is the referee. `sql/schema.sql` holds the tables plus two
functions. `check_certification()` fires on every progress write and grants
the certification the moment the last module of a course is done to
standard: no app code, no nightly job. `invalidate_certifications_for_course()`
is the surgical reset after content changes: it resets only the modules that
changed after a learner completed them, so one edited paragraph never sends
anyone back through a whole course. Assignment has no enrollment step at
all: courses declare audience roles, users hold roles, a view joins them.

Drift stays visible. `scripts/drift-sync.mjs` reads a changed-file list from
a product repo and a map of code paths to course modules, then reports
exactly which training to review. Examples are bundled in `examples/`.

### Repository layout

    ARCHITECTURE.md          the blueprint
    courses/                 course markdown, registry, media assets
    scripts/import.mjs       preflight gate and importer
    scripts/drift-sync.mjs   stale training reporter
    sql/schema.sql           tables, certification trigger, surgical reset
    examples/                inputs for the drift sync

## License

MIT. See [LICENSE](LICENSE).
