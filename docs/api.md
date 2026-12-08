# API & Data Access Reference

PartnerMatcher has **no custom REST API server**. All data access goes through the **Supabase JS SDK** directly from Next.js — Server Components, Client Components, and Route Handlers each use the appropriate Supabase client.

Next.js Route Handlers wrap the logic that needs server-side checks, secrets or third-party services. Each one uses the signed-in student's own Supabase client, so RLS still applies.

| Route                     | Purpose                                         | Available                            |
| ------------------------- | ----------------------------------------------- | ------------------------------------ |
| `POST /api/auth/register` | Pre-confirmed account creation for dev use only | Dev only — returns 404 in production |

**Versioned routes (`/api/v1/*`)**

| Area                        | Routes                                                                                                                                                                 | Sprint · Story                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Matching goals              | `GET/POST/PATCH/DELETE matching-goals`, `GET/POST matching-goals/[goalId]/availability`, `PATCH/DELETE …/availability/[slotId]`, `GET matching-goals/[goalId]/preview` | Sprint 3 · US-01/02/07; availability edit in Sprint 5 · US-26 |
| Matching                    | `POST matches`, `GET/PATCH matching-status`, `GET/POST/DELETE favorites`                                                                                               | Sprint 3 · US-04/05/15/16/17; Sprint 5 · US-14, US-20         |
| Connections                 | `GET/POST connections`, `GET connections/sent`, `PATCH connections/[id]`                                                                                               | Sprint 3 · US-08/11/12/13; Sprint 5 · US-09, US-10            |
| AI assist                   | `POST matching-goals/topic-tags`, `POST ai/draft-request`, `POST ai/parse-goal`                                                                                        | Sprint 5 · US-26                                              |
| Chat & video                | `GET conversations`, `GET/POST connections/[id]/messages`, `POST connections/[id]/read`, `POST connections/[id]/call`                                                  | Sprint 5 · US-26                                              |
| Study Buddy & notes         | `POST agent`, `GET/POST connections/[id]/notes`, `DELETE connections/[id]/notes/[noteId]`                                                                              | Sprint 5 · US-27                                              |
| Study sessions              | `GET me/sessions`, `GET sessions/[id]`, `POST sessions/[id]/outcomes`                                                                                                  | Sprint 5 · US-18                                              |
| Notifications               | `GET notifications`, `PATCH notifications/[id]`                                                                                                                        | Sprint 5 · US-19                                              |
| Student verification        | `GET/POST verification`, `POST verification/confirm`                                                                                                                   | Sprint 5 · US-20                                              |
| Group study (RPC, no route) | `supabase.rpc("create_study_group")`, `supabase.rpc("join_study_group")`                                                                                               | Sprint 5 · US-21                                              |
| Group chat & video          | `GET groups`, `GET/POST groups/[id]/messages`, `POST groups/[id]/read`, `GET/DELETE groups/[id]/members`, `POST groups/[id]/leave`, `POST groups/[id]/call`            | Sprint 5 · US-28                                              |

---

## Clients

Three Supabase clients live in `frontend/lib/supabase/`:

### `lib/supabase/client.ts` — Browser client

Used in Client Components (`"use client"`).

```ts
import { getSupabase } from "@/lib/supabase/client";
const supabase = getSupabase();
```

Uses the anon key (`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`). Safe to ship to the browser. All queries are subject to Row Level Security.

### `lib/supabase/server.ts` — SSR cookie client

Used in Server Components, Route Handlers, and `middleware.ts`.

```ts
import { createServerClient } from "@/lib/supabase/server";
const supabase = await createServerClient();
```

Reads and writes the session cookie via `@supabase/ssr`. Always use `supabase.auth.getUser()` (not `getSession()`) to verify auth server-side.

### `lib/supabase/admin.ts` — Service-role client

Used only in the dev-only `/api/auth/register` route handler. **Never imported from browser code.**

```ts
import { getAdminSupabase } from "@/lib/supabase/admin";
const adminSupabase = getAdminSupabase();
```

Uses `SUPABASE_SERVICE_ROLE_KEY` — bypasses RLS. The route that imports it returns 404 when `NODE_ENV === "production"`.

---

## Auth operations

All auth calls go through Supabase Auth directly from the browser client.

### Sign up (email + password)

```ts
const { data, error } = await supabase.auth.signUp({
  email,
  password,
  options: {
    data: { full_name: name },
    emailRedirectTo: `${origin}/auth/callback?next=/onboarding`,
  },
});

// Duplicate email: Supabase returns a user with no identities instead of an error
if (data.user?.identities?.length === 0) {
  // "An account with this email already exists. Please sign in."
}
// Success: confirmation email sent — data.user is populated, session is null
```

### Sign in (email + password)

```ts
const { data, error } = await supabase.auth.signInWithPassword({ email, password });

if (error) {
  // Map to generic messages — never expose raw Supabase error text
  if (error.message.toLowerCase().includes("email not confirmed")) {
    // "Please confirm your email address before signing in."
  } else {
    // "Credentials are incorrect. Please try again."
  }
}
// Success: session cookie set; middleware reads onboarded_at to route user
```

### OAuth (Google / GitHub)

```ts
await supabase.auth.signInWithOAuth({
  provider: "github", // or "google"
  options: {
    redirectTo: `${origin}/auth/callback?next=/onboarding`,
  },
});
// Browser redirects to provider; provider returns to /auth/callback
```

### OAuth callback (`/auth/callback/route.ts`)

```ts
// Validates next param (same-origin only), exchanges code for session
const { error } = await supabase.auth.exchangeCodeForSession(code);
// Redirects to safeNext(next) — /onboarding for new users, /dashboard for returning
```

`safeNext()` rejects any `next` that doesn't start with `/` or starts with `//` (open-redirect prevention).

### Sign out

```ts
await supabase.auth.signOut();
// Session cookie cleared; middleware redirects to /signin
```

---

## Profile operations

### Read own profile (server-side)

```ts
// Server Component
const supabase = await createServerClient();
const {
  data: { user },
} = await supabase.auth.getUser();
const { data: profile } = await supabase
  .from("profiles")
  .select(
    "full_name, email, onboarded_at, university, major, year_of_study, timezone, study_style, comm_pref"
  )
  .eq("user_id", user.id)
  .single();
```

### Update profile (onboarding)

```ts
// Client Component
const { error } = await supabase
  .from("profiles")
  .update({
    university,
    major,
    year_of_study: yearNum,
    study_style: studyStyle,
    comm_pref: commPref,
    timezone,
    onboarded_at: new Date().toISOString(), // marks wizard complete
  })
  .eq("user_id", userId);
```

### Check onboarding state (middleware)

```ts
const { data: profile } = await supabase
  .from("profiles")
  .select("onboarded_at")
  .eq("user_id", user.id)
  .single();

const isOnboarded = !!profile?.onboarded_at;
```

---

## Course operations

### Upsert a course (onboarding)

```ts
// Insert or find existing course by name + university
const { data: course, error } = await supabase
  .from("courses")
  .upsert(
    { name: courseName, code: courseCode || null, university },
    { onConflict: "name,university", ignoreDuplicates: false }
  )
  .select("id")
  .single();
```

### Enroll in a course

```ts
const { error } = await supabase.from("user_courses").upsert(
  {
    user_id: userId,
    course_id: courseId,
    goal,
    semester: currentSemester(), // e.g. "Fall 2026"
    is_active: true,
  },
  { onConflict: "user_id,course_id,goal" }
);
```

### `currentSemester()` helper

```ts
function currentSemester(): string {
  const m = new Date().getMonth() + 1;
  const y = new Date().getFullYear();
  if (m <= 5) return `Spring ${y}`;
  if (m <= 7) return `Summer ${y}`;
  return `Fall ${y}`;
}
```

---

## Row Level Security summary

All Supabase queries from the browser are filtered by RLS automatically. Key policies:

| Table           | What users can do                                                       |
| --------------- | ----------------------------------------------------------------------- |
| `profiles`      | Read own row + all discoverable profiles; update own row only           |
| `courses`       | Read all; insert and update (authenticated users, for onboarding)       |
| `user_courses`  | Read own + discoverable users; write own only                           |
| `notifications` | Read and mark-read own only; inserts only by the US-19 database trigger |
| `match_scores`  | Read own pair rows; service role only for writes                        |

Full policy definitions are in `docs/sql/supabase_schema.sql`.

---

## Dev-only register route (`/api/auth/register`)

Creates a pre-confirmed account via the Supabase Admin API. Used to skip email confirmation in development.

**Returns 404 in production** (`NODE_ENV === "production"`).

```
POST /api/auth/register
Content-Type: application/json

{
  "email": "dev@example.com",
  "password": "password123",
  "name": "Dev User"
}
```

Response `201`:

```json
{ "user_id": "uuid" }
```

Errors: `400` validation, `409` email taken, `404` in production.

---

## AI assist (Sprint 5 · US-26)

All three routes require a session, are rate limited per user, return `Cache-Control: private, no-store`, and only ever send the minimum text to Gemini (no names or ids). The AI output is treated as untrusted input and checked by the same validators as manual input.

| Route                                    | Request                               | Success                                                      | Errors / fallback                                                                                        |
| ---------------------------------------- | ------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/matching-goals/topic-tags` | `{ topic, course_code? }`             | `200 { tags, source: "ai" \| "keyword" }`                    | `401`, `422` invalid topic, `429`. Falls back to keyword tags without `GEMINI_API_KEY` or on AI failure. |
| `POST /api/v1/ai/draft-request`          | `{ goal_id, candidate_goal_id }`      | `200` topic, chosen shared window, duration, message, source | `401`, `422`, `429`, `404 CANDIDATE_NOT_IN_RESULTS`. Template fallback without a key or on AI failure.   |
| `POST /api/v1/ai/parse-goal`             | `{ text, timezone? }` (8+ characters) | `200` draft goal with `filled` fields and remaining `issues` | `401`, `422 INVALID_TEXT` / `NOT_A_GOAL`, `429`, `503 AI_UNAVAILABLE` (form stays manual).               |

---

## Partner chat & meetings (Sprint 5 · US-26)

All routes require a session and return `Cache-Control: private, no-store`. A connection id the caller doesn't participate in returns `404 CONVERSATION_NOT_FOUND` (never 403, so ids can't be probed).

### `GET /api/v1/conversations`

Accepted connections, newest activity first.

```json
{
  "conversations": [
    {
      "connection_id": "uuid",
      "partner_id": "uuid",
      "partner_name": "Pat",
      "session_topic": "Graphs",
      "connected_at": "2026-11-27T10:00:00Z",
      "last_message": {
        "body": "see you at 5",
        "kind": "text",
        "sender_id": "uuid",
        "created_at": "…"
      },
      "unread_count": 3,
      "partner_last_read_at": null
    }
  ],
  "unread_total": 3
}
```

### `GET /api/v1/connections/[id]/messages?before=<ISO>&limit=<1-100>`

Newest page (default 50) in ascending order, plus `has_more`, `me`, `partner_last_read_at` and `connection` (`partner_name`, `session_topic`, `status`, `can_message`). History stays readable after a connection closes; `can_message` is then `false`. `422` for an invalid `before`.

### `POST /api/v1/connections/[id]/messages`

Body `{ "body": "text" }` → `201 { "message": { … } }`. The body is trimmed and blank-line runs collapsed. Errors: `422 EMPTY_MESSAGE | MESSAGE_TOO_LONG | INVALID_JSON`, `409 CHAT_CLOSED` (not accepted), `429 RATE_LIMITED` (30/min).

### `POST /api/v1/connections/[id]/read`

Sets the caller's read marker to now → `{ "last_read_at": "…" }`.

### `POST /api/v1/connections/[id]/call`

Body `{ "announce": true }` (optional) → `{ token, url, room, identity, name, expires_at }`. Signs a LiveKit token (2 h) for room `pm-connection-<id>` only, identity = user id, name from the matching goal. `announce` posts a `call` message so the partner can join from the chat. Errors: `409 CHAT_CLOSED`, `429 RATE_LIMITED` (10/min), `503 CALL_UNAVAILABLE` (LiveKit env not set).

---

## AI meeting notes (Sprint 5 · US-27)

### `GET /api/v1/connections/[id]/notes`

Returns `{ notes: SessionNote[] }` (newest first, up to 20) to either participant. Each note contains `{ id, title, summary, topics, action_items: [{ task, owner: "author"|"partner"|"both" }], next_session, source: "ai"|"template", message_count, created_at, author_id, mine }`. The `owner` value is relative to the note's author.

### `POST /api/v1/connections/[id]/notes`

The body is `{ "extra_notes": "what we covered on the call" }`. The field is optional and holds up to 2000 characters.

The handler summarises the last 80 messages plus `extra_notes` with Gemini. The transcript is anonymised as Student A and Student B. If the AI is unavailable or its output is invalid, the handler falls back to template notes.

It returns `201 { note }`.

Errors:

- `409 CHAT_CLOSED` when the connection is not accepted.
- `422 NOTES_TOO_LONG`.
- `422 NOT_ENOUGH_CONTENT` when there are fewer than 2 text messages and fewer than 20 characters of notes.
- `429 RATE_LIMITED` at 5 requests per minute.

### `DELETE /api/v1/connections/[id]/notes/[noteId]`

Only the author can delete a note. Returns `{ id, deleted: true }`, or `404 NOTE_NOT_FOUND`.

---

## Study Buddy agent (Sprint 5 · US-27)

### `POST /api/v1/agent`

The body is `{ message, history?: [{ role: "user"|"assistant", text }], timezone? }`.

- `message` holds up to 1000 characters.
- The client sends `history`. The server keeps no state and keeps at most the last 12 turns.
- An invalid `timezone` falls back to `America/New_York`.

The response is `application/x-ndjson`, with one event per line:

```json
{"type":"thought","step":1,"text":"…"}
{"type":"tool_call","step":1,"id":"…","name":"find_matches","kind":"read","args":{…}}
{"type":"tool_result","step":1,"id":"…","name":"find_matches","ok":true,"summary":"Found 3 partners…","ms":412}
{"type":"proposal","id":"…","proposal":{"type":"connection_request","partner_name":"…","payload":{…}}}
{"type":"final","text":"…","steps":3}
```

The stream ends with a `final` or `error` event.

The agent cannot send anything itself. A `proposal` is approved in the browser, which calls `POST /api/v1/connections` or `POST /api/v1/connections/[id]/messages` with the student's edits.

Errors:

- `401`.
- `422 INVALID_JSON` or `INVALID_MESSAGE`.
- `429 RATE_LIMITED` at 6 requests per minute.
- `503 AI_UNAVAILABLE` when there is no `GEMINI_API_KEY`.

---

## Environment variables

| Variable                                                                            | Where used       | Notes                                                                       |
| ----------------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`                                                          | Browser + server | Project URL from Supabase dashboard                                         |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`                                              | Browser + server | Anon/public key — safe to expose                                            |
| `SUPABASE_SERVICE_ROLE_KEY`                                                         | Server only      | Never sent to the browser; dev register route and US-20 verification writes |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` / `SMTP_SECURE` | Server only      | US-20 verification emails; required in production                           |
| `APP_URL`                                                                           | Server only      | Public base URL used in emailed verification links                          |
| `GEMINI_API_KEY` / `GEMINI_MODEL`                                                   | Server only      | Optional — AI tags, Smart Connect, Study Buddy, session notes               |
| `LIVEKIT_URL`                                                                       | Server only      | `wss://<project>.livekit.cloud`; returned with each call token              |
| `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET`                                            | Server only      | Sign meeting tokens; without them calls return 503                          |

---

## Study sessions and recurring practice partners (Sprint 5 · US-18, US-14)

Accepted requests with a start and end time create a study session. Earlier accepted requests with time windows are included when the session migration is applied.

| Route                                 | Request                                             | Success                                                        | Access and errors                                                                                                                                                          |
| ------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/me/sessions`             | Optional `limit` (1–50), `cursor`, `outcome_status` | `200` with `sessions` and `next_cursor`                        | Signed-in participants see their own session list. Invalid filters return `422`.                                                                                           |
| `GET /api/v1/sessions/{id}`           | Session UUID                                        | `200` with `session`                                           | Signed-in participants only. Missing or inaccessible sessions return `404`.                                                                                                |
| `POST /api/v1/sessions/{id}/outcomes` | `{ "happened": true }` or `{ "happened": false }`   | `201` with the caller’s `outcome` and updated `outcome_status` | Signed-in participants after the scheduled end. Missing or inaccessible sessions return `404`. Early or duplicate reports return `409`. Invalid answers return `422`.      |
| `PATCH /api/v1/sessions/{id}`         | `{ "proposed_start": ISO, "proposed_end": ISO }`    | `200` with the new schedule and a message (US-29)              | Either participant, while the session is neither cancelled nor over. `401`, `404`, `409 SESSION_CANCELLED` / `SESSION_ENDED`, `422 INVALID_SCHEDULE` / `SCHEDULE_IN_PAST`. |
| `DELETE /api/v1/sessions/{id}`        | —                                                   | `200 { cancelled: true, … }` (US-29)                           | Either participant. `401`, `404`, `409 SESSION_CANCELLED` / `SESSION_ENDED`.                                                                                               |

Each session in the list also carries US-29 fields: `duration_minutes`, `cancelled_at`, `rescheduled_at`, `can_reschedule`, `can_cancel`, `meeting_path` (`/meet/<request_id>`, `null` once cancelled or over) and `reminder_sent_at` (the caller's own reminder for the session's **current** start time, so a moved session reads as not reminded yet).

Each participant can submit one report. One report sets the session to `awaiting_other`. Two positive reports set it to `completed`, two negative reports set it to `not_completed`, and disagreement sets it to `needs_verification`. Session reads include the caller’s own report, the shared status, and `request_id`, which links the session to its meeting, chat, and notes.

For skill or language matching, `POST /api/v1/matches` accepts the optional `include_recurring: true` flag. The response can include `recurring_suggestions`, a map from candidate goal IDs to completed session counts. Both profiles must be active and discoverable, and suggestions are limited to current matches with shared weekly availability and at least two confirmed sessions together for the selected skill or language. If the history query fails, `recurring_unavailable: true` is returned alongside the ordinary matches.

---

## Activity notifications (Sprint 5 · US-19)

Notifications are written only by the `create_connection_notification()` database trigger (see `database.md`), never by the browser or a route handler. Both routes require a session and only touch the caller's own rows.

| Route                              | Request | Success                                                                                        | Errors                                                                 |
| ---------------------------------- | ------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `GET /api/v1/notifications`        | —       | `200 { notifications: [{ id, type, title, body, metadata, is_read, created_at }] }`, newest 50 | `401` signed out · `503` database error                                |
| `PATCH /api/v1/notifications/[id]` | —       | `200 { notification: { id, is_read: true } }`                                                  | `401` signed out · `404` not found or not yours · `503` database error |

`type` is `connection_request`, `connection_accepted`, `connection_rejected`, `session_reminder`, `session_cancelled` or `system`. `metadata` is `{ connection_id, actor_id, event }`, where `event` is `connection_request`, `connection_accepted`, `connection_rejected` or `connection_cancelled`. "Mark all as read" on `/notifications` sends one `PATCH` per unread item.

US-29 adds reminder and schedule-change notifications. `event` is also `session_reminder`, `session_updated`, `session_cancelled`, `group_meeting_scheduled`, `group_meeting_updated` or `group_meeting_cancelled`, and their `metadata` carries `session_kind` (`partner` / `group`), `session_id`, `topic`, `starts_at`, `ends_at`, `duration_minutes`, `lead_minutes`, `partner_id` + `partner_name` or `group_id` + `group_label` + `participant_count`, `meeting_path` and `details_path`. The UI switches on `metadata.event ?? type`, so a new event never needs a new enum value.

---

## Small group study sessions (Sprint 5 · US-21)

Creating and joining have no route handler. `/groups` calls two security-definer RPCs with the browser Supabase client; RLS lets signed-in students read `study_groups` and their own `study_group_members` rows, and blocks direct writes.

```ts
// Create a group for one of my listed goals (capacity 5, creator joins automatically)
await supabase.rpc("create_study_group", { target_goal_id: goalId });

// Join an open group with a compatible goal (row-locked; re-joining is a no-op)
await supabase.rpc("join_study_group", { target_group_id: groupId });
```

| Error (exception message) | When                                                          |
| ------------------------- | ------------------------------------------------------------- |
| `GROUP_GOAL_NOT_ELIGIBLE` | The goal isn't yours, isn't listed, or is archived            |
| `GROUP_NOT_FOUND`         | The group doesn't exist                                       |
| `GROUP_FULL`              | `participant_count` already equals `capacity`                 |
| `GROUP_NOT_ELIGIBLE`      | None of your listed goals is compatible with the group's goal |

Leaving a group and removing a member are route handlers — see **Group chat & group video** below.

---

## Group chat & group video (Sprint 5 · US-28)

Every route requires a session and returns `Cache-Control: private, no-store`. Each one resolves the caller's membership once (`loadGroupAccess` in `lib/groups/http.ts`) before touching anything else, and RLS re-checks it through `public.is_study_group_member(group_id)`:

| Outcome                               | Reply                  | Why                                                                        |
| ------------------------------------- | ---------------------- | -------------------------------------------------------------------------- |
| Group doesn't exist, or bad id        | `404 GROUP_NOT_FOUND`  | A non-member gets the same answer, so group ids can't be probed            |
| Caller is not (or no longer) a member | `403 NOT_GROUP_MEMBER` | Distinguishable so an open tab can close itself after a leave or a removal |

### `GET /api/v1/groups`

The caller's group chats (`list_study_group_chats()` RPC), most recent activity first.

```json
{
  "groups": [
    {
      "group_id": "uuid",
      "goal_label": "NYU · CS-GY 6063 · Graphs",
      "created_by": "uuid",
      "capacity": 5,
      "participant_count": 3,
      "joined_at": "2026-12-01T10:00:00Z",
      "last_message": {
        "body": "See you at 5.",
        "kind": "text",
        "sender_id": "uuid",
        "created_at": "…"
      },
      "last_sender_name": "Pat",
      "unread_count": 4
    }
  ],
  "unread_total": 4,
  "me": "uuid"
}
```

### `GET /api/v1/groups/[id]/messages?before=<ISO>&limit=<1-100>`

Newest page (default 50) in ascending order, plus `has_more`, `me`, `members` (`user_id`, `display_name`, `joined_at`, `is_owner`, `is_me`), `reads` (every member's marker) and `group` (`goal_label`, `capacity`, `participant_count`, `created_by`, `can_message`, `is_owner`). `422` for an invalid `before`.

`kind` is `text`, `call` (a meeting invitation) or `system` (a join, leave or removal notice written by the database).

### `POST /api/v1/groups/[id]/messages`

Body `{ "body": "text" }` → `201 { "message": { … } }`. The body is trimmed and blank-line runs collapsed. Errors: `422 EMPTY_MESSAGE | MESSAGE_TOO_LONG | INVALID_JSON`, `429 RATE_LIMITED` (30/min per student).

### `POST /api/v1/groups/[id]/read`

Sets the caller's own marker to now → `{ "last_read_at": "…" }`.

### `GET /api/v1/groups/[id]/members`

`{ group, members, me }` — the same `group` and `members` shapes as the thread. The browser polls this every 30 s so a removed member's open tab closes itself.

### `DELETE /api/v1/groups/[id]/members`

Body `{ "user_id": "uuid" }` → `{ group_id, removed_user_id, message }`. **Group creator only.** Calls `remove_study_group_member()`, which writes the removal notice before deleting the membership row. Errors: `422 INVALID_INPUT | INVALID_JSON`, `403 NOT_GROUP_OWNER`, `422 REMOVE_SELF_NOT_ALLOWED` (use leave instead), `404 NOT_GROUP_MEMBER`.

### `POST /api/v1/groups/[id]/leave`

No body → `{ group_id, left: true, message }`. Calls `leave_study_group()`. Errors: `404 NOT_GROUP_MEMBER`, `404 GROUP_NOT_FOUND`.

### `POST /api/v1/groups/[id]/call`

Body `{ "announce": true }` (optional) → `{ token, url, room, identity, name, expires_at }`. Signs a LiveKit token (2 h) for room `pm-group-<id>` only — one room per group, so every member meets in the same call — with `identity` = user id and `name` from the student's matching goal. No `roomCreate`, `roomList` or `roomAdmin` grants. `announce` posts a `call` message so the other members can join from the chat. Errors: `429 RATE_LIMITED` (10/min), `503 CALL_UNAVAILABLE` (LiveKit env not set).

**Leaving or being removed revokes everything at once**: the membership row is the only thing these routes and RLS consult, so the next read, send, read-marker, roster poll or call request is refused, and Realtime stops delivering the group's messages.

---

## Session reminders (Sprint 5 · US-29)

Reminders are written only by `public.dispatch_session_reminders()` (security definer, revoked from `anon` and `authenticated`, granted to `service_role`). Everything else here only schedules, moves or cancels the sessions the dispatcher reads, or sets the caller's own preferences.

### `GET|PATCH /api/v1/me/preferences`

| Route                          | Request                                                                              | Success                             | Errors                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------ | ----------------------------------- | --------------------------------------------------------------------------------------- |
| `GET /api/v1/me/preferences`   | —                                                                                    | `200 { preferences, lead_choices }` | `401` signed out · `503` database error                                                 |
| `PATCH /api/v1/me/preferences` | `{ session_reminders?: boolean, reminder_lead_minutes?: 10\|15\|30\|60\|120\|1440 }` | `200 { preferences }`               | `401` · `422 INVALID_JSON` · `422 INVALID_INPUT` (bad value, or an empty patch) · `503` |

`preferences` is `{ session_reminders, reminder_lead_minutes }`. A student with no row gets the defaults — reminders **on**, 60 minutes ahead — so there is nothing to back-fill; the first `PATCH` writes the row. A one-field patch is merged onto the current values. Turning reminders off suppresses only the optional `session_reminder` notifications: "session moved" and "session cancelled" always go out.

### `GET|POST /api/v1/groups/[id]/meetings`

| Route                                             | Request                                                        | Success                      | Errors                                                                                                                                                   |
| ------------------------------------------------- | -------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/groups/[id]/meetings`                | —                                                              | `200 { upcoming, past, me }` | `401` · `404 GROUP_NOT_FOUND` · `403 NOT_GROUP_MEMBER` · `503`                                                                                           |
| `POST /api/v1/groups/[id]/meetings`               | `{ scheduled_start: ISO, scheduled_end: ISO, topic?: string }` | `201 { meeting, message }`   | `401` · `404` · `403` · `422 INVALID_JSON` / `INVALID_INPUT` (end before start, start in the past, under 15 min, over 8 h, topic over 120 chars) · `503` |
| `PATCH /api/v1/groups/[id]/meetings/[meetingId]`  | `{ scheduled_start: ISO, scheduled_end: ISO }`                 | `200 { …, message }`         | as above, plus `404 MEETING_NOT_FOUND` · `403 NOT_MEETING_HOST` · `409 MEETING_CANCELLED` / `MEETING_ENDED`                                              |
| `DELETE /api/v1/groups/[id]/meetings/[meetingId]` | —                                                              | `200 { cancelled: true, … }` | as above                                                                                                                                                 |

A meeting is `{ id, group_id, topic, scheduled_start, scheduled_end, duration_minutes, created_by, host_name, cancelled_at, is_past, can_manage, meeting_path }`. `upcoming` is soonest-first and excludes cancelled and finished meetings; `past` holds the last 10 of those. `can_manage` is true for the student who scheduled it and for the group's owner.

Writes go **only** through `schedule_group_meeting()`, `reschedule_group_meeting()` and `cancel_group_meeting()` — members have `SELECT` on `study_group_meetings` and nothing else — so a group study session can never appear, move or vanish without its `system` chat line and its member notifications. Membership is still checked in the handler first, so the UI gets a clear code instead of a raised Postgres message.

### `GET|POST /api/v1/cron/session-reminders`

The scheduler's route, not a user route. It requires `Authorization: Bearer $CRON_SECRET` (the header Vercel Cron sends), compared in constant time over SHA-256 digests. Without `CRON_SECRET` configured it refuses to run (`503 CRON_NOT_CONFIGURED`) rather than dispatching unauthenticated; a wrong or missing token is `401 UNAUTHORIZED` and never reaches for the service-role client. On success: `200 { reminders, partner, group, now }`; on a database failure, `503 DISPATCH_FAILED`.

`vercel.json` runs it every 5 minutes. The dispatcher claims each reminder in `session_reminders` before writing the notification, so running late, twice, or from a second scheduler cannot double-remind.

---

## Block and report (Sprint 5 · US-30)

All routes need a signed-in user.

| Endpoint                            | Body                                      | Success                                                    | Notes                                                                                                                                                     |
| ----------------------------------- | ----------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/blocks`                | —                                         | `200 { blocked: [{ user_id, display_name, blocked_at }] }` | The caller's own list.                                                                                                                                    |
| `POST /api/v1/blocks`               | `{ "user_id": uuid }`                     | `201`, or `200` if already blocked                         | `404 USER_NOT_FOUND`, `422 CANNOT_TARGET_SELF`.                                                                                                           |
| `DELETE /api/v1/blocks/{userId}`    | —                                         | `200 { blocked: false }`                                   | `404 NOT_BLOCKED`.                                                                                                                                        |
| `POST /api/v1/reports`              | `{ "user_id", "reason", "description"? }` | `201`, or `200 { duplicate: true }`                        | `reason`: `harassment`, `inappropriate_content`, `spam`, `impersonation`, `safety`, `other`. Description up to 1000 characters. `429` above 5 per minute. |
| `GET /api/v1/admin/reports?status=` | —                                         | `200 { reports }`                                          | Administrators only; everyone else gets `404`.                                                                                                            |
| `PATCH /api/v1/admin/reports/{id}`  | `{ "status": "reviewed" \| "dismissed" }` | `200`                                                      | Administrators only.                                                                                                                                      |

Connection requests, messages and meetings blocked this way answer `403 INTERACTION_UNAVAILABLE`.

---

## Student verification (Sprint 5 · US-20)

A student proves they belong to the university named in their profile. The app emails a single-use link to their institutional address, and the student opens it to confirm. A verified student shows a **Verified student · `<domain>`** badge on `/profile`, on partner match cards and on `/partners/profile/[goalId]`.

| Route                               | Request                     | Success                                                                  | Errors                                                                                                                                                                                                                                                                              |
| ----------------------------------- | --------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/verification`          | —                           | `200 { status }`                                                         | `401` when signed out. `503 VERIFICATION_UNAVAILABLE` when the migration or the service-role key is missing.                                                                                                                                                                        |
| `POST /api/v1/verification`         | `{ "email": "..." }`        | `202 { message, delivery: "smtp" \| "console", status }`                 | `401`. `400 INVALID_JSON`. `409 UNIVERSITY_REQUIRED`. `422 INVALID_EMAIL`. `422 EMAIL_DOMAIN_MISMATCH` (AC3). `409 ALREADY_VERIFIED`. `409 EMAIL_IN_USE`. `429 RATE_LIMITED` (60 s cool-down). `429 DAILY_LIMIT` (5 per 24 h). `502 EMAIL_SEND_FAILED`. `503 EMAIL_NOT_CONFIGURED`. |
| `POST /api/v1/verification/confirm` | `{ "token": "<43 chars>" }` | `200 { message, verified: { email, domain, institution, verified_at } }` | `400 VERIFICATION_TOKEN_INVALID` (bad, unknown or already used). `410 VERIFICATION_TOKEN_EXPIRED`. `409 VERIFICATION_EMAIL_IN_USE`.                                                                                                                                                 |

`status` has these fields:

- `state` is `verified`, `pending` or `unverified`.
- `university` and `requirement` describe the accepted domains: either `{ kind: "institution", institution, domains }` or `{ kind: "academic" }`.
- `verified`, `pending`, `previous_institution` (set when the profile now names a different university), `resend_available_at` and `suggested_email`.

**Domain rules** (`lib/verification/institutions.ts`):

- **Known institutions** must use one of their own domains. Departmental subdomains are accepted (e.g. `stern.nyu.edu`) and alumni subdomains are rejected.
- **Other institutions** must use an academic domain (`.edu`, `.edu.xx` or `.ac.xx`).

**Link flow**:

- The email links to `/verify-student?token=…`. That page only shows a **Confirm verification** button, so link scanners that prefetch URLs can't use up the token.
- The link works signed out, lasts 1 hour and can be used once.
- Only the token's SHA-256 hash is stored.

**Badges**:

- `POST /api/v1/matches` returns `verified_students` (a map of candidate goal id → email domain) when any match is verified.
- `GET /api/v1/matching-goals/[goalId]/preview` adds `profile.verified_domain`.
- A badge counts only while the profile's university still matches the institution it was verified for.

**Environment** (server only): `SUPABASE_SERVICE_ROLE_KEY`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, optional `SMTP_SECURE`, and `APP_URL` (the base URL for emailed links). Without SMTP outside production, the link is printed to the server log (`delivery: "console"`). The team uses Gmail: `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, a 16-character Google App Password as `SMTP_PASS`, and the same Gmail address in `SMTP_FROM` (see `deployment.md`).

---

_Last updated: 2026-12-06 (Sprint 5 — AI assist, chat & video, Study Buddy, meeting notes, study sessions, recurring partners, notifications, group study, student verification, group chat & group video)._
