-- lms-starter schema
--
-- The database is the referee, not a bag of rows. Certification is decided
-- here, by a trigger, on every progress write. Invalidation after a content
-- update is decided here too, surgically, by comparing timestamps. The app
-- (whatever app you put in front of this) never gets a vote.
--
-- User identity stays out of scope on purpose: user_id is text and points at
-- whatever identity system you already run.

begin;

create table courses (
  id             bigserial primary key,
  slug           text not null unique,
  title          text not null,
  audience       text[] not null default '{}',
  pass_threshold integer not null default 80
                 check (pass_threshold between 0 and 100),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table modules (
  id           bigserial primary key,
  course_id    bigint not null references courses(id) on delete cascade,
  title        text not null,
  position     integer not null,
  body_md      text not null,
  content_hash text not null,
  -- updated_at is the invalidation clock. The importer bumps it only when
  -- the module content actually changed, never on a pure reorder.
  updated_at   timestamptz not null default now(),
  -- One title per course. The importer matches modules in place by title,
  -- so a duplicate would make that match ambiguous. The import gate refuses
  -- duplicates before they get here; this constraint is the backstop.
  unique (course_id, title)
);

create table quiz_questions (
  id            bigserial primary key,
  module_id     bigint not null references modules(id) on delete cascade,
  position      integer not null,
  prompt        text not null,
  options       jsonb not null,
  correct_index integer not null
);

-- Assignment by role. There is no enrollment table and no enrollment step:
-- a user holds roles, a course declares its audience roles, and the join is
-- the assignment. Grant someone the role and their training appears.
create table user_roles (
  user_id text not null,
  role    text not null,
  primary key (user_id, role)
);

create table user_module_progress (
  user_id      text not null,
  module_id    bigint not null references modules(id) on delete cascade,
  completed_at timestamptz,
  quiz_score   integer check (quiz_score between 0 and 100),
  primary key (user_id, module_id)
);

create table user_certifications (
  user_id      text not null,
  course_id    bigint not null references courses(id) on delete cascade,
  certified_at timestamptz not null default now(),
  primary key (user_id, course_id)
);

create table notifications (
  id         bigserial primary key,
  user_id    text not null,
  kind       text not null,
  course_id  bigint references courses(id) on delete cascade,
  module_id  bigint references modules(id) on delete set null,
  message    text not null,
  created_at timestamptz not null default now(),
  read_at    timestamptz
);

-- What is each user assigned? A view, because assignment is derived, not
-- stored. distinct because a user with two matching roles is still assigned
-- the course once.
create view user_assigned_courses as
select distinct ur.user_id, c.id as course_id, c.slug, c.title
from user_roles ur
join courses c on ur.role = any(c.audience);

-- ---------------------------------------------------------------------------
-- Certification, decided by the database on every progress write.
--
-- A user is certified for a course when every module is completed and every
-- module that has a quiz was passed at or above the course threshold. The
-- trigger runs on each progress write, so the moment the last module lands,
-- the certification row and its notification appear. No app code involved.
-- ---------------------------------------------------------------------------

create or replace function check_certification() returns trigger as $$
declare
  v_course_id  bigint;
  v_threshold  integer;
  v_title      text;
  v_incomplete integer;
begin
  select m.course_id, c.pass_threshold, c.title
  into v_course_id, v_threshold, v_title
  from modules m
  join courses c on c.id = m.course_id
  where m.id = new.module_id;

  -- Modules in this course the user has not finished to standard: either no
  -- completion, or a quiz exists and the score is under the threshold.
  select count(*) into v_incomplete
  from modules m
  left join user_module_progress p
    on p.module_id = m.id and p.user_id = new.user_id
  where m.course_id = v_course_id
    and (
      p.completed_at is null
      or (
        exists (select 1 from quiz_questions q where q.module_id = m.id)
        and coalesce(p.quiz_score, 0) < v_threshold
      )
    );

  if v_incomplete = 0 then
    insert into user_certifications (user_id, course_id)
    values (new.user_id, v_course_id)
    on conflict (user_id, course_id) do nothing;

    -- found is true only when the insert actually happened, so the
    -- notification fires once, not on every later progress write.
    if found then
      insert into notifications (user_id, kind, course_id, message)
      values (new.user_id, 'certified', v_course_id, 'You are certified: ' || v_title);
    end if;
  end if;

  return new;
end;
$$ language plpgsql;

create trigger trg_check_certification
after insert or update of completed_at, quiz_score
on user_module_progress
for each row execute function check_certification();

-- ---------------------------------------------------------------------------
-- The surgical reset.
--
-- After an import changes course content, this function resets progress for
-- exactly the modules whose updated_at is later than the learner's
-- completed_at. Nothing else moves: modules the learner finished after the
-- change, and modules that did not change, keep their progress. Learners
-- with any stale module lose the course certification and get a
-- notification per stale module telling them what changed.
--
-- The importer calls this automatically inside its transaction whenever a
-- course's content changed. To run it by hand:
--
--   select invalidate_certifications_for_course(id)
--   from courses where slug = 'ticket-triage-basics';
--
-- Returns the number of learners affected.
-- ---------------------------------------------------------------------------

create or replace function invalidate_certifications_for_course(p_course_id bigint)
returns integer as $$
declare
  v_affected integer;
begin
  with stale as (
    update user_module_progress p
    set completed_at = null, quiz_score = null
    from modules m
    where m.id = p.module_id
      and m.course_id = p_course_id
      and p.completed_at is not null
      and m.updated_at > p.completed_at
    returning p.user_id, m.id as module_id, m.title as module_title
  ),
  dropped as (
    delete from user_certifications uc
    where uc.course_id = p_course_id
      and uc.user_id in (select user_id from stale)
    returning uc.user_id
  ),
  noted as (
    insert into notifications (user_id, kind, course_id, module_id, message)
    select s.user_id, 'recertify', p_course_id, s.module_id,
           'A module you completed has changed, please redo it: ' || s.module_title
    from stale s
    returning id
  )
  select count(distinct user_id) into v_affected from stale;

  return v_affected;
end;
$$ language plpgsql;

commit;
