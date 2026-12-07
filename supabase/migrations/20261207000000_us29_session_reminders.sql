-- US-29: Session reminders
--
-- Builds on US-18 (study_sessions from accepted requests), US-19 (the
-- notifications feed, which is the delivery channel) and US-21/US-28 (study
-- groups, whose members can now schedule a group study session).
--
-- Design:
--   * public.notification_preferences — per-student switch and lead time
--     (AC 4). A missing row means "reminders on, 60 minutes before", so no
--     backfill is needed and new students get reminders by default.
--   * public.study_group_meetings — a scheduled time for a study group, so a
--     session can have more than two participants (AC 1/AC 2). Members only,
--     by the same public.is_study_group_member() predicate as US-28.
--   * study_sessions gains cancelled_at / rescheduled_at (AC 3). The schedule
--     of record for an accepted request lives on the session, not on the
--     connection, so rescheduling never rewrites the original request.
--   * public.session_reminders — one row per (student, session, start time)
--     that has been reminded. It is the idempotency key of the dispatcher:
--       - running the job twice sends nothing twice (unique constraint),
--       - rescheduling changes starts_at, so the new time earns a new
--         reminder while the old row stays as history (AC 3),
--       - cancelling sets cancelled_at, and the dispatcher skips cancelled
--         sessions, so an outdated reminder can never go out (AC 3).
--   * public.dispatch_session_reminders(now) — the engine. SECURITY DEFINER
--     and revoked from anon/authenticated: only the service role (the cron
--     route in app/api/v1/cron/session-reminders) may run it, because it
--     writes notifications for other students.
--
-- Reminders are "optional" notifications: turning them off silences the
-- session_reminder type only. Updates and cancellations still notify the
-- affected participants, because missing those would mean showing up to a
-- session that moved.
begin;

create schema if not exists reminder_private;

-- ── preferences (AC 4) ───────────────────────────────────────────────────────

create table if not exists public.notification_preferences (
  user_id               uuid        primary key default auth.uid()
                                    references auth.users(id) on delete cascade,
  session_reminders     boolean     not null default true,
  reminder_lead_minutes smallint    not null default 60
                                    check (reminder_lead_minutes in (10, 15, 30, 60, 120, 1440)),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

alter table public.notification_preferences enable row level security;

drop policy if exists notification_preferences_select on public.notification_preferences;
create policy notification_preferences_select
  on public.notification_preferences for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists notification_preferences_insert on public.notification_preferences;
create policy notification_preferences_insert
  on public.notification_preferences for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists notification_preferences_update on public.notification_preferences;
create policy notification_preferences_update
  on public.notification_preferences for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.notification_preferences from public, anon;
grant select, insert, update on public.notification_preferences to authenticated;

-- Reuse the shared updated_at trigger when this database has it.
do $$
begin
  if exists (
    select 1 from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'set_updated_at'
  ) then
    execute 'drop trigger if exists trg_notification_preferences_updated_at
             on public.notification_preferences';
    execute 'create trigger trg_notification_preferences_updated_at
             before update on public.notification_preferences
             for each row execute function public.set_updated_at()';
  end if;
end $$;

-- ── session lifecycle (AC 3) ─────────────────────────────────────────────────

alter table public.study_sessions
  add column if not exists cancelled_at    timestamptz,
  add column if not exists cancelled_by    uuid references auth.users(id) on delete set null,
  add column if not exists rescheduled_at  timestamptz;

create index if not exists study_sessions_upcoming
  on public.study_sessions (proposed_start)
  where cancelled_at is null;

-- ── group study sessions (AC 1/AC 2: more than two participants) ─────────────

create table if not exists public.study_group_meetings (
  id              uuid        primary key default gen_random_uuid(),
  group_id        uuid        not null references public.study_groups(id) on delete cascade,
  created_by      uuid        not null default auth.uid()
                              references auth.users(id) on delete cascade,
  topic           text        check (topic is null or char_length(btrim(topic)) between 1 and 120),
  scheduled_start timestamptz not null,
  scheduled_end   timestamptz not null,
  cancelled_at    timestamptz,
  cancelled_by    uuid        references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (scheduled_start < scheduled_end)
);

create index if not exists study_group_meetings_schedule
  on public.study_group_meetings (group_id, scheduled_start desc);

alter table public.study_group_meetings enable row level security;

-- Members read; nobody writes directly (the RPCs below are the only writers),
-- so a meeting can never be created, moved or cancelled without the notices
-- and notifications that go with it.
drop policy if exists study_group_meetings_select on public.study_group_meetings;
create policy study_group_meetings_select
  on public.study_group_meetings for select to authenticated
  using (public.is_study_group_member(study_group_meetings.group_id));

revoke all on public.study_group_meetings from public, anon, authenticated;
grant select on public.study_group_meetings to authenticated;

-- ── reminder log (the dispatcher's idempotency key) ──────────────────────────

create table if not exists public.session_reminders (
  id           uuid        primary key default gen_random_uuid(),
  user_id      uuid        not null references auth.users(id) on delete cascade,
  session_kind text        not null check (session_kind in ('partner', 'group')),
  session_id   uuid        not null,
  -- The start time the reminder was sent for: a rescheduled session gets a
  -- new one, an unchanged session never gets a second.
  starts_at    timestamptz not null,
  lead_minutes smallint    not null,
  sent_at      timestamptz not null default now(),
  unique (user_id, session_kind, session_id, starts_at)
);

create index if not exists session_reminders_session
  on public.session_reminders (session_kind, session_id);

alter table public.session_reminders enable row level security;

drop policy if exists session_reminders_select_own on public.session_reminders;
create policy session_reminders_select_own
  on public.session_reminders for select to authenticated
  using (user_id = (select auth.uid()));

revoke all on public.session_reminders from public, anon, authenticated;
grant select on public.session_reminders to authenticated;

-- ── formatting helpers ───────────────────────────────────────────────────────

-- "Monday, Dec 7 at 3:00 PM · 60 min" in the reader's own timezone — the date,
-- start time and duration AC 2 asks for, in one phrase.
create or replace function reminder_private.when_text(
  p_user uuid,
  p_start timestamptz,
  p_end timestamptz
)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select to_char(
           p_start at time zone coalesce(pr.timezone, 'UTC'),
           'FMDay, FMMon FMDD at FMHH12:MI AM'
         )
         || ' · '
         || ceil(extract(epoch from (p_end - p_start)) / 60)::int
         || ' min'
    from (select 1) as seed
    left join public.profiles pr on pr.user_id = p_user;
$$;

-- The same label the /groups UI shows (lib/groups/shared.ts groupGoalLabel),
-- so a reminder names the group the way its members know it.
create or replace function reminder_private.goal_label(p_goal_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when g.category = 'exam_prep' then
      'Exam prep · ' || coalesce(nullif(btrim(g.subject_or_skill), ''), 'Exam')
      || coalesce(' · ' || g.exam_date::text, '')
    when g.category = 'skill_practice' then
      'Skill practice · ' || coalesce(nullif(btrim(g.subject_or_skill), ''), 'Study')
    when g.mode = 'assignment' then
      coalesce(nullif(concat_ws(' · ', g.institution, g.course_code), ''), 'Course study')
      || coalesce(' · Assignment ' || g.assignment_id::text, '')
    else
      coalesce(nullif(concat_ws(' · ', g.institution, g.course_code), ''), 'Course study')
      || coalesce(' · ' || nullif(btrim(g.topic), ''), '')
  end
  from public.matching_goals g
  where g.id = p_goal_id;
$$;

/** The display name a student is known by, from their newest active goal. */
create or replace function reminder_private.display_name(p_user uuid, p_fallback text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select nullif(btrim(g.display_name), '')
        from public.matching_goals g
       where g.user_id = p_user
         and g.display_name is not null
       order by (g.archived_at is not null), g.created_at
       limit 1
    ),
    p_fallback
  );
$$;

create or replace function reminder_private.notify(
  p_user uuid,
  p_type public.notification_type_enum,
  p_title text,
  p_body text,
  p_metadata jsonb
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.notifications (user_id, type, title, body, metadata)
  values (p_user, p_type, p_title, p_body, p_metadata);
$$;

-- ── the dispatcher (AC 1) ────────────────────────────────────────────────────
-- Idempotent: claims a (student, session, start) row first and only then writes
-- the notification, so two overlapping runs cannot double-remind. Safe to call
-- as often as the schedule allows; every eligible participant of a session gets
-- their own reminder, at their own lead time.

create or replace function public.dispatch_session_reminders(p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  partner_sent integer := 0;
  group_sent integer := 0;
begin
  with due as (
    select s.id                                   as session_id,
           side.user_id,
           side.partner_id,
           s.request_id,
           coalesce(nullif(btrim(s.session_topic), ''), 'Study session') as topic,
           s.proposed_start                       as starts_at,
           s.proposed_end                         as ends_at,
           coalesce(np.reminder_lead_minutes, 60)::smallint as lead_minutes
      from public.study_sessions s
      cross join lateral (
        values (s.requester_id, s.receiver_id), (s.receiver_id, s.requester_id)
      ) as side(user_id, partner_id)
      left join public.notification_preferences np on np.user_id = side.user_id
     where s.cancelled_at is null
       and s.proposed_start > p_now
       and s.proposed_start <= p_now + make_interval(
             mins => coalesce(np.reminder_lead_minutes, 60)::int
           )
       and coalesce(np.session_reminders, true)
       and not exists (
         select 1
           from public.session_reminders r
          where r.user_id = side.user_id
            and r.session_kind = 'partner'
            and r.session_id = s.id
            and r.starts_at = s.proposed_start
       )
  ), claimed as (
    insert into public.session_reminders
      (user_id, session_kind, session_id, starts_at, lead_minutes, sent_at)
    select d.user_id, 'partner', d.session_id, d.starts_at, d.lead_minutes, p_now
      from due d
    on conflict (user_id, session_kind, session_id, starts_at) do nothing
    returning user_id, session_id, starts_at
  )
  insert into public.notifications (user_id, type, title, body, metadata)
  select d.user_id,
         'session_reminder',
         'Study session reminder',
         d.topic
           || ' with ' || reminder_private.display_name(d.partner_id, 'your study partner')
           || ' · ' || reminder_private.when_text(d.user_id, d.starts_at, d.ends_at),
         jsonb_build_object(
           'event', 'session_reminder',
           'session_kind', 'partner',
           'session_id', d.session_id,
           'connection_id', d.request_id,
           'topic', d.topic,
           'starts_at', d.starts_at,
           'ends_at', d.ends_at,
           'duration_minutes', ceil(extract(epoch from (d.ends_at - d.starts_at)) / 60)::int,
           'lead_minutes', d.lead_minutes,
           'partner_id', d.partner_id,
           'partner_name', reminder_private.display_name(d.partner_id, null),
           'meeting_path', '/meet/' || d.request_id::text,
           'details_path', '/sessions'
         )
    from claimed c
    join due d
      on d.user_id = c.user_id and d.session_id = c.session_id and d.starts_at = c.starts_at;
  get diagnostics partner_sent = row_count;

  with due as (
    select m.id                                   as meeting_id,
           mem.user_id,
           m.group_id,
           coalesce(nullif(btrim(m.topic), ''), 'Group study session') as topic,
           m.scheduled_start                      as starts_at,
           m.scheduled_end                        as ends_at,
           g.participant_count,
           reminder_private.goal_label(g.matching_goal_id) as label,
           coalesce(np.reminder_lead_minutes, 60)::smallint as lead_minutes
      from public.study_group_meetings m
      join public.study_groups g on g.id = m.group_id
      join public.study_group_members mem on mem.group_id = m.group_id
      left join public.notification_preferences np on np.user_id = mem.user_id
     where m.cancelled_at is null
       and m.scheduled_start > p_now
       and m.scheduled_start <= p_now + make_interval(
             mins => coalesce(np.reminder_lead_minutes, 60)::int
           )
       and coalesce(np.session_reminders, true)
       and not exists (
         select 1
           from public.session_reminders r
          where r.user_id = mem.user_id
            and r.session_kind = 'group'
            and r.session_id = m.id
            and r.starts_at = m.scheduled_start
       )
  ), claimed as (
    insert into public.session_reminders
      (user_id, session_kind, session_id, starts_at, lead_minutes, sent_at)
    select d.user_id, 'group', d.meeting_id, d.starts_at, d.lead_minutes, p_now
      from due d
    on conflict (user_id, session_kind, session_id, starts_at) do nothing
    returning user_id, session_id, starts_at
  )
  insert into public.notifications (user_id, type, title, body, metadata)
  select d.user_id,
         'session_reminder',
         'Group study session reminder',
         d.topic
           || ' · ' || coalesce(d.label, 'Study group')
           || ' · ' || reminder_private.when_text(d.user_id, d.starts_at, d.ends_at)
           || ' · ' || d.participant_count || ' members',
         jsonb_build_object(
           'event', 'session_reminder',
           'session_kind', 'group',
           'session_id', d.meeting_id,
           'group_id', d.group_id,
           'group_label', d.label,
           'participant_count', d.participant_count,
           'topic', d.topic,
           'starts_at', d.starts_at,
           'ends_at', d.ends_at,
           'duration_minutes', ceil(extract(epoch from (d.ends_at - d.starts_at)) / 60)::int,
           'lead_minutes', d.lead_minutes,
           'meeting_path', '/groups/' || d.group_id::text || '/meet',
           'details_path', '/groups/' || d.group_id::text
         )
    from claimed c
    join due d
      on d.user_id = c.user_id and d.meeting_id = c.session_id and d.starts_at = c.starts_at;
  get diagnostics group_sent = row_count;

  return jsonb_build_object(
    'reminders', partner_sent + group_sent,
    'partner', partner_sent,
    'group', group_sent,
    'now', p_now
  );
end;
$$;

-- ── rescheduling and cancelling a partner session (AC 3) ─────────────────────

create or replace function public.reschedule_study_session(
  p_session_id uuid,
  p_start timestamptz,
  p_end timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  session_row public.study_sessions%rowtype;
  other uuid;
begin
  if actor is null then
    raise exception 'SIGN_IN_REQUIRED' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_start >= p_end then
    raise exception 'INVALID_SCHEDULE' using errcode = '22023';
  end if;
  if p_start <= clock_timestamp() then
    raise exception 'SCHEDULE_IN_PAST' using errcode = '22023';
  end if;

  select * into session_row
    from public.study_sessions
   where id = p_session_id and actor in (requester_id, receiver_id)
   for update;
  if not found then
    raise exception 'SESSION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if session_row.cancelled_at is not null then
    raise exception 'SESSION_CANCELLED' using errcode = '22023';
  end if;
  if session_row.proposed_end <= clock_timestamp() then
    raise exception 'SESSION_ENDED' using errcode = '22023';
  end if;

  update public.study_sessions
     set proposed_start = p_start,
         proposed_end = p_end,
         rescheduled_at = clock_timestamp(),
         updated_at = clock_timestamp()
   where id = p_session_id;

  other := case when session_row.requester_id = actor
                then session_row.receiver_id else session_row.requester_id end;

  -- The other participant is told immediately; the reminder for the new start
  -- follows from the dispatcher, because session_reminders is keyed by start.
  perform reminder_private.notify(
    other,
    'system',
    'Study session moved',
    reminder_private.display_name(actor, 'Your study partner')
      || ' moved “' || coalesce(nullif(btrim(session_row.session_topic), ''), 'Study session')
      || '” to ' || reminder_private.when_text(other, p_start, p_end),
    jsonb_build_object(
      'event', 'session_updated',
      'session_kind', 'partner',
      'session_id', p_session_id,
      'connection_id', session_row.request_id,
      'actor_id', actor,
      'starts_at', p_start,
      'ends_at', p_end,
      'previous_starts_at', session_row.proposed_start,
      'previous_ends_at', session_row.proposed_end,
      'duration_minutes', ceil(extract(epoch from (p_end - p_start)) / 60)::int,
      'meeting_path', '/meet/' || session_row.request_id::text,
      'details_path', '/sessions'
    )
  );

  return jsonb_build_object(
    'session_id', p_session_id,
    'proposed_start', p_start,
    'proposed_end', p_end,
    'notified', other
  );
end;
$$;

create or replace function public.cancel_study_session(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  session_row public.study_sessions%rowtype;
  other uuid;
begin
  if actor is null then
    raise exception 'SIGN_IN_REQUIRED' using errcode = '42501';
  end if;

  select * into session_row
    from public.study_sessions
   where id = p_session_id and actor in (requester_id, receiver_id)
   for update;
  if not found then
    raise exception 'SESSION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if session_row.cancelled_at is not null then
    raise exception 'SESSION_CANCELLED' using errcode = '22023';
  end if;
  if session_row.proposed_end <= clock_timestamp() then
    raise exception 'SESSION_ENDED' using errcode = '22023';
  end if;

  update public.study_sessions
     set cancelled_at = clock_timestamp(),
         cancelled_by = actor,
         updated_at = clock_timestamp()
   where id = p_session_id;

  other := case when session_row.requester_id = actor
                then session_row.receiver_id else session_row.requester_id end;

  perform reminder_private.notify(
    other,
    'session_cancelled',
    'Study session cancelled',
    reminder_private.display_name(actor, 'Your study partner')
      || ' cancelled “' || coalesce(nullif(btrim(session_row.session_topic), ''), 'Study session')
      || '” on ' || reminder_private.when_text(other, session_row.proposed_start, session_row.proposed_end),
    jsonb_build_object(
      'event', 'session_cancelled',
      'session_kind', 'partner',
      'session_id', p_session_id,
      'connection_id', session_row.request_id,
      'actor_id', actor,
      'starts_at', session_row.proposed_start,
      'ends_at', session_row.proposed_end,
      'details_path', '/sessions'
    )
  );

  return jsonb_build_object(
    'session_id', p_session_id,
    'cancelled', true,
    'notified', other
  );
end;
$$;

-- ── scheduling, moving and cancelling a group session (AC 1/AC 2/AC 3) ───────

-- Shared by the three group functions: the system notice in the group chat
-- plus one notification per other member.
create or replace function reminder_private.announce_group_meeting(
  p_group_id uuid,
  p_meeting_id uuid,
  p_actor uuid,
  p_event text,
  p_start timestamptz,
  p_end timestamptz,
  p_topic text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_name text := reminder_private.display_name(p_actor, 'A student');
  label text := coalesce(nullif(btrim(p_topic), ''), 'Group study session');
  verb text := case p_event
                 when 'group_meeting_scheduled' then ' scheduled “'
                 when 'group_meeting_updated' then ' moved “'
                 else ' cancelled “'
               end;
  title text := case p_event
                  when 'group_meeting_scheduled' then 'Group study session scheduled'
                  when 'group_meeting_updated' then 'Group study session moved'
                  else 'Group study session cancelled'
                end;
  notice_type public.notification_type_enum := case p_event
                  when 'group_meeting_cancelled' then 'session_cancelled'::public.notification_type_enum
                  else 'system'::public.notification_type_enum
                end;
  member record;
begin
  insert into public.group_messages (group_id, sender_id, kind, body)
  values (
    p_group_id,
    p_actor,
    'system',
    actor_name || verb || label || '” for '
      || reminder_private.when_text(p_actor, p_start, p_end) || '.'
  );

  for member in
    select m.user_id from public.study_group_members m
     where m.group_id = p_group_id and m.user_id <> p_actor
  loop
    perform reminder_private.notify(
      member.user_id,
      notice_type,
      title,
      actor_name || verb || label || '” for '
        || reminder_private.when_text(member.user_id, p_start, p_end),
      jsonb_build_object(
        'event', p_event,
        'session_kind', 'group',
        'session_id', p_meeting_id,
        'group_id', p_group_id,
        'actor_id', p_actor,
        'topic', label,
        'starts_at', p_start,
        'ends_at', p_end,
        'duration_minutes', ceil(extract(epoch from (p_end - p_start)) / 60)::int,
        'meeting_path', '/groups/' || p_group_id::text || '/meet',
        'details_path', '/groups/' || p_group_id::text
      )
    );
  end loop;
end;
$$;

create or replace function public.schedule_group_meeting(
  target_group_id uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_topic text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  new_meeting uuid;
  clean_topic text := nullif(btrim(coalesce(p_topic, '')), '');
begin
  if actor is null then
    raise exception 'SIGN_IN_REQUIRED' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_start >= p_end then
    raise exception 'INVALID_SCHEDULE' using errcode = '22023';
  end if;
  if p_start <= clock_timestamp() then
    raise exception 'SCHEDULE_IN_PAST' using errcode = '22023';
  end if;
  if clean_topic is not null and char_length(clean_topic) > 120 then
    raise exception 'TOPIC_TOO_LONG' using errcode = '22023';
  end if;
  if not exists (select 1 from public.study_groups g where g.id = target_group_id) then
    raise exception 'GROUP_NOT_FOUND' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.study_group_members m
     where m.group_id = target_group_id and m.user_id = actor
  ) then
    raise exception 'NOT_GROUP_MEMBER' using errcode = '42501';
  end if;

  insert into public.study_group_meetings
    (group_id, created_by, topic, scheduled_start, scheduled_end)
  values (target_group_id, actor, clean_topic, p_start, p_end)
  returning id into new_meeting;

  perform reminder_private.announce_group_meeting(
    target_group_id, new_meeting, actor, 'group_meeting_scheduled', p_start, p_end, clean_topic
  );

  return new_meeting;
end;
$$;

-- Only the student who scheduled it, or the group's owner, may move or cancel
-- a group session; every current member is told.
create or replace function reminder_private.load_meeting(p_meeting_id uuid, p_actor uuid)
returns public.study_group_meetings
language plpgsql
security definer
set search_path = ''
as $$
declare
  meeting public.study_group_meetings%rowtype;
  owner uuid;
begin
  select * into meeting
    from public.study_group_meetings
   where id = p_meeting_id
   for update;
  if not found then
    raise exception 'MEETING_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not exists (
    select 1 from public.study_group_members m
     where m.group_id = meeting.group_id and m.user_id = p_actor
  ) then
    raise exception 'NOT_GROUP_MEMBER' using errcode = '42501';
  end if;

  select g.created_by into owner
    from public.study_groups g where g.id = meeting.group_id;
  if meeting.created_by <> p_actor and owner <> p_actor then
    raise exception 'NOT_MEETING_HOST' using errcode = '42501';
  end if;

  if meeting.cancelled_at is not null then
    raise exception 'MEETING_CANCELLED' using errcode = '22023';
  end if;
  if meeting.scheduled_end <= clock_timestamp() then
    raise exception 'MEETING_ENDED' using errcode = '22023';
  end if;

  return meeting;
end;
$$;

create or replace function public.reschedule_group_meeting(
  target_meeting_id uuid,
  p_start timestamptz,
  p_end timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  meeting public.study_group_meetings%rowtype;
begin
  if actor is null then
    raise exception 'SIGN_IN_REQUIRED' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_start >= p_end then
    raise exception 'INVALID_SCHEDULE' using errcode = '22023';
  end if;
  if p_start <= clock_timestamp() then
    raise exception 'SCHEDULE_IN_PAST' using errcode = '22023';
  end if;

  meeting := reminder_private.load_meeting(target_meeting_id, actor);

  update public.study_group_meetings
     set scheduled_start = p_start,
         scheduled_end = p_end,
         updated_at = clock_timestamp()
   where id = target_meeting_id;

  perform reminder_private.announce_group_meeting(
    meeting.group_id, target_meeting_id, actor, 'group_meeting_updated', p_start, p_end, meeting.topic
  );

  return jsonb_build_object(
    'meeting_id', target_meeting_id,
    'group_id', meeting.group_id,
    'scheduled_start', p_start,
    'scheduled_end', p_end
  );
end;
$$;

create or replace function public.cancel_group_meeting(target_meeting_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  meeting public.study_group_meetings%rowtype;
begin
  if actor is null then
    raise exception 'SIGN_IN_REQUIRED' using errcode = '42501';
  end if;

  meeting := reminder_private.load_meeting(target_meeting_id, actor);

  update public.study_group_meetings
     set cancelled_at = clock_timestamp(),
         cancelled_by = actor,
         updated_at = clock_timestamp()
   where id = target_meeting_id;

  perform reminder_private.announce_group_meeting(
    meeting.group_id, target_meeting_id, actor, 'group_meeting_cancelled',
    meeting.scheduled_start, meeting.scheduled_end, meeting.topic
  );

  return jsonb_build_object(
    'meeting_id', target_meeting_id,
    'group_id', meeting.group_id,
    'cancelled', true
  );
end;
$$;

-- ── outcome reporting must ignore cancelled sessions ─────────────────────────
-- US-18's reporter, re-created with one extra guard: a cancelled session has
-- no outcome to report.

create or replace function study_session_private.record_outcome(
  p_session_id uuid,
  p_happened boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  session_row public.study_sessions%rowtype;
  outcome_row public.session_outcomes%rowtype;
  replies integer;
  happened_count integer;
  result_status text;
begin
  if actor is null then
    raise exception using errcode = 'PT401', message = 'SIGN_IN_REQUIRED';
  end if;
  if p_happened is null then
    raise exception using errcode = 'PT422', message = 'INVALID_OUTCOME';
  end if;

  select * into session_row
  from public.study_sessions
  where id = p_session_id and actor in (requester_id, receiver_id)
  for update;
  if not found then
    raise exception using errcode = 'PT404', message = 'SESSION_NOT_FOUND';
  end if;
  if session_row.cancelled_at is not null then
    raise exception using errcode = 'PT409', message = 'SESSION_CANCELLED';
  end if;
  if session_row.proposed_end > clock_timestamp() then
    raise exception using errcode = 'PT409', message = 'SESSION_NOT_ENDED';
  end if;

  insert into public.session_outcomes(session_id, reporter_id, happened)
  values (p_session_id, actor, p_happened)
  on conflict (session_id, reporter_id) do nothing
  returning * into outcome_row;
  if not found then
    raise exception using errcode = 'PT409', message = 'OUTCOME_ALREADY_RECORDED';
  end if;

  select count(*), count(*) filter (where happened)
    into replies, happened_count
  from public.session_outcomes
  where session_id = p_session_id;

  result_status := case
    when replies = 1 then 'awaiting_other'
    when happened_count = 2 then 'completed'
    when happened_count = 0 then 'not_completed'
    else 'needs_verification'
  end;

  update public.study_sessions
  set outcome_status = result_status, updated_at = clock_timestamp()
  where id = p_session_id;

  return jsonb_build_object(
    'outcome', jsonb_build_object(
      'id', outcome_row.id,
      'happened', outcome_row.happened,
      'submitted_at', outcome_row.submitted_at
    ),
    'outcome_status', result_status
  );
end;
$$;

revoke all on function study_session_private.record_outcome(uuid, boolean)
  from public, anon, authenticated;
grant execute on function study_session_private.record_outcome(uuid, boolean) to authenticated;

-- ── grants ───────────────────────────────────────────────────────────────────

revoke all on schema reminder_private from public, anon, authenticated;

revoke all on function reminder_private.when_text(uuid, timestamptz, timestamptz)
  from public, anon, authenticated;
revoke all on function reminder_private.goal_label(uuid) from public, anon, authenticated;
revoke all on function reminder_private.display_name(uuid, text) from public, anon, authenticated;
revoke all on function reminder_private.notify(
  uuid, public.notification_type_enum, text, text, jsonb
) from public, anon, authenticated;
revoke all on function reminder_private.announce_group_meeting(
  uuid, uuid, uuid, text, timestamptz, timestamptz, text
) from public, anon, authenticated;
revoke all on function reminder_private.load_meeting(uuid, uuid)
  from public, anon, authenticated;

-- The engine writes notifications for other students: service role only.
revoke all on function public.dispatch_session_reminders(timestamptz)
  from public, anon, authenticated;

revoke all on function public.reschedule_study_session(uuid, timestamptz, timestamptz)
  from public, anon;
revoke all on function public.cancel_study_session(uuid) from public, anon;
revoke all on function public.schedule_group_meeting(uuid, timestamptz, timestamptz, text)
  from public, anon;
revoke all on function public.reschedule_group_meeting(uuid, timestamptz, timestamptz)
  from public, anon;
revoke all on function public.cancel_group_meeting(uuid) from public, anon;

grant execute on function public.reschedule_study_session(uuid, timestamptz, timestamptz)
  to authenticated;
grant execute on function public.cancel_study_session(uuid) to authenticated;
grant execute on function public.schedule_group_meeting(uuid, timestamptz, timestamptz, text)
  to authenticated;
grant execute on function public.reschedule_group_meeting(uuid, timestamptz, timestamptz)
  to authenticated;
grant execute on function public.cancel_group_meeting(uuid) to authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.dispatch_session_reminders(timestamptz)
             to service_role';
  end if;
end $$;

commit;
