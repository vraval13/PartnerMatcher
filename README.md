# PartnerMatcher

**Group Number:** I2-9

**Members:**

- Vyom Raval
- Kai Wu
- Bavan Baskar
- Zhaorui Zeng

**Project Name:** PartnerMatcher

**Course:** Software Engineering I

**Section:** I2

> Connect students with compatible study partners based on courses, goals, availability, and learning style.

PartnerMatcher is a full-stack web application built for NYU Software Engineering I. It matches university students with ideal study partners, helping them form meaningful learning relationships rather than random study groups.

**Live deployment:** [partnermatcher.vercel.app](https://partnermatcher.vercel.app)

---

## Quick Start

### Prerequisites

- Node.js ≥ 20
- Bun ≥ 1.0 (package manager — project uses `bun.lock`)

### Install and run

```bash
bun install
cp .env.example .env.local
bun run dev        # http://localhost:3000
bun run build      # production build
bun run lint       # ESLint
bunx prettier --check .   # format check
```

Configure the team's Supabase URL and publishable key in `.env.local`, then open http://localhost:3000.

### Demo accounts

`scripts/seed-demo-data.mjs` seeds 9 `@partnermatcher.demo` accounts with goals, availability, connections, and favorites, for demoing or recording without creating real data by hand:

```bash
node scripts/seed-demo-data.mjs
```

Safe to re-run — it deletes any existing `@partnermatcher.demo` accounts first, then recreates all of them. Password for every account below: **`Demo1234!`**

| Email                        | Name           | Role in the seed data                                                                  |
| ---------------------------- | -------------- | -------------------------------------------------------------------------------------- |
| `jordan@partnermatcher.demo` | Jordan Rivera  | Presenter account — goals, requests, sessions, and favorites all revolve around Jordan |
| `avery@partnermatcher.demo`  | Avery Chen     | Matches Jordan's course goal                                                           |
| `sofia@partnermatcher.demo`  | Sofia Martinez | Jordan's accepted connection — used for chat, video, and study sessions                |
| `marcus@partnermatcher.demo` | Marcus Johnson | Exam-prep match with an urgency-boosted score                                          |
| `priya@partnermatcher.demo`  | Priya Nair     | Chicago timezone, skill-practice goal — demonstrates timezone handling                 |
| `daniel@partnermatcher.demo` | Daniel Okafor  | Rejected connection request                                                            |
| `emma@partnermatcher.demo`   | Emma Rodriguez | Matching paused (US-16) — hidden from new searches until resumed                       |
| `liam@partnermatcher.demo`   | Liam O'Brien   | Private/unlisted goal — hidden from match results                                      |
| `zara@partnermatcher.demo`   | Zara Ahmed     | Pending connection request                                                             |

For the Sprint 6 stories (US-28–US-32: group chat/video, reminders, block/report, calendar, session experience), the seed script does not create groups, blocks, or reports — add those live, and give one account an admin row to reach `/admin/reports`:

```sql
insert into public.app_admins (user_id)
select id from auth.users where email = 'priya@partnermatcher.demo';
```

### Environment variables

| Variable                                                                            | Required?                  | Enables                                                                                     |
| ----------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`                 | Yes                        | Everything (browser-safe)                                                                   |
| `SUPABASE_SERVICE_ROLE_KEY`                                                         | For US-20                  | Dev-only register route and student-verification writes (server only)                       |
| `GEMINI_API_KEY` / `GEMINI_MODEL`                                                   | Optional                   | US-26 AI topic tags, Smart Connect, goal-from-sentence; US-27 Study Buddy and session notes |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET`                            | Optional                   | US-26 video meetings (`/meet/[id]`)                                                         |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` / `SMTP_SECURE` | Required in production     | US-20 verification emails (e.g. Gmail `smtp.gmail.com:465` with an App Password)            |
| `APP_URL`                                                                           | Required for US-20 in prod | Base URL used in the emailed verification link                                              |
| `CRON_SECRET`                                                                       | Required for US-29         | The Bearer token `/api/v1/cron/session-reminders` requires before it dispatches reminders   |

Every feature degrades cleanly when its optional keys are missing: AI features fall back to keyword/template output, calls return `503 CALL_UNAVAILABLE`, and in development the verification link is printed to the `next dev` terminal instead of being emailed. Without `CRON_SECRET` the reminder route answers `503 CRON_NOT_CONFIGURED` and never builds a service-role client, so reminders simply don't fire — scheduling, moving and cancelling sessions all keep working.

> **Security rules:**
>
> - Never commit `.env.local` or any `.env*` file
> - Never place `SUPABASE_SERVICE_ROLE_KEY` in a `NEXT_PUBLIC_` variable
> - `GEMINI_API_KEY`, `LIVEKIT_*`, `SMTP_*`, `APP_URL` and `CRON_SECRET` are server-only — never place them in a `NEXT_PUBLIC_` variable. The browser only ever receives a short-lived LiveKit room token
> - With Gmail SMTP, `SMTP_PASS` is a 16-character Google **App Password** (2-Step Verification required), never the account password, and `SMTP_FROM` must use the same Gmail address as `SMTP_USER`
> - OAuth providers and email confirmation are configured in Supabase Authentication, not by a frontend flag
> - `docs/sql/` is gitignored — it contains the full schema with sensitive structure

---

## AI-Use Disclosure

This project uses AI in two distinct ways:

1. **Building the project.** The team independently designed, developed, and implemented the project. All code was written and maintained by team members. Claude Code was used as an AI-assisted tool to review code, suggest improvements, assist with debugging, and support testing. The team evaluated and validated all suggestions, and all code was reviewed and tested by team members before being merged through the standard PR and CI process. No AI-generated code was directly adopted or merged without human review and approval.
2. **A feature of the product itself.** PartnerMatcher integrates **Google Gemini** (`@google/genai`) as a shipped, user-facing feature — not a build tool. Gemini powers AI topic tags and Smart Connect message drafting (US-26), the Study Buddy agent and AI meeting notes (US-27). These features are documented in [docs/features.md](docs/features.md), degrade gracefully (keyword/template fallback) when `GEMINI_API_KEY` is unset, and never act (e.g. send a request or message) without explicit user approval.

---

## Project Structure

```
PartnerMatcher/
├── app/                            # Next.js 16 App Router
│   ├── components/                 # Shared UI components
│   │   ├── ThemeProvider.tsx       # Dark/light theme context + toggle
│   │   ├── ThemeToggle.tsx         # Sun/moon icon button
│   │   ├── Navbar.tsx              # Floating pill navbar (landing page)
│   │   ├── PageLayout.tsx          # Shared Sidebar + main wrapper
│   │   ├── VerifiedBadge.tsx       # US-20: "Verified student · domain" badge
│   │   └── ScrollAnimations.tsx    # IntersectionObserver scroll-reveal
│   ├── dashboard/                  # /dashboard route
│   │   ├── Sidebar.tsx             # Left navigation sidebar (all app pages)
│   │   ├── RightSidebar.tsx        # Dashboard-only right panel
│   │   ├── DashboardClient.tsx     # Dashboard UI
│   │   └── page.tsx                # Server component + auth guard
│   ├── partners/                   # /partners route
│   │   ├── PartnersClient.tsx      # Matching UI: goals, AI tags, Smart Connect, recurring-partner banner (US-14)
│   │   ├── page.tsx                # Server component + auth guard
│   │   └── profile/[goalId]/       # Partner profile preview page (+ verified badge)
│   ├── requests/                   # /requests route
│   │   ├── RequestsClient.tsx      # Connection requests UI (received/sent tabs, Message / Video call)
│   │   └── page.tsx                # Server component + auth guard
│   ├── availability/               # /availability route
│   │   ├── AvailabilityClient.tsx  # US-26 redesign: per-goal slots, stat tiles, add/edit/delete
│   │   └── page.tsx
│   ├── sessions/                   # US-18: /sessions — study sessions + outcome reporting
│   │                               #   US-29: move / cancel an upcoming session
│   ├── notifications/              # US-19: /notifications — activity feed, filters, mark read
│   │                               #   US-29: #reminders — on/off + lead time
│   ├── groups/                     # US-21: /groups — create / join small study groups
│   │   └── [id]/                   # US-28: group chat + meet/ — group video (members only)
│   │                               #   US-29: scheduled group sessions panel
│   ├── messages/                   # US-26: /messages — partner chat + US-27 ✨ Notes drawer
│   ├── meet/[id]/                  # US-26: /meet/[id] — LiveKit video meeting
│   ├── assistant/                  # US-27: /assistant — Study Buddy AI agent
│   ├── verify-student/             # US-20: /verify-student — confirm the emailed link
│   ├── onboarding/                 # /onboarding route (7-step wizard)
│   ├── profile/                    # /profile + /profile/courses
│   │   ├── ProfileClient.tsx       # Profile editor
│   │   ├── StudentVerificationCard.tsx # US-20: institutional email verification card
│   │   ├── page.tsx
│   │   └── courses/
│   │       ├── CoursesClient.tsx   # Course management
│   │       └── page.tsx
│   ├── signin/                     # /signin route
│   ├── signup/                     # /signup route
│   ├── auth/callback/              # OAuth code exchange handler
│   ├── api/auth/register/          # Dev-only admin register route (404 in prod)
│   ├── api/v1/
│   │   ├── agent/                  # US-27: Study Buddy agent (NDJSON stream)
│   │   ├── ai/                     # US-26: Smart Connect draft-request + parse-goal
│   │   ├── connections/            # US-08–13 requests (US-09 duplicate guard, US-10 /sent);
│   │   │                           #   [id]/messages, read, call (US-26); [id]/notes (US-27)
│   │   ├── conversations/          # US-26: chat conversation list
│   │   ├── favorites/              # US-17: add/remove favorite partners
│   │   ├── cron/                   # US-29: session-reminders dispatcher (Bearer CRON_SECRET)
│   │   ├── groups/                 # US-28: my groups; [id]/messages, read, members, leave, call
│   │   │                           #   US-29: [id]/meetings, [id]/meetings/[meetingId]
│   │   ├── matches/                # US-04/05/07 ranked search (+ US-14 recurring suggestions)
│   │   ├── matching-goals/         # US-01 goals, US-02 availability, previews, US-26 topic-tags
│   │   ├── matching-status/        # US-16: pause/resume visibility
│   │   ├── me/sessions/            # US-18: list my study sessions
│   │   ├── me/preferences/         # US-29: reminder on/off + lead time
│   │   ├── sessions/               # US-18: session detail + outcome reports
│   │   │                           #   US-29: PATCH move / DELETE cancel
│   │   ├── notifications/          # US-19: list + mark read
│   │   └── verification/           # US-20: send link + confirm
│   ├── globals.css                 # Tailwind v4 + CSS token system + keyframes
│   └── layout.tsx                  # Root layout + ThemeProvider
├── lib/
│   ├── supabase/                   # Browser, server, admin clients
│   │   ├── client.ts               # createBrowserClient (Client Components)
│   │   ├── server.ts               # createServerClient cookie-based (Server Components)
│   │   └── admin.ts                # Service-role client (server only, never browser)
│   ├── auth/
│   │   └── errors.ts               # classifySignInError() — maps Supabase errors to user copy
│   ├── ai/                         # US-26/27: Gemini helper, request drafter, goal parser, session notes
│   ├── agent/                      # US-27: Study Buddy loop, tools, Gemini session, HTTP handler
│   ├── chat/                       # US-26: chat HTTP handlers + LiveKit call tokens
│   ├── groups/                     # US-28: group chat/video handlers, member gate, call tokens
│   │                               #   US-29: meetings.ts — schedule / move / cancel
│   ├── reminders/                  # US-29: shared lead times, preferences, cron dispatch
│   ├── sessions/                   # US-18: session list/detail/outcome handlers + types
│   ├── verification/               # US-20: token, institution domains, mailer (nodemailer), HTTP
│   ├── matching/                   # Matching engine (US-01/04/05/07/14/16)
│   │   ├── engine.ts               # rankCandidates(), scoring, urgency multiplier
│   │   ├── http.ts                 # POST /api/v1/matches handler (+ recurring + verified badges)
│   │   ├── information.ts          # Goal validation, field schemas
│   │   ├── topic-tags.ts           # AI topic tags: sanitize, keyword fallback, similarity (client-safe)
│   │   ├── topic-tagger.ts         # Server-only Gemini tagger with keyword fallback
│   │   └── status.ts               # Pause/resume matching status
│   ├── connections/
│   │   └── http.ts                 # US-08/09/10/11/12/13: eligibility check, duplicate prevention, request handler
│   ├── favorites/
│   │   └── http.ts                 # US-17: favorites handler
│   ├── availability/               # US-02: slot validation + CRUD
│   └── onboarding/                 # Course save helper
├── middleware.ts                   # Session check + onboarding guard (every request)
├── tests/                          # Node.js built-in test runner (tsx --test) — see Automated Tests
├── .github/workflows/
│   ├── ci.yaml                     # Format → lint → build → typecheck on every push/PR
│   └── merge-check.yaml            # Same checks after merging main (PR gate)
├── vercel.json                     # Deployment config + US-29 reminder cron (*/5 * * * *)
├── docs/                           # Project documentation
└── supabase/                       # Supabase config + migrations
```

---

## Documentation

| File                                         | Purpose                                        |
| -------------------------------------------- | ---------------------------------------------- |
| [docs/skills.md](docs/skills.md)             | Tech stack, required skills per role           |
| [docs/database.md](docs/database.md)         | Full DB schema, ERD, migration strategy        |
| [docs/architecture.md](docs/architecture.md) | System design, component map, data flow        |
| [docs/api.md](docs/api.md)                   | Supabase clients, auth operations, RLS summary |
| [docs/features.md](docs/features.md)         | Feature specs, current state, roadmap          |
| [docs/deployment.md](docs/deployment.md)     | Vercel, Docker, environment setup              |
| [docs/contributing.md](docs/contributing.md) | PR flow, commit conventions, branch rules      |
| [docs/changelog.md](docs/changelog.md)       | Version history                                |

---

## Tech Stack

| Layer           | Technology                                                     |
| --------------- | -------------------------------------------------------------- |
| Framework       | Next.js 16 (App Router, Turbopack)                             |
| Language        | TypeScript 5 (strict mode)                                     |
| Styling         | Tailwind CSS v4 + CSS custom properties                        |
| Runtime         | React 19                                                       |
| Auth & Database | Supabase (PostgreSQL 15 + RLS)                                 |
| Realtime        | Supabase Realtime (partner + group chat, typing, reads)        |
| Video           | LiveKit (`@livekit/components-react`) — 1:1 and group meetings |
| AI              | Google Gemini (`@google/genai`)                                |
| Email           | nodemailer over SMTP (US-20)                                   |
| Scheduling      | Vercel Cron → service-role RPC (US-29 session reminders)       |
| Sessions        | `@supabase/ssr` cookie-based sessions                          |
| Package manager | Bun                                                            |
| Linter          | ESLint (Next.js config)                                        |
| Formatter       | Prettier                                                       |
| Test runner     | Node.js built-in (`tsx --test`)                                |
| CI              | GitHub Actions                                                 |
| Icons           | Inline SVG                                                     |
| Fonts           | Geist Sans / Geist Mono                                        |

---

## Current Pages

| Route                        | Description                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                          | Landing page — hero, features, how-it-works, CTA, footer                                                                                    |
| `/signin`                    | Two-column sign-in: GitHub/Google OAuth + email/password                                                                                    |
| `/signup`                    | Registration with email or OAuth; confirmation-email sent state                                                                             |
| `/onboarding`                | 7-step wizard: university, major, year, study style, comm pref, timezone, courses                                                           |
| `/dashboard`                 | Dynamic layout — partner suggestions, stat tiles, right sidebar (calendar/profile)                                                          |
| `/profile`                   | Full profile editor with 4 sections + profile-completion sidebar card                                                                       |
| `/profile/courses`           | Add/remove courses with goal and semester                                                                                                   |
| `/partners`                  | Create matching goals (AI tags, goal from one sentence), search partners, Smart Connect requests, "Keep practicing together" banner (US-14) |
| `/partners/profile/[goalId]` | Partner profile preview — courses, availability, shared overlap, verified badge                                                             |
| `/requests`                  | Received/sent connection requests (US-10) with accept, decline, cancel, status badges, Message / Video call                                 |
| `/availability`              | Redesigned (US-26) — per-goal weekly slots, stat tiles, add / edit / delete with validation                                                 |
| `/sessions`                  | US-18 — study sessions from accepted requests; report whether each one took place; US-29 move or cancel an upcoming session                 |
| `/notifications`             | US-19 — connection activity feed with All / Unread filter and "Mark all as read"; US-29 reminder settings (`#reminders`)                    |
| `/groups`                    | US-21 — start or join a small study group (3–5 students) for a compatible goal; US-28 unread badges                                         |
| `/groups/[id]`               | US-28 — group chat (members only): real-time thread, roster, leave / remove a member; US-29 schedule / move / cancel a group session        |
| `/blocked`                   | US-30 — blocked users, with unblock and report                                                                                              |
| `/admin/reports`             | US-30 — report review (administrators only)                                                                                                 |
| `/groups/[id]/meet`          | US-28 — group video meeting (members only) — one LiveKit room per study group                                                               |
| `/messages`                  | US-26 — one-to-one real-time chat with accepted partners; US-27 ✨ Notes drawer                                                             |
| `/meet/[id]`                 | US-26 — LiveKit video meeting with a partner — device check, grid view, screen share                                                        |
| `/assistant`                 | US-27 — Study Buddy AI agent with live step trace and approve-before-send proposals                                                         |
| `/verify-student`            | US-20 — confirm the emailed institutional-email link (works signed out)                                                                     |
| `/auth/callback`             | OAuth code exchange — validates `next` param, redirects to dashboard or onboarding                                                          |

---

## CI / CD

Two GitHub Actions workflows run on every push and pull request:

**`ci.yaml`** — runs on every branch:

1. Format check (`bunx prettier --check .`)
2. Lint (`bun run lint`)
3. Build (`bun run build`) — generates `.next/types` required for typecheck
4. Typecheck (`bunx tsc --noEmit`)

**`merge-check.yaml`** — runs on PRs targeting `main`:

- Fetches and merges `origin/main` before running the same four checks, so integration failures are caught before the PR lands

The build step must come before the typecheck step because Next.js 16 generates `LayoutProps`, `PageProps`, and other route types in `.next/types/routes.d.ts` at build time.

---

## Automated Tests

```bash
npm test   # or: bun run test
```

Tests use stubbed HTTP/auth, embedded PostgreSQL (PGlite), and a fixed clock. They require no production credentials and do not write to the team database.

| Test file                                     | Stories        | What it covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Tests |
| --------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `tests/matching.test.ts`                      | US-04/05/07    | Matching engine: topic, availability, location scoring; urgency multiplier; practice-partner weights; no-match empty result; self-exclusion; archived/private exclusion                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 17    |
| `tests/matching-http.test.ts`                 | US-04/05/14/15 | POST /api/v1/matches: 200 ranked results; 401 unauthenticated; 404 unknown goal; 422 invalid input; capacity overflow; paused-goal check (US-15); **US-14** recurring suggestions only for eligible matches with ≥2 confirmed sessions, `recurring_unavailable` fallback                                                                                                                                                                                                                                                                                                                                                                                      | 18    |
| `tests/matching-database.test.ts`             | US-04, US-05   | RLS: owner reads own private goal; peer reads only listed goals; owner-only writes; ownership cannot be reassigned                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 1     |
| `tests/matching-information.test.ts`          | US-01          | Goal creation: valid submission saved; missing field returns validation error; unsupported value returns validation error                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 6     |
| `tests/matching-status.test.ts`               | US-16          | PATCH /api/v1/matching-status: pause toggles visibility; 401 unauthenticated; 422 invalid body                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 4     |
| `tests/availability-http.test.ts`             | US-02          | POST/DELETE availability slots: valid slot saved; missing field rejected; end ≤ start rejected; slot deleted; existing availability unchanged on error                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 15    |
| `tests/availability-validation.test.ts`       | US-02          | Time format validation; IANA timezone validation; day-of-week validation; slot cap enforcement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 12    |
| `tests/onboarding-courses.test.ts`            | US-23          | Course upsert: course saved and linked; zero-course submit blocked; duplicate retry reuses existing row                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 2     |
| `tests/auth-register.test.ts`                 | US-22          | POST /api/auth/register: 201 on success with `email_confirm:true`; 400 on missing fields; 409 on duplicate email without leaking raw Supabase text; 404 production guard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 12    |
| `tests/auth-callback.test.ts`                 | US-22          | OAuth callback: `safeNext` open-redirect prevention (8 cases); `processCallback` happy path; missing/failed code redirects to signin without leaking internal error detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 17    |
| `tests/middleware-routing.test.ts`            | US-22, US-23   | Routing middleware: unauthenticated users blocked from `/dashboard` and `/onboarding`; not-yet-onboarded users redirected to `/onboarding`; onboarded users redirected away from auth and onboarding pages; prefix-matching edge cases                                                                                                                                                                                                                                                                                                                                                                                                                        | 20    |
| `tests/signin-errors.test.ts`                 | US-22          | `classifySignInError`: generic message for wrong credentials; unconfirmed email produces confirmation prompt; raw Supabase error text never shown to user                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 9     |
| `tests/connections.test.ts`                   | US-08          | `isEligibleCandidate` unit tests; POST /api/v1/connections: 201 with id/topic/times; 401 unauthenticated; 404 goal not found; 422 missing/invalid fields, ineligible candidate; 409 duplicate                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 48    |
| `tests/connections-duplicate.test.ts`         | US-09          | POST /api/v1/connections duplicate-pending checks: 409 on identical pending request; 201 when none exists; 201 for a different session, a different time window, or a different candidate; 201 after a prior declined/cancelled request; 409 race fallback on insert-time unique violation; INSERT persists `goal_id`/`candidate_goal_id`                                                                                                                                                                                                                                                                                                                     | 9     |
| `tests/connections-sent.test.ts`              | US-10          | GET /api/v1/connections/sent: each request includes recipient, topic, proposed time, date, and status; results scoped to the signed-in sender only (isolation verified across two different users); results ordered newest-first; every status shown, not just pending; empty list returns `[]` not an error; DB error returns 503                                                                                                                                                                                                                                                                                                                            | 10    |
| `tests/connections-cancel.test.ts`            | US-12          | PATCH /api/v1/connections/[id]: cancel own sent request; 401 unauthenticated; 404 not found; 403 cancel another user's request; 409 already-terminal status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 12    |
| `tests/connections-respond.test.ts`           | US-13          | PATCH /api/v1/connections/[id] accept/decline: accept updates status to accepted; decline updates to rejected; 401 unauthenticated; 403 cannot respond to own request; 404 not found; 409 already responded                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 14    |
| `tests/topic-tags.test.ts`                    | US-26          | Tag sanitizing, keyword fallback, Dice similarity; Gemini tagger failure/block/junk falls back to keywords; save sends tags in RPC payload; reviewed tags re-sanitized; preview endpoint 401/422/429/200; related vs exact ranking; tags never cross courses; `or()` search filter; connection eligibility via shared tag                                                                                                                                                                                                                                                                                                                                     | 25    |
| `tests/ai-assist.test.ts`                     | US-26          | Smart Connect: drafts pick only real shared windows, template fallback, no names sent to Gemini, 404 when no longer a match; goal from one sentence: AI output normalized and validated, `filled` / `issues`, 503 without a key, 422 / 429                                                                                                                                                                                                                                                                                                                                                                                                                    | 18    |
| `tests/partner-chat.test.ts`                  | US-26          | Conversations 401/names/unread totals; thread visible to participants only (404), ascending pages, `has_more`, partner read marker; send needs accepted connection (409), non-empty ≤2000-char body (422), rate limit (429), body normalized and sent as caller; read marker upsert; LiveKit token refused for strangers/closed/unconfigured, grants exactly one room, `announce` posts a call card                                                                                                                                                                                                                                                           | 14    |
| `tests/partner-chat-database.test.ts`         | US-26          | Real Postgres RLS: only participants read messages; no sending on pending/cancelled, no sender spoofing, no outsiders; messages immutable and length-checked; per-user read markers; `list_conversations` unread counts and accepted-only                                                                                                                                                                                                                                                                                                                                                                                                                     | 1     |
| `tests/agent.test.ts`                         | US-27          | Study Buddy: tool loop bounded (6 steps, 4 calls/step); read tools run as the user; action tools only _propose_; proposed times come from shared windows; NDJSON events; 401 / 422 / 429 / 503 `AI_UNAVAILABLE`                                                                                                                                                                                                                                                                                                                                                                                                                                               | 15    |
| `tests/session-notes.test.ts`                 | US-27          | AI session notes: anonymised transcript (Student A / B), template fallback, author-only delete, 409 `CHAT_CLOSED`, 422 `NOTES_TOO_LONG` / `NOT_ENOUGH_CONTENT`, 429                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 9     |
| `tests/session-notes-database.test.ts`        | US-27          | Real Postgres RLS: both participants read notes; insert only as yourself on an accepted connection; author-only delete; notes immutable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 1     |
| `tests/session-outcomes-http.test.ts`         | US-18          | Session list/detail/outcome handlers: participant access, invalid filters (422), early or duplicate reports (409), shared `outcome_status`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 2     |
| `tests/study-sessions-database.test.ts`       | US-18, US-14   | Real Postgres: accepting a request creates exactly one session; one report per participant; agree → `completed` / `not_completed`, disagree → `needs_verification`; `recurring_practice_partners` counts only completed same-skill sessions for discoverable, unpaused profiles                                                                                                                                                                                                                                                                                                                                                                               | 2     |
| `tests/student-verification.test.ts`          | US-20          | Send link: domain rules (known institutions, departmental vs alumni subdomains, academic fallback), AC3 mismatch stores nothing, cool-down and daily limit, SMTP vs console delivery, 503 in production without SMTP; confirm: invalid / expired / reused tokens                                                                                                                                                                                                                                                                                                                                                                                              | 10    |
| `tests/student-verification-database.test.ts` | US-20          | Real Postgres RLS: read own row without `token_hash`; no self-verification; single-use, expiring tokens (service role only); one mailbox → one account; badge lookup exposes only the domain and only for the current university                                                                                                                                                                                                                                                                                                                                                                                                                              | 1     |
| `tests/group-chat.test.ts`                    | US-28          | Group chat & video handlers: members-only gate (401 signed out, 404 for a stranger, 403 for a member who left or was removed) across all eight endpoints; thread paging + `has_more`, roster, read markers; send validation (422) and rate limit (429); LiveKit token grants exactly one room `pm-group-<id>` with no admin scopes; leave / remove-member RPC payloads and raised-error mapping                                                                                                                                                                                                                                                               | 16    |
| `tests/group-chat-database.test.ts`           | US-28          | Real Postgres RLS: create / join write system notices; an eligible non-member reads nothing and cannot post; no sender spoofing, no forged `system` lines, messages immutable and length-checked; per-user read markers and `list_study_group_chats()` unread counts; leaving or being removed revokes chat, roster and video in one step                                                                                                                                                                                                                                                                                                                     | 1     |
| `tests/session-reminders.test.ts`             | US-29          | Reminder preferences (defaults with no row, out-of-range lead falls back, one-field patch merges, every lead choice accepted, 401 / 422 tables with no write issued); partner reschedule & cancel RPC payloads and the full error map (404 / 409 / 422 / 503); group meetings members-only across all four handlers, upcoming/past split, `can_manage`, ten-case schedule validation; the cron route refuses to run with no `CRON_SECRET` and never builds a service-role client, five unauthorized header shapes, normalized counts; session list exposes `duration_minutes` / `meeting_path` / `reminder_sent_at` and reads a moved session as not reminded | 24    |
| `tests/session-reminders-database.test.ts`    | US-29          | Real Postgres: the dispatcher fires at each student's own lead time, exactly once however often it runs, with the session's date, time, duration and partner in the notification; rescheduling re-arms the reminder and cancelling suppresses it; a group session reminds every current member                                                                                                                                                                                                                                                                                                                                                                | 3     |

**Total: 368 passing tests across 32 files** (`npm test`, verified 2026-12-06). All tests cover at least one error, edge, or permission case as required by the definition of done.

> **Coverage gaps:** US-19 (activity notifications) shipped without automated tests and was verified manually; adding a PGlite test for the `create_connection_notification()` trigger is the next testing task. US-21's `create_study_group` / `join_study_group` RPCs are now exercised by `tests/group-chat-database.test.ts`, which runs the US-21 migration before the US-28 one.

---

## Database Migrations

Apply migrations once to the team Supabase project via the SQL Editor or reviewed CLI workflow. Do not replay a manually applied migration.

All 19 files live in `supabase/migrations/` and must be applied **in filename order**. Each is wrapped in a transaction.

| Migration file                                                   | Sprint · Story   | Applied    | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------- | ---------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `20261101014529_course_assignment_matching.sql`                  | 3 · US-01/04     | 2026-10-31 | Creates matching tables, RLS policies, atomic goal-creation RPC                                                                                                                                                                                                                                                                                                                                                                                              |
| `20261101020059_onboarding_course_insert.sql`                    | 3 · US-23        | 2026-10-31 | Adds authenticated INSERT permission for course catalog entries; duplicate retries reuse existing IDs                                                                                                                                                                                                                                                                                                                                                        |
| `20261102090000_us01_matching_information.sql`                   | 3 · US-01        | †          | Adds `category`, `subject_or_skill`, `proficiency_level` and version-2 goal information to `matching_goals`; legacy rows stay version 1                                                                                                                                                                                                                                                                                                                      |
| `20261111000000_us08_connection_requests.sql`                    | 3 · US-08        | 2026-11-11 | Extends `connections` with `session_topic`, `proposed_start`, `proposed_end`; adds end-after-start check constraint                                                                                                                                                                                                                                                                                                                                          |
| `20261112090000_us07_us16_exam_pause.sql`                        | 3 · US-06/07/16  | †          | Adds `profiles.matching_paused`; paused students' goals are hidden from new searches/requests; `matching_goal_is_paused()` helper                                                                                                                                                                                                                                                                                                                            |
| `20261113000000_us17_favorite_partners.sql`                      | 3 · US-17        | †          | Adds `favorite_partners` + RLS                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `20261114230330_us06_exam_preparation.sql`                       | 3 · US-06        | †          | Adds `exam_date`, `prep_start`, `prep_end` to `matching_goals`; `create_matching_goal` stores them                                                                                                                                                                                                                                                                                                                                                           |
| `20261115213000_us16_pause_authorization.sql`                    | 3 · US-16        | †          | Hardens `matching_goal_is_paused()` to reveal a paused state only for candidates eligible for one of the caller's goals                                                                                                                                                                                                                                                                                                                                      |
| `20261118000000_us12_connection_cancelled_status.sql`            | 3 · US-12        | †          | Adds the `cancelled` connection status                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `20261125000000_us09_duplicate_connection_prevention.sql`        | **5 · US-09**    | 2026-11-25 | Adds `goal_id`/`candidate_goal_id` to `connections`; replaces blanket `UNIQUE (requester_id, receiver_id)` with a partial unique index scoped to pending requests per session                                                                                                                                                                                                                                                                                |
| `20261126000000_ai_topic_tags.sql`                               | **5 · US-26**    | pending    | Adds `matching_goals.topic_tags` (≤8 kebab-case tags, GIN index) with keyword backfill for course goals; `create_matching_goal` stores tags; pause check accepts shared-tag matches                                                                                                                                                                                                                                                                          |
| `20261127180000_us21_group_study_sessions.sql`                   | **5 · US-21**    | pending    | Adds `study_groups` (capacity 3–5) + `study_group_members`, member-count trigger, `create_study_group()` / `join_study_group()` RPCs, read-only RLS                                                                                                                                                                                                                                                                                                          |
| `20261128000000_partner_chat.sql`                                | **5 · US-26**    | pending    | Adds `connection_messages` + `connection_reads` with participant-only RLS (send only on accepted connections, immutable messages), `list_conversations()` RPC, and Realtime publication entries                                                                                                                                                                                                                                                              |
| `20261129000000_session_notes.sql`                               | **5 · US-27**    | pending    | Adds `session_notes` with participant read, author-only insert (accepted connections) and delete                                                                                                                                                                                                                                                                                                                                                             |
| `20261129032746_us18_study_sessions_us14_recurring_partners.sql` | **5 · US-18/14** | †          | Adds `study_sessions` (created by a trigger when a request is accepted; backfills earlier accepted requests) + `session_outcomes`, `record_session_outcome()` and `recurring_practice_partners()` RPCs                                                                                                                                                                                                                                                       |
| `20261130000000_us19_activity_notifications.sql`                 | **5 · US-19**    | †          | Adds the `create_connection_notification()` trigger: notifications for new, accepted, declined and cancelled requests                                                                                                                                                                                                                                                                                                                                        |
| `20261201000000_us20_student_verification.sql`                   | **5 · US-20**    | pending    | Adds `student_verifications` (read-own RLS, no client writes), `verified_students()` and `confirm_student_verification()` (service role only)                                                                                                                                                                                                                                                                                                                |
| `20261206000000_us28_group_chat_video.sql`                       | **5 · US-28**    | pending    | Adds `group_messages` + `group_reads` with member-only RLS via `is_study_group_member()`, join/leave/remove system notices, `leave_study_group()` / `remove_study_group_member()` / `list_study_group_chats()` RPCs, and Realtime publication entries for the two new tables                                                                                                                                                                                 |
| `20261207000000_us29_session_reminders.sql`                      | **5 · US-29**    | pending    | Adds `notification_preferences` (own-row RLS; no row = reminders on, 60 min), `study_group_meetings` (members read, RPCs write), `session_reminders` (the dispatcher's claim log) and `study_sessions.cancelled_at` / `cancelled_by` / `rescheduled_at`; the private `reminder_private` schema; `dispatch_session_reminders()` (service role only) plus the reschedule / cancel / schedule RPCs; re-creates `record_outcome()` to refuse a cancelled session |
| `20261208000000_us30_block_report.sql`                           | **5 · US-30**    | pending    | Adds `user_blocks`, `user_reports`, `app_admins`, the block and report RPCs, and the policies and trigger that enforce a block                                                                                                                                                                                                                                                                                                                               |

† Applied by a teammate or not yet recorded here — check **Supabase → Database → Migrations** (or `supabase migration list`) before running it. Never replay a migration that is already applied.

**Candidate capacity:** supports 999 eligible goals; requests 1 000 to detect overflow, matching the default Supabase Data API row cap. Lower project caps require lowering both application limits.

No demo users or data are inserted. Register two team test accounts, complete onboarding, and create listed matching goals at `/partners`. Empty databases correctly show no matches.

---

## Auth Architecture

```
Browser                 Next.js (Vercel)              Supabase
  │                          │                             │
  ├─ POST /api/auth/register ─►  processRegister()          │
  │   (dev only; 404 in prod) │  → admin.createUser()  ────►│ email_confirm: true
  │                          │                             │
  ├─ POST /auth/v1/signup ───────────────────────────────►  │ sends confirmation email
  │                          │                             │
  ├─ GET /auth/callback?code ─►  processCallback()          │
  │                          │  → exchangeCodeForSession()─►│
  │                          │  safeNext() validates next   │
  │                          │  redirects to /onboarding    │
  │                          │                             │
  ├─ Every request ──────────►  middleware.ts               │
  │                          │  resolveRoute(user,          │
  │                          │    onboarded, pathname)      │
  │                          │  → reads profiles.onboarded_at│
```

`safeNext()` only allows paths starting with `/` and not `//`, preventing open-redirect attacks.

---

## Sprint History

### Sprint 1 — Foundation & Theme

**Version 0.1.0 → 0.2.0**

- Dark/light theme system (`ThemeProvider`, CSS custom property tokens, `.dark` class toggle)
- Landing page — hero, feature cards, how-it-works, CTA, footer
- 3D card hover animations, scroll-reveal (`IntersectionObserver`), floating navbar
- Keyframe system: `float`, `fadeInUp`, `gradientShimmer`, `blobDrift`, `pulse-ring`, `shimmerLine`

### Sprint 2 — Auth, Onboarding & Dashboard

**Version 0.3.0 → 0.5.0**

| Story | What shipped                                                                                   |
| ----- | ---------------------------------------------------------------------------------------------- |
| US-22 | Sign-up page, email confirmation, OAuth (GitHub/Google), callback handler, open-redirect guard |
| US-22 | Sign-in page — generic error messages, `classifySignInError()`, `<Suspense>` prerender fix     |
| US-22 | Route protection middleware (`profiles.onboarded_at` guard)                                    |
| US-23 | 7-step onboarding wizard with directional slide animation, profile + course save               |
| —     | Dashboard shell — name, avatar, stats row; empty partner state with CTA                        |
| —     | Full test suite: 152 tests covering US-22, US-23, auth hardening, CI workflows                 |

### Sprint 3 — Matching, Connections & Partner Features

**Version 0.6.0**

| Story         | What shipped                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------- |
| US-01         | Matching goal creation — category (course/exam\_prep/skill\_practice), subject, proficiency, timezone, availability slots |
| US-02         | Weekly availability CRUD — slot validation (IANA timezone, time format, day-of-week), 21-slot cap, POST/DELETE API        |
| US-04         | Course study partner matching — topic scoring (40%), availability overlap (35%), location preference (25%)                |
| US-05         | Assignment-specific matching — due-date urgency multiplier (×1.0 → ×1.2), deadline-aware ranking                          |
| US-07         | Exam preparation matching and recurring skill/language practice partner matching                                          |
| US-08         | Send connection request — `session_topic`, `proposed_start`, `proposed_end`; eligibility check; 409 duplicate guard       |
| US-10 / US-11 | List sent (US-10) and received (US-11) connection requests — `/api/v1/connections` GET + `/sent` sub-route                |
| US-12         | Cancel sent connection request — PATCH `/api/v1/connections/[id]`; terminal-state guard                                   |
| US-13         | Accept / decline received request — PATCH with `action: accept                                                            | decline`; ownership guard |
| US-16         | Pause/resume matching visibility — PATCH `/api/v1/matching-status`; hides listed goals from new searches when paused      |
| US-17         | Favorite partners — POST/DELETE `/api/v1/favorites`; persisted per user; shown on partner cards                           |
| US-25         | Dynamic dashboard layout — right sidebar with calendar, upcoming study sessions, profile summary card                     |
| —             | Partner profile preview page (`/partners/profile/[goalId]`) — courses, availability, score breakdown                      |
| —             | Next.js security upgrade 16.4.2 → 16.4.6 (CVE advisory)                                                                   |
| —             | 39 new tests: `connections-cancel` (21), `connections-respond` (14), `matching-status` (4) — total now **191 tests**      |

**New API routes in Sprint 3:**

| Method      | Route                      | Story    | Description                                  |
| ----------- | -------------------------- | -------- | -------------------------------------------- |
| POST        | `/api/v1/matching-goals`   | US-01    | Create a new matching goal                   |
| PATCH       | `/api/v1/matching-goals`   | US-07    | Update exam dates on an existing goal        |
| DELETE      | `/api/v1/matching-goals`   | —        | Remove a goal from matching                  |
| POST        | `/api/v1/matches`          | US-04    | Rank candidates for a selected goal          |
| PATCH       | `/api/v1/matching-status`  | US-16    | Toggle pause/resume visibility               |
| POST        | `/api/v1/connections`      | US-08    | Send a session connection request            |
| GET         | `/api/v1/connections`      | US-11    | List received connection requests            |
| GET         | `/api/v1/connections/sent` | US-10    | List sent connection requests                |
| PATCH       | `/api/v1/connections/[id]` | US-12/13 | Cancel (sender) or accept/decline (receiver) |
| POST/DELETE | `/api/v1/favorites`        | US-17    | Add or remove a favorite partner goal        |

### Sprint 4 — UI Redesign & Design System

**Version 0.7.0**

A complete visual overhaul making all four app pages consistent, professional, and cohesive. No new user-facing features; all changes are presentational and affect `globals.css`, `Sidebar.tsx`, `PartnersClient.tsx`, `ProfileClient.tsx`, `CoursesClient.tsx`, and `RequestsClient.tsx`.

#### Brand identity: indigo → teal

Replaced every hardcoded indigo reference (`bg-indigo-600`, `text-indigo-500`, `#6366f1`) with a new teal token system defined in `globals.css`:

| Token                 | Light mode             | Dark mode              | Usage                                  |
| --------------------- | ---------------------- | ---------------------- | -------------------------------------- |
| `--brand`             | `#0d9488`              | `#2dd4bf`              | Primary brand color — buttons, accents |
| `--brand-strong`      | `#0f766e`              | `#5eead4`              | Hover / emphasis                       |
| `--brand-fg`          | `#ffffff`              | `#04201d`              | Text on brand-colored surfaces         |
| `--brand-soft-bg`     | `rgba(13,148,136,.1)`  | `rgba(45,212,191,.12)` | Soft background chips / badges         |
| `--brand-soft-border` | `rgba(13,148,136,.32)` | `rgba(45,212,191,.3)`  | Soft border on info banners            |

Updated accordingly: `--shadow-card`, `--nav-shadow`, `.gradient-text-animated` gradient stops, `.card-3d` hover glow, `pulse-ring` keyframe box-shadow.

#### Sidebar redesign

`app/dashboard/Sidebar.tsx` — shared by all five app pages:

- **Logo**: replaced the placeholder "PM" square chip with the same rainbow-arc SVG + "Partner**Matcher**" two-tone wordmark used on the landing page navbar — strokes now use `var(--brand)`.
- **Layout**: switched from a single scrolling `aside` to `flex flex-col` so the navigation scrolls independently of the pinned bottom section.
- **Bottom section** (new, pinned): three items stacked below a divider —
  1. **Profile row** — user initials chip (teal soft-bg) + display name + "View profile" subtitle, links to `/profile`, highlights when active.
  2. **Dark/Light theme toggle** — sun/moon icon, label flips between "Dark mode" and "Light mode"; calls `useTheme().toggle()`.
  3. **Sign out** — consistent icon + label button.
- Added `useTheme` import; removed the old standalone sign-out button.

#### PartnersClient.tsx — full themed rebuild

This page previously used no CSS-variable theming (plain borders, transparent backgrounds, raw indigo buttons) — the most visually inconsistent page in the app. Changes:

- **Page header** — added eyebrow label `Partner matching` (teal), `h1` heading, description paragraph, and a dark/light theme-toggle button to match every other page's header pattern.
- **`inputClass`** — redefined from raw `border-slate-500/40 bg-transparent` to a fully-themed string using `--bg-card-inner`, `--border-card`, `--text-heading`, and `--brand` focus ring.
- **Card backgrounds** — every bordered section now has `backgroundColor: "var(--bg-card)"` or `"var(--bg-card-inner)"`: the visibility section, create-goal form, nested course-type box, weekly availability slot boxes, and match-result `<article>` cards.
- **Buttons** — all six `bg-indigo-600` primary buttons swapped to `var(--brand)` / `var(--brand-fg)`; five plain-outline secondary buttons given `var(--bg-card)` / `var(--border-card)` / `var(--text-sub)`.
- **Banners** — error banners restyled to `rgba(220,38,38,…)` inline-style pattern; info/status banner restyled to `var(--brand-soft-border)` / `var(--brand-soft-bg)`.
- **Match-result cards** — score now shown as a teal soft-bg chip; name uses `--text-heading`; "View profile" and "Add to favorites" buttons use card-outline style.
- **Connect-request modal** — surface changed from `--bg-page` to `--bg-card` with a border; heading uses `--text-heading`; primary/cancel buttons match the app-wide pattern.

#### ProfileClient.tsx

- All `#6366f1` eyebrow labels (01 / Personal, 02 / Education, 03 / Preferences, 04 / Learning, "Your account", "Update courses") → `var(--brand)`.
- Profile card top banner strip → `linear-gradient(135deg, var(--brand), var(--brand-strong))`.
- Profile-completion percentage text and progress-bar fill → `var(--brand)`.
- Save button → `var(--brand)` / `var(--brand-fg)` (was near-black `var(--text-heading)`).

#### CoursesClient.tsx

- Eyebrow label "Academic information" → `var(--brand)`.
- Quota badge `{n}/5 courses` → `var(--brand-soft-bg)` / `var(--brand-strong)` (was raw `rgba(99,102,241,0.1)` / `#6366f1`).
- "+ Add another course" dashed button text → `var(--brand)`.
- "Save courses" button → `var(--brand)` / `var(--brand-fg)`.
- **Bug fix**: `uidCounter.current` was read during the `useState` lazy initializer (a render-phase ref read, React lint error). Fixed by pre-seeding UIDs from the array index during initialisation and starting the counter at `initialCourses.length`.

#### RequestsClient.tsx

- Tab-switcher active state background → `var(--brand)` / `var(--brand-fg)` (was `var(--text-heading)` / `var(--bg-page)`).
- Pending-count badge → `var(--brand)` / `var(--brand-fg)` when inactive (was `#6366f1` / `#fff`).
- **Bug fix**: `window.location.hash = v` was assigned inside a `switchView` event handler — a React immutability lint error. Moved to a `useEffect` keyed on `view`, skipping the initial mount via a `useRef` sentinel so it does not rewrite the hash that drove the initial tab state. Added `useRef` to the React import.

### Sprint 5 — Smarter Requests, AI Assistance, Collaboration, Sessions & Trust

**Version 0.8.0 → 0.15.0 · 2026-11-25 → 2026-12-06**

Sprint 5 takes PartnerMatcher from "find a partner and send a request" to the full study loop: find a partner (with AI help), talk and meet inside the app, be reminded before each session, record whether it happened, get notified about activity, study in small groups, get suggested the partners you keep practicing with, and prove you are a real student.

#### Sprint 5 user stories

| Story    | Title                                                                                  | Owner      | Version(s)   | Status |
| -------- | -------------------------------------------------------------------------------------- | ---------- | ------------ | ------ |
| US-09    | Prevent duplicate connection requests                                                  | Vyom Raval | 0.8.0        | ✅     |
| US-10    | View sent connection requests                                                          | Vyom Raval | 0.8.1        | ✅     |
| US-26 🆕 | AI Topic Tags, Gemini Assist, Partner Chat & Video Meetings, and Availability Redesign | Vyom Raval | 0.9.0–0.12.1 | ✅     |
| US-27 🆕 | Study Buddy AI Agent and AI Meeting Notes                                              | Vyom Raval | 0.12.0       | ✅     |
| US-14    | Suggest a recurring practice partner                                                   | Kai Wu     | 0.12.1       | ✅     |
| US-18    | Record session outcome                                                                 | Kai Wu     | 0.12.1       | ✅     |
| US-19    | Receive activity notifications                                                         | Bavan B    | 0.12.1       | ✅     |
| US-20    | Verify student identity                                                                | Vyom Raval | 0.13.0       | ✅     |
| US-21    | Create a small group study session                                                     | chicream   | 0.12.1       | ✅     |
| US-28 🆕 | Group Chat and Video for Study Groups                                                  | Vyom Raval | 0.14.0       | ✅     |
| US-29    | Session Reminders                                                                      | Vyom Raval | 0.15.0       | ✅     |

US-26, US-27 and US-28 are new stories added to the backlog during this sprint.

**Sprint 5 at a glance:** 11 stories · 10 new migrations · 9 new pages · 38 new API endpoints · test suite now **368 tests in 32 files**.

---

#### US-09 — Prevent duplicate connection requests

A second identical pending request for the same candidate goal (course / skill / topic / assignment / exam) and the same proposed time window is rejected. A different session, a different candidate, or a prior declined/cancelled request is still allowed.

- Replaced the old blanket `UNIQUE (requester_id, receiver_id)` constraint on `connections` (which blocked _any_ second request between two users, forever) with `goal_id`/`candidate_goal_id` columns plus a partial unique index, `idx_connections_unique_pending_session`, scoped to `WHERE status = 'pending'`. See [`docs/database.md`](docs/database.md) and migration `20261125000000_us09_duplicate_connection_prevention.sql`.
- `sendConnectionRequest()` in `lib/connections/http.ts` now runs an explicit pre-insert check for an identical pending request and returns `409 DUPLICATE_REQUEST` with a clear message; a Postgres `23505` unique-violation on INSERT (a concurrent race past that check) falls back to the same response.
- On `/partners`, the **Send request** button stays available while a request is pending or after one was declined (a different session is always reachable), and declined requests show a distinct "Declined" chip.
- 9 new tests: `connections-duplicate.test.ts` (AC1–AC5, the insert-time `23505` race, and `goal_id`/`candidate_goal_id` persisted on insert).

#### US-10 — View sent connection requests

The **Sent** tab on `/requests` shows every request the student created — recipient, proposed topic, proposed time, request date and current status. A student only ever sees their own sent requests, and an empty list shows "No sent requests yet" instead of an error.

- `getSentRequests()` (US-10, `GET /api/v1/connections/sent`) already shipped behind US-11's "sent" tab but had no dedicated tests or story attribution; it is now explicitly documented against US-10's own acceptance criteria, including an isolation test proving one student never sees another student's sent requests — not just that a `requester_id` filter is present.
- 10 tests extracted/strengthened into a dedicated `connections-sent.test.ts` (moved out of `connections-cancel.test.ts`, which had carried them mislabeled as "US-12") — total after US-09 + US-10: **225 tests**.

#### US-26 🆕 — AI Topic Tags, Gemini Assist, Partner Chat & Video Meetings, and Availability Redesign

A new story covering four related improvements to finding, contacting and meeting a partner. All AI calls use Google Gemini (`@google/genai`, `gemini-3.8-flash` by default) through one shared server-only helper (`lib/ai/gemini.ts`) with JSON-schema structured output, a low thinking level and an 8–15 s timeout. Every AI feature has a deterministic fallback, so nothing in the app depends on the AI being up.

##### 1. AI Topic Tags (v0.9.0)

Course-topic goals are now tagged with normalized concept tags, so classmates who describe the same material differently ("Graph algorithms – BFS/DFS" vs "Graph traversal") still match.

- **Tag generation** — on save (or on demand via **Suggest tags** on `/partners`), Gemini (`gemini-3.8-flash` by default, low thinking level, JSON-schema output, 8 s timeout) returns 3–6 kebab-case tags. Only the topic and course code are sent — no names or personal data. Any failure (no API key, timeout, refusal, malformed output) falls back to deterministic keyword tags, so saving never depends on the AI.
- **Review before saving** — tags appear as removable chips with a source badge (Suggested by Gemini / Keyword fallback / Edited by you); students can add their own. Client-sent tags are re-sanitized server-side.
- **Related-topic matching** — same institution and course, plus exact topic **or** at least one shared tag. Exact topics score 100 on the topic component; related topics score 40–95 by tag overlap (Dice coefficient), so exact matches always rank first. Match cards show an **Exact topic** or **Related topic** badge with the shared tags.
- **Consistent eligibility** — connection requests and the paused-status check accept the same shared-tag rule as search.
- **New API** — `POST /api/v1/matching-goals/topic-tags` (auth required, per-user rate limit 12/min, `private, no-store`).
- Migration `20261126000000_ai_topic_tags.sql`; 25 new tests in `topic-tags.test.ts` plus real-Postgres migration checks in `matching-database.test.ts`.

##### 2. Gemini Assist — Smart Connect & Goal from One Sentence (v0.10.0)

- **Smart Connect** — **Draft for me** on the Send request modal. Gemini proposes a session topic, picks one of the real shared free windows (by index, so it can never invent a time), a duration and a short friendly message. Clickable "Times you are both free" chips let the student switch windows. Everything stays editable, and sending still runs every US-08 / US-09 check. No names are sent to Gemini; the greeting is added server-side. `POST /api/v1/ai/draft-request`.
- **Goal from one sentence** — a "Describe your goal" box above the goal form, e.g. _"I need a partner for CS-GY 6083 HW3, due Friday, free weekday evenings EST"_. Gemini extracts category, course, assignment, due/exam dates, timezone and weekly availability; the output is treated as untrusted input, normalized and checked by the unchanged goal validators, and the form shows what was filled and what is still missing. `POST /api/v1/ai/parse-goal`.
- The AI provider moved from Claude to Gemini for all AI features (`GEMINI_API_KEY`, optional `GEMINI_MODEL`).
- 18 new tests in `ai-assist.test.ts`.

##### 3. Partner Chat & Video Meetings (v0.11.0)

Accepted partners can now talk and meet without leaving PartnerMatcher.

- **Chat** (`/messages`) — real-time one-to-one messaging through Supabase Realtime: conversation list with search and unread badges, day separators, "Seen" receipts, typing indicator (broadcast, carries no content), "Load earlier messages", 2000-character limit, 30 messages/min. Only accepted connections can message — enforced by both the API and RLS — and closed connections become read-only.
- **Video meetings** (`/meet/[id]`) — LiveKit rooms per connection with a camera/mic device check, grid/focus layouts, screen share and in-call chat. The server signs 2-hour tokens for exactly one room (`pm-connection-<id>`) and no admin grants. Starting a call drops a **Join** card into the chat.
- **Entry points** — "Messages" in the sidebar with a live unread badge; **Message** and **Video call** on accepted requests in `/requests`; **Video call** in each chat header.
- Migration `20261128000000_partner_chat.sql` (`connection_messages`, `connection_reads`, `list_conversations()`, Realtime publication). Without LiveKit keys, chat still works and calls return `503 CALL_UNAVAILABLE`.
- 15 new tests in `partner-chat.test.ts` and `partner-chat-database.test.ts`.

##### 4. Availability Redesign (v0.12.1)

`app/availability/AvailabilityClient.tsx` was rebuilt to match the rest of the app and to manage availability **per learning goal**:

- Breadcrumb header, theme toggle, and a **Learning goal** picker (tab list) to switch between goals.
- Stat tiles: **Weekly slots**, **Hours / week** and **Days covered (N/7)**.
- Slots grouped by day, each with **Edit this slot** and delete actions.
- An **Add a time slot** / **Edit time slot** form with a timezone list and inline validation (e.g. "End time must be after start time.").
- Clear states: loading skeleton, "Create a learning goal first" empty state, and success messages ("Availability added / updated / deleted.").
- Uses the existing US-02 API (`/api/v1/matching-goals/[goalId]/availability[/slotId]`) and validators, so the existing availability tests still apply.

#### US-27 🆕 — Study Buddy AI Agent and AI Meeting Notes (v0.12.0)

- **Study Buddy** (`/assistant`, sidebar "Study Buddy") — an agentic assistant built on Gemini function calling.
  - The student states a goal ("find me a partner for Big Data and suggest a time"). Gemini plans the steps and calls PartnerMatcher's own tools in a loop, bounded to 6 steps and 4 calls per step.
  - Read tools: `list_my_goals`, `find_matches`, `draft_request` (Smart Connect), `list_my_connections`, `get_session_notes`. Each wraps an existing handler and runs with the student's own Supabase client, so RLS, validation and rate limits still apply.
  - Action tools only **propose**: `propose_connection_request` and `propose_message` return approval cards, and nothing is sent until the student edits and clicks **Approve & send**.
  - Live step trace: each tool call streams to the page as NDJSON with its name, status, a short result and its duration.
  - Prompt-injection safety: other students' text is treated as data, user ids are never shown to the model, and nothing is sent without approval.
- **AI meeting notes** — a **✨ Notes** drawer in every chat.
  - Gemini summarises the last 80 messages, plus optional notes about the video call, into a title, summary, topics, action items (owner: You / partner / Both) and a plan for the next session.
  - The transcript uses "Student A" and "Student B", never names or ids. If the AI fails, template notes are saved instead.
  - Both partners see the notes; only the author can delete them; leaving a video call opens the drawer automatically. Study Buddy reads past notes to plan the next session.
- New API: `POST /api/v1/agent`, `GET|POST /api/v1/connections/[id]/notes`, `DELETE /api/v1/connections/[id]/notes/[noteId]`.
- Migration `20261129000000_session_notes.sql`. Without `GEMINI_API_KEY`, Study Buddy shows a notice and notes fall back to templates.
- 25 new tests in `agent.test.ts`, `session-notes.test.ts` and `session-notes-database.test.ts`.

#### US-18 — Record session outcome (v0.12.1)

After a scheduled session ends, each participant reports whether it actually took place.

- **Sessions are created automatically**: when a request with a proposed start and end is accepted, a trigger creates one `study_sessions` row (the migration also backfills earlier accepted requests). The practice subject is snapshotted so later goal edits don't rewrite history.
- **`/sessions`** (sidebar "Study Sessions") lists the student's sessions with a status badge. After the end time, a "Did this session take place?" form records Yes / No ("Submit outcome").
- **Outcome status**: one report → `awaiting_other`; both yes → `completed`; both no → `not_completed`; disagreement → `needs_verification` ("The two reports disagree."). Each participant can report once; reports are immutable.
- All writes go through the `record_session_outcome()` RPC, which returns clear errors: `SESSION_NOT_FOUND` (404), `SESSION_NOT_ENDED` / `OUTCOME_ALREADY_RECORDED` (409), `INVALID_OUTCOME` (422).
- New API: `GET /api/v1/me/sessions` (paginated, `outcome_status` filter), `GET /api/v1/sessions/[id]`, `POST /api/v1/sessions/[id]/outcomes`.
- RLS: participants read their sessions; each student reads only their own outcome rows; no direct client writes.
- Migration `20261129032746_us18_study_sessions_us14_recurring_partners.sql` (shared with US-14). Tests: `study-sessions-database.test.ts` (2) and `session-outcomes-http.test.ts` (2).

#### US-14 — Suggest a recurring practice partner (v0.12.1)

For skill / language practice goals, partners you have practiced with successfully are suggested again.

- `POST /api/v1/matches` accepts `include_recurring: true` and returns `recurring_suggestions` (candidate goal id → completed session count).
- A partner qualifies only if they are a current match with shared weekly availability, both profiles are discoverable and not paused, and the two of you have **at least 2 completed** (US-18) sessions on the same skill.
- The match card shows a dismissible **Keep practicing together** banner: "You completed N {skill} sessions together…".
- If the history lookup fails, ordinary matches still load and `recurring_unavailable: true` is returned.
- Backed by the `recurring_practice_partners(goal_id)` RPC in the same migration as US-18.

#### US-19 — Receive activity notifications (v0.12.1)

- A database trigger (`create_connection_notification()`, security definer) writes a notification whenever connection activity happens:

  | Event               | Who is notified | Type                                     |
  | ------------------- | --------------- | ---------------------------------------- |
  | New pending request | Receiver        | `connection_request`                     |
  | Request accepted    | Requester       | `connection_accepted`                    |
  | Request declined    | Requester       | `connection_rejected`                    |
  | Request cancelled   | Receiver        | `system` (`event: connection_cancelled`) |

  Each carries `metadata = { connection_id, actor_id, event }`, so the app never writes notifications from the browser.

- **`/notifications`** (sidebar "Notifications"): grouped by Today / Yesterday / This week / Earlier, **All / Unread** filter, per-type labels and actions (e.g. "Review request", "Find other partners"), refresh, **Mark all as read**, and friendly empty states ("You're all caught up!").
- New API: `GET /api/v1/notifications` (newest 50) and `PATCH /api/v1/notifications/[id]` (mark read; 404 if not yours).
- Migration `20261130000000_us19_activity_notifications.sql`.

#### US-20 — Verify student identity (v0.13.0)

- **Student verification card** on `/profile`: enter your institutional email and receive a single-use link valid for 1 hour (AC1). Addresses outside your institution's domains are rejected and nothing is stored (AC3). Resend has a 60 s cool-down and a limit of 5 emails per day.
- **`/verify-student`** confirms the link (works signed out). A **Confirm verification** button — not the page load — consumes the token, so email link scanners can't use it up (AC2).
- **Verified student badge** (`VerifiedBadge`) on the profile card, partner match cards and partner profiles. A badge counts only while the profile's university still matches the verified institution.
- Domain rules: known institutions must use their own domains (departmental subdomains like `stern.nyu.edu` allowed, alumni subdomains rejected); others need an academic domain (`.edu`, `.edu.xx`, `.ac.xx`).
- Security: only a SHA-256 hash of the token is stored; students can read their own row (without the hash) but never write it; confirmation runs as the service role; one mailbox can verify only one account.
- Email is sent by the app over SMTP with nodemailer — the team uses Gmail (`smtp.gmail.com:465`) with an App Password. In development without SMTP, the link is printed to the server log; in production a missing SMTP config returns `503 EMAIL_NOT_CONFIGURED`.
- New API: `GET|POST /api/v1/verification`, `POST /api/v1/verification/confirm`. Migration `20261201000000_us20_student_verification.sql`.
- 11 new tests in `student-verification.test.ts` and `student-verification-database.test.ts`.

#### US-21 — Create a small group study session (v0.12.1)

- **`/groups`** — "Small group study sessions": pick one of your listed goals and **Create group (max 5)**, or browse **Open study groups** and **Join group** (a full group shows "Group full").
- Groups hold **3–5** students (default 5); `participant_count` is kept in sync by a trigger.
- Joining is only allowed for compatible goals: same category and subject (plus exam date) for exam-prep and skill-practice goals; otherwise same mode, institution and course code plus the same assignment or topic (normalized).
- `create_study_group()` / `join_study_group()` RPCs lock the group row so two students can't take the last seat, and re-joining is idempotent. Errors: `GROUP_GOAL_NOT_ELIGIBLE`, `GROUP_NOT_FOUND`, `GROUP_FULL`, `GROUP_NOT_ELIGIBLE`.
- RLS: any signed-in student can read groups; members see only their own membership rows; no direct writes (RPCs only); anonymous access revoked.
- Migration `20261127180000_us21_group_study_sessions.sql`. `/groups` has no sidebar entry yet — open it directly.

#### US-28 🆕 — Group Chat and Video for Study Groups (v0.14.0)

- **`/groups/[id]`** — each study group now has its own chat: an ascending thread with day separators, the member roster, unread counts on the `/groups` cards, and new messages arriving over Supabase Realtime without a refresh.
- **`/groups/[id]/meet`** — one LiveKit room per group (`pm-group-<id>`, 2 h token TTL, `roomJoin` + publish only — never `roomCreate`, `roomList` or `roomAdmin`). Starting a call posts a "started a group video meeting" card into the group chat.
- **Members only.** All eight endpoints share one gate: `401` when signed out, `404 GROUP_NOT_FOUND` for a student who is not a member (a stranger can't even learn the group exists), and `403 NOT_GROUP_MEMBER` for someone who was a member and left or was removed. The same rules are enforced in Postgres by RLS, so a client talking straight to PostgREST gets the same answers.
- **Membership changes revoke access in one step.** `leave_study_group()` and `remove_study_group_member()` (owner only) delete the membership row, decrement `participant_count` and write a system notice; chat history, the roster, read markers and video tokens all become unreachable immediately. Errors: `NOT_GROUP_OWNER`, `REMOVE_SELF_NOT_ALLOWED`, `NOT_GROUP_MEMBER`, `GROUP_NOT_FOUND`.
- **System notices** ("Alice A. started this study group.", "… joined", "… left", "… was removed") are written by the server/trigger; members can only insert `kind = 'text'` lines as themselves, and messages are immutable.
- `group_messages` and `group_reads` are published to Realtime; `study_group_members` deliberately is **not**, because Realtime does not apply RLS to DELETE events. Migration `20261206000000_us28_group_chat_video.sql`. 17 new tests (`tests/group-chat.test.ts`, `tests/group-chat-database.test.ts`).

#### US-29 — Session Reminders (v0.15.0)

- **Automatic reminders (AC1).** A scheduler calls `/api/v1/cron/session-reminders` every 5 minutes (`vercel.json`) and the route runs `dispatch_session_reminders()` with the service-role key. **Every** participant of an upcoming session gets their own reminder at their own lead time — both students of a partner session, every current member of a group session.
- **Exactly once, however often it runs.** The dispatcher claims a `session_reminders` row — keyed `(user, kind, session, starts_at)` — and only then writes the notification, so a run that is late, repeated or overlapping with another cannot double-remind. The cadence only sets how precise the lead time is.
- **What a reminder says (AC2).** The date, start time and duration ("Monday, Dec 7 at 3:00 PM · 60 min", rendered in the **reader's own** timezone) plus the partner's name or the group's label and member count. The metadata carries `meeting_path`, so the notification links straight into the video room, and `details_path` for the session list.
- **Moved and cancelled sessions (AC3).** `/sessions` now has **Move** and **Cancel** on every upcoming session, and `/groups/[id]` can schedule, move and cancel a group session from inside the chat. Moving notifies the other participant (or every other member) with the new time; cancelling sends a "cancelled" notification and makes the outdated reminder impossible — the dispatcher skips cancelled rows. Because the log is keyed on the start time, a moved session simply earns a fresh reminder while the old row stays as history. No reminder is ever deleted or edited.
- **Preferences (AC4).** A **Session reminders** panel on `/notifications` (`#reminders`) turns reminders on or off and picks the lead time: 10 min · 15 min · 30 min · 1 hour · 2 hours · 1 day. A student with no row is reminded 60 minutes ahead, so nothing needs back-filling. Turning them off silences the `session_reminder` type **only** — "session moved" and "session cancelled" still arrive, because missing those would mean showing up to a session that is no longer there. Re-enabling resumes with the next eligible session.
- **Writes only through RPCs.** `study_group_meetings` grants clients no writes at all, so a group session can never appear, move or vanish without its `system` chat line and its member notifications. `dispatch_session_reminders()` is revoked from `anon` and `authenticated` and granted to `service_role` only. Without `CRON_SECRET` the route answers `503 CRON_NOT_CONFIGURED` and never builds a service-role client; a wrong token is `401`.
- Migration `20261207000000_us29_session_reminders.sql`. 27 new tests (`tests/session-reminders.test.ts`, `tests/session-reminders-database.test.ts`).

#### Other Sprint 5 changes

- **US-15 fix** — partner previews are blocked when the candidate's matching is paused.
- **Mobile UI** — responsive fixes across the authenticated pages.
- **Notifications page** — layout fix after the US-19 merge.
- **Tests** — `matching-http.test.ts` mock now answers the `matching_goal_is_paused` RPC (it had been failing since the pause check was added).

#### New API endpoints in Sprint 5

| Method     | Route                                     | Story | Description                                    |
| ---------- | ----------------------------------------- | ----- | ---------------------------------------------- |
| POST       | `/api/v1/matching-goals/topic-tags`       | US-26 | Preview AI topic tags for a course topic       |
| POST       | `/api/v1/ai/draft-request`                | US-26 | Smart Connect: draft topic, time and message   |
| POST       | `/api/v1/ai/parse-goal`                   | US-26 | Fill the goal form from one sentence           |
| GET        | `/api/v1/conversations`                   | US-26 | Chat conversation list with unread counts      |
| GET / POST | `/api/v1/connections/[id]/messages`       | US-26 | Read history / send a message                  |
| POST       | `/api/v1/connections/[id]/read`           | US-26 | Update my read marker                          |
| POST       | `/api/v1/connections/[id]/call`           | US-26 | Get a LiveKit room token (optionally announce) |
| POST       | `/api/v1/agent`                           | US-27 | Run Study Buddy (NDJSON stream)                |
| GET / POST | `/api/v1/connections/[id]/notes`          | US-27 | List / generate AI meeting notes               |
| DELETE     | `/api/v1/connections/[id]/notes/[noteId]` | US-27 | Delete my note                                 |
| GET        | `/api/v1/me/sessions`                     | US-18 | List my study sessions                         |
| GET        | `/api/v1/sessions/[id]`                   | US-18 | Session detail with my report                  |
| POST       | `/api/v1/sessions/[id]/outcomes`          | US-18 | Report whether the session took place          |
| GET        | `/api/v1/notifications`                   | US-19 | My newest 50 notifications                     |
| PATCH      | `/api/v1/notifications/[id]`              | US-19 | Mark one notification read                     |
| GET / POST | `/api/v1/verification`                    | US-20 | Verification status / send the email link      |
| POST       | `/api/v1/verification/confirm`            | US-20 | Confirm the emailed token                      |
| GET        | `/api/v1/groups`                          | US-28 | My study groups with unread counts             |
| GET / POST | `/api/v1/groups/[id]/messages`            | US-28 | Read group history / send a group message      |
| POST       | `/api/v1/groups/[id]/read`                | US-28 | Update my group read marker                    |
| GET        | `/api/v1/groups/[id]/members`             | US-28 | Group roster (members only)                    |
| DELETE     | `/api/v1/groups/[id]/members`             | US-28 | Owner removes a member                         |
| POST       | `/api/v1/groups/[id]/leave`               | US-28 | Leave the group                                |
| POST       | `/api/v1/groups/[id]/call`                | US-28 | Group LiveKit token (optionally announce)      |
| GET /PATCH | `/api/v1/me/preferences`                  | US-29 | Reminder on/off and lead time                  |
| PATCH      | `/api/v1/sessions/[id]`                   | US-29 | Move an upcoming partner session               |
| DELETE     | `/api/v1/sessions/[id]`                   | US-29 | Cancel an upcoming partner session             |
| GET / POST | `/api/v1/groups/[id]/meetings`            | US-29 | Group sessions / schedule one                  |
| PATCH      | `/api/v1/groups/[id]/meetings/[id]`       | US-29 | Move a group session (host or owner)           |
| DELETE     | `/api/v1/groups/[id]/meetings/[id]`       | US-29 | Cancel a group session (host or owner)         |
| GET / POST | `/api/v1/cron/session-reminders`          | US-29 | Scheduler only — Bearer `CRON_SECRET`          |
| GET / POST | `/api/v1/blocks`                          | US-30 | Blocked list / block a user                    |
| DELETE     | `/api/v1/blocks/[userId]`                 | US-30 | Unblock                                        |
| POST       | `/api/v1/reports`                         | US-30 | Report a user                                  |
| GET        | `/api/v1/admin/reports`                   | US-30 | Administrators: list reports                   |
| PATCH      | `/api/v1/admin/reports/[id]`              | US-30 | Administrators: review or dismiss              |

`POST /api/v1/matches` also gained `include_recurring` (US-14) and returns `verified_students` (US-20). Creating and joining a group (US-21) still use Supabase RPCs (`create_study_group`, `join_study_group`) instead of a route handler. Full request/response details: [docs/api.md](docs/api.md).

#### Sprint 5 setup checklist

1. Apply the pending migrations above in filename order (Supabase SQL Editor or `supabase db push`), after checking the migration history.
2. Make sure Realtime is enabled for the project (partner chat and group chat).
3. Set server-only env vars locally (`.env.local`) and in **Vercel → Settings → Environment Variables**: `GEMINI_API_KEY`, `LIVEKIT_*`, `SUPABASE_SERVICE_ROLE_KEY`, `SMTP_*`, `APP_URL`, `CRON_SECRET` — then redeploy.
4. Check **Vercel → Settings → Cron Jobs** for `/api/v1/cron/session-reminders`; US-29 is the one feature that does nothing until a scheduler calls it. `docs/deployment.md` covers the `pg_cron` and GitHub Actions alternatives.
5. Run `npm test` (368 passing) and `bun run lint` before merging `vraval` → `main`.

---

## License

Academic project — NYU Tandon School of Engineering, Software Engineering I, 2026.
