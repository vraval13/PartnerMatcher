-- US-30: block and report a user.
--
-- Blocking and reporting are separate on purpose:
--   * a block (user_blocks) restricts interactions immediately;
--   * a report (user_reports) is a private record for administrators.
--
-- Blocks are enforced here, in the database, so a direct PostgREST call cannot
-- bypass them:
--   * no new or re-opened connection requests between the two students;
--   * no chat messages, video-call announcements or session notes;
--   * the blocked student can no longer read the blocker's matching goals;
--   * the blocker no longer sees the blocked student's study-group messages.
-- Accepted connections and history are kept, so unblocking restores the normal
-- rules.
--
-- Reports have no client grants at all. Students write them through
-- submit_user_report(); only accounts listed in app_admins can read them.
-- To add an administrator (SQL editor, never from the app):
--   insert into public.app_admins (user_id) values ('<auth user uuid>');
begin;

create schema if not exists block_private;

-- ── tables ───────────────────────────────────────────────────────────────────

create table if not exists public.user_blocks (
  blocker_id uuid        not null references auth.users(id) on delete cascade,
  blocked_id uuid        not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint user_blocks_no_self check (blocker_id <> blocked_id)
);

create index if not exists idx_user_blocks_blocked on public.user_blocks (blocked_id);

alter table public.user_blocks enable row level security;
revoke all on public.user_blocks from public, anon, authenticated;
-- Rows are created only by block_user(); a student can see and remove their own.
grant select, delete on public.user_blocks to authenticated;

drop policy if exists user_blocks_select_own on public.user_blocks;
create policy user_blocks_select_own on public.user_blocks for select to authenticated
  using (blocker_id = (select auth.uid()));

drop policy if exists user_blocks_delete_own on public.user_blocks;
create policy user_blocks_delete_own on public.user_blocks for delete to authenticated
  using (blocker_id = (select auth.uid()));

create table if not exists public.user_reports (
  id          uuid        primary key default gen_random_uuid(),
  reporter_id uuid        not null references auth.users(id) on delete cascade,
  reported_id uuid        not null references auth.users(id) on delete cascade,
  reason      text        not null check (reason in
                ('harassment', 'inappropriate_content', 'spam', 'impersonation', 'safety', 'other')),
  description text        check (description is null or char_length(description) <= 1000),
  -- Recent chat messages between the two students, copied at report time.
  evidence    jsonb       not null default '[]'::jsonb,
  status      text        not null default 'open' check (status in ('open', 'reviewed', 'dismissed')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  reviewed_by uuid        references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  constraint user_reports_no_self check (reporter_id <> reported_id)
);

-- One open report per reporter and reported student.
create unique index if not exists idx_user_reports_one_open
  on public.user_reports (reporter_id, reported_id) where status = 'open';
create index if not exists idx_user_reports_queue
  on public.user_reports (status, created_at desc);

alter table public.user_reports enable row level security;
revoke all on public.user_reports from public, anon, authenticated;

create table if not exists public.app_admins (
  user_id    uuid        primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.app_admins enable row level security;
revoke all on public.app_admins from public, anon, authenticated;

-- ── helpers used by policies and triggers ────────────────────────────────────
-- block_private is not exposed through the API, so students cannot call these
-- to find out who has blocked them.

create or replace function block_private.blocked_between(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.user_blocks
     where (blocker_id = a and blocked_id = b) or (blocker_id = b and blocked_id = a)
  );
$$;

create or replace function block_private.has_blocked_me(other uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.user_blocks
     where blocker_id = other and blocked_id = (select auth.uid())
  );
$$;

create or replace function block_private.reject_blocked_connection()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status::text in ('pending', 'accepted')
     and block_private.blocked_between(new.requester_id, new.receiver_id) then
    raise exception 'INTERACTION_BLOCKED' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on all functions in schema block_private from public, anon, authenticated;
grant usage on schema block_private to authenticated;
grant execute on function block_private.blocked_between(uuid, uuid) to authenticated;
grant execute on function block_private.has_blocked_me(uuid) to authenticated;

-- ── enforcement ──────────────────────────────────────────────────────────────

drop trigger if exists reject_blocked_connection on public.connections;
create trigger reject_blocked_connection
  before insert or update of status on public.connections
  for each row execute function block_private.reject_blocked_connection();

-- Restrictive policies are ANDed with the existing permissive ones.
drop policy if exists connection_messages_not_blocked on public.connection_messages;
create policy connection_messages_not_blocked on public.connection_messages
  as restrictive for insert to authenticated
  with check (not exists (
    select 1 from public.connections c
     where c.id = connection_messages.connection_id
       and block_private.blocked_between(c.requester_id, c.receiver_id)
  ));

drop policy if exists session_notes_not_blocked on public.session_notes;
create policy session_notes_not_blocked on public.session_notes
  as restrictive for insert to authenticated
  with check (not exists (
    select 1 from public.connections c
     where c.id = session_notes.connection_id
       and block_private.blocked_between(c.requester_id, c.receiver_id)
  ));

drop policy if exists favorite_partners_not_blocked on public.favorite_partners;
create policy favorite_partners_not_blocked on public.favorite_partners
  as restrictive for insert to authenticated
  with check (not block_private.blocked_between(user_id, favorite_user_id));

drop policy if exists goals_hidden_from_blocked on public.matching_goals;
create policy goals_hidden_from_blocked on public.matching_goals
  as restrictive for select to authenticated
  using (not block_private.has_blocked_me(user_id));

drop policy if exists group_messages_hide_blocked on public.group_messages;
create policy group_messages_hide_blocked on public.group_messages
  as restrictive for select to authenticated
  using (sender_id is null or not exists (
    select 1 from public.user_blocks b
     where b.blocker_id = (select auth.uid()) and b.blocked_id = group_messages.sender_id
  ));

-- ── block ────────────────────────────────────────────────────────────────────

create or replace function public.block_user(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  added integer;
  session_row record;
begin
  if actor is null then
    raise exception 'SIGN_IN_REQUIRED' using errcode = '42501';
  end if;
  if p_user_id = actor then
    raise exception 'CANNOT_TARGET_SELF' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'USER_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into public.user_blocks (blocker_id, blocked_id)
  values (actor, p_user_id)
  on conflict do nothing;
  get diagnostics added = row_count;
  if added = 0 then
    return jsonb_build_object('blocked', true, 'already_blocked', true);
  end if;

  -- Pending requests are closed the same way a normal decline or cancel would
  -- close them, so nothing tells the other student that they were blocked.
  update public.connections set status = 'rejected'
   where status = 'pending' and receiver_id = actor and requester_id = p_user_id;
  update public.connections set status = 'cancelled'
   where status = 'pending' and requester_id = actor and receiver_id = p_user_id;

  for session_row in
    update public.study_sessions
       set cancelled_at = clock_timestamp(), cancelled_by = actor, updated_at = clock_timestamp()
     where cancelled_at is null
       and proposed_end > clock_timestamp()
       and ((requester_id = actor and receiver_id = p_user_id)
         or (requester_id = p_user_id and receiver_id = actor))
    returning id, request_id, proposed_start, proposed_end
  loop
    -- Still tell them, so nobody waits at a meeting that will not happen.
    perform reminder_private.notify(
      p_user_id,
      'session_cancelled',
      'Study session cancelled',
      'A study session scheduled for '
        || reminder_private.when_text(p_user_id, session_row.proposed_start, session_row.proposed_end)
        || ' was cancelled.',
      jsonb_build_object(
        'event', 'session_cancelled',
        'session_kind', 'partner',
        'session_id', session_row.id,
        'connection_id', session_row.request_id,
        'starts_at', session_row.proposed_start,
        'ends_at', session_row.proposed_end,
        'details_path', '/sessions'
      )
    );
  end loop;

  delete from public.favorite_partners
   where (user_id = actor and favorite_user_id = p_user_id)
      or (user_id = p_user_id and favorite_user_id = actor);

  return jsonb_build_object('blocked', true, 'already_blocked', false);
end;
$$;

create or replace function public.list_blocked_users()
returns table (user_id uuid, display_name text, blocked_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select b.blocked_id,
         reminder_private.display_name(b.blocked_id, null),
         b.created_at
    from public.user_blocks b
   where b.blocker_id = (select auth.uid())
   order by b.created_at desc;
$$;

-- For handlers that write nothing (video tokens): false when the caller is not
-- a participant of an accepted connection, or either side has blocked the other.
create or replace function public.connection_is_open(p_connection_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.connections c
     where c.id = p_connection_id
       and c.status::text = 'accepted'
       and (select auth.uid()) in (c.requester_id, c.receiver_id)
       and not block_private.blocked_between(c.requester_id, c.receiver_id)
  );
$$;

-- ── report ───────────────────────────────────────────────────────────────────

create or replace function public.submit_user_report(
  p_user_id uuid,
  p_reason text,
  p_description text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  note text := nullif(btrim(coalesce(p_description, '')), '');
  snapshot jsonb;
  report_id uuid;
  inserted boolean;
begin
  if actor is null then
    raise exception 'SIGN_IN_REQUIRED' using errcode = '42501';
  end if;
  if p_user_id = actor then
    raise exception 'CANNOT_TARGET_SELF' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'USER_NOT_FOUND' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(to_jsonb(recent) order by recent.created_at), '[]'::jsonb)
    into snapshot
    from (
      select m.id, m.sender_id, m.kind, m.body, m.created_at
        from public.connection_messages m
        join public.connections c on c.id = m.connection_id
       where (c.requester_id = actor and c.receiver_id = p_user_id)
          or (c.requester_id = p_user_id and c.receiver_id = actor)
       order by m.created_at desc
       limit 20
    ) recent;

  -- A second report while one is open updates it instead of adding a row.
  insert into public.user_reports as r (reporter_id, reported_id, reason, description, evidence)
  values (actor, p_user_id, p_reason, note, snapshot)
  on conflict (reporter_id, reported_id) where status = 'open'
  do update set
    reason = excluded.reason,
    description = coalesce(excluded.description, r.description),
    evidence = coalesce((
      select jsonb_agg(item order by item->>'created_at')
        from (select distinct value as item
                from jsonb_array_elements(r.evidence || excluded.evidence)) merged
    ), '[]'::jsonb),
    updated_at = clock_timestamp()
  returning r.id, (r.xmax = 0) into report_id, inserted;

  return jsonb_build_object('report_id', report_id, 'duplicate', not inserted);
end;
$$;

-- ── administration ───────────────────────────────────────────────────────────

create or replace function public.is_app_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.app_admins where user_id = (select auth.uid()));
$$;

create or replace function public.admin_list_reports(p_status text default null)
returns table (
  id               uuid,
  reporter_id      uuid,
  reporter_name    text,
  reported_id      uuid,
  reported_name    text,
  reason           text,
  description      text,
  evidence         jsonb,
  status           text,
  created_at       timestamptz,
  updated_at       timestamptz,
  reviewed_at      timestamptz,
  reports_against  bigint
)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if not public.is_app_admin() then
    raise exception 'NOT_ADMIN' using errcode = '42501';
  end if;
  return query
    select r.id,
           r.reporter_id,
           reminder_private.display_name(r.reporter_id, null),
           r.reported_id,
           reminder_private.display_name(r.reported_id, null),
           r.reason,
           r.description,
           r.evidence,
           r.status,
           r.created_at,
           r.updated_at,
           r.reviewed_at,
           (select count(*) from public.user_reports x where x.reported_id = r.reported_id)
      from public.user_reports r
     where p_status is null or r.status = p_status
     order by r.created_at desc
     limit 200;
end;
$$;

create or replace function public.admin_resolve_report(p_report_id uuid, p_status text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_app_admin() then
    raise exception 'NOT_ADMIN' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('reviewed', 'dismissed') then
    raise exception 'INVALID_STATUS' using errcode = '22023';
  end if;
  update public.user_reports
     set status = p_status,
         reviewed_by = (select auth.uid()),
         reviewed_at = clock_timestamp(),
         updated_at = clock_timestamp()
   where id = p_report_id;
  if not found then
    raise exception 'REPORT_NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object('report_id', p_report_id, 'status', p_status);
end;
$$;

revoke all on function public.block_user(uuid) from public, anon;
revoke all on function public.list_blocked_users() from public, anon;
revoke all on function public.connection_is_open(uuid) from public, anon;
revoke all on function public.submit_user_report(uuid, text, text) from public, anon;
revoke all on function public.is_app_admin() from public, anon;
revoke all on function public.admin_list_reports(text) from public, anon;
revoke all on function public.admin_resolve_report(uuid, text) from public, anon;
grant execute on function public.block_user(uuid) to authenticated;
grant execute on function public.list_blocked_users() to authenticated;
grant execute on function public.connection_is_open(uuid) to authenticated;
grant execute on function public.submit_user_report(uuid, text, text) to authenticated;
grant execute on function public.is_app_admin() to authenticated;
grant execute on function public.admin_list_reports(text) to authenticated;
grant execute on function public.admin_resolve_report(uuid, text) to authenticated;

commit;
