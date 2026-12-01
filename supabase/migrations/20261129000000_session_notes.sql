-- AI session notes
--
-- After a study session (chat and/or video call), either partner can ask
-- Gemini to summarise it into notes: a title, a summary, topics covered,
-- action items, and a plan for the next session. Notes belong to the
-- connection, so both partners see the same notes. The Study Buddy agent
-- reads them as long-term memory when planning the next session.
--
-- Security model (RLS):
--   * Only the two participants of a connection can read its notes.
--   * Only a participant can create notes, only as themselves, and only while
--     the connection is accepted.
--   * Notes are immutable; the author may delete their own notes.
begin;

create table if not exists public.session_notes (
  id            uuid        primary key default gen_random_uuid(),
  connection_id uuid        not null references public.connections(id) on delete cascade,
  author_id     uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  title         text        not null check (char_length(btrim(title)) between 1 and 120),
  summary       text        not null check (char_length(btrim(summary)) between 1 and 2000),
  topics        text[]      not null default '{}' check (cardinality(topics) <= 8),
  -- [{ "task": text, "owner": "author" | "partner" | "both" }]
  action_items  jsonb       not null default '[]'::jsonb
                check (jsonb_typeof(action_items) = 'array' and jsonb_array_length(action_items) <= 10),
  next_session  text        check (next_session is null or char_length(next_session) <= 600),
  source        text        not null default 'ai' check (source in ('ai', 'template')),
  message_count integer     not null default 0 check (message_count >= 0),
  created_at    timestamptz not null default now()
);

create index if not exists idx_session_notes_connection
  on public.session_notes (connection_id, created_at desc);

alter table public.session_notes enable row level security;

drop policy if exists session_notes_select on public.session_notes;
create policy session_notes_select
  on public.session_notes for select to authenticated
  using (
    exists (
      select 1 from public.connections c
       where c.id = session_notes.connection_id
         and (select auth.uid()) in (c.requester_id, c.receiver_id)
    )
  );

drop policy if exists session_notes_insert on public.session_notes;
create policy session_notes_insert
  on public.session_notes for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and exists (
      select 1 from public.connections c
       where c.id = session_notes.connection_id
         and c.status = 'accepted'
         and (select auth.uid()) in (c.requester_id, c.receiver_id)
    )
  );

drop policy if exists session_notes_delete on public.session_notes;
create policy session_notes_delete
  on public.session_notes for delete to authenticated
  using (author_id = (select auth.uid()));

grant select, insert, delete on public.session_notes to authenticated;

commit;
