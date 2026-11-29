begin;

create schema if not exists study_session_private;

-- Accepted requests are the source of the schedule and participants.
create table public.study_sessions (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique references public.connections(id) on delete cascade,
  requester_id uuid not null references auth.users(id) on delete cascade,
  receiver_id uuid not null references auth.users(id) on delete cascade,
  session_topic text,
  proposed_start timestamptz not null,
  proposed_end timestamptz not null,
  practice_subject_key text,
  outcome_status text not null default 'unreported'
    check (outcome_status in (
      'unreported', 'awaiting_other', 'completed', 'needs_verification', 'not_completed'
    )),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (requester_id <> receiver_id),
  check (proposed_start < proposed_end)
);

create table public.session_outcomes (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.study_sessions(id) on delete cascade,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  happened boolean not null,
  submitted_at timestamptz not null default now(),
  unique (session_id, reporter_id)
);

create index study_sessions_requester_schedule
  on public.study_sessions (requester_id, proposed_start desc, id desc);
create index study_sessions_receiver_schedule
  on public.study_sessions (receiver_id, proposed_start desc, id desc);
create index session_outcomes_reporter on public.session_outcomes (reporter_id);

alter table public.study_sessions enable row level security;
alter table public.session_outcomes enable row level security;
revoke all on public.study_sessions, public.session_outcomes from public, anon, authenticated;
grant select on public.study_sessions, public.session_outcomes to authenticated;

create policy study_sessions_read on public.study_sessions for select to authenticated
  using ((select auth.uid()) in (requester_id, receiver_id));

create policy session_outcomes_read_own on public.session_outcomes for select to authenticated
  using (reporter_id = (select auth.uid()));

-- Snapshot the practice subject when the request becomes a session. Later goal
-- edits, archiving or deletion must not rewrite the history of an accepted session.
create function study_session_private.create_session(request_row public.connections)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.study_sessions (
    request_id, requester_id, receiver_id, session_topic,
    proposed_start, proposed_end, practice_subject_key
  )
  select request_row.id, request_row.requester_id, request_row.receiver_id,
         request_row.session_topic, request_row.proposed_start, request_row.proposed_end,
         own_goal.subject_or_skill_key
  from (select 1) as seed
  left join public.matching_goals own_goal
    join public.matching_goals other_goal
      on other_goal.id = request_row.candidate_goal_id
     and other_goal.user_id = request_row.receiver_id
     and other_goal.category = 'skill_practice'
     and other_goal.subject_or_skill_key = own_goal.subject_or_skill_key
    on own_goal.id = request_row.goal_id
   and own_goal.user_id = request_row.requester_id
   and own_goal.category = 'skill_practice'
  where request_row.status = 'accepted'
    and request_row.proposed_start < request_row.proposed_end
    and request_row.requester_id <> request_row.receiver_id
  on conflict (request_id) do nothing;
$$;

create function study_session_private.on_connection_accepted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform study_session_private.create_session(new);
  return new;
end;
$$;

revoke all on function study_session_private.create_session(public.connections)
  from public, anon, authenticated;
revoke all on function study_session_private.on_connection_accepted()
  from public, anon, authenticated;

create trigger create_study_session_on_acceptance
after insert or update of status on public.connections
for each row when (new.status = 'accepted')
execute function study_session_private.on_connection_accepted();

-- Existing accepted requests with a real time window are immediately reportable.
select study_session_private.create_session(c)
from public.connections c
where c.status = 'accepted' and c.proposed_start < c.proposed_end;

create function study_session_private.record_outcome(p_session_id uuid, p_happened boolean)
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

  -- Serialize submissions for the same session so simultaneous replies see
  -- the committed result of the first report before calculating the aggregate.
  select * into session_row
  from public.study_sessions
  where id = p_session_id and actor in (requester_id, receiver_id)
  for update;
  if not found then
    raise exception using errcode = 'PT404', message = 'SESSION_NOT_FOUND';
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

-- Only the invoker wrapper is exposed through the REST API. The private writer
-- derives the reporter from the signed-in identity and rechecks participation.
create function public.record_session_outcome(p_session_id uuid, p_happened boolean)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select study_session_private.record_outcome(p_session_id, p_happened);
$$;

revoke all on schema study_session_private from public, anon, authenticated;
grant usage on schema study_session_private to authenticated;
revoke all on function study_session_private.record_outcome(uuid, boolean)
  from public, anon, authenticated;
grant execute on function study_session_private.record_outcome(uuid, boolean) to authenticated;

revoke all on function public.record_session_outcome(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.record_session_outcome(uuid, boolean) to authenticated;

-- Return only the caller's history for the selected practice goal. Current goal
-- and weekly slot eligibility are still evaluated by the existing US-07 matcher.
create function public.recurring_practice_partners(p_goal_id uuid)
returns table(partner_id uuid, completed_sessions integer)
language sql
stable
security invoker
set search_path = ''
as $$
  with practice_goal as (
    select g.user_id, g.subject_or_skill_key
    from public.matching_goals g
    join public.profiles p on p.user_id = g.user_id
    where g.id = p_goal_id
      and g.user_id = (select auth.uid())
      and g.category = 'skill_practice'
      and g.archived_at is null
      and p.is_discoverable
      and not p.matching_paused
  ), history as (
    select case when s.requester_id = g.user_id then s.receiver_id else s.requester_id end as partner,
           s.proposed_start, s.proposed_end
    from practice_goal g
    join public.study_sessions s on s.practice_subject_key = g.subject_or_skill_key
    where s.outcome_status = 'completed'
      and g.user_id in (s.requester_id, s.receiver_id)
  )
  select h.partner, count(distinct (h.proposed_start, h.proposed_end))::integer
  from history h
  join public.profiles p on p.user_id = h.partner
  where p.is_discoverable and not p.matching_paused
  group by h.partner
  having count(distinct (h.proposed_start, h.proposed_end)) >= 2;
$$;

revoke all on function public.recurring_practice_partners(uuid) from public, anon, authenticated;
grant execute on function public.recurring_practice_partners(uuid) to authenticated;

commit;
