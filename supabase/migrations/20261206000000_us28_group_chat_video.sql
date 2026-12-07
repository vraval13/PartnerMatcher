-- US-28: Group chat and video for study groups
--
-- Builds on US-21 (study_groups / study_group_members) and reuses the US-26
-- chat + LiveKit patterns, but scoped to a group instead of a connection.
--
-- Security model (RLS) — "authorized study group members" only:
--   * Only current members of a study group can read its messages and read
--     markers. Membership is resolved by one SECURITY DEFINER predicate,
--     public.is_study_group_member(group_id), which always answers for
--     auth.uid() (no probing other students) and bypasses RLS so the
--     study_group_members policies can use it without infinite recursion.
--   * Only a current member can post, only as themselves. Messages are
--     immutable (no update/delete grant).
--   * Leaving or being removed deletes the membership row, so every later
--     read, insert, realtime event and video token is refused — that is the
--     single revocation point for AC 4.
--   * Video calls need no table: the server signs a LiveKit token for the
--     group's room only after the same membership check, and a 'call' message
--     lets the other members join.
begin;

-- ── membership predicate ─────────────────────────────────────────────────────
-- SECURITY DEFINER so policies on study_group_members can call it without
-- recursing into their own table. It never takes a user argument, so it can
-- only ever answer "am I in this group?".

create or replace function public.is_study_group_member(target_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.study_group_members m
     where m.group_id = target_group_id
       and m.user_id = (select auth.uid())
  );
$$;

revoke all on function public.is_study_group_member(uuid) from public, anon;
grant execute on function public.is_study_group_member(uuid) to authenticated;

-- Members of a group may see each other (sender names, member list). The
-- own-row policy from US-21 stays, and policies are OR'd.
drop policy if exists study_group_members_group_read on public.study_group_members;
create policy study_group_members_group_read on public.study_group_members
  for select to authenticated
  using (public.is_study_group_member(study_group_members.group_id));

-- ── messages ─────────────────────────────────────────────────────────────────

create table if not exists public.group_messages (
  id         uuid        primary key default gen_random_uuid(),
  group_id   uuid        not null references public.study_groups(id) on delete cascade,
  sender_id  uuid        default auth.uid() references auth.users(id) on delete set null,
  kind       text        not null default 'text' check (kind in ('text', 'call', 'system')),
  body       text        not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  -- Only the group's own notices may be authorless.
  constraint group_messages_author check (kind = 'system' or sender_id is not null)
);

create index if not exists idx_group_messages_thread
  on public.group_messages (group_id, created_at desc, id desc);

alter table public.group_messages enable row level security;

drop policy if exists group_messages_select on public.group_messages;
create policy group_messages_select
  on public.group_messages for select to authenticated
  using (public.is_study_group_member(group_messages.group_id));

drop policy if exists group_messages_insert on public.group_messages;
create policy group_messages_insert
  on public.group_messages for insert to authenticated
  with check (
    sender_id = (select auth.uid())
    and kind in ('text', 'call')
    and public.is_study_group_member(group_messages.group_id)
  );

revoke all on public.group_messages from anon;
revoke update, delete on public.group_messages from authenticated;
grant select, insert on public.group_messages to authenticated;

-- ── read receipts ────────────────────────────────────────────────────────────

create table if not exists public.group_reads (
  group_id     uuid        not null references public.study_groups(id) on delete cascade,
  user_id      uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

alter table public.group_reads enable row level security;

drop policy if exists group_reads_select on public.group_reads;
create policy group_reads_select
  on public.group_reads for select to authenticated
  using (public.is_study_group_member(group_reads.group_id));

drop policy if exists group_reads_insert on public.group_reads;
create policy group_reads_insert
  on public.group_reads for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and public.is_study_group_member(group_reads.group_id)
  );

drop policy if exists group_reads_update on public.group_reads;
create policy group_reads_update
  on public.group_reads for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.group_reads from anon;
revoke delete on public.group_reads from authenticated;
grant select, insert, update on public.group_reads to authenticated;

-- ── membership notices ───────────────────────────────────────────────────────
-- A joining member gets a 'system' line in the thread. Only INSERT is handled
-- by a trigger: departures are written by the functions below, which run while
-- the group and the student still exist (a cascade delete would otherwise try
-- to reference rows that are already gone).

create or replace function public.announce_study_group_join()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  who text;
  is_owner boolean;
begin
  select coalesce(g.display_name, 'A student') into who
    from public.matching_goals g
   where g.user_id = new.user_id and g.archived_at is null
   order by g.created_at
   limit 1;

  select s.created_by = new.user_id into is_owner
    from public.study_groups s where s.id = new.group_id;

  insert into public.group_messages(group_id, sender_id, kind, body)
  values (
    new.group_id,
    new.user_id,
    'system',
    coalesce(who, 'A student')
      || case when coalesce(is_owner, false) then ' started this study group.'
              else ' joined the study group.' end
  );
  return null;
end;
$$;

revoke all on function public.announce_study_group_join() from public, anon, authenticated;

drop trigger if exists study_group_join_notice on public.study_group_members;
create trigger study_group_join_notice
after insert on public.study_group_members
for each row execute function public.announce_study_group_join();

-- ── leaving and removal (AC 4) ───────────────────────────────────────────────

create or replace function public.leave_study_group(target_group_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  who text;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;

  if not exists (select 1 from public.study_groups s where s.id = target_group_id) then
    raise exception 'GROUP_NOT_FOUND' using errcode = 'P0002';
  end if;

  if not exists (
    select 1 from public.study_group_members m
     where m.group_id = target_group_id and m.user_id = (select auth.uid())
  ) then
    raise exception 'NOT_GROUP_MEMBER' using errcode = '42501';
  end if;

  select coalesce(g.display_name, 'A student') into who
    from public.matching_goals g
   where g.user_id = (select auth.uid()) and g.archived_at is null
   order by g.created_at
   limit 1;

  -- Written before the membership row goes away, so the notice is allowed.
  insert into public.group_messages(group_id, sender_id, kind, body)
  values (target_group_id, (select auth.uid()), 'system',
          coalesce(who, 'A student') || ' left the study group.');

  delete from public.group_reads
   where group_id = target_group_id and user_id = (select auth.uid());
  delete from public.study_group_members
   where group_id = target_group_id and user_id = (select auth.uid());

  return target_group_id;
end;
$$;

create or replace function public.remove_study_group_member(
  target_group_id uuid,
  target_user_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
  who text;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;

  select s.created_by into owner
    from public.study_groups s where s.id = target_group_id;

  if owner is null then
    raise exception 'GROUP_NOT_FOUND' using errcode = 'P0002';
  end if;

  if owner <> (select auth.uid()) then
    raise exception 'NOT_GROUP_OWNER' using errcode = '42501';
  end if;

  if target_user_id = (select auth.uid()) then
    raise exception 'REMOVE_SELF_NOT_ALLOWED' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.study_group_members m
     where m.group_id = target_group_id and m.user_id = target_user_id
  ) then
    raise exception 'NOT_GROUP_MEMBER' using errcode = 'P0002';
  end if;

  select coalesce(g.display_name, 'A student') into who
    from public.matching_goals g
   where g.user_id = target_user_id and g.archived_at is null
   order by g.created_at
   limit 1;

  insert into public.group_messages(group_id, sender_id, kind, body)
  values (target_group_id, target_user_id, 'system',
          coalesce(who, 'A student') || ' was removed from the study group.');

  delete from public.group_reads
   where group_id = target_group_id and user_id = target_user_id;
  delete from public.study_group_members
   where group_id = target_group_id and user_id = target_user_id;

  return target_group_id;
end;
$$;

revoke all on function public.leave_study_group(uuid) from public, anon;
revoke all on function public.remove_study_group_member(uuid, uuid) from public, anon;
grant execute on function public.leave_study_group(uuid) to authenticated;
grant execute on function public.remove_study_group_member(uuid, uuid) to authenticated;

-- ── my group chats ───────────────────────────────────────────────────────────
-- SECURITY INVOKER: every row is still filtered by the caller's RLS, so this
-- only ever lists groups the caller is currently a member of.

create or replace function public.list_study_group_chats()
returns table (
  group_id          uuid,
  matching_goal_id  uuid,
  created_by        uuid,
  capacity          smallint,
  participant_count smallint,
  joined_at         timestamptz,
  last_body         text,
  last_kind         text,
  last_sender_id    uuid,
  last_at           timestamptz,
  unread_count      bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    s.id,
    s.matching_goal_id,
    s.created_by,
    s.capacity,
    s.participant_count,
    mine.joined_at,
    m.body,
    m.kind,
    m.sender_id,
    m.created_at,
    (
      select count(*)
        from public.group_messages u
       where u.group_id = s.id
         and coalesce(u.sender_id, '00000000-0000-0000-0000-000000000000'::uuid)
             <> (select auth.uid())
         and u.created_at > coalesce(r.last_read_at, mine.joined_at)
    )
  from public.study_group_members mine
  join public.study_groups s on s.id = mine.group_id
  left join lateral (
    select x.body, x.kind, x.sender_id, x.created_at
      from public.group_messages x
     where x.group_id = s.id
     order by x.created_at desc, x.id desc
     limit 1
  ) m on true
  left join public.group_reads r
    on r.group_id = s.id and r.user_id = (select auth.uid())
  where mine.user_id = (select auth.uid())
  order by coalesce(m.created_at, mine.joined_at) desc;
$$;

revoke all on function public.list_study_group_chats() from public, anon;
grant execute on function public.list_study_group_chats() to authenticated;

-- ── realtime ─────────────────────────────────────────────────────────────────
-- Postgres Changes are delivered per subscriber under RLS, so a student who
-- left or was removed stops receiving group messages immediately.
--
-- study_group_members is deliberately NOT published: Supabase does not apply
-- RLS to DELETE events (the old row carries only its primary key), so
-- publishing it would broadcast every "student X left group Y" pair to any
-- subscriber. Remaining members learn about roster changes from the 'system'
-- message each join/leave/removal writes, and a student who lost access finds
-- out from their next request (403 NOT_GROUP_MEMBER).

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public'
         and tablename = 'group_messages'
    ) then
      alter publication supabase_realtime add table public.group_messages;
    end if;
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public'
         and tablename = 'group_reads'
    ) then
      alter publication supabase_realtime add table public.group_reads;
    end if;
  end if;
end $$;

commit;
