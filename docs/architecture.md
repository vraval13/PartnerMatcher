# System Architecture

PartnerMatcher is a **Next.js + Supabase** web application. There is no separate backend server — Supabase provides the database, authentication, row-level security and Realtime. Business logic runs in Next.js Server Components, Route Handlers (`app/api/v1/*`), Postgres functions/triggers, and the middleware layer. Sprint 5 added three server-side integrations: **Google Gemini** (AI), **LiveKit** (video) and **SMTP email** (student verification).

---

## 1. Stack

| Layer      | Technology                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------ |
| Web client | Next.js 16 (App Router) · React 19 · TypeScript 5                                          |
| Styling    | Tailwind CSS v4 · CSS custom-property token system                                         |
| Auth       | Supabase Auth — email + password, email confirmation, OAuth (Google, GitHub)               |
| Database   | PostgreSQL on Supabase (see `database.md` for full schema)                                 |
| Realtime   | Supabase Realtime — chat messages, read receipts, typing (US-26); group chat (US-28)       |
| AI         | Google Gemini via `@google/genai`, server-only (Sprint 5 · US-26, US-27)                   |
| Video      | LiveKit Cloud — `livekit-server-sdk` tokens, `@livekit/components-react` UI (US-26, US-28) |
| Email      | nodemailer over SMTP — Gmail with an App Password (Sprint 5 · US-20)                       |
| Sessions   | Cookie-based via `@supabase/ssr`                                                           |
| Hosting    | Vercel (frontend + route handlers) · Supabase (DB + Auth + Realtime)                       |
| Tooling    | GitHub · TypeScript strict mode · ESLint · `tsx --test` + PGlite                           |

---

## 2. High-level overview

```
┌─────────────────────────────────────────────────────────┐
│ Browser (React 19, Tailwind v4)                         │
│  Client Components — form state, auth calls, animations │
│  Server Components  — data fetching, redirects          │
└────────────────┬────────────────────────────────────────┘
                 │ HTTPS
┌────────────────▼────────────────────────────────────────┐
│ Next.js 16 (Vercel Edge + Node runtime)                 │
│  middleware.ts       — session check, onboarding guard  │
│  app/api/auth/       — dev-only register route          │
│  app/api/v1/         — matching, connections, chat, AI, │
│                        sessions, notifications, verify  │
│  app/auth/callback/  — OAuth code exchange              │
│  Server Components   — auth.getUser(), DB reads         │
└──────┬───────────────┬──────────────┬──────────────┬────┘
       │ @supabase/ssr │ HTTPS        │ HTTPS        │ SMTP (465)
       │               ▼              ▼              ▼
       │        ┌────────────┐ ┌────────────┐ ┌────────────┐
       │        │ Gemini API │ │ LiveKit    │ │ Gmail SMTP │
       │        │ tags, AI   │ │ room token │ │ verify     │
       │        │ assist,    │ │ signing    │ │ emails     │
       │        │ agent,notes│ │ (US-26)    │ │ (US-20)    │
       │        └────────────┘ └─────┬──────┘ └────────────┘
       │                             │ WebRTC (browser ↔ LiveKit Cloud)
┌──────▼─────────────────────────────┴────────────────────┐
│ Supabase                                                │
│  Auth     — sign-up, sign-in, OAuth, email confirmation │
│  DB       — PostgreSQL + Row Level Security, RPCs and   │
│             triggers (sessions, notifications, groups)  │
│  Realtime — chat messages, read receipts, typing        │
└─────────────────────────────────────────────────────────┘
```

All three external services are optional at runtime: without `GEMINI_API_KEY` the AI features fall back to deterministic templates (or show a notice), without LiveKit keys calls return `503 CALL_UNAVAILABLE`, and without SMTP the verification link is logged in development (`503 EMAIL_NOT_CONFIGURED` in production).

There is one **scheduler-driven** path (US-29): Vercel Cron calls `/api/v1/cron/session-reminders` every 5 minutes with `Authorization: Bearer $CRON_SECRET`, and the route runs `dispatch_session_reminders()` with the service-role key. Nothing else in the app is timer-driven — every other write is a student's own request.

---

## 3. App Router structure

```
frontend/
├── middleware.ts                  Session check + onboarding guard (runs on every request)
├── lib/supabase/
│   ├── client.ts                  createBrowserClient — used in Client Components
│   ├── server.ts                  createServerClient (cookie-based) — used in Server Components
│   └── admin.ts                   Service-role client — dev only, never in browser
└── app/
    ├── layout.tsx                 Root layout: fonts, ThemeProvider, metadata
    ├── globals.css                Tailwind v4 + CSS token system + all keyframes
    ├── icon.png                   Auto-registered favicon (App Router convention)
    ├── page.tsx                   Landing page (server component, public)
    │
    ├── signup/page.tsx            Registration → email confirmation flow  ✅ Sprint 4
    ├── signin/page.tsx            Sign-in form + GitHub/Google OAuth       ✅ Sprint 4
    ├── auth/callback/route.ts     OAuth code exchange → redirect           ✅ Sprint 4
    ├── api/auth/register/         Dev-only pre-confirmed user creation     ✅ Sprint 4
    │
    ├── onboarding/
    │   ├── page.tsx               Server: auth check + already-onboarded redirect  ✅ Sprint 4
    │   └── OnboardingClient.tsx   Typeform wizard: 7-step one-at-a-time flow       ✅ Sprint 4
    │
    ├── dashboard/
    │   ├── page.tsx               Server: auth check                       ✅ Sprint 2
    │   ├── DashboardClient.tsx    Dynamic dashboard with right sidebar      ✅ Sprint 3
    │   ├── Sidebar.tsx            Shared left nav — logo, nav, bottom section ✅ Sprint 4
    │   └── RightSidebar.tsx       Dashboard-only calendar + profile panel   ✅ Sprint 3
    │
    ├── partners/
    │   ├── page.tsx               Server: auth check                       ✅ Sprint 3
    │   ├── PartnersClient.tsx     Goal form, search, match cards, modal     ✅ Sprint 3
    │   └── profile/[goalId]/      Partner profile preview page              ✅ Sprint 3
    │
    ├── requests/
    │   ├── page.tsx               Server: auth check                       ✅ Sprint 3
    │   └── RequestsClient.tsx     Received/sent tabs, filter, actions       ✅ Sprint 3
    │
    ├── availability/
    │   ├── page.tsx               Server: auth check                       ✅ Sprint 3
    │   └── AvailabilityClient.tsx Weekly slot manager                      ✅ Sprint 3
    │
    ├── profile/
    │   ├── page.tsx               Server: auth check                       ✅ Sprint 3
    │   ├── ProfileClient.tsx      4-section editor + sidebar card           ✅ Sprint 3
    │   │                          + Student verification card               ✅ Sprint 5 · US-20
    │   └── courses/
    │       ├── page.tsx
    │       └── CoursesClient.tsx  Course CRUD with per-field validation     ✅ Sprint 3
    │
    ├── messages/                  1:1 partner chat (Realtime) + ✨ Notes    ✅ Sprint 5 · US-26/27
    ├── meet/[id]/                 LiveKit video meeting per connection      ✅ Sprint 5 · US-26
    ├── assistant/                 Study Buddy agent                         ✅ Sprint 5 · US-27
    ├── sessions/                  Study sessions + outcome reporting        ✅ Sprint 5 · US-18
    │                              + move / cancel an upcoming session       ✅ Sprint 5 · US-29
    ├── notifications/             Activity notifications                    ✅ Sprint 5 · US-19
    │                              + #reminders preferences panel            ✅ Sprint 5 · US-29
    ├── groups/page.tsx            Small group study sessions                ✅ Sprint 5 · US-21
    ├── groups/[id]/               Group chat (Realtime, members only)       ✅ Sprint 5 · US-28
    │                              + scheduled group sessions panel          ✅ Sprint 5 · US-29
    ├── groups/[id]/meet/          LiveKit meeting, one room per group       ✅ Sprint 5 · US-28
    ├── verify-student/            Confirm institutional email link          ✅ Sprint 5 · US-20
    │
    ├── api/v1/                    Route handlers (thin wrappers over lib/*)
    │   ├── matches/, matching-goals/, matching-status/, favorites/, connections/   Sprint 3
    │   ├── matching-goals/topic-tags, ai/draft-request, ai/parse-goal    Sprint 5 · US-26
    │   ├── conversations, connections/[id]/{messages,read,call}          Sprint 5 · US-26
    │   ├── agent, connections/[id]/notes                                 Sprint 5 · US-27
    │   ├── me/sessions, sessions/[id], sessions/[id]/outcomes            Sprint 5 · US-18
    │   ├── notifications, notifications/[id]                             Sprint 5 · US-19
    │   ├── verification, verification/confirm                            Sprint 5 · US-20
    │   ├── groups, groups/[id]/{messages,read,members,leave,call}        Sprint 5 · US-28
    │   ├── me/preferences, groups/[id]/meetings/[meetingId]              Sprint 5 · US-29
    │   └── cron/session-reminders  (Bearer CRON_SECRET, scheduler only)  Sprint 5 · US-29
    │
    └── components/
        ├── Navbar.tsx             Floating pill navbar (landing page only)
        ├── PageLayout.tsx         Sidebar + main wrapper (shared)
        ├── ThemeProvider.tsx      Context + localStorage + .dark toggle (client)
        ├── ThemeToggle.tsx        Sun/moon button (client)
        └── ScrollAnimations.tsx  IntersectionObserver reveals (client)

lib/                               (Sprint 5 additions)
├── ai/                            gemini.ts (shared helper), draft-request, goal-parser, session-notes
├── agent/                         Study Buddy loop (≤6 steps, ≤4 calls/step) + tool registry
├── chat/                          chat HTTP handlers, LiveKit token signing, shared limits
├── sessions/                      US-18 session + outcome handlers, US-29 move/cancel
├── groups/                        US-28 group chat handlers, US-29 meetings.ts
├── reminders/                     US-29 shared.ts (lead times), preferences.ts, dispatch.ts
└── verification/                  US-20 domain rules, token hashing, mailer, HTTP handlers
```

---

## 4. Routing & access control

| Route                               | Auth required | Onboarded required | Behaviour if condition fails                                           |
| ----------------------------------- | ------------- | ------------------ | ---------------------------------------------------------------------- |
| `/`                                 | No            | No                 | —                                                                      |
| `/signup`                           | No            | No                 | Onboarded users → `/dashboard`                                         |
| `/signin`                           | No            | No                 | Onboarded users → `/dashboard`                                         |
| `/onboarding`                       | Yes           | No                 | No user → `/signin`; already onboarded → `/dashboard`                  |
| `/dashboard`                        | Yes           | Yes                | No user → `/signin`; not onboarded → `/onboarding`                     |
| `/partners`                         | Yes           | Yes                | No user → `/signin`; not onboarded → `/onboarding`                     |
| `/partners/profile/[goalId]`        | Yes           | Yes                | No user → `/signin`                                                    |
| `/requests`                         | Yes           | Yes                | No user → `/signin`; not onboarded → `/onboarding`                     |
| `/profile`                          | Yes           | Yes                | No user → `/signin`; not onboarded → `/onboarding`                     |
| `/profile/courses`                  | Yes           | Yes                | No user → `/signin`; not onboarded → `/onboarding`                     |
| `/availability`                     | Yes           | Yes                | No user → `/signin`; not onboarded → `/onboarding`                     |
| `/messages`                         | Yes           | —                  | No user → `/signin` (page) · Sprint 5 · US-26                          |
| `/meet/[id]`                        | Yes           | —                  | No user → `/signin`; not accepted → "Meeting unavailable"              |
| `/assistant`                        | Yes           | —                  | No user → `/signin` (page) · Sprint 5 · US-27                          |
| `/sessions`                         | Yes           | —                  | No user → `/signin` (page) · Sprint 5 · US-18                          |
| `/notifications`                    | Yes           | —                  | No user → `/signin` (page) · Sprint 5 · US-19                          |
| `/groups`                           | Yes           | —                  | Shows a "Sign in" link instead of a redirect · US-21                   |
| `/groups/[id]`, `/groups/[id]/meet` | Yes           | Group membership   | Non-member → "not found" panel; former member → "access ended" · US-28 |
| `/verify-student`                   | No            | No                 | Works signed out; confirm needs a valid token · US-20                  |

Guard implementation: `middleware.ts` reads `profiles.onboarded_at` on every request to `/dashboard`, `/onboarding`, `/signin`, `/signup`. This is a single indexed DB read per navigation. The Sprint 5 pages check the user in their own `page.tsx` (or client component for `/groups`) and redirect to `/signin`; every API route also returns `401` without a session, and RLS still applies to every query.

---

## 5. Auth flows

### Email + password registration

```
/signup form → supabase.auth.signUp() → confirmation email sent
→ user clicks link → /auth/callback?code=...&next=/onboarding
→ exchangeCodeForSession() → redirect /onboarding
→ wizard completes → profiles.onboarded_at set → redirect /dashboard
```

### OAuth (Google / GitHub)

```
/signup or /signin → signInWithOAuth({ redirectTo: /auth/callback?next=/onboarding })
→ provider → /auth/callback?code=...&next=/onboarding
→ exchangeCodeForSession() → middleware checks onboarded_at
→ not onboarded → /onboarding  |  already onboarded → /dashboard
```

### Sign-in

```
/signin form → supabase.auth.signInWithPassword()
→ middleware reads onboarded_at → /dashboard (onboarded) or /onboarding (new)
```

---

## 6. Onboarding wizard (US-23)

A 7-question typeform-style one-at-a-time flow in `OnboardingClient.tsx`:

| #   | Question                 | Type      | Behaviour                                                        |
| --- | ------------------------ | --------- | ---------------------------------------------------------------- |
| 1   | University               | Text      | Enter or OK to advance                                           |
| 2   | Major                    | Text      | Enter or OK to advance                                           |
| 3   | Year of study            | Selection | Auto-advance after 320 ms                                        |
| 4   | Study style              | Selection | Auto-advance after 320 ms                                        |
| 5   | Communication preference | Selection | Auto-advance after 320 ms                                        |
| 6   | Timezone                 | Dropdown  | Continue button; saves profile to DB on advance                  |
| 7   | Courses (1–5)            | Form      | Finish button; saves courses + user_courses; sets `onboarded_at` |

Animation: CSS keyframe slide-in from right (forward) / left (back), triggered by `key` prop re-mount. Direction state (`1 | -1`) switches the class.

---

## 7. CSS token system

All colours are CSS custom properties so dark mode works without Tailwind's `dark:` variant.

```
globals.css
  :root { ... }      ~35 light tokens
  .dark { ... }      same names, dark values
  @keyframes { ... } all animations in one place
  .slide-in-right / .slide-in-left   onboarding animation
  .btn-glow / .card-3d / [data-animate]   utility classes
```

`ThemeProvider` toggles `.dark` on `<html>` and every `var(--token)` follows.

### Brand token set (Sprint 4)

Five tokens replace every hardcoded indigo reference in the authenticated app shell:

| Token                 | Light                  | Dark                   | Usage                               |
| --------------------- | ---------------------- | ---------------------- | ----------------------------------- |
| `--brand`             | `#0d9488`              | `#2dd4bf`              | Buttons, accents, active indicators |
| `--brand-strong`      | `#0f766e`              | `#5eead4`              | Hover / emphasis state              |
| `--brand-fg`          | `#ffffff`              | `#04201d`              | Text on brand-colored surfaces      |
| `--brand-soft-bg`     | `rgba(13,148,136,.1)`  | `rgba(45,212,191,.12)` | Chip / badge backgrounds            |
| `--brand-soft-border` | `rgba(13,148,136,.32)` | `rgba(45,212,191,.3)`  | Info banner borders                 |

### Sidebar layout (Sprint 4)

`app/dashboard/Sidebar.tsx` is shared by all five authenticated pages:

```
<aside class="flex flex-col h-screen">
  ├── <div class="flex-1 overflow-y-auto">   ← Logo + nav (scrolls if needed)
  │     Logo (rainbow arc SVG + wordmark)
  │     <nav> … nav items …
  └── <div class="shrink-0 border-t">        ← Always visible bottom section
        Profile row  (initials chip + name + "View profile")
        Theme toggle (sun / moon icon)
        Sign out
```

---

## 8. Security

| Concern                   | Mitigation                                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cross-user data access    | Row Level Security on all tables; `auth.uid()` in every policy                                                                                                                                                                  |
| Service-role key exposure | `admin.ts` used only in server-side route handler; blocked in production                                                                                                                                                        |
| Open redirect             | `/auth/callback` validates `next` param is a same-origin path (`/path`, not `//evil.com`)                                                                                                                                       |
| Raw error messages        | `signin/page.tsx` returns generic "Credentials are incorrect" — no Supabase error text                                                                                                                                          |
| Duplicate email detection | `signUp()` `identities.length === 0` check surfaces user-friendly message                                                                                                                                                       |
| Password policy           | 8-character minimum validated client-side and server-side before Supabase call                                                                                                                                                  |
| SQL injection             | Parameterised queries via Supabase JS SDK                                                                                                                                                                                       |
| XSS                       | React escapes by default; no `dangerouslySetInnerHTML`                                                                                                                                                                          |
| Secrets                   | `SUPABASE_SERVICE_ROLE_KEY` never reaches the browser                                                                                                                                                                           |
| Session                   | Cookie session via `@supabase/ssr`; `getUser()` verifies token server-side on every protected request                                                                                                                           |
| Third-party secrets       | `GEMINI_API_KEY`, `LIVEKIT_*`, `SMTP_*`, `APP_URL` are server-only (never `NEXT_PUBLIC_`) — Sprint 5                                                                                                                            |
| AI prompt injection       | Other students' text is passed as data; ids/names never sent; agent actions need student approval                                                                                                                               |
| AI output trust           | Gemini output is normalized and re-validated by the same validators as manual input (US-26)                                                                                                                                     |
| Chat access               | Only participants of an accepted connection can read/send (API + RLS); 30 messages/min (US-26)                                                                                                                                  |
| Group chat access         | Only current members of a study group (API + RLS via `is_study_group_member`); leaving or removal revokes reads, writes, realtime and video in one step (US-28)                                                                 |
| Video access              | LiveKit tokens: one room, 2-hour TTL, no admin grants, accepted connections only (US-26) or current group members only (US-28)                                                                                                  |
| Session outcomes / groups | Writes only via security-definer RPCs with auth checks and row locks; no direct table writes (US-18/21)                                                                                                                         |
| Notifications             | Created by a database trigger, never from the browser; users read/mark only their own (US-19)                                                                                                                                   |
| Reminder dispatch         | `dispatch_session_reminders()` writes notifications for other students, so it is revoked from `anon`/`authenticated` and granted to `service_role` only (US-29)                                                                 |
| Cron route                | `Authorization: Bearer $CRON_SECRET` compared in constant time over SHA-256 digests; with no secret configured the route refuses to run rather than dispatching unauthenticated, and never builds a service-role client (US-29) |
| Schedule changes          | Moving or cancelling a session goes through security-definer RPCs that lock the row and check participation or host/owner rights; `study_group_meetings` grants no client writes at all (US-29)                                 |
| Verification tokens       | Only a SHA-256 hash is stored; 1-hour single-use; confirm runs as service role on the server (US-20)                                                                                                                            |

---

## 9. Deployment

| Environment | Frontend         | Database / Auth             |
| ----------- | ---------------- | --------------------------- |
| Development | `localhost:3000` | Supabase dev project        |
| Production  | Vercel           | Supabase production project |

Details and environment variables: `deployment.md`.

---

_Last updated: 2026-12-06 (Sprint 5 — Gemini, LiveKit, Realtime chat, SMTP verification, sessions, notifications, groups, session reminders)._
