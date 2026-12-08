# Deployment Guide

PartnerMatcher is a Next.js + Supabase app. There is no separate backend server.

---

## Frontend — Vercel

### One-time setup

1. Install Vercel CLI:

   ```bash
   npm i -g vercel
   ```

2. Link the project (from `frontend/`):

   ```bash
   cd frontend
   vercel link
   ```

3. Set environment variables in the Vercel dashboard (see section below).

### Deploy

```bash
# Preview deploy
vercel

# Production deploy
vercel --prod
```

Or connect the GitHub repo — Vercel auto-deploys on push to `main`.

### Build settings (Vercel dashboard)

| Setting          | Value           |
| ---------------- | --------------- |
| Framework Preset | Next.js         |
| Root Directory   | `frontend`      |
| Build Command    | `npm run build` |
| Output Directory | `.next`         |
| Install Command  | `npm install`   |
| Node.js Version  | 20.x            |

---

## Environment variables

### Frontend (`frontend/.env` for dev · Vercel dashboard for prod)

```bash
# Supabase — public (safe to expose to browser)
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<your-anon-key>

# Supabase — server-side only (NEVER expose to browser)
SUPABASE_SERVICE_ROLE_KEY=<your-service-role-key>

# Sprint 5 · US-20 student verification email (Gmail + App Password) — server-side only
APP_URL=https://partnermatcher.vercel.app   # base URL used in emailed links (http://localhost:3000 locally)
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465                            # 465 = implicit TLS, 587 = STARTTLS
SMTP_USER=<your-gmail-address>
SMTP_PASS=<16-character-google-app-password>   # NOT your Gmail password
SMTP_FROM="PartnerMatcher <your-gmail-address>"  # must be the same Gmail address
# SMTP_SECURE=true                       # optional; defaults to true only for port 465

# Sprint 5 · US-26 / US-27 AI features — server-side only (optional)
GEMINI_API_KEY=<google-ai-studio-key>    # without it: keyword tags, template drafts/notes, Study Buddy notice
# GEMINI_MODEL=gemini-3.8-flash          # optional override

# Sprint 5 · US-26 one-to-one and US-28 group video meetings — server-side only (optional)
LIVEKIT_URL=wss://<project>.livekit.cloud
LIVEKIT_API_KEY=<livekit-api-key>
LIVEKIT_API_SECRET=<livekit-api-secret>  # without LiveKit keys: chat works, calls return 503

# Sprint 5 · US-29 session reminders — server-side only (required for reminders to fire)
CRON_SECRET=<long-random-string>         # the Bearer token the reminder cron route requires
```

> `SUPABASE_SERVICE_ROLE_KEY` is used by the dev-only `/api/auth/register` route and by the
> US-20 verification routes (`/api/v1/verification*`). Verification writes need it because students
> must not be able to write their own verification. Without it, verification returns 503 and
> the rest of the app keeps working.
> **Never put it in a `NEXT_PUBLIC_` variable. Never commit `.env` files.**

### Student verification email (US-20)

Supabase Auth's SMTP only sends Auth emails (sign-up confirmation, magic link, password reset,
email change). It can't email a _second_ address, such as a student's institutional email, without
changing their login email. So the app sends this email itself over SMTP with nodemailer.

**Team setup — Gmail with an App Password (no domain or DNS needed):**

1. On the sending Google account, turn on **2-Step Verification** (Google Account → Security).
2. Create an **App Password** (Google Account → Security → App passwords). Copy the 16 characters
   without spaces — this is `SMTP_PASS`.
3. Set `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER` = the Gmail address, and `SMTP_FROM`
   with the **same** Gmail address (Gmail rewrites any other sender).
4. Optionally use the same values in **Supabase → Authentication → Emails → SMTP Settings** so Auth
   emails also go through Gmail. The built-in Supabase sender only delivers to project team members
   and allows very few emails per hour.
5. **Supabase → Authentication → URL Configuration**: set _Site URL_ to `https://partnermatcher.vercel.app`
   and add `https://partnermatcher.vercel.app/**` and `http://localhost:3000/**` to _Redirect URLs_.
6. **Vercel → Settings → Environment Variables** (Production and Preview): add `APP_URL`, `SMTP_*` and
   `SUPABASE_SERVICE_ROLE_KEY`, then redeploy.
7. Apply `supabase/migrations/20261201000000_us20_student_verification.sql` (see below).

Gmail limits a personal account to about 500 emails per day, which is enough for a class project; the
app also limits each student to 5 verification emails per day. For a larger launch, switch to a
transactional provider (Resend, Brevo, SendGrid, Postmark, Amazon SES) with a verified domain — only
the `SMTP_*` values change.

In local development without `SMTP_*`, the link is printed to the `next dev` terminal. In
production a missing SMTP config returns `503 EMAIL_NOT_CONFIGURED`; there is no silent no-op.

---

## Session reminders scheduler (US-29)

Reminders are not sent by a page load — a scheduler calls `/api/v1/cron/session-reminders` every few
minutes, and the route runs `public.dispatch_session_reminders()` with the service-role key. The
dispatcher claims each reminder before writing it, so a run that is late, repeated, or overlapping
with another cannot double-remind: the cadence only sets how precise the lead time is.

**Vercel Cron (what the repo is set up for).** `vercel.json` already declares the job:

```json
{ "crons": [{ "path": "/api/v1/cron/session-reminders", "schedule": "*/5 * * * *" }] }
```

1. Generate a secret — `openssl rand -hex 32` — and add it as `CRON_SECRET` in
   **Vercel → Settings → Environment Variables** (Production, and Preview if you want reminders
   there). Vercel sends it automatically as `Authorization: Bearer $CRON_SECRET`; you do not
   configure the header anywhere.
2. Make sure `SUPABASE_SERVICE_ROLE_KEY` is set in the same environment — the route needs it to call
   a function that `authenticated` may not execute.
3. Redeploy, then check **Vercel → Settings → Cron Jobs** for the next run, and the function logs for
   the `{ reminders, partner, group, now }` result.

Without `CRON_SECRET` the route answers `503 CRON_NOT_CONFIGURED` and never builds a service-role
client — reminders simply don't fire, which is deliberate: dispatching unauthenticated would let
anyone trigger notifications. A wrong or missing token is `401 UNAUTHORIZED`.

> Cron jobs on Vercel's Hobby plan run at most once a day and the schedule is not honoured exactly.
> For a 5-minute cadence, use a Pro project or one of the alternatives below.

**Alternatives** — any of them works; the route is the only thing that needs reaching:

- **Supabase `pg_cron` + `pg_net`** (no Vercel cron needed, and the most direct): enable both
  extensions, then schedule the function itself —
  `select cron.schedule('session-reminders', '*/5 * * * *', $$select public.dispatch_session_reminders()$$);`
  This runs inside the database as the table owner, so it needs no `CRON_SECRET` and no HTTP hop.
- **GitHub Actions** on a `schedule:` trigger, calling the route with
  `curl -H "Authorization: Bearer $CRON_SECRET"` and `CRON_SECRET` stored as a repository secret.
- Any external scheduler (cron-job.org, Upstash QStash, EventBridge) sending the same Bearer header.

---

## Database — Supabase

### New project (fresh install)

1. Create a project at [supabase.com](https://supabase.com)
2. Go to **SQL Editor** and run the full schema:
   ```
   docs/sql/supabase_schema.sql
   ```
3. Enable auth providers: **Authentication → Providers → Google + GitHub**
4. Add redirect URLs: **Authentication → URL Configuration → Redirect URLs**
   ```
   http://localhost:3000/auth/callback
   https://<your-domain>/auth/callback
   ```

### Existing project (migrations)

Run patches in order in **SQL Editor**:

```
docs/sql/fix_profile_trigger.sql
```

This file is safe to re-run — all statements use `IF NOT EXISTS` or check `pg_constraint`/`pg_policies` before acting.

Feature migrations live in `supabase/migrations/` and are applied in filename order, either with
`supabase db push` (linked project) or by pasting each file into the **SQL Editor**. Check
**Database → Migrations** (or `supabase migration list`) first and never replay one that is already applied.

**Sprint 5 migrations, in order:**

1. `20261125000000_us09_duplicate_connection_prevention.sql` — US-09
2. `20261126000000_ai_topic_tags.sql` — US-26 (AI topic tags)
3. `20261127180000_us21_group_study_sessions.sql` — US-21
4. `20261128000000_partner_chat.sql` — US-26 (chat; also adds the tables to the `supabase_realtime` publication)
5. `20261129000000_session_notes.sql` — US-27
6. `20261129032746_us18_study_sessions_us14_recurring_partners.sql` — US-18 + US-14
7. `20261130000000_us19_activity_notifications.sql` — US-19 (defines the trigger function; confirm a trigger on `public.connections` calls it — see `database.md`)
8. `20261201000000_us20_student_verification.sql` — US-20
9. `20261206000000_us28_group_chat_video.sql` — US-28 (group chat and group video; also adds `group_messages` and `group_reads` to the `supabase_realtime` publication)
10. `20261207000000_us29_session_reminders.sql` — US-29 (preferences, group meetings, the reminder log and `dispatch_session_reminders()`; needs US-18, US-19 and US-28 already applied)
11. `20261208000000_us30_block_report.sql` — US-30 (block and report; needs partner chat, session notes, favorites and US-29 already applied)

To make someone a report reviewer (US-30), run this in the SQL editor with their user id from Authentication → Users:

```sql
insert into public.app_admins (user_id) values ('<user-uuid>');
```

After applying them, make sure **Realtime** is enabled for the project (chat, read receipts, typing, group chat), and set up the reminder scheduler (see above) — US-29 is the one feature that does nothing until something calls it on a schedule.

---

## CI/CD — GitHub Actions

Create `.github/workflows/ci.yml`:

```yaml
name: CI

on:
  push:
    branches: [main, vraval]
  pull_request:
    branches: [main]

jobs:
  frontend:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: frontend
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
          cache: "npm"
          cache-dependency-path: frontend/package-lock.json
      - run: npm ci
      - run: npm run lint
      - run: npx tsc --noEmit
      - run: npm run build
    env:
      NEXT_PUBLIC_SUPABASE_URL: ${{ secrets.NEXT_PUBLIC_SUPABASE_URL }}
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ${{ secrets.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY }}
```

Add `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` as GitHub Actions secrets (Settings → Secrets and variables → Actions).

---

## Rollback

### Frontend

```bash
vercel rollback [deployment-url]
```

Or in the Vercel dashboard: Deployments → find the last good deploy → Promote to Production.

### Database

Before any migration, create a manual backup:
Supabase Dashboard → Settings → Database → Backups → Create a backup.

---

## Domain & SSL

- Frontend: `partnermatcher.vercel.app` → Vercel (SSL auto-provisioned)
- Auth callback: `partnermatcher.vercel.app/auth/callback` → must be added to Supabase redirect URL allowlist
- Student verification links: `partnermatcher.vercel.app/verify-student?token=…` (built from `APP_URL`)

---

_Last updated: 2026-12-06 (Sprint 5 — Gmail SMTP, Gemini and LiveKit env vars, `CRON_SECRET` and the US-29 reminder scheduler, Sprint 5 migration order)._
