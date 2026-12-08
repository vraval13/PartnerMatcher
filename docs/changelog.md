# Changelog

All notable changes to PartnerMatcher are documented here.  
Format: `[version] — YYYY-MM-DD` · `Added` · `Changed` · `Fixed` · `Removed`

---

## [Unreleased] — 2026-12-07 (Sprint 5 · US-30 Block and Report)

### Added

- **US-30 — Block and report a user.** The two are independent: blocking restricts interaction immediately, reporting creates a record for an administrator.
  - Migration `20261208000000_us30_block_report.sql` adds `user_blocks`, `user_reports`, `app_admins`, the RPCs behind them, and restrictive RLS policies and a connections trigger that enforce a block in the database.
  - While a block exists, neither student can send the other a connection request, message, session note or favorite, and one-to-one meetings are closed. The blocked student no longer sees the blocker's goals.
  - Blocking closes pending requests, cancels upcoming sessions between the two (with a neutral notification) and removes favorites. Unblocking restores the normal rules; cancelled sessions and closed requests are not restored.
  - A report has a reason and an optional description, and attaches the 20 most recent chat messages between the two. A second report while one is open updates it instead of creating a duplicate.
  - Reports are readable only by administrators, through `admin_list_reports()`.
  - API: `GET|POST /api/v1/blocks`, `DELETE /api/v1/blocks/[userId]`, `POST /api/v1/reports`, `GET /api/v1/admin/reports`, `PATCH /api/v1/admin/reports/[id]`.
  - UI: Block / Report on the partner profile and in a conversation's header, a `/blocked` list (linked from Profile) and an `/admin/reports` review page.
  - Tests: `tests/block-report.test.ts` and `tests/block-report-database.test.ts`.

### Known limits

- In a shared study group, only the blocked student's messages are hidden from the blocker; group meetings are unaffected.
- A video token issued before the block stays valid until it expires (up to 2 hours).

---

## [0.15.0] — 2026-12-06 (Sprint 5 · US-29 Session Reminders)

### Added

- **US-29 — Session reminders.** Every participant of an upcoming session is reminded at their own lead time, and moves and cancellations are announced immediately (AC1–AC4).
  - Migration `20261207000000_us29_session_reminders.sql` adds `notification_preferences` (own-row RLS; a missing row means "reminders on, 60 minutes before", so nothing needs back-filling), `study_group_meetings` (members read, RPCs write), `session_reminders` (the dispatcher's log) and `study_sessions.cancelled_at` / `cancelled_by` / `rescheduled_at`, plus the private `reminder_private` schema of formatting helpers.
  - `dispatch_session_reminders(now)` is the engine: it **claims** a `session_reminders` row before writing the notification, so running the job twice, late, or from two schedulers cannot double-remind. Keying the log on `(user, kind, session, starts_at)` is what makes AC3 work without deletes — a moved session earns a fresh reminder, a cancelled one is skipped, and the old row stays as history. It is `SECURITY DEFINER`, revoked from `anon` / `authenticated` and granted to `service_role` only, because it writes notifications for other students.
  - A reminder names the date, start time, duration and the partner or group (AC2), rendered in the **reader's own** `profiles.timezone`, and carries `meeting_path` so the notification links straight into the video room.
  - `reschedule_study_session()` and `cancel_study_session()` let either participant move or call off a partner session (AC3); `schedule_group_meeting()`, `reschedule_group_meeting()` and `cancel_group_meeting()` do the same for a study group, restricted to the host or the group's owner, and each writes a `system` line in the group chat as well as a notification per member. Errors: `SESSION_NOT_FOUND`, `SESSION_CANCELLED`, `SESSION_ENDED`, `SCHEDULE_IN_PAST`, `INVALID_SCHEDULE`, `MEETING_NOT_FOUND`, `NOT_MEETING_HOST`, `MEETING_CANCELLED`, `MEETING_ENDED`, `TOPIC_TOO_LONG`, `NOT_GROUP_MEMBER`.
  - API: `GET|PATCH /api/v1/me/preferences`, `GET|POST /api/v1/groups/[id]/meetings`, `PATCH|DELETE /api/v1/groups/[id]/meetings/[meetingId]`, `PATCH|DELETE /api/v1/sessions/[id]`, and `GET|POST /api/v1/cron/session-reminders` (Bearer `CRON_SECRET`, compared in constant time; without the secret configured the route refuses to run instead of dispatching unauthenticated).
  - `vercel.json` runs the dispatcher every 5 minutes.
  - UI: a **Session reminders** panel on `/notifications` (on/off plus 10 min · 15 min · 30 min · 1 hour · 2 hours · 1 day, with optimistic save and rollback), **Move** / **Cancel** on each upcoming session on `/sessions`, and a group-session panel on `/groups/[id]` that schedules, moves and cancels from inside the chat.
  - `study_session_private.record_outcome()` (US-18) is re-created with one extra guard: a cancelled session raises `PT409 SESSION_CANCELLED`.
  - New env var (server only): `CRON_SECRET`.
  - New tests: `tests/session-reminders.test.ts` (24 handler tests across preferences, partner reschedule/cancel, group meetings, the cron route and the session list) and `tests/session-reminders-database.test.ts` (3 real-Postgres tests: the dispatcher fires once at the lead time with the session's details, rescheduling re-arms the reminder while cancelling suppresses it, and a group session reminds every current member). The suite is now **368 tests in 32 files**.

### Changed

- `GET /api/v1/me/sessions` now also returns `duration_minutes`, `cancelled_at`, `rescheduled_at`, `can_reschedule`, `can_cancel`, `meeting_path` and `reminder_sent_at`. `reminder_sent_at` is the caller's own reminder for the session's **current** start time, so a session that has been moved reads as not reminded yet.
- Turning reminders off silences the `session_reminder` type only. "Session moved" and "session cancelled" still arrive, because missing those would mean showing up to a session that is no longer there.

---

## [0.14.0] — 2026-12-06 (Sprint 5 · US-28 Group Chat & Group Video)

### Added

- **US-28 — Group chat and video for study groups** (`/groups/[id]`, `/groups/[id]/meet`). Restricted to current members of a US-21 study group (AC1–AC4).
  - Migration `20261206000000_us28_group_chat_video.sql` adds `group_messages` (`text` / `call` / `system`, 1–2000 characters, immutable) and `group_reads` (one marker per member).
  - Every policy resolves membership through `is_study_group_member(group_id)` — security definer with no user argument, so it can only answer "am I in this group?" and the policies on `study_group_members` don't recurse. Members may now also read each other's membership rows (`study_group_members_group_read`).
  - `leave_study_group(group_id)` and `remove_study_group_member(group_id, user_id)` (creator only, never yourself) write the `system` departure line **before** deleting the membership row. Joining is announced by the `study_group_join_notice` trigger. The errors are `GROUP_NOT_FOUND`, `NOT_GROUP_MEMBER`, `NOT_GROUP_OWNER` and `REMOVE_SELF_NOT_ALLOWED`.
  - `list_study_group_chats()` (security invoker) returns the caller's group chats with the last message and an unread count.
  - API (`lib/groups/*`): `GET /api/v1/groups`, `GET|POST /api/v1/groups/[id]/messages`, `POST /api/v1/groups/[id]/read`, `GET|DELETE /api/v1/groups/[id]/members`, `POST /api/v1/groups/[id]/leave`, `POST /api/v1/groups/[id]/call`. A non-member gets `404 GROUP_NOT_FOUND` (ids can't be probed); a former member gets `403 NOT_GROUP_MEMBER`. Sending is limited to 30/min and starting meetings to 10/min.
  - Group video reuses the US-26 LiveKit signer with a deterministic room per group (`pm-group-<id>`, 2-hour token, no `roomCreate` / `roomList` / `roomAdmin`), so all members meet in one call instead of in pairs. Starting a meeting posts a **Join** card in the chat.
  - Realtime: `group_messages` and `group_reads` join the `supabase_realtime` publication. `study_group_members` is deliberately **not** published, because Supabase does not apply RLS to DELETE events and publishing it would broadcast every "student X left group Y" pair. Rosters refresh from the `system` notices instead, plus a 30-second poll so a removed member's open tab closes itself.
  - `/groups` cards now show **Open group chat** (with an unread badge) and **Video call** for groups you're in, and keep **Join group** for the rest.
  - New tests: `tests/group-chat.test.ts` (16 handler tests) and `tests/group-chat-database.test.ts` (1 real-Postgres RLS test covering non-member denial, sender spoofing, immutability and revocation on leave/removal). The suite is now **341 tests in 30 files**.

### Changed

- `mergeMessages()` in `lib/chat/shared.ts` is now generic over `{ id, created_at }`, so group and one-to-one threads share one realtime merge.
- `GroupsClient` no longer takes the unused `userId` prop.

---

## [0.13.1] — 2026-12-01 (Sprint 5 · documentation consolidation)

### Changed

- **Sprint history consolidated.** "Sprint 5b", "Sprint 6" and "Sprint 7" were never separate sprints. All of this work belongs to **Sprint 5**, which covers US-09, US-10, US-26 (new), US-27 (new), US-14, US-18, US-19, US-20 and US-21. Updated in `README.md` and `docs/*`.
- **New story numbers.** AI topic tags, Gemini Assist (Smart Connect and goal from one sentence), partner chat and video meetings, and the availability redesign are grouped under **US-26**. Study Buddy and the AI meeting notes are grouped under **US-27**.
- **Docs now cover US-14, US-18, US-19 and US-21.** These were merged without documentation. The schema, API, pages and RLS are now described in `features.md`, `api.md`, `database.md` and `architecture.md`.
- **Deployment guide.** The SMTP example now uses Gmail with an App Password (`smtp.gmail.com:465`), which the team uses. Resend stays as an alternative.
- **Test count corrected.** The suite has **324 tests in 28 files**. US-19 and US-21 have no automated tests yet.

---

## [0.13.0] — 2026-12-01 (Sprint 5 · US-20 Verify Student Identity)

### Added

- **Student verification card** on `/profile`. The student enters their institutional email and gets a single-use link that lasts 1 hour (AC1).
  - Addresses outside the institution's domains are rejected and nothing is stored (AC3).
  - The card shows the accepted domains, a pending state with resend (60 s cool-down, 5 emails per day), and an option to change the address.
- **`/verify-student`** confirm page. It works signed out, and a button confirms the link so that email scanners can't use up the token. Confirming marks the profile verified (AC2).
- **Verified student badge** (`VerifiedBadge`) on the profile card, on partner match cards and on partner profiles.
  - `POST /api/v1/matches` returns `verified_students`.
  - The partner preview returns `profile.verified_domain`.
- API routes `GET|POST /api/v1/verification` and `POST /api/v1/verification/confirm` (`lib/verification/*`). Email is sent over SMTP with nodemailer. Without SMTP, in development the link goes to the server log.
- Migration `20261201000000_us20_student_verification.sql` adds the `student_verifications` table (RLS, read-own only, no client writes), plus `verified_students()` and `confirm_student_verification()` (service role only).
- New env vars (server only): `APP_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE`.
- New tests: `tests/student-verification.test.ts` (10) and `tests/student-verification-database.test.ts` (1, real Postgres RLS).

### Fixed

- `tests/matching-http.test.ts` US-15: the mock now answers the `matching_goal_is_paused` RPC. The test had been failing since the pause check was added.

---

## [0.12.1] — 2026-11-30 (Sprint 5 · US-21, US-18, US-14, US-19, US-26 availability redesign)

### Added

- **US-21 — Small group study sessions** (`/groups`).
  - Migration `20261127180000_us21_group_study_sessions.sql` adds `study_groups` (capacity 3–5, default 5; `participant_count` kept in sync by the `study_group_member_count` trigger) and `study_group_members`.
  - `create_study_group(target_goal_id)` and `join_study_group(target_group_id)` are security-definer RPCs. Joining locks the group row and is idempotent. The errors are `GROUP_GOAL_NOT_ELIGIBLE`, `GROUP_NOT_FOUND`, `GROUP_FULL` and `GROUP_NOT_ELIGIBLE`.
  - RLS: any signed-in student can read groups, and members can read only their own membership rows. There are no direct writes, and anonymous access is revoked.
- **US-18 — Record session outcome** (`/sessions`, sidebar "Study Sessions").
  - Migration `20261129032746_us18_study_sessions_us14_recurring_partners.sql` adds `study_sessions` (one per accepted request that has a proposed time, created by the `create_study_session_on_acceptance` trigger, with earlier accepted requests backfilled) and `session_outcomes` (one immutable report per participant).
  - The `record_session_outcome()` RPC sets `outcome_status`: `awaiting_other`, `completed`, `not_completed` or `needs_verification`.
  - API: `GET /api/v1/me/sessions`, `GET /api/v1/sessions/[id]` and `POST /api/v1/sessions/[id]/outcomes` (`lib/sessions/*`). The errors are 404 `SESSION_NOT_FOUND`, 409 `SESSION_NOT_ENDED` / `OUTCOME_ALREADY_RECORDED` and 422 `INVALID_OUTCOME` / `INVALID_FILTER`.
  - Tests: `tests/study-sessions-database.test.ts` (2) and `tests/session-outcomes-http.test.ts` (2).
- **US-14 — Recurring practice partner suggestion.**
  - `POST /api/v1/matches` accepts `include_recurring: true` and returns `recurring_suggestions` and `recurring_unavailable`. A partner qualifies after at least 2 completed sessions on the same skill, as long as both profiles are discoverable and not paused.
  - The `recurring_practice_partners(goal_id)` RPC is in the US-18 migration.
  - The match card shows a "Keep practicing together" banner. A new test was added to `tests/matching-http.test.ts`.
- **US-19 — Activity notifications** (`/notifications`, sidebar "Notifications").
  - Migration `20261130000000_us19_activity_notifications.sql` adds the `create_connection_notification()` trigger. It creates a notification when a request is sent, accepted, declined or cancelled, with metadata `{connection_id, actor_id, event}`.
  - API: `GET /api/v1/notifications` (newest 50) and `PATCH /api/v1/notifications/[id]` (mark as read).
  - The page groups notifications by Today / Yesterday / This week / Earlier, with an All / Unread filter, "Mark all as read" and empty states.
- **US-26 — Availability redesign** (`app/availability/AvailabilityClient.tsx`).
  - A goal picker, stat tiles (weekly slots, hours per week, days covered), slots grouped by day with edit and delete, and an add/edit form with a timezone list and inline validation.
  - A loading skeleton and empty states. It uses `PATCH|DELETE /api/v1/matching-goals/[goalId]/availability/[slotId]`.

### Fixed

- **US-15** — partner previews are now blocked when the candidate's matching is paused.
- Mobile layout fixes across the authenticated pages, and a notifications page layout fix.

---

## [0.12.0] — 2026-11-28 (Sprint 5 · US-27 Study Buddy agent & AI meeting notes)

### Added

- **Study Buddy** (`/assistant`), an agentic AI assistant built on Gemini function calling
  - The student states a goal ("find me a partner for Big Data and suggest a time"). Gemini plans the steps and calls PartnerMatcher's own tools in a loop (at most 6 steps and 4 calls per step), then answers.
  - Read tools: `list_my_goals`, `find_matches`, `draft_request` (Smart Connect), `list_my_connections` and `get_session_notes`. Each wraps an existing handler and runs with the student's own Supabase client, so RLS, validation and rate limits still apply.
  - Action tools only _propose_: `propose_connection_request` and `propose_message` return approval cards, and nothing is sent until the student clicks **Approve & send**. Proposed times must come from computed shared availability windows.
  - Live step trace: every tool call streams to the page as NDJSON, showing its name, status, a short result and its duration.
  - Prompt-injection safety: other students' text is treated as data, user ids are never shown to the model, and nothing can be sent without the student's approval.
  - `POST /api/v1/agent` (`lib/agent/*`) returns 401, 422 (`INVALID_JSON` or `INVALID_MESSAGE`), 429 (6 requests per minute) or 503 (`AI_UNAVAILABLE`).
- **AI session notes** in `/messages`
  - A **✨ Notes** drawer in each chat. Gemini summarises the last 80 messages, plus optional notes the student types about the video call, into a title, summary, topics, action items (owner shown as "You", the partner, or "Both") and a plan for the next session.
  - The transcript sent to Gemini uses "Student A" and "Student B" instead of names or ids. If the AI fails, deterministic template notes are saved instead.
  - Both partners see the notes. Only the author can delete them. Leaving a video call opens the drawer.
  - Study Buddy reads past notes to plan the next session.
  - `GET|POST /api/v1/connections/[id]/notes` and `DELETE /api/v1/connections/[id]/notes/[noteId]` (`lib/ai/session-notes.ts`) return 409 (`CHAT_CLOSED`), 422 (`NOTES_TOO_LONG` or `NOT_ENOUGH_CONTENT`) or 429 (5 requests per minute).
- **Study Buddy** entry in the sidebar.
- Migration `20261129000000_session_notes.sql` adds the `session_notes` table with RLS: participants can read, only the author on an accepted connection can insert, and only the author can delete.
- New tests: `tests/agent.test.ts` (15), `tests/session-notes.test.ts` (9) and `tests/session-notes-database.test.ts` (1, real Postgres RLS).

---

## [0.11.0] — 2026-11-28 (Sprint 5 · US-26 Partner Chat & Video Meetings)

### Added

- **One-to-one chat** (`/messages`) between the two students of an **accepted** connection
  - Split view: conversation list (search, last-message preview, unread badges, newest activity first) and a live thread (day separators, grouped bubbles, "Seen" receipt on your latest message, typing indicator, "Load earlier messages", Enter to send / Shift+Enter for a new line, 2000-char limit)
  - Real time through Supabase Realtime: Postgres Changes on `connection_messages` / `connection_reads` (delivered under RLS) and a broadcast typing signal that carries no message content
  - Closed connections (cancelled / rejected / blocked) keep their history readable but stop accepting messages
  - `GET /api/v1/conversations`, `GET|POST /api/v1/connections/[id]/messages`, `POST /api/v1/connections/[id]/read` (`lib/chat/http.ts`) — 401 / 404 (`CONVERSATION_NOT_FOUND`) / 409 (`CHAT_CLOSED`) / 422 (`EMPTY_MESSAGE`, `MESSAGE_TOO_LONG`) / 429 (30 messages/min)
- **Live video meetings** (`/meet/[id]`) with LiveKit
  - Device check first (camera / mic preview and selection), then a full-screen `VideoConference` room: grid and focus layouts, screen share, mute, device switching, in-call chat
  - `POST /api/v1/connections/[id]/call` (`lib/chat/call.ts`) signs a 2-hour token for **one room** (`pm-connection-<id>`) as the signed-in user, only for participants of an accepted connection; no room create / list / admin grants. 503 `CALL_UNAVAILABLE` when LiveKit isn't configured; 429 at 10/min
  - Starting a call posts a "call" card in the chat so the partner gets a **Join** button instantly
- **Entry points** — "Messages" in the sidebar with a live unread badge; **Message** and **Video call** buttons on accepted requests in `/requests`; **Video call** in each chat header
- Migration `20261128000000_partner_chat.sql` — `connection_messages`, `connection_reads`, `list_conversations()` RPC, Realtime publication
- `tests/partner-chat.test.ts` (14) and `tests/partner-chat-database.test.ts` (1, real Postgres RLS) — total **283 tests**

### Changed

- New server-only env vars `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`; new deps `livekit-server-sdk`, `livekit-client`, `@livekit/components-react`, `@livekit/components-styles`

---

## [0.10.0] — 2026-11-28 (Sprint 5 · US-26 Gemini Assist: Smart Connect & Goal from One Sentence)

### Added

- **Smart Connect** — "Draft for me" on the Send request modal. Gemini proposes a session topic, picks one of the real shared free windows (by index, so it can never invent a time), a duration, and a short message; the student edits everything before sending, and `POST /api/v1/connections` still runs every US-08 / US-09 check
  - `POST /api/v1/ai/draft-request` (`lib/ai/draft-request.ts`) — 401 / 422 / 429 / 404 (`CANDIDATE_NOT_IN_RESULTS` when no longer a match); windows come from the engine's availability overlap, rounded to the quarter hour, ≥30 min, never in the past
  - Falls back to a deterministic template when `GEMINI_API_KEY` is unset or the AI fails; the greeting with the partner's name is added server-side, so no names reach Gemini
  - UI: Smart Connect panel with source badge, clickable "Times you are both free" chips (keeps session length, clamped to the window)
- **Goal from one sentence** — "Describe your goal" box above the goal form. Gemini extracts category, course code, assignment, due/exam dates, timezone and weekly availability, and the form fills in for review
  - `POST /api/v1/ai/parse-goal` (`lib/ai/goal-parser.ts`) — AI output is normalized as untrusted input, merged with `mergeDraft` (`lib/ai/goal-draft.ts`, shared with the client), and checked with the unchanged `validateGoal` / `information.ts` validators; returns `filled` fields and the `issues` still blocking save
  - 503 `AI_UNAVAILABLE` without a key (the form stays fully manual); 422 `INVALID_TEXT` / `NOT_A_GOAL`; 429 rate limit. Only the sentence, today's date and the browser timezone are sent to Gemini
- `lib/ai/gemini.ts` — shared server-only structured-output helper (used by topic tags, Smart Connect, goal parsing)
- **`tests/ai-assist.test.ts`** — 18 tests — total **268 tests**

### Changed

- **AI provider switched from Claude to Gemini** for all AI features (topic tags included) — `@google/genai` replaces `@anthropic-ai/sdk`; `GEMINI_API_KEY` (and optional `GEMINI_MODEL`, default `gemini-3.8-flash`) replace `ANTHROPIC_API_KEY`. Calls use `responseJsonSchema` structured output, low thinking level, 8 s timeout (15 s for goal parsing), and are treated as failures when blocked, truncated, or stopped early
- `lib/matching/topic-tagger.ts` uses the shared `lib/ai/gemini.ts` helper; `createClaudeTagger` → `createGeminiTagger`

---

## [0.9.0] — 2026-11-26 (Sprint 5 · US-26 AI Topic Tags)

### Added

- **AI topic tags** for course-topic matching goals — `lib/matching/topic-tags.ts` (sanitize, keyword fallback, Dice similarity; client-safe) and `lib/matching/topic-tagger.ts` (server-only Claude tagger: `claude-opus-5-5`, effort `low`, JSON-schema structured output, server-side model fallbacks, 8 s timeout, 1 retry)
- **`POST /api/v1/matching-goals/topic-tags`** — preview tags before saving; 401 unauthenticated, 422 invalid topic, 429 per-user rate limit, `Cache-Control: private, no-store`
- **Migration `20261126000000_ai_topic_tags.sql`** — `matching_goals.topic_tags text[]` (check: ≤8 tags, `^[a-z0-9][a-z0-9-]{0,39}$`), partial GIN index, keyword backfill of existing course goals; `create_matching_goal` stores tags for course-topic goals only
- **UI** — "AI topic tags" panel under the course topic (Suggest / Regenerate, removable chips, add-your-own input, source badge, loading skeleton); tag chips on the selected saved goal; **Exact topic** / **Related topic** badges with shared tags on match cards; scoring note explains related-topic scores
- **`tests/topic-tags.test.ts`** — 25 tests; `tests/matching-database.test.ts` now also applies the migration in PGlite (backfill parity with TypeScript, constraints, course-only storage, pause check via shared tag) — total **250 tests**
- `ANTHROPIC_API_KEY` (optional, server-only) in `.env.example`

### Changed

- **Course-topic eligibility** (`engine.ts`, `findMatches`, `isEligibleCandidate`, `matching_goal_is_paused`) — exact topic **or** at least one shared tag, within the same institution and course
- **Topic score** — exact topic 100; related topic `round(40 + 55 × Dice)` (40–95), so exact matches always rank first
- Match results include `topic_match` (`exact` | `related`), `shared_tags`, and `topic_tags`; `POST /api/v1/matching-goals` returns `topic_tags` and `tag_source`

---

## [0.8.1] — 2026-11-25 (Sprint 5 · US-10 View Sent Connection Requests)

### Added

- **`tests/connections-sent.test.ts`** — 10 new tests giving US-10 its own dedicated test file: AC1 (recipient, topic, proposed time, request date, status all present and correctly mapped per row), AC2 (own-requests-only isolation proven across two different signed-in users against a shared fixture that contains both users' rows, not just a filter-presence check), AC3 (no sent requests returns an empty array, not an error), plus result ordering (`created_at.desc`), every status rendered (not just pending), a DB-error path, and the `Cache-Control: private, no-store` header

### Changed

- **Story attribution**: `getSentRequests()` (`GET /api/v1/connections/sent`) shipped earlier as part of US-11's "sent" tab but had never been credited or tested against its own story. It is now documented and tested under US-10, and `lib/connections/http.ts`'s section comment/AC notes were corrected (previously mislabeled "US-12")
- **Test relocation**: the 9 `getSentRequests` tests previously embedded in `tests/connections-cancel.test.ts` (and mislabeled `"US-12 getSentRequests: ..."`) were removed from that file and superseded by the 10 tests in the new dedicated file — net **+1 test**, total now **225 tests**
- **`docs/features.md`** / **`README.md`**: "List sent" now attributed to US-10 (was folded into US-11); Sprint 5 renamed to credit both US-09 and US-10

---

## [0.8.0] — 2026-11-25 (Sprint 5 · US-09 Duplicate Connection Request Prevention)

### Added

- **`goal_id` / `candidate_goal_id` columns on `connections`** — persist the requester's own matching goal and the candidate's matching goal that identifies the proposed session, so a later request can be checked against it
- **Partial unique index `idx_connections_unique_pending_session`** on `(requester_id, candidate_goal_id, proposed_start, proposed_end) WHERE status = 'pending'` — enforces at most one pending request per requester/session/time-window combination at the database level
- **Pre-insert duplicate check** in `sendConnectionRequest()` (`lib/connections/http.ts`) — returns `409 DUPLICATE_REQUEST` with the message "An identical connection request for this session is already pending." when an identical pending request already exists
- **`tests/connections-duplicate.test.ts`** — 9 new tests covering AC1–AC5, the insert-time `23505` race fallback, and that `goal_id`/`candidate_goal_id` are persisted on insert

### Changed

- **Duplicate-request detection**: replaced the blanket `UNIQUE (requester_id, receiver_id)` constraint (which permanently blocked any second request between two users, regardless of session or status) with the session-scoped partial unique index above. A different course/skill/topic/assignment/exam, a different proposed time window, a different candidate, or a prior request that was declined/cancelled no longer blocks a new request
- **Migration**: `20261125000000_us09_duplicate_connection_prevention.sql` drops the old constraint (looked up by definition rather than a hardcoded name) and adds the new columns/index
- **`PartnersClient.tsx` match-card actions**: the "Send request" button is no longer hidden while a request to that candidate is pending or after it was declined — both are valid cases for a new (different-session) request under AC3/AC5, so the UI no longer blocks them. Declined requests now show a distinct "Declined" chip instead of the generic "Request sent" chip.

---

## [0.7.0] — 2026-11-17 (Sprint 4 — UI Redesign & Design System)

### Added

- **Teal brand token system** — five new CSS custom properties in `globals.css`: `--brand`, `--brand-strong`, `--brand-fg`, `--brand-soft-bg`, `--brand-soft-border`; defined for both light (`:root`) and dark (`.dark`) modes
- **Sidebar bottom section** (`app/dashboard/Sidebar.tsx`) — three pinned items below a divider:
  - Profile row: user initials chip (teal soft-bg) + display name + "View profile" subtitle, links to `/profile`, active-highlights when on that route
  - Dark/light theme toggle: sun/moon icon button, label reads "Dark mode" / "Light mode"; calls `useTheme().toggle()`
  - Sign out button: consistent icon + label
- **Sidebar logo** — replaced placeholder "PM" square with the same rainbow-arc SVG + two-tone wordmark used on the landing page navbar; all strokes now use `var(--brand)` instead of hardcoded `#6366f1`
- **Partners page header** (`PartnersClient.tsx`) — eyebrow label "Partner matching" (teal), `h1`, description paragraph, and theme toggle button matching the other three pages' header pattern
- **Partners connect-request modal** — proper card surface (`--bg-card`) with border, themed heading, brand-colored submit button, card-outline cancel button

### Changed

- **Brand color**: every `bg-indigo-600`, `text-indigo-500`, and `#6366f1` reference across `Sidebar.tsx`, `ProfileClient.tsx`, `CoursesClient.tsx`, `PartnersClient.tsx`, `RequestsClient.tsx` replaced with the new `var(--brand)` / `var(--brand-soft-bg)` / `var(--brand-strong)` tokens
- **`globals.css`**: `--shadow-card` and `--nav-shadow` updated to teal-based rgba; `.gradient-text-animated` gradient stops changed from indigo/purple to teal/cyan; `.card-3d` hover glow and `pulse-ring` keyframe box-shadow changed from `rgba(99,102,241,…)` to `rgba(13,148,136,…)` (light) / `rgba(45,212,191,…)` (dark)
- **Sidebar layout**: changed from single scrolling `aside` to `flex flex-col`; nav section scrolls independently; bottom section is `shrink-0` (always visible)
- **Profile card banner** (`ProfileClient.tsx`): top strip changed from flat `var(--text-heading)` to `linear-gradient(135deg, var(--brand), var(--brand-strong))`
- **Profile completion bar** and percentage text: changed from `#6366f1` to `var(--brand)`
- **Save buttons** on Profile and Courses pages: changed from `var(--text-heading)` / `var(--bg-page)` to `var(--brand)` / `var(--brand-fg)`
- **Requests tab switcher**: active tab background changed from `var(--text-heading)` to `var(--brand)`; pending count badge changed from `#6366f1` to `var(--brand)` when inactive
- **PartnersClient `inputClass`**: redefined from raw `border-slate-500/40 bg-transparent` to fully-themed string using `--bg-card-inner`, `--border-card`, `--text-heading`, focus ring via `--brand-soft-bg` / `--brand`
- **Partners card sections**: all five bordered-but-transparent containers now have explicit `var(--bg-card)` or `var(--bg-card-inner)` backgrounds
- **Partners buttons**: six primary buttons → `var(--brand)` / `var(--brand-fg)`; five outline buttons → `var(--bg-card)` / `var(--border-card)` / `var(--text-sub)`
- **Partners banners**: error banners use `rgba(220,38,38,…)` pattern; info/status banner uses `var(--brand-soft-border)` / `var(--brand-soft-bg)` / `var(--brand-strong)`
- **Partners match-result cards**: score displayed as a teal soft-bg chip; name uses `--text-heading`

### Fixed

- **`CoursesClient.tsx`** — `uidCounter.current` was read inside the `useState` lazy initializer (render-phase ref access; `react-hooks/refs` lint error). Fixed by seeding UIDs from the array index during initialisation and starting the counter at `initialCourses.length`.
- **`RequestsClient.tsx`** — `window.location.hash = v` was assigned directly in the `switchView` event handler (`react-hooks/immutability` lint error). Moved into a `useEffect` keyed on `view`, with a `useRef` sentinel that skips the first mount to avoid rewriting the hash that drove the initial tab state. Added `useRef` to the React import.
- **Navbar.tsx logo**: strokes remain `#6366f1` on the public landing page (by design, the landing page has not been rebanded — only the authenticated app shell has changed).

---

## [0.6.0] — 2026-11-11 (Sprint 3 — Matching, Connections & Partner Features)

### Added

- **US-01: Matching goal creation** — `POST /api/v1/matching-goals`; validates category, subject, proficiency, timezone, availability; `lib/matching/information.ts` for field schemas and error types
- **US-02: Availability CRUD** — `POST/DELETE /api/v1/availability`; `lib/availability/` for time-format, IANA timezone, day-of-week validation and 21-slot cap; `AvailabilityClient.tsx`
- **US-04 / US-05: Course + assignment matching** — `POST /api/v1/matches`; `lib/matching/engine.ts` (`rankCandidates()`) scores topic 40%, availability 35%, location 25%; assignment mode adds due-date urgency multiplier
- **US-07: Exam preparation + practice partner matching** — exam-date fields (`exam_date`, `prep_start`, `prep_end`); `exam_prep` and `skill_practice` categories with their own weight profiles
- **US-08: Send connection request** — `POST /api/v1/connections`; `session_topic`, `proposed_start`, `proposed_end` fields; `isEligibleCandidate()` eligibility check; 409 duplicate guard
- **US-11: List connection requests** — `GET /api/v1/connections` (received); `GET /api/v1/connections/sent`; both return paginated results with status and partner metadata
- **US-12: Cancel sent request** — `PATCH /api/v1/connections/[id]` (sender path); terminal-state guard (cannot cancel accepted/rejected/blocked)
- **US-13: Accept / decline received request** — `PATCH /api/v1/connections/[id]` with `action: "accept" | "decline"`; ownership guard (receiver only)
- **US-16: Pause / resume matching** — `PATCH /api/v1/matching-status`; hides all listed goals from new searches; existing accepted connections unaffected; `lib/matching/status.ts`
- **US-17: Favorite partners** — `POST/DELETE /api/v1/favorites`; persisted per user; `lib/favorites/http.ts`; star/heart icon on match-result cards
- **US-25: Dynamic dashboard** — right sidebar (`RightSidebar.tsx`) with mini calendar, upcoming study sessions, profile summary card; left sidebar extracted to shared `Sidebar.tsx`
- **Partner profile preview** — `/partners/profile/[goalId]` page showing courses, weekly availability, compatibility score breakdown
- **`PartnersClient.tsx`** — full partner-search UI: create goal form, goal selector, Find partners search, match-result cards, connect-request modal
- **`RequestsClient.tsx`** — received/sent tab switcher, filter bar (status/sort/search), `ReceivedCard` / `SentCard` components, stat tiles, accept/decline/cancel actions
- **`ProfileClient.tsx`** — full profile editor with 4 numbered sections, profile-completion progress bar, sidebar summary card
- **`CoursesClient.tsx`** — course management with per-field validation, quota badge, dirty-state detection, cancel-with-discard
- **39 new tests**: `connections-cancel.test.ts` (21), `connections-respond.test.ts` (14), `matching-status.test.ts` (4) — total **191 tests**

### Changed

- **Dashboard**: replaced hardcoded suggested partners with dynamic match data; added right sidebar with calendar and profile card
- **`Sidebar.tsx`**: extracted from `DashboardClient.tsx` into a shared component imported by all five app pages

### Fixed

- `fix(us-16)`: restrict paused-goal status lookup — only the goal owner can read their own paused goals; peers cannot see them in search
- `fix(us-16)`: handle paused profiles returned by cached match results — UI correctly shows "Listed (paused)" state

---

## [0.5.0] — 2026-11-01 (Sprint 2 — US-22 + US-23 production hardening)

### Added

- **Docs reorganised** — SQL files moved to `docs/sql/` and gitignored; `architecture.md`, `database.md`, `deployment.md`, `features.md`, `skills.md`, `api.md`, `changelog.md`, `contributing.md` all updated to reflect Sprint 4 state

### Changed

- **`supabase_schema.sql`** → `docs/sql/supabase_schema.sql` — complete fresh-install schema covering all 11 tables, 9 enums, triggers, RLS, `profiles.email`, `profiles.onboarded_at`, partial unique index on courses
- **`fix_profile_trigger.sql`** → `docs/sql/fix_profile_trigger.sql` — 8 idempotent migration patches; Patch 0 added to ensure column additions run before any INSERT references them

### Fixed

- SQL syntax error in Patch 7: `ADD CONSTRAINT IF NOT EXISTS` is invalid PostgreSQL — replaced with `DO $$ ... $$` guards checking `pg_constraint`
- Column-order bug: `profiles.email` INSERT in Patch 1 failed because `ADD COLUMN` was in Patch 3 — moved both `ADD COLUMN` statements to a new Patch 0 at the top

---

## [0.4.0] — 2026-10-31 (Sprint 4 — US-22 + US-23 production code)

### Added

- **`frontend/lib/supabase/`** — `client.ts` (browser), `server.ts` (SSR cookie), `admin.ts` (service role, dev only)
- **Sign-up page** (`/signup`) — email + password form with name field, OAuth buttons (GitHub / Google), confirmation-email sent state, Show/Hide password toggle
- **OAuth callback handler** (`/auth/callback/route.ts`) — `exchangeCodeForSession()`, `safeNext()` open-redirect prevention, redirects to `next` param or `/dashboard`
- **Admin register route** (`/api/auth/register/route.ts`) — dev-only pre-confirmed account creation; returns 404 in production
- **Onboarding wizard** (`/onboarding/OnboardingClient.tsx`) — 7-question typeform-style flow; directional slide animation; profile + course saves; `onboarded_at` set on completion
- **`currentSemester()`** helper — computes Spring/Summer/Fall + year from current date; replaces hardcoded `"Fall 2026"`
- **`profiles.onboarded_at`** column — canonical onboarding state; replaces `university IS NOT NULL` checks in middleware and `onboarding/page.tsx`
- **`profiles.email`** column — denormalised from `auth.users`; seeded by `handle_new_user()` trigger
- **Comprehensive schema files** in `docs/sql/` — full schema and migration patches

### Changed

- **`middleware.ts`** — onboarding guard now checks `profiles.onboarded_at IS NOT NULL` instead of `profiles.university IS NOT NULL`
- **`onboarding/page.tsx`** — server-side guard updated to match middleware
- **`DashboardClient.tsx`** — removed hardcoded suggested partners (Aisha Khan, Marco Rivera, Sara Park); replaced with empty state + "Complete profile" CTA to `/onboarding`

### Fixed

- **`useSearchParams()` build error** — `SignInPage` split into `SignInForm` (uses hook) + `SignInPage` wrapper with `<Suspense>`; fixes Next.js prerender error
- **Duplicate email detection** — `signUp()` returns `identities.length === 0` for duplicate emails when confirmation is on; now surfaces user-friendly message
- **Silent course save failure** — added `savedCount` counter; shows error and blocks redirect if no courses were saved
- **Stale closure in `autoAdvance`** — captured `qIdx` into `capturedIdx` at call time to avoid stale value in 320ms `setTimeout`

### Removed

- `REQUIRE_CONFIRM` env flag and dev bypass path — all environments now use `signUp()` with email confirmation
- Hardcoded suggested partners from dashboard

---

## [0.3.0] — 2026-10-28 (Sprint 3 — Auth pages)

### Added

- **Sign-in page** (`/signin`) — two-column layout
  - Left panel: indigo gradient background, PartnerMatcher branding, feature bullets, animated orbs + particle dots, testimonial card
  - Right panel: app logo + name, "Welcome back" heading, Continue with GitHub button (with SVG icon), email/password form, Show/Hide password toggle, Forgot password link, "Create one" sign-up link
  - Fully dark/light theme aware via CSS variables
- **Navbar branding restored** — logo (arc SVG) + "PartnerMatcher" text on the left; "Get Started" pill button on the right linking to `/signin`
- **`docs/` directory** at project root with 8 documentation files:
  - `skills.md`, `agents.md`, `database.md`, `architecture.md`, `api.md`, `features.md`, `deployment.md`, `contributing.md`, `changelog.md`
- **Root `README.md`** rewritten — quick start, project structure, tech stack table, routes table, docs index

---

## [0.2.0] — 2026-10-28 (Sprint 2 — Animations + Landing polish)

### Added

- **3D animations system** — `@keyframes` for float, fadeInUp, gradientShimmer, blobDrift, pulse-ring, badgePop, shimmerLine, slideInDown (all in `globals.css`)
- **Scroll-reveal** — `[data-animate]` + `[data-animate-stagger]` attributes driven by `ScrollAnimations.tsx` (IntersectionObserver, fires once)
- **3D card hover** — `.card-3d` class: `perspective(900px) rotateX/Y + translateZ` on hover
- **Shimmer glare** — `.card-shimmer` pseudo-element sweep on hover
- **Floating pill navbar** — `fixed top-4`, floating over page content; center nav links only
- **Floating particle dots** — 6 ambient dots in hero with staggered float timing
- **Smooth scroll** — `html { scroll-behavior: smooth }`
- **Step connector arrows** — desktop connector dot between step cards
- **`ScrollAnimations.tsx`** — client component, `IntersectionObserver`, adds `.in-view` to scroll-revealed elements

### Changed

- Navbar redesigned from sticky bar → floating pill (`fixed`, rounded-2xl)
- Hero layout: added ambient animated orbs (blobDrift animations), floating dots
- Feature cards: added `.card-3d` + `.card-shimmer`
- Step cards: added step icon + connector arrow + `.card-3d-subtle`
- CTA band: added rocket emoji icon, relative positioning for inner glow
- All sections: `py-24` → `py-28` for more breathing room
- Main element: `pt-36` / `pt-44` to account for fixed navbar

### Fixed

- Favicon: copied `public/fav.png` → `app/icon.png` and deleted `app/favicon.ico`; Next.js App Router auto-registers `icon.png` as the favicon

---

## [0.1.0] — 2026-10-28 (Sprint 1 — Theme + Landing)

### Added

- **Dark/light theme system** — `ThemeProvider` (client component), `ThemeToggle` (sun/moon button), `useTheme` context hook
- **CSS custom property token system** — 30+ tokens in `:root` and `.dark`, replacing all hardcoded Tailwind dark: classes
- **`@variant dark (&:where(.dark, .dark *))` in `globals.css`** — class-based dark mode for Tailwind v4
- **Warm off-white background** (`#f7f5f0` light, `#08080f` dark)
- **Navbar** — PartnerMatcher logo + brand (left), Features / How It Works / Docs links (center), theme toggle + Get Started (right)
- **Landing page redesign**:
  - "Now in Public Beta" badge with pulsing dot
  - Animated gradient headline ("Find your perfect **study partner**")
  - Two CTA buttons: primary (dark pill) + secondary (outline pill)
  - Social proof checkmarks
  - Hero preview card with three partner-type rows
  - Features section (3 cards)
  - How It Works (3 steps)
  - CTA band
  - Footer

### Fixed

- `new Date()` during prerender → replaced with `const CURRENT_YEAR = 2026`

---

## [0.0.1] — 2026-10-28 (Initial Commit)

### Added

- Next.js 16.4.2 project scaffold (`create-next-app`)
- Tailwind v4 + Turbopack configuration
- Geist Sans / Geist Mono fonts
- Initial landing page (single-column, basic navbar)
- `.gitignore`, `README.md`

---

_This file is updated with every meaningful change. Keep entries concise — the PR description has the full story._
