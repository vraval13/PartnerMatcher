# Database Design

PartnerMatcher uses **PostgreSQL on Supabase**. Authentication is handled entirely by Supabase Auth (`auth.users`) — there is no custom `users` table or custom JWT system.

Full runnable SQL is in `docs/sql/supabase_schema.sql` (gitignored — run once on a fresh Supabase project).  
Migration patches for an existing deployment are in `docs/sql/fix_profile_trigger.sql`.

---

## Entity overview

```
auth.users ──── profiles          (1:1, trigger-created on sign-up)
auth.users ──── user_courses      (1:many)
auth.users ──── user_skills       (1:many)
auth.users ──── availability      (1:many)
auth.users ──── connections       (many:many via connections table)
courses    ──── user_courses      (1:many)
skills     ──── user_skills       (1:many)
auth.users ──── matching_goals    (1:many)               Sprint 3
connections──── study_sessions    (1:1, request_id unique; created on accept)   Sprint 5 · US-18
study_sessions── session_outcomes (1:2, one report per participant)          Sprint 5 · US-18
study_sessions── session_feedback (1:many)              📋 planned, not implemented
connections──── connection_messages (1:many)            Sprint 5 · US-26
connections──── connection_reads  (1:2, one per participant)                 Sprint 5 · US-26
connections──── session_notes     (1:many)              Sprint 5 · US-27
matching_goals── study_groups     (1:many, creator's goal)                   Sprint 5 · US-21
study_groups ── study_group_members (1:3–5)             Sprint 5 · US-21
study_groups ── group_messages    (1:many)              Sprint 5 · US-28
study_groups ── group_reads       (1:many, one per member)                   Sprint 5 · US-28
study_groups ── study_group_meetings (1:many, scheduled group sessions)      Sprint 5 · US-29
auth.users ──── notification_preferences (1:1, row created on first save)    Sprint 5 · US-29
auth.users ──── session_reminders  (1:many, one per session × start time)    Sprint 5 · US-29
auth.users ──── notifications     (1:many, written by trigger)               Sprint 5 · US-19
auth.users ──── student_verifications (1:1)             Sprint 5 · US-20
auth.users ──── favorite_partners (1:many)              Sprint 3 · US-17
auth.users ──── match_scores      (many:many, user_a_id < user_b_id enforced)
```

### Sprint 5 migrations (apply in filename order)

| Migration                                                        | Story        | Adds                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `20261125000000_us09_duplicate_connection_prevention.sql`        | US-09        | `connections.goal_id` / `candidate_goal_id`, partial unique index for pending requests                                                                                                                                               |
| `20261126000000_ai_topic_tags.sql`                               | US-26        | `matching_goals.topic_tags`, GIN index, keyword backfill                                                                                                                                                                             |
| `20261127180000_us21_group_study_sessions.sql`                   | US-21        | `study_groups`, `study_group_members`, group RPCs and count trigger                                                                                                                                                                  |
| `20261128000000_partner_chat.sql`                                | US-26        | `connection_messages`, `connection_reads`, `list_conversations()`, Realtime publication                                                                                                                                              |
| `20261129000000_session_notes.sql`                               | US-27        | `session_notes`                                                                                                                                                                                                                      |
| `20261129032746_us18_study_sessions_us14_recurring_partners.sql` | US-18, US-14 | `study_sessions`, `session_outcomes`, acceptance trigger, outcome + recurring RPCs                                                                                                                                                   |
| `20261130000000_us19_activity_notifications.sql`                 | US-19        | `create_connection_notification()` trigger function                                                                                                                                                                                  |
| `20261201000000_us20_student_verification.sql`                   | US-20        | `student_verifications`, `verified_students()`, `confirm_student_verification()`                                                                                                                                                     |
| `20261206000000_us28_group_chat_video.sql`                       | US-28        | `group_messages`, `group_reads`, `is_study_group_member()`, membership notices, leave/remove RPCs, `list_study_group_chats()`, Realtime publication                                                                                  |
| `20261207000000_us29_session_reminders.sql`                      | US-29        | `notification_preferences`, `study_group_meetings`, `session_reminders`, `study_sessions.cancelled_at` / `cancelled_by` / `rescheduled_at`, the `reminder_private` schema, `dispatch_session_reminders()` and the five schedule RPCs |

---

## Tables

### `profiles`

One row per `auth.users` row. Auto-created by the `on_auth_user_created` trigger.

| Column            | Type                        | Notes                                               |
| ----------------- | --------------------------- | --------------------------------------------------- |
| `id`              | UUID PK                     |                                                     |
| `user_id`         | UUID UNIQUE FK → auth.users | Cascade delete                                      |
| `email`           | TEXT UNIQUE                 | Denormalised from auth.users for easy querying      |
| `full_name`       | TEXT                        | Seeded from OAuth metadata or email prefix          |
| `avatar_url`      | TEXT                        |                                                     |
| `bio`             | TEXT                        | Max 500 chars                                       |
| `university`      | TEXT                        | Set during onboarding                               |
| `major`           | TEXT                        | Set during onboarding                               |
| `year_of_study`   | SMALLINT                    | 1–8 (1=1st yr … 6=Graduate, 7=PhD, 8=Other)         |
| `timezone`        | TEXT                        | Default `America/New_York`                          |
| `study_style`     | study_style_enum            | visual / auditory / reading / kinesthetic / mixed   |
| `comm_pref`       | comm_pref_enum              | video / chat / in_person / mixed                    |
| `is_discoverable` | BOOLEAN                     | Default TRUE                                        |
| `onboarded_at`    | TIMESTAMPTZ                 | NULL = not yet onboarded; set when wizard completes |
| `created_at`      | TIMESTAMPTZ                 |                                                     |
| `updated_at`      | TIMESTAMPTZ                 | Auto-updated by trigger                             |

**Onboarding check:** middleware and `onboarding/page.tsx` check `onboarded_at IS NOT NULL` to determine whether a user has completed onboarding. This replaced the older `university IS NOT NULL` check.

---

### `courses`

Shared course catalogue. Users upsert into this during onboarding.

| Column        | Type                 | Notes                                      |
| ------------- | -------------------- | ------------------------------------------ |
| `id`          | UUID PK              |                                            |
| `code`        | TEXT                 | Optional (e.g. "CS-GY 6233"); NULL allowed |
| `name`        | TEXT NOT NULL        |                                            |
| `description` | TEXT                 |                                            |
| `university`  | TEXT                 |                                            |
| `department`  | TEXT                 |                                            |
| `created_by`  | UUID FK → auth.users | SET NULL on delete                         |
| `created_at`  | TIMESTAMPTZ          |                                            |
| `updated_at`  | TIMESTAMPTZ          |                                            |

**Unique constraint:** partial index on `lower(code), lower(university) WHERE code IS NOT NULL AND university IS NOT NULL`. When `code` is NULL, uniqueness is not enforced (NULLs are not equal in PostgreSQL unique constraints).

---

### `user_courses`

Enrolments — one row per user × course × goal combination.

| Column        | Type                 | Notes                                            |
| ------------- | -------------------- | ------------------------------------------------ |
| `id`          | UUID PK              |                                                  |
| `user_id`     | UUID FK → auth.users |                                                  |
| `course_id`   | UUID FK → courses    |                                                  |
| `goal`        | course_goal_enum     | study / exam_prep / project / tutoring / general |
| `proficiency` | proficiency_enum     | beginner / intermediate / advanced               |
| `semester`    | TEXT                 | e.g. "Fall 2026"; computed from date on save     |
| `is_active`   | BOOLEAN              | Default TRUE                                     |
| `created_at`  | TIMESTAMPTZ          |                                                  |
| `updated_at`  | TIMESTAMPTZ          |                                                  |

Unique on `(user_id, course_id, goal)`.

---

### `skills`

Seeded, admin-managed catalogue. Users cannot add free-form skills.

| Column     | Type                | Notes                                                                 |
| ---------- | ------------------- | --------------------------------------------------------------------- |
| `id`       | UUID PK             |                                                                       |
| `name`     | TEXT UNIQUE         | e.g. "Python"                                                         |
| `category` | skill_category_enum | language / programming / framework / mathematics / soft_skill / other |
| `emoji`    | TEXT                |                                                                       |

---

### `user_skills`

Skills a user has, with level and whether they want a study partner for it.

| Column               | Type                 | Notes                                        |
| -------------------- | -------------------- | -------------------------------------------- |
| `id`                 | UUID PK              |                                              |
| `user_id`            | UUID FK → auth.users |                                              |
| `skill_id`           | UUID FK → skills     |                                              |
| `level`              | skill_level_enum     | learning / comfortable / proficient / expert |
| `is_seeking_partner` | BOOLEAN              | Default FALSE                                |
| `created_at`         | TIMESTAMPTZ          |                                              |
| `updated_at`         | TIMESTAMPTZ          |                                              |

Unique on `(user_id, skill_id)`.

---

### `availability`

Weekly recurring windows. Stored in UTC; `profiles.timezone` used for display.

| Column        | Type                 | Notes                       |
| ------------- | -------------------- | --------------------------- |
| `id`          | UUID PK              |                             |
| `user_id`     | UUID FK → auth.users |                             |
| `day_of_week` | SMALLINT             | 0=Sunday … 6=Saturday       |
| `start_time`  | TIME                 |                             |
| `end_time`    | TIME                 | CHECK start_time < end_time |
| `created_at`  | TIMESTAMPTZ          |                             |
| `updated_at`  | TIMESTAMPTZ          |                             |

---

### `matching_goals.topic_tags` (AI topic tags)

| Column       | Type     | Notes                                                                                                            |
| ------------ | -------- | ---------------------------------------------------------------------------------------------------------------- |
| `topic_tags` | `TEXT[]` | Default `'{}'`. ≤ 8 tags matching `^[a-z0-9][a-z0-9-]{0,39}$`. Only set for course-topic (`mode='course'`) goals |

- Partial GIN index `matching_goals_topic_tags_search` on `topic_tags` where `mode='course' AND is_listed AND archived_at IS NULL` — serves the overlap filter used by search
- Course-topic candidates are eligible when `topic_key` matches **or** `topic_tags` overlap (same institution and course); `matching_goal_is_paused()` applies the same rule
- Migration `20261126000000_ai_topic_tags.sql` backfills existing course goals with keyword tags

### `connection_messages` (partner chat)

| Column          | Type        | Notes                                             |
| --------------- | ----------- | ------------------------------------------------- |
| `id`            | uuid PK     |                                                   |
| `connection_id` | uuid FK     | → `connections.id`, cascade delete                |
| `sender_id`     | uuid FK     | → `auth.users`, defaults to `auth.uid()`          |
| `kind`          | text        | `text` or `call` (call-started card)              |
| `body`          | text        | 1–2000 chars after trimming                       |
| `created_at`    | timestamptz | index `(connection_id, created_at desc, id desc)` |

RLS: participants of the connection can select; insert only as yourself and only while the connection is `accepted`. No update/delete (messages are immutable).

### `connection_reads` (read receipts)

PK `(connection_id, user_id)`, `last_read_at`. Participants can read both markers; each user can insert/update only their own.

`list_conversations()` (SECURITY INVOKER) returns the caller's accepted connections with partner id, last message, unread count and the partner's read marker. Both tables are in the `supabase_realtime` publication. Migration: `20261128000000_partner_chat.sql`.

### `session_notes` (AI session notes)

| Column          | Type        | Notes                                                  |
| --------------- | ----------- | ------------------------------------------------------ |
| `id`            | uuid PK     |                                                        |
| `connection_id` | uuid FK     | → `connections.id`, cascade delete                     |
| `author_id`     | uuid FK     | → `auth.users`, defaults to `auth.uid()`               |
| `title`         | text        | 1–120 chars                                            |
| `summary`       | text        | 1–2000 chars                                           |
| `topics`        | text[]      | ≤ 8                                                    |
| `action_items`  | jsonb       | array ≤ 10 of `{ task, owner: author\|partner\|both }` |
| `next_session`  | text        | nullable, ≤ 600 chars                                  |
| `source`        | text        | `ai` or `template`                                     |
| `message_count` | integer     | messages summarised                                    |
| `created_at`    | timestamptz | index `(connection_id, created_at desc)`               |

RLS: both participants can select. Insert is allowed only as yourself, as a participant, on an `accepted` connection. Only the author can delete. There is no update: notes are immutable. Migration: `20261129000000_session_notes.sql`.

### `connections`

Partner connection requests and their lifecycle.

| Column              | Type                     | Notes                                                                                 |
| ------------------- | ------------------------ | ------------------------------------------------------------------------------------- |
| `id`                | UUID PK                  |                                                                                       |
| `requester_id`      | UUID FK → auth.users     |                                                                                       |
| `receiver_id`       | UUID FK → auth.users     | CHECK requester ≠ receiver                                                            |
| `status`            | connection_status_enum   | pending / accepted / rejected / blocked / cancelled                                   |
| `message`           | TEXT                     | Max 500 chars                                                                         |
| `course_id`         | UUID FK → courses        | SET NULL on delete; context course                                                    |
| `goal_id`           | UUID FK → matching_goals | SET NULL on delete; requester's own goal                                              |
| `candidate_goal_id` | UUID FK → matching_goals | SET NULL on delete; the candidate's goal that identifies the proposed session (US-09) |
| `created_at`        | TIMESTAMPTZ              |                                                                                       |
| `updated_at`        | TIMESTAMPTZ              |                                                                                       |

**US-09 — duplicate prevention:** a partial unique index `idx_connections_unique_pending_session` on `(requester_id, candidate_goal_id, proposed_start, proposed_end) WHERE status = 'pending'` replaces the old blanket `UNIQUE (requester_id, receiver_id)`. It blocks only an identical _pending_ request for the same session (same candidate goal + same proposed time window); a different goal, a different time window, a different candidate, or a prior request that was declined/cancelled are all unaffected. Only the requester can create; only the receiver can accept/reject; both can update.

---

### `study_sessions` (Sprint 5 · US-18)

One row per accepted connection request that has a proposed time. Created automatically — never by the client. Migration `20261129032746_us18_study_sessions_us14_recurring_partners.sql` (this replaces the earlier planned design with `scheduled_at` / `meeting_url` / `session_status_enum`).

| Column                 | Type                  | Notes                                                                                     |
| ---------------------- | --------------------- | ----------------------------------------------------------------------------------------- |
| `id`                   | UUID PK               |                                                                                           |
| `request_id`           | UUID FK → connections | **Unique**, cascade delete — the accepted request                                         |
| `requester_id`         | UUID FK → auth.users  | CHECK requester ≠ receiver                                                                |
| `receiver_id`          | UUID FK → auth.users  |                                                                                           |
| `session_topic`        | TEXT                  | Copied from the request                                                                   |
| `proposed_start`       | TIMESTAMPTZ NOT NULL  | CHECK start < end                                                                         |
| `proposed_end`         | TIMESTAMPTZ NOT NULL  |                                                                                           |
| `practice_subject_key` | TEXT                  | Snapshot of the skill/language subject, used by US-14 (later goal edits don't rewrite it) |
| `outcome_status`       | TEXT                  | `unreported` · `awaiting_other` · `completed` · `needs_verification` · `not_completed`    |
| `cancelled_at`         | TIMESTAMPTZ           | US-29. NULL = live. A cancelled session is skipped by the dispatcher                      |
| `cancelled_by`         | UUID FK → auth.users  | US-29. `ON DELETE SET NULL`                                                               |
| `rescheduled_at`       | TIMESTAMPTZ           | US-29. When the pair last moved the session                                               |
| `created_at`           | TIMESTAMPTZ           |                                                                                           |
| `updated_at`           | TIMESTAMPTZ           |                                                                                           |

Indexes on `(requester_id, …)` and `(receiver_id, …)` schedules, plus the US-29 partial index `study_sessions_upcoming on (proposed_start) where cancelled_at is null`, which is the dispatcher's scan. The migration backfills sessions for requests that were already accepted.

**US-29 — the schedule of record lives here, not on the connection.** `reschedule_study_session()` rewrites `proposed_start` / `proposed_end` on the session, so the original request keeps the time it was accepted at, and the pair's agreed time can move as often as they like.

### `session_outcomes` (Sprint 5 · US-18)

| Column         | Type                     | Notes                          |
| -------------- | ------------------------ | ------------------------------ |
| `id`           | UUID PK                  |                                |
| `session_id`   | UUID FK → study_sessions | Cascade delete                 |
| `reporter_id`  | UUID FK → auth.users     | Must be a participant          |
| `happened`     | BOOLEAN NOT NULL         | "Did this session take place?" |
| `submitted_at` | TIMESTAMPTZ              |                                |

Unique on `(session_id, reporter_id)` — one immutable report per participant.

**Functions:**

- `record_session_outcome(p_session_id uuid, p_happened boolean) → jsonb` (security definer). Checks the caller is a participant and the session has ended, inserts the report, and recomputes `outcome_status`: one report → `awaiting_other`; both true → `completed`; both false → `not_completed`; different answers → `needs_verification`. Errors: `PT401 SIGN_IN_REQUIRED`, `PT422 INVALID_OUTCOME`, `PT404 SESSION_NOT_FOUND`, `PT409 SESSION_NOT_ENDED` / `OUTCOME_ALREADY_RECORDED`.
- `recurring_practice_partners(p_goal_id uuid) → (partner_id, completed_sessions)` (US-14). Counts `completed` sessions with the same `practice_subject_key`; the API keeps partners with ≥ 2 who are current, discoverable and not paused.
- Private schema `study_session_private` holds `create_session()` and `on_connection_accepted()`, used by the `create_study_session_on_acceptance` trigger.

---

### `study_groups` / `study_group_members` (Sprint 5 · US-21)

| `study_groups` column | Type                     | Notes                                                     |
| --------------------- | ------------------------ | --------------------------------------------------------- |
| `id`                  | UUID PK                  |                                                           |
| `matching_goal_id`    | UUID FK → matching_goals | The creator's goal; defines who is compatible             |
| `created_by`          | UUID FK → auth.users     |                                                           |
| `capacity`            | SMALLINT                 | 3–5, default 5                                            |
| `participant_count`   | SMALLINT                 | 0–5, maintained by the `study_group_member_count` trigger |
| `created_at`          | TIMESTAMPTZ              | Indexed `desc`                                            |

| `study_group_members` column | Type                     | Notes                                 |
| ---------------------------- | ------------------------ | ------------------------------------- |
| `group_id`                   | UUID FK → study_groups   | PK `(group_id, user_id)`              |
| `user_id`                    | UUID FK → auth.users     | Indexed `(user_id, joined_at desc)`   |
| `matching_goal_id`           | UUID FK → matching_goals | Unique `(group_id, matching_goal_id)` |
| `joined_at`                  | TIMESTAMPTZ              |                                       |

**Functions** (security definer): `create_study_group(target_goal_id)` creates the group and adds the creator; `join_study_group(target_group_id)` locks the group row, checks capacity and goal compatibility, and inserts the membership (idempotent). Errors: `GROUP_GOAL_NOT_ELIGIBLE`, `GROUP_NOT_FOUND`, `GROUP_FULL`, `GROUP_NOT_ELIGIBLE`.

US-28 adds a second read policy, `study_group_members_group_read`, so members of a group can see each other (names, join dates). Policies are OR'd, so the US-21 own-row policy still applies.

---

### `group_messages` / `group_reads` (Sprint 5 · US-28)

Group chat for the members of a `study_groups` row. Everything is scoped by one predicate, `public.is_study_group_member(group_id)`.

| `group_messages` column | Type                   | Notes                                                               |
| ----------------------- | ---------------------- | ------------------------------------------------------------------- |
| `id`                    | UUID PK                |                                                                     |
| `group_id`              | UUID FK → study_groups | `on delete cascade`; indexed `(group_id, created_at desc, id desc)` |
| `sender_id`             | UUID FK → auth.users   | Defaults to `auth.uid()`; `on delete set null`                      |
| `kind`                  | TEXT                   | `text` \| `call` \| `system`; default `text`                        |
| `body`                  | TEXT                   | 1–2000 characters after trimming (check constraint)                 |
| `created_at`            | TIMESTAMPTZ            |                                                                     |

Constraint `group_messages_author`: only a `system` line may be authorless, so a student's deleted account can't blank out an ordinary message's authorship.

| `group_reads` column | Type                   | Notes                    |
| -------------------- | ---------------------- | ------------------------ |
| `group_id`           | UUID FK → study_groups | PK `(group_id, user_id)` |
| `user_id`            | UUID FK → auth.users   | Defaults to `auth.uid()` |
| `last_read_at`       | TIMESTAMPTZ            | Default `now()`          |

**Functions:**

- `is_study_group_member(target_group_id uuid) → boolean` (security definer, `search_path = ''`). Answers only "am I in this group?" — it takes no user argument. Security definer so the policies on `study_group_members` can use it without recursing into their own table.
- `leave_study_group(target_group_id uuid) → uuid` (security definer). Writes the departure notice, then deletes the caller's `group_reads` and `study_group_members` rows. Errors: `GROUP_NOT_FOUND`, `NOT_GROUP_MEMBER`.
- `remove_study_group_member(target_group_id uuid, target_user_id uuid) → uuid` (security definer). Creator only; refuses the caller themselves. Same write-then-delete order. Errors: `GROUP_NOT_FOUND`, `NOT_GROUP_OWNER`, `REMOVE_SELF_NOT_ALLOWED`, `NOT_GROUP_MEMBER`.
- `list_study_group_chats() → table` (security **invoker**, so RLS still filters every row). Returns the caller's groups with the last message and an `unread_count` measured from `group_reads.last_read_at`, or from `joined_at` for a group never opened.

**Realtime:** `group_messages` and `group_reads` are added to the `supabase_realtime` publication, so members get new messages without a refresh and a student who left stops receiving them (Postgres Changes are filtered per subscriber by RLS). `study_group_members` is deliberately **not** published: Supabase does not apply RLS to DELETE events, so publishing it would broadcast every "student X left group Y" pair to any subscriber.

---

### `notification_preferences` (Sprint 5 · US-29)

One row per student who has changed a reminder setting. **A missing row means "reminders on, 60 minutes before"**, so there is nothing to back-fill and a new student is reminded by default.

| Column                  | Type                 | Notes                                                      |
| ----------------------- | -------------------- | ---------------------------------------------------------- |
| `user_id`               | UUID PK → auth.users | Defaults to `auth.uid()`; cascade delete                   |
| `session_reminders`     | BOOLEAN NOT NULL     | Default TRUE                                               |
| `reminder_lead_minutes` | SMALLINT NOT NULL    | Default 60; CHECK in `(10, 15, 30, 60, 120, 1440)`         |
| `created_at`            | TIMESTAMPTZ          |                                                            |
| `updated_at`            | TIMESTAMPTZ          | Maintained by `set_updated_at()` when that function exists |

RLS: select / insert / update **own row only**, and nothing is granted to `anon`. No RPC is needed — the row is the student's own data, so `PATCH /api/v1/me/preferences` upserts it directly under the caller's JWT. The CHECK is the authority on the lead times; the route validates against the same list (`lib/reminders/shared.ts`) so a bad value is a `422`, not a raised Postgres error.

---

### `study_group_meetings` (Sprint 5 · US-29)

A scheduled time for a `study_groups` row, so a study session can have more than two participants.

| Column            | Type                   | Notes                                                      |
| ----------------- | ---------------------- | ---------------------------------------------------------- |
| `id`              | UUID PK                |                                                            |
| `group_id`        | UUID FK → study_groups | Cascade delete; indexed `(group_id, scheduled_start desc)` |
| `created_by`      | UUID FK → auth.users   | Defaults to `auth.uid()` — the host                        |
| `topic`           | TEXT                   | NULL, or 1–120 chars after trimming                        |
| `scheduled_start` | TIMESTAMPTZ NOT NULL   | CHECK start < end                                          |
| `scheduled_end`   | TIMESTAMPTZ NOT NULL   |                                                            |
| `cancelled_at`    | TIMESTAMPTZ            | NULL = live                                                |
| `cancelled_by`    | UUID FK → auth.users   | `ON DELETE SET NULL`                                       |
| `created_at`      | TIMESTAMPTZ            |                                                            |
| `updated_at`      | TIMESTAMPTZ            |                                                            |

RLS: current members may **select** (`public.is_study_group_member(group_id)`, the US-28 predicate). `INSERT`, `UPDATE` and `DELETE` are granted to nobody — the three RPCs below are the only writers, so a group session can never appear, move or vanish without its chat notice and its member notifications.

---

### `session_reminders` (Sprint 5 · US-29)

The log that makes the dispatcher idempotent. One row per **(student, session kind, session, start time)** that has been reminded.

| Column         | Type                 | Notes                                                |
| -------------- | -------------------- | ---------------------------------------------------- |
| `id`           | UUID PK              |                                                      |
| `user_id`      | UUID FK → auth.users | Cascade delete — the student who was reminded        |
| `session_kind` | TEXT                 | CHECK `partner` \| `group`                           |
| `session_id`   | UUID                 | A `study_sessions.id` or a `study_group_meetings.id` |
| `starts_at`    | TIMESTAMPTZ          | The start time the reminder was sent **for**         |
| `lead_minutes` | SMALLINT             | The preference in force when it was sent             |
| `sent_at`      | TIMESTAMPTZ          | Default `now()`                                      |

`UNIQUE (user_id, session_kind, session_id, starts_at)`, plus an index on `(session_kind, session_id)`.

Keying on the **start time** is what makes AC 3 work without a delete:

- running the job twice, or late, sends nothing twice — the unique constraint rejects the second claim;
- rescheduling changes `starts_at`, so the new time earns a fresh reminder while the old row stays as history;
- cancelling sets `study_sessions.cancelled_at` / `study_group_meetings.cancelled_at`, and the dispatcher skips cancelled rows, so an outdated reminder can never be sent.

RLS: a student may select **their own** rows (that is what `reminder_sent_at` in the session list reads); no one can write. Inserts come only from `dispatch_session_reminders()`.

---

### Block and report (Sprint 5 · US-30)

| Table          | Purpose                                                                                           | Client access                                                      |
| -------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `user_blocks`  | `(blocker_id, blocked_id)` pairs                                                                  | Blocker reads and deletes own rows; insert only via `block_user()` |
| `user_reports` | Reason, description, chat evidence, review status; one open report per reporter and reported user | None; RPCs only                                                    |
| `app_admins`   | Users who may review reports                                                                      | None; edited by SQL                                                |

RPCs: `block_user`, `list_blocked_users`, `connection_is_open`, `submit_user_report`, `is_app_admin`, `admin_list_reports`, `admin_resolve_report`. A block is enforced by restrictive policies on `connection_messages`, `session_notes`, `favorite_partners`, `matching_goals` and `group_messages`, and by a trigger on `connections`.

### US-29 functions

Everything in the `reminder_private` schema is revoked from `public`, `anon` and `authenticated`: the schema itself holds `when_text()` (the "Monday, Dec 7 at 3:00 PM · 60 min" phrase, rendered in the **reader's own** `profiles.timezone`), `goal_label()` (the same group label the `/groups` UI shows), `display_name()`, `notify()`, `announce_group_meeting()` and `load_meeting()`.

| Function                                                                  | Caller              | Effect / errors                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dispatch_session_reminders(p_now timestamptz default now()) → jsonb`     | `service_role`      | **The engine.** Claims a `session_reminders` row, then writes the `session_reminder` notification — in that order, so two overlapping runs cannot double-remind. Returns `{ reminders, partner, group, now }`. Revoked from `anon` / `authenticated` because it writes notifications for other students. |
| `reschedule_study_session(p_session_id, p_start, p_end) → jsonb`          | Either participant  | Rewrites the schedule, stamps `rescheduled_at`, and notifies the other participant. `SIGN_IN_REQUIRED`, `INVALID_SCHEDULE`, `SCHEDULE_IN_PAST`, `SESSION_NOT_FOUND`, `SESSION_CANCELLED`, `SESSION_ENDED`.                                                                                               |
| `cancel_study_session(p_session_id) → jsonb`                              | Either participant  | Stamps `cancelled_at` / `cancelled_by` and sends a `session_cancelled` notification. Same error set.                                                                                                                                                                                                     |
| `schedule_group_meeting(target_group_id, p_start, p_end, p_topic) → uuid` | Any member          | Inserts the meeting, then announces it. `SIGN_IN_REQUIRED`, `INVALID_SCHEDULE`, `SCHEDULE_IN_PAST`, `TOPIC_TOO_LONG`, `GROUP_NOT_FOUND`, `NOT_GROUP_MEMBER`.                                                                                                                                             |
| `reschedule_group_meeting(target_meeting_id, p_start, p_end) → jsonb`     | Host or group owner | Moves it and announces the move. Adds `MEETING_NOT_FOUND`, `NOT_MEETING_HOST`, `MEETING_CANCELLED`, `MEETING_ENDED`.                                                                                                                                                                                     |
| `cancel_group_meeting(target_meeting_id) → jsonb`                         | Host or group owner | Cancels it and announces the cancellation. Same error set.                                                                                                                                                                                                                                               |

All five are `SECURITY DEFINER` with `search_path = ''` and `SELECT … FOR UPDATE` on the row they change, and all five are revoked from `public` / `anon` and granted to `authenticated` only.

The migration also **re-creates `study_session_private.record_outcome()`** (US-18) with one extra guard: a cancelled session raises `PT409 SESSION_CANCELLED`, because there is no outcome to report for a session that never happened.

> ⚠️ `dispatch_session_reminders()` is granted to `service_role` only if that role exists, so the migration also runs on a local Postgres. On Supabase it is reached through the cron route, which holds the service-role key server-side.

---

### `session_feedback` (📋 planned — not implemented)

Post-session ratings. Each participant rates the other once. Not created by any migration yet; US-18 records only a yes/no outcome.

| Column        | Type                     | Notes                     |
| ------------- | ------------------------ | ------------------------- |
| `id`          | UUID PK                  |                           |
| `session_id`  | UUID FK → study_sessions |                           |
| `reviewer_id` | UUID FK → auth.users     | CHECK reviewer ≠ reviewee |
| `reviewee_id` | UUID FK → auth.users     |                           |
| `rating`      | SMALLINT                 | 1–5                       |
| `comment`     | TEXT                     | Max 1000 chars            |
| `created_at`  | TIMESTAMPTZ              |                           |

Unique on `(session_id, reviewer_id)`.

---

### `notifications`

In-app notification feed per user.

| Column       | Type                   | Notes                                                                                                                      |
| ------------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `id`         | UUID PK                |                                                                                                                            |
| `user_id`    | UUID FK → auth.users   |                                                                                                                            |
| `type`       | notification_type_enum | connection_request / connection_accepted / connection_rejected / session_reminder / session_cancelled / new_match / system |
| `title`      | TEXT NOT NULL          |                                                                                                                            |
| `body`       | TEXT                   |                                                                                                                            |
| `metadata`   | JSONB                  | US-19: `{ "connection_id": "...", "actor_id": "...", "event": "connection_request" }`                                      |
| `is_read`    | BOOLEAN                | Default FALSE                                                                                                              |
| `created_at` | TIMESTAMPTZ            |                                                                                                                            |
| `updated_at` | TIMESTAMPTZ            |                                                                                                                            |

**US-19 (Sprint 5):** rows are written only by `create_connection_notification()` (security definer, `search_path = ''`, `EXECUTE` revoked from `public`/`anon`/`authenticated`), an `AFTER INSERT OR UPDATE` trigger function on `connections`:

| Change on `connections`          | Recipient | `type`                | `metadata.event`       |
| -------------------------------- | --------- | --------------------- | ---------------------- |
| INSERT with `status = 'pending'` | Receiver  | `connection_request`  | `connection_request`   |
| `status` → `accepted`            | Requester | `connection_accepted` | `connection_accepted`  |
| `status` → `rejected`            | Requester | `connection_rejected` | `connection_rejected`  |
| `status` → `cancelled`           | Receiver  | `system`              | `connection_cancelled` |

> ⚠️ Migration `20261130000000_us19_activity_notifications.sql` only (re)defines the function — it does **not** contain a `CREATE TRIGGER` on `connections`. Confirm in Supabase (**Database → Triggers**) that a trigger on `public.connections` calls `create_connection_notification()`; otherwise no notifications are created.

The browser never inserts notifications; students can only read and mark their own as read.

**US-29 (Sprint 5)** adds five more writers, all of them `SECURITY DEFINER` functions rather than triggers, and all of them routed through `reminder_private.notify()`:

| Written by                     | Recipient(s)              | `type`              | `metadata.event`          |
| ------------------------------ | ------------------------- | ------------------- | ------------------------- |
| `dispatch_session_reminders()` | Each eligible participant | `session_reminder`  | `session_reminder`        |
| `reschedule_study_session()`   | The other participant     | `system`            | `session_updated`         |
| `cancel_study_session()`       | The other participant     | `session_cancelled` | `session_cancelled`       |
| `schedule_group_meeting()`     | Every other member        | `system`            | `group_meeting_scheduled` |
| `reschedule_group_meeting()`   | Every other member        | `system`            | `group_meeting_updated`   |
| `cancel_group_meeting()`       | Every other member        | `session_cancelled` | `group_meeting_cancelled` |

The metadata carries what AC 2 asks for — `session_kind`, `session_id`, `starts_at`, `ends_at`, `duration_minutes`, `topic`, the partner (`partner_id` / `partner_name`) or group (`group_id`, `group_label`, `participant_count`), `lead_minutes`, and the `meeting_path` / `details_path` the UI links to. The notifications page switches on `metadata.event ?? type`, so an event never needs a new enum value.

`session_reminders` are the only **optional** notifications: `notification_preferences.session_reminders = false` silences those and nothing else, so a student who turns reminders off is still told when a session moves or is cancelled.

---

### `student_verifications` (US-20)

One row per student who has requested institutional-email verification. Students can **read only
their own row** (column grant without `token_hash` or the throttle counters) and can't write it.
All writes go through the service-role API routes.

| Column                                                   | Type                      | Notes                                                               |
| -------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------- |
| `user_id`                                                | UUID PK → auth.users      | Cascade delete                                                      |
| `verified_email` / `institution` / `verified_at`         | TEXT / TEXT / TIMESTAMPTZ | Set together on confirmation; unique on `lower(verified_email)`     |
| `pending_email` / `pending_institution`                  | TEXT                      | The outstanding request                                             |
| `token_hash`                                             | TEXT                      | SHA-256 hex of the emailed token (the token itself is never stored) |
| `token_expires_at`                                       | TIMESTAMPTZ               | 1 hour after sending                                                |
| `last_sent_at` / `send_count` / `send_window_started_at` | —                         | 60 s cool-down, 5 emails per rolling 24 h                           |

Functions (both `SECURITY DEFINER`, `search_path = ''`):

- `verified_students(uuid[])` returns `(user_id, email_domain)`. Only `authenticated` can call it, and it never exposes the address. A verification counts only while
  `profiles.university` still matches the institution (trimmed, spaces collapsed, case-insensitive).
- `confirm_student_verification(text)` is callable by **service_role only**. It locks the row, checks expiry and
  the one-mailbox-one-account rule, and consumes the token.

---

### `match_scores`

Pre-computed pairwise compatibility. `user_a_id < user_b_id` eliminates duplicate pairs.

| Column        | Type                 | Notes                                                                    |
| ------------- | -------------------- | ------------------------------------------------------------------------ |
| `id`          | UUID PK              |                                                                          |
| `user_a_id`   | UUID FK → auth.users |                                                                          |
| `user_b_id`   | UUID FK → auth.users | CHECK a < b                                                              |
| `score`       | DECIMAL(5,4)         | 0.0000 – 1.0000                                                          |
| `factors`     | JSONB                | `{ "course": 0.80, "availability": 0.65, "skill": 0.40, "style": 0.20 }` |
| `computed_at` | TIMESTAMPTZ          |                                                                          |

Unique on `(user_a_id, user_b_id)`.

---

## Triggers & automation

| Trigger                        | Table                         | Function            | Effect                                                             |
| ------------------------------ | ----------------------------- | ------------------- | ------------------------------------------------------------------ |
| `on_auth_user_created`         | `auth.users` AFTER INSERT     | `handle_new_user()` | Creates a `profiles` row; seeds `email`, `full_name`, `avatar_url` |
| `trg_profiles_updated_at`      | `profiles` BEFORE UPDATE      | `set_updated_at()`  | Sets `updated_at = NOW()`                                          |
| `trg_courses_updated_at`       | `courses` BEFORE UPDATE       | `set_updated_at()`  |                                                                    |
| `trg_user_courses_updated_at`  | `user_courses` BEFORE UPDATE  | `set_updated_at()`  |                                                                    |
| `trg_user_skills_updated_at`   | `user_skills` BEFORE UPDATE   | `set_updated_at()`  |                                                                    |
| `trg_availability_updated_at`  | `availability` BEFORE UPDATE  | `set_updated_at()`  |                                                                    |
| `trg_connections_updated_at`   | `connections` BEFORE UPDATE   | `set_updated_at()`  |                                                                    |
| `trg_notifications_updated_at` | `notifications` BEFORE UPDATE | `set_updated_at()`  |                                                                    |

Both functions use `SECURITY DEFINER SET search_path = public`.

**Sprint 5 triggers**

| Trigger / function                                                                      | Table                                                           | Effect                                                      |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------- |
| `create_study_session_on_acceptance` → `study_session_private.on_connection_accepted()` | `connections` AFTER INSERT OR UPDATE OF status, when `accepted` | US-18: creates the `study_sessions` row for a timed request |
| `study_group_member_count` → `sync_study_group_participant_count()`                     | `study_group_members` AFTER INSERT/DELETE                       | US-21: keeps `study_groups.participant_count` in sync       |
| `study_group_join_notice` → `announce_study_group_join()`                               | `study_group_members` AFTER INSERT                              | US-28: writes the `system` "joined the study group" line    |
| `create_connection_notification()` (see warning above)                                  | `connections` AFTER INSERT/UPDATE                               | US-19: writes activity notifications                        |
| `trg_notification_preferences_updated_at` → `set_updated_at()`                          | `notification_preferences` BEFORE UPDATE                        | US-29: created only if `public.set_updated_at()` exists     |

US-29 adds no trigger of its own beyond that one: reminders, moves and cancellations are written by the `SECURITY DEFINER` functions listed under [US-29 functions](#us-29-functions), which the API routes call explicitly.

---

## Row Level Security

RLS is enabled on every table, including all Sprint 5 tables. Summary:

| Table                      | Read policy                                                    | Write policy                                                     |
| -------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------- |
| `matching_goals`           | Own + listed, unarchived goals of discoverable, unpaused users | Own only                                                         |
| `favorite_partners`        | Own only                                                       | Own only (US-17)                                                 |
| `connection_messages`      | Connection participants                                        | Insert as self on `accepted` connections; immutable (US-26)      |
| `connection_reads`         | Connection participants                                        | Own marker only (US-26)                                          |
| `session_notes`            | Connection participants                                        | Author inserts on `accepted`; author deletes (US-27)             |
| `study_sessions`           | Participants (requester / receiver)                            | None — trigger creates it (US-18); RPCs move / cancel it (US-29) |
| `session_outcomes`         | Own reports only                                               | None — `record_session_outcome()` RPC only (US-18)               |
| `study_groups`             | Any authenticated user                                         | None — `create_study_group()` RPC only (US-21)                   |
| `study_group_members`      | Own rows + fellow members of your groups (US-28)               | None — RPCs only; `anon` revoked (US-21)                         |
| `group_messages`           | Current members of the group (US-28)                           | Insert as self, `text`/`call` only; immutable (US-28)            |
| `group_reads`              | Current members of the group (US-28)                           | Own marker only; no delete grant (US-28)                         |
| `study_group_meetings`     | Current members of the group (US-29)                           | None — the three group RPCs only (US-29)                         |
| `session_reminders`        | Own rows only (US-29)                                          | None — `dispatch_session_reminders()` only (US-29)               |
| `notification_preferences` | Own row only (US-29)                                           | Own row only; `anon` revoked (US-29)                             |
| `student_verifications`    | Own row (no `token_hash`)                                      | None — service-role route handlers only (US-20)                  |
| `profiles`                 | Own row + all discoverable profiles                            | Own row only                                                     |
| `courses`                  | Public (everyone)                                              | Authenticated users (INSERT/UPDATE for onboarding)               |
| `user_courses`             | Own + discoverable users                                       | Own only                                                         |
| `skills`                   | Public                                                         | Service role only                                                |
| `user_skills`              | Own + discoverable users                                       | Own only                                                         |
| `availability`             | Own + discoverable users                                       | Own only                                                         |
| `connections`              | Requester or receiver                                          | Requester creates; both update                                   |
| `session_feedback`         | 📋 planned                                                     | 📋 planned                                                       |
| `notifications`            | Own only                                                       | Own only (mark read) — inserts only by the US-19 trigger         |
| `match_scores`             | Own pair rows                                                  | Service role only                                                |

---

## Backup & recovery (Supabase managed)

| Schedule   | Type                   | Retention                          |
| ---------- | ---------------------- | ---------------------------------- |
| Daily      | Point-in-time snapshot | 7 days (free tier) / 30 days (Pro) |
| Continuous | WAL streaming          | Pro tier                           |

For manual backup before a migration:  
Supabase Dashboard → Settings → Database → Backups → Create a backup.

---

_Last updated: 2026-12-06 (Sprint 5 schema — chat, meeting notes, study sessions & outcomes, groups, notification trigger, student verification, group chat & group video, session reminders)._
