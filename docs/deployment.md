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

# US-20 student verification email — server-side only
APP_URL=https://<your-domain>            # base URL used in emailed links
SMTP_HOST=smtp.resend.com                # same provider as Supabase Auth → SMTP Settings
SMTP_PORT=465                            # 465 = implicit TLS, 587 = STARTTLS
SMTP_USER=resend
SMTP_PASS=<smtp-password-or-api-key>
SMTP_FROM="PartnerMatcher <no-reply@<your-domain>>"
# SMTP_SECURE=true                       # optional; defaults to true only for port 465
```

> `SUPABASE_SERVICE_ROLE_KEY` is used by the dev-only `/api/auth/register` route and by the
> US-20 verification routes (`/api/v1/verification*`). Verification writes need it because students
> must not be able to write their own verification. Without it, verification returns 503 and
> the rest of the app keeps working.
> **Never put it in a `NEXT_PUBLIC_` variable. Never commit `.env` files.**

### Student verification email (US-20)

Supabase Auth's SMTP only sends Auth emails (sign-up confirmation, magic link, password reset,
email change). It can't email a *second* address, such as a student's institutional email, without
changing their login email. So the app sends this email itself through **the same SMTP provider**:

1. **Pick a provider** and verify your sending domain (SPF/DKIM): Resend, Brevo, SendGrid, Postmark,
   Amazon SES, or a Gmail/Workspace app password for testing.
2. **Supabase → Authentication → Emails → SMTP Settings**: enable *Custom SMTP* and enter the same
   host, port, username, password, sender email and sender name. The built-in sender only delivers
   to project team members and allows very few emails per hour.
3. **Supabase → Authentication → Rate Limits**: raise *emails sent per hour* (the limit applies to Auth emails).
4. **Supabase → Authentication → URL Configuration**: set *Site URL* to your production domain and
   add `https://<your-domain>/**` and `http://localhost:3000/**` to *Redirect URLs*.
5. **Vercel → Settings → Environment Variables** (Production and Preview): add `APP_URL`, `SMTP_*` and
   `SUPABASE_SERVICE_ROLE_KEY`, then redeploy.
6. Apply `supabase/migrations/20261201000000_us20_student_verification.sql` (see below).

In local development without `SMTP_*`, the link is printed to the `next dev` terminal. In
production a missing SMTP config returns `503 EMAIL_NOT_CONFIGURED`; there is no silent no-op.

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
`supabase db push` (linked project) or by pasting each file into the **SQL Editor**. For example,
`20261201000000_us20_student_verification.sql` adds `student_verifications`,
`verified_students()` and `confirm_student_verification()`. It is idempotent and wrapped in a transaction.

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

- Frontend: `partnermatcher.app` → Vercel (SSL auto-provisioned)
- Auth callback: `partnermatcher.app/auth/callback` → must be added to Supabase redirect URL allowlist

---

_Last updated: 2026-11-01 (Sprint 4 — Supabase-only architecture, no separate backend)._
