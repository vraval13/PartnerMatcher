-- US-20 Verify Student Identity
--
-- A student proves they belong to their institution by clicking a single-use
-- link sent to their institutional email address. Verification is stored in
-- its own table instead of on `profiles`, because students may update their own
-- profile row under RLS; nothing here is writable by a signed-in user.
--
-- Writes happen only from the Next.js server with the service-role key:
--   * POST /api/v1/verification          upserts the pending request (token hash)
--   * POST /api/v1/verification/confirm  calls confirm_student_verification()
-- Other students can only learn "is this user verified, and at which email
-- domain" through verified_students(), never the address itself.

begin;

create table if not exists public.student_verifications (
  user_id              uuid        primary key references auth.users (id) on delete cascade,

  -- Current, confirmed verification (null until the first link is used)
  verified_email       text        check (verified_email is null or char_length(verified_email) <= 254),
  institution          text        check (institution is null or char_length(institution) <= 160),
  verified_at          timestamptz,

  -- Outstanding request. Only the SHA-256 hash of the emailed token is stored.
  pending_email        text        check (pending_email is null or char_length(pending_email) <= 254),
  pending_institution  text        check (pending_institution is null or char_length(pending_institution) <= 160),
  token_hash           text        check (token_hash is null or token_hash ~ '^[0-9a-f]{64}$'),
  token_expires_at     timestamptz,

  -- Resend throttling (cool-down + daily cap), enforced by the API
  last_sent_at         timestamptz,
  send_count           integer     not null default 0 check (send_count >= 0),
  send_window_started_at timestamptz,

  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  constraint student_verifications_verified_complete check (
    (verified_at is null and verified_email is null and institution is null)
    or (verified_at is not null and verified_email is not null and institution is not null)
  ),
  constraint student_verifications_pending_complete check (
    (token_hash is null and token_expires_at is null and pending_email is null and pending_institution is null)
    or (token_hash is not null and token_expires_at is not null and pending_email is not null and pending_institution is not null)
  )
);

-- One institutional mailbox can verify only one PartnerMatcher account.
create unique index if not exists student_verifications_verified_email_key
  on public.student_verifications (lower(verified_email))
  where verified_at is not null;

create unique index if not exists student_verifications_token_hash_key
  on public.student_verifications (token_hash)
  where token_hash is not null;

-- Self-contained updated_at trigger (doesn't depend on a shared helper).
create or replace function public.student_verifications_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_student_verifications_updated_at on public.student_verifications;
create trigger trg_student_verifications_updated_at
  before update on public.student_verifications
  for each row execute function public.student_verifications_touch_updated_at();

-- ── Access control ──────────────────────────────────────────────────────────
alter table public.student_verifications enable row level security;

-- Supabase grants new public tables to anon/authenticated by default; take that
-- back, then allow a student to read (never write) their own row. token_hash
-- and the throttle counters are excluded from the column grant.
revoke all on public.student_verifications from anon, authenticated;
grant select (
  user_id, verified_email, institution, verified_at,
  pending_email, pending_institution, token_expires_at, last_sent_at,
  created_at, updated_at
) on public.student_verifications to authenticated;

drop policy if exists student_verifications_select_own on public.student_verifications;
create policy student_verifications_select_own
  on public.student_verifications
  for select
  to authenticated
  using (user_id = (select auth.uid()));

-- ── Badge lookup for other students ─────────────────────────────────────────
-- A verification only counts while the profile still names the institution it
-- was issued for (normalised the same way as lib/verification/institutions.ts).
create or replace function public.verified_students(p_user_ids uuid[])
returns table (user_id uuid, email_domain text)
language sql
stable
security definer
set search_path = ''
as $$
  select v.user_id, split_part(v.verified_email, '@', 2) as email_domain
  from public.student_verifications v
  join public.profiles p on p.user_id = v.user_id
  where v.user_id = any (p_user_ids[1:1000])
    and v.verified_at is not null
    and lower(regexp_replace(btrim(coalesce(p.university, '')), '\s+', ' ', 'g'))
      = lower(regexp_replace(btrim(v.institution), '\s+', ' ', 'g'));
$$;

revoke all on function public.verified_students(uuid[]) from public, anon;
grant execute on function public.verified_students(uuid[]) to authenticated, service_role;

-- ── Token confirmation (service role only) ──────────────────────────────────
-- Atomically consumes a token: row lock, expiry check, one-mailbox-one-account
-- check, then promotes the pending email to the verified one.
create or replace function public.confirm_student_verification(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.student_verifications;
  confirmed_at timestamptz := now();
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'VERIFICATION_TOKEN_INVALID' using errcode = 'P0001';
  end if;

  select * into r
  from public.student_verifications v
  where v.token_hash = p_token_hash
  for update;

  if not found then
    raise exception 'VERIFICATION_TOKEN_INVALID' using errcode = 'P0001';
  end if;

  if r.token_expires_at <= confirmed_at then
    raise exception 'VERIFICATION_TOKEN_EXPIRED' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.student_verifications o
    where o.user_id <> r.user_id
      and o.verified_at is not null
      and lower(o.verified_email) = lower(r.pending_email)
  ) then
    raise exception 'VERIFICATION_EMAIL_IN_USE' using errcode = 'P0001';
  end if;

  update public.student_verifications v
  set verified_email      = r.pending_email,
      institution         = r.pending_institution,
      verified_at         = confirmed_at,
      pending_email       = null,
      pending_institution = null,
      token_hash          = null,
      token_expires_at    = null
  where v.user_id = r.user_id;

  return jsonb_build_object(
    'user_id', r.user_id,
    'verified_email', r.pending_email,
    'institution', r.pending_institution,
    'verified_at', confirmed_at
  );
end;
$$;

revoke all on function public.confirm_student_verification(text) from public, anon, authenticated;
grant execute on function public.confirm_student_verification(text) to service_role;

commit;
