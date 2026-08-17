# Architecture

This is the blueprint for the whole mechanism. The seed code in this repo
implements the load bearing parts (the import gate, the schema with its
triggers, the drift sync). The parts that are just screens (a course player,
an admin page) are described but not built, because they are the easy part
and every shop wants different ones.

```mermaid
flowchart TD
  md[courses as markdown in git] --> gate{preflight gate}
  gate -->|any failure| stop[abort with report, nothing written]
  gate -->|clean| db[(Postgres)]
  db --> cert[check_certification fires on every progress write]
  db --> inval[invalidate_certifications_for_course after changed content]
  prod[product repo changes] --> drift[drift-sync] --> rep[stale training report]
  rep -.->|author edits, reimports| md
```

## Courses as markdown in git

A course is one markdown file. Front matter carries the title, the audience
roles, and the quiz pass threshold. Every `##` heading starts a module. A
`### Quiz` block inside a module holds questions: a `Q:` line, then options
as checkboxes, exactly one checked. Media is referenced with `MEDIA[path]`
markers; while drafting, an author writes `MEDIA[TODO: what goes here]` and
replaces it before import.

This buys everything git already does: review by pull request, blame, revert,
branches for course rewrites, and a diff that a subject matter expert can
actually read. There is no CMS to log into and no second source of truth.

The distractors in quiz questions are written from real misconceptions, the
wrong answers people actually give, not filler. A quiz where the wrong
answers are obviously wrong measures nothing. See courses/example-course.md.

## Import as deploy

Importing the content is the deploy. When `import.mjs` finishes, the new
content is live for every learner, because the app reads courses from the
database and nothing else. There is no app build, no release train, no cache
to bust. An author merges a course change and runs one command, and that is
the entire release process for training content.

The other half of this bargain is strictness at the door, which is the gate.

## The preflight gate

The gate runs before anything touches the database, and it refuses ambiguity
rather than resolving it. Every check aborts the whole import: nothing is
written, and the author gets a report listing every problem at once, not just
the first one.

What it refuses:

- Duplicate titles: two files claiming one course title. The importer will
  not pick a winner.
- Unknown new titles: a title missing from `courses/registry.json`. The
  registry is the deliberate list of courses that exist, updated in the same
  commit as a genuinely new course. This is the typo gate: without it, a
  mistyped title silently creates a second course and splits everyone's
  progress.
- Unreplaced media markers: any `MEDIA[TODO: ...]` left over from drafting.
- Missing assets: a `MEDIA[path]` whose file does not exist.
- Ambiguous module matches: two modules in one course with the same title.
  Module ids are preserved by matching titles in place, and a duplicate makes
  that match a coin flip. The gate refuses coin flips.
- Broken quiz shapes: a question with no correct answer, several correct
  answers, or fewer than two options.

`--dry-run` runs the full gate with no database at all, so it works in CI on
every pull request. Authors find out about problems at review time, not at
import time.

## Certification decided by the database

The database certifies people itself. `check_certification()` is a trigger on
every write to `user_module_progress`: it checks whether the learner has now
completed every module of that course, with every quiz at or above the course
threshold, and if so it writes the `user_certifications` row and a
notification, in the same transaction as the progress write.

The point is that there is no code path that can forget to certify someone.
No nightly job that can silently fail, no app endpoint that a second client
forgets to call. If a progress row lands, by any means (the app, a backfill
script, a psql session), the certification logic runs.

## Assignment by role, no enrollment step

Nobody enrolls in anything. A course declares its audience as a list of roles
in front matter, a user holds roles in `user_roles`, and the
`user_assigned_courses` view is the join. Give someone the `support-lead`
role and every course for that role is theirs, including courses written
years later. Assignment is derived, so it can never drift out of date the way
an enrollment table does.

## The update loop: surgical invalidation

The hard problem in training systems is not the first import, it is the
fiftieth. Content changes constantly, and the naive options are both bad:
ignore the change (people stay certified on stale material) or reset the
whole course (people redo five modules because one paragraph changed).

The loop here is surgical. The importer hashes each module and bumps a
module's `updated_at` only when its content actually changed; a reorder or an
untouched module keeps its timestamp. After a changed import,
`invalidate_certifications_for_course()` resets progress for exactly the
modules whose `updated_at` is later than that learner's `completed_at`,
drops the course certification for the learners affected, and writes them a
notification naming the changed module. A learner who completed four of five
modules before the change redoes one module, not five.

Module identity makes this work: the importer matches modules in place by
title so ids (and the progress rows pointing at them) survive an edit. That
is also why the gate is strict about duplicate module titles, and why a
module rename is treated as a removal plus an addition. Removing a module
does not revoke certifications: the course got smaller, and people who
cleared the taller bar keep the credential.

## The product drift sync

Training goes stale silently: the product team ships a new refund flow and
nobody remembers that module three still shows the old screen. The drift
sync makes that visible mechanically instead of relying on memory.

CI in the product repo emits the changed file list for each release
(`examples/changed-files.json` shows the shape). A small mapping file,
`examples/course-map.json`, says which code paths are taught by which course
modules. `drift-sync.mjs` joins the two and emits a stale training report:
these modules teach things that just changed, review them. Changed files no
rule covers are listed too, as a nudge to extend the map. With
`--fail-on-stale` it exits nonzero, so a product release can be made to flag
its own training debt.

The two loops close the circle: drift sync notices that the product moved,
an author updates the markdown, the import gate checks it, the import ships
it, and invalidation sends back exactly the learners who need to see it.
