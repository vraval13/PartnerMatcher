-- Partner chat & live meetings
--
-- One-to-one chat between the two students of an ACCEPTED connection, plus
-- read receipts. Video calls (LiveKit) need no tables: the server signs a
-- room token for connection participants, and a "call" message in the chat
-- lets the partner join.
--
-- Security model (RLS):
--   * Only the two participants of a connection can read its messages.
--   * Only a participant can send, only as themselves, and only while the
--     connection is accepted. Messages are immutable (no update/delete).
--   * Each participant manages only their own read marker; both can read
--     both markers (for "Seen" receipts).
begin;

-- ── messages ─────────────────────────────────────────────────────────────────

create table if not exists public.connection_messages (
  id            uuid        primary key default gen_random_uuid(),
  connection_id uuid        not null references public.connections(id) on delete cascade,
  sender_id     uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  kind          text        not null default 'text' check (kind in ('text', 'call')),
  body          text        not null check (char_length(btrim(body)) between 1 and 2000),
  created_at    timestamptz not null default now()
);

create index if not exists idx_connection_messages_thread
  on public.connection_messages (connection_id, created_at desc, id desc);

alter table public.connection_messages enable row level security;

drop policy if exists connection_messages_select on public.connection_messages;
create policy connection_messages_select
  on public.connection_messages for select to authenticated
  using (
    exists (
      select 1 from public.connections c
       where c.id = connection_messages.connection_id
         and (select auth.uid()) in (c.requester_id, c.receiver_id)
    )
  );

drop policy if exists connection_messages_insert on public.connection_messages;
create policy connection_messages_insert
  on public.connection_messages for insert to authenticated
  with check (
    sender_id = (select auth.uid())
    and exists (
      select 1 from public.connections c
       where c.id = connection_messages.connection_id
         and c.status = 'accepted'
         and (select auth.uid()) in (c.requester_id, c.receiver_id)
    )
  );

grant select, insert on public.connection_messages to authenticated;

-- ── read receipts ────────────────────────────────────────────────────────────

create table if not exists public.connection_reads (
  connection_id uuid        not null references public.connections(id) on delete cascade,
  user_id       uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  last_read_at  timestamptz not null default now(),
  primary key (connection_id, user_id)
);

alter table public.connection_reads enable row level security;

drop policy if exists connection_reads_select on public.connection_reads;
create policy connection_reads_select
  on public.connection_reads for select to authenticated
  using (
    exists (
      select 1 from public.connections c
       where c.id = connection_reads.connection_id
         and (select auth.uid()) in (c.requester_id, c.receiver_id)
    )
  );

drop policy if exists connection_reads_insert on public.connection_reads;
create policy connection_reads_insert
  on public.connection_reads for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.connections c
       where c.id = connection_reads.connection_id
         and (select auth.uid()) in (c.requester_id, c.receiver_id)
    )
  );

drop policy if exists connection_reads_update on public.connection_reads;
create policy connection_reads_update
  on public.connection_reads for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

grant select, insert, update on public.connection_reads to authenticated;

-- ── conversation list ────────────────────────────────────────────────────────
-- SECURITY INVOKER: every row is still filtered by the caller's RLS.

create or replace function public.list_conversations()
returns table (
  connection_id        uuid,
  partner_id           uuid,
  session_topic        text,
  connected_at         timestamptz,
  last_body            text,
  last_kind            text,
  last_sender_id       uuid,
  last_at              timestamptz,
  unread_count         bigint,
  partner_last_read_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    c.id,
    case when c.requester_id = (select auth.uid()) then c.receiver_id else c.requester_id end,
    c.session_topic,
    c.updated_at,
    m.body,
    m.kind,
    m.sender_id,
    m.created_at,
    (
      select count(*)
        from public.connection_messages u
       where u.connection_id = c.id
         and u.sender_id <> (select auth.uid())
         and u.created_at > coalesce(mine.last_read_at, '-infinity'::timestamptz)
    ),
    theirs.last_read_at
  from public.connections c
  left join lateral (
    select x.body, x.kind, x.sender_id, x.created_at
      from public.connection_messages x
     where x.connection_id = c.id
     order by x.created_at desc, x.id desc
     limit 1
  ) m on true
  left join public.connection_reads mine
    on mine.connection_id = c.id and mine.user_id = (select auth.uid())
  left join public.connection_reads theirs
    on theirs.connection_id = c.id and theirs.user_id <> (select auth.uid())
  where c.status = 'accepted'
    and (select auth.uid()) in (c.requester_id, c.receiver_id)
  order by coalesce(m.created_at, c.updated_at) desc;
$$;

revoke all on function public.list_conversations() from public;
grant execute on function public.list_conversations() to authenticated;

-- ── realtime ─────────────────────────────────────────────────────────────────
-- Postgres Changes on these tables are delivered per subscriber under RLS.

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public'
         and tablename = 'connection_messages'
    ) then
      alter publication supabase_realtime add table public.connection_messages;
    end if;
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public'
         and tablename = 'connection_reads'
    ) then
      alter publication supabase_realtime add table public.connection_reads;
    end if;
  end if;
end $$;

commit;
