# Feature Specifications & Roadmap

Status legend: ✅ Done · 🚧 In progress · 📋 Planned · 💡 Idea

---

## Phase 0 — Foundation ✅

### ✅ Landing Page (`/`)

- Floating pill navbar: logo, brand, center nav links, theme toggle, Get Started CTA
- Hero: animated gradient headline, beta badge, CTA buttons, social proof
- Feature cards (3): Course Study, Exam Prep, Skills & Languages — with 3D hover
- How It Works: 3-step process with connector arrows
- CTA band, footer
- Smooth scroll, scroll-reveal animations (IntersectionObserver)
- Floating particle dots, ambient orbs

### ✅ Dark / Light Theme

- ThemeProvider reads system preference and localStorage on mount
- `.dark` class toggled on `<html>`; CSS custom property tokens cascade to every component
- 0.3 s `transition-colors` on structural elements; sun/moon toggle in navbar

---

## Phase 1 — Auth & Onboarding ✅ (Sprint 4)

### ✅ Sign-Up Page (`/signup`) — US-22

- Name, email, password (min 8 chars with Show/Hide toggle)
- Continue with GitHub / Continue with Google (OAuth)
- `supabase.auth.signUp()` → confirmation email sent
- Duplicate email detection via `identities.length === 0` check
- Email-sent confirmation screen with "wrong email? go back" option
- Password validated client-side and server-side before Supabase call

### ✅ Sign-In Page (`/signin`) — US-22

- Email + password form; Continue with GitHub / Continue with Google
- Generic error message ("Credentials are incorrect") — no raw Supabase text
- Separate message for unconfirmed accounts
- Reads `?error=auth_callback_failed` from OAuth failures
- Wrapped in `<Suspense>` for Next.js prerender compatibility

### ✅ Email Confirmation Flow — US-22

- `emailRedirectTo: /auth/callback?next=/onboarding`
- `/auth/callback` validates `next` param (same-origin only), exchanges code, redirects
- No dev bypass in production — `/api/auth/register` returns 404 when `NODE_ENV === "production"`

### ✅ OAuth (Google + GitHub) — US-22

- Available on both `/signup` and `/signin`
- Callback: `/auth/callback?next=/onboarding` for new users; middleware routes returning users to `/dashboard`
- `handle_new_user()` DB trigger seeds `email`, `full_name`, `avatar_url` from OAuth metadata

### ✅ Route Protection & Middleware — US-22

- Unauthenticated → `/signin`
- Authenticated + not onboarded → `/onboarding`
- Authenticated + onboarded → blocked from `/signin`, `/signup`, `/onboarding`
- Guard uses `profiles.onboarded_at` (indexed, single DB read per navigation)

### ✅ Onboarding Wizard (`/onboarding`) — US-23

7-question typeform-style one-at-a-time flow:

1. University (text, Enter/OK)
2. Major (text, Enter/OK)
3. Year of study (selection, auto-advance 320 ms)
4. Study style (selection + description, auto-advance 320 ms)
5. Communication preference (selection, auto-advance 320 ms)
6. Timezone (dropdown, Continue button → saves profile to DB)
7. Courses: 1–5 entries, each with name, optional code, goal (study/exam_prep/project/tutoring/general)

- Directional slide animation (right = forward, left = back), triggered by `key` re-mount
- Back button on questions 2–7; step counter (`X / 7`); fixed progress bar
- Profile saved with `onboarded_at = NOW()` after timezone step
- Courses upserted with dynamic semester (`currentSemester()`)
- User-friendly error messages on save failure; retry without data loss (AC7)
- Already-onboarded users redirected immediately on mount

### ✅ Dashboard (`/dashboard`) — US-22

- Server component: verifies auth, passes user to client
- Displays name, email, initials avatar
- Stats row (placeholder values)
- "Suggested partners" empty state with CTA → `/onboarding`
- Sign-out button

---

## Phase 2 — Discovery & Matching ✅ (Sprint 3)

### ✅ Matching Goals (`/partners`) — US-01

- Create a matching goal: category (Course study / Exam preparation / Skill or language practice), subject or skill, proficiency level, timezone, location preference, weekly availability slots (up to 21)
- Course study goals: add institution, course code, topic; assignment mode adds assignment ID and due date
- Exam preparation goals: add exam date, preparation start/end dates
- Goals can be listed (visible to compatible students) or private
- Pause / resume matching visibility (US-16) — existing requests unaffected when paused
- Remove a goal at any time

### ✅ Partner Matching (`/partners`) — US-04/05/07

- `POST /api/v1/matches` ranks compatible candidates from the user's selected goal
- Scoring weights:
  - Course study / exam prep: topic 40%, availability 35%, location 25%
  - Skill / language practice: skill 25%, availability 50%, location 25%
- Urgency multiplier for exam prep and assignment mode: ≤2 days ×1.2; ≤7 days ×1.1; otherwise ×1.0
- Results show score breakdown, overlapping time slots (browser-local), partner name and goal detail
- Exam preparation (US-07) and recurring practice partner suggestions (US-14, below) both live under this flow

### ✅ Recurring Practice Partner (`/partners`) — Sprint 5 · US-14

- For skill / language practice goals, a partner you have practiced with successfully is suggested again
- `POST /api/v1/matches` with `include_recurring: true` returns `recurring_suggestions` (candidate goal id → number of completed sessions)
- Requires **at least 2 completed** US-18 sessions on the same skill; the partner must still be a current match with shared availability, and both profiles must be discoverable and not paused
- Match card shows a dismissible **Keep practicing together** banner ("You completed N {skill} sessions together…")
- If the history lookup fails, ordinary matches still load (`recurring_unavailable: true`)
- Backed by the `recurring_practice_partners(goal_id)` RPC

### ✅ AI Topic Tags (`/partners`) — Sprint 5 · US-26

- Course-topic goals get 3–6 normalized concept tags (e.g. `graph-traversal`, `bfs`), generated by Gemini on save or on demand with **Suggest tags**
- Tags shown as removable chips with a source badge; students can add or remove tags before saving; the server re-sanitizes them
- Falls back to deterministic keyword tags when `GEMINI_API_KEY` is unset or the AI call fails — saving never depends on the AI
- Matching: same course, plus exact topic **or** a shared tag. Exact topic = 100 topic score; related topic = 40–95 by tag overlap
- Match cards show **Exact topic** / **Related topic** badges with the shared tags
- Privacy: only the topic text and course code are sent to Gemini
- `POST /api/v1/matching-goals/topic-tags` — preview endpoint (auth required, rate limited)

### ✅ Smart Connect (`/partners`) — Sprint 5 · US-26 (Gemini Assist)

- **Draft for me** on the Send request modal: Gemini suggests a session topic, one real shared free window, and a friendly 2–3 sentence message
- Times are chosen only from the engine's availability overlap; clickable window chips let the student switch times
- Everything stays editable; sending still goes through the normal US-08 / US-09 checks
- Template fallback when `GEMINI_API_KEY` is unset or the AI fails; no names are sent to Gemini
- `POST /api/v1/ai/draft-request` (auth required, rate limited)

### ✅ Goal from One Sentence (`/partners`) — Sprint 5 · US-26 (Gemini Assist)

- "Describe your goal" box, e.g. _"I need a partner for CS-GY 6083 HW3, due Friday, free weekday evenings EST"_
- Gemini extracts category, course, assignment, dates, timezone and weekly availability; the form fills in and shows which fields were filled and what is still needed
- AI output is treated as ordinary input: normalized, then checked by the existing goal validators; saving uses the normal Save flow
- Only the sentence is sent to Gemini; without an API key the form stays manual
- `POST /api/v1/ai/parse-goal` (auth required, rate limited)

### ✅ Availability Management (`/availability`) — US-02, redesigned in Sprint 5 · US-26

- Weekly availability is managed **per learning goal**: a **Learning goal** picker (tab list) switches between goals
- Stat tiles: **Weekly slots**, **Hours / week**, **Days covered (N/7)**
- Slots grouped by day; each slot can be edited (**Edit this slot**) or deleted
- **Add a time slot** / **Edit time slot** form: day of week, start time, end time, IANA timezone (picked from a list)
- Validation: time format (`HH:MM`), valid IANA timezone, "End time must be after start time.", max 21 slots
- Loading skeleton, "Create a learning goal first" empty state, and success messages ("Availability added / updated / deleted.")
- Breadcrumb header and theme toggle, matching the rest of the app
- API: `GET|POST /api/v1/matching-goals/[goalId]/availability`, `PATCH|DELETE /api/v1/matching-goals/[goalId]/availability/[slotId]`

### ✅ Connection Requests (`/requests`) — US-08/09/10/11/12/13

- **Send** (US-08): propose a session with topic, start datetime, end datetime, optional message; eligibility check ensures candidate is compatible and not already connected
- **Prevent duplicate requests** (US-09): a second identical request for the same candidate, same session (course/skill/topic/assignment/exam), and same proposed time window is rejected with a 409 `DUPLICATE_REQUEST` while a prior pending request for it exists; a different session, a different candidate, or a prior request that was declined/cancelled is still allowed. The "Send request" button on `/partners` reflects this: it stays available (as "Send another request") while a request is pending or after it was declined, so a different session is always reachable, not only after cancelling
- **List sent** (US-10): "Sent" tab shows every request the student created — recipient, proposed topic, proposed time, request date, and current status — scoped so a student only ever sees their own sent requests (enforced in the query and again by the `connections_select` RLS policy); an empty list shows "No sent requests yet" rather than an error
- **List received** (US-11): "Received" tab shows incoming requests with status badge, partner name, proposed session details
- **Cancel sent** (US-12): sender can cancel a pending request; terminal states (accepted/rejected/blocked) are locked
- **Accept / Decline** (US-13): receiver can accept or decline; status updates immediately in UI
- Filter bar: filter by status (all / pending / accepted / rejected / cancelled), sort by date, free-text search across name and topic
- Stat tiles: counts for pending, accepted, declined, cancelled

### ✅ Favorite Partners (`/partners`) — US-17

- Star/heart button on each match-result card
- `POST/DELETE /api/v1/favorites`; persisted in database
- Favorites survive a page reload; shown across sessions

### ✅ Partner Profile Preview — US-07

- `/partners/profile/[goalId]`: view a matched partner's public profile
- Shows courses, weekly availability, compatibility score breakdown
- Linked from match-result cards via "View profile" button

### ✅ Dynamic Dashboard (`/dashboard`) — US-25

- Left sidebar (`Sidebar.tsx`) shared by all five app pages
- Right sidebar (`RightSidebar.tsx`): mini calendar, upcoming study sessions, profile summary card
- Dashboard content: match feed, stat tiles, suggested partner cards

### ✅ Profile Editor (`/profile`)

- 4 numbered sections: 01 / Personal, 02 / Education, 03 / Preferences, 04 / Learning
- Sidebar card: avatar initials, academic summary, enrolled-course count, profile-completion progress bar
- Save changes updates both `auth.users` metadata (name) and `profiles` table (university, major, year, study style, comm pref, timezone)

### ✅ Course Management (`/profile/courses`)

- Add up to 5 courses; each has name, code, study goal, semester
- Per-field validation with inline error messages
- Dirty-state detection: "Save courses" is only active when unsaved changes exist
- Removes de-linked courses from `user_courses` on save

---

## Phase 2b — UI Design System ✅ (Sprint 4)

### ✅ Teal Brand System

- Replaced all indigo references (`bg-indigo-600`, `text-indigo-500`, `#6366f1`) app-wide with five CSS custom-property tokens: `--brand`, `--brand-strong`, `--brand-fg`, `--brand-soft-bg`, `--brand-soft-border`
- Light and dark variants defined in `globals.css`; zero Tailwind hardcodes remain in the authenticated app shell
- Updated: `--shadow-card`, `--nav-shadow`, `.gradient-text-animated`, `.card-3d` hover glow, `pulse-ring` keyframe

### ✅ Shared Sidebar Redesign (`app/dashboard/Sidebar.tsx`)

- **Logo**: rainbow-arc SVG + "Partner**Matcher**" two-tone wordmark; strokes use `var(--brand)`
- **Layout**: `flex flex-col`; nav section scrolls independently; bottom section always visible
- **Bottom section**: Profile row (initials + name + "View profile" link) · Dark/Light theme toggle · Sign out

### ✅ Consistent Page Headers

All four app pages (Partners, Profile, Courses, Requests) now share the same header pattern:

- Teal eyebrow label (section context)
- Bold `h1` heading
- Subtitle / description paragraph
- Dark/light theme toggle button (top-right)

### ✅ Partners Page Retheme (`app/partners/PartnersClient.tsx`)

Previously had no CSS-variable theming; rebuilt from scratch:

- Fully-themed `inputClass` with focus ring and card-inner background
- Proper card backgrounds on all five bordered sections
- Brand-colored primary buttons; card-outline secondary buttons
- Inline-style banners for error and info states
- Match-result score chip (teal soft-bg); themed connect-request modal

---

## Phase 3 — Collaboration ✅ (Sprint 5)

### ✅ Partner Chat (`/messages`) — US-26

- One-to-one chat for accepted connections only (enforced by API and RLS)
- Real-time delivery, typing indicator, unread badges (sidebar + list), "Seen" receipts
- Conversation search, paginated history, day separators; closed connections become read-only
- Entry points: sidebar "Messages", **Message** on accepted requests

### ✅ Live Video Meetings (`/meet/[id]`) — US-26

- LiveKit rooms per connection; the server signs short-lived, single-room tokens
- Camera/mic check before joining; grid/focus view, screen share, device switching
- Starting a call posts a **Join** card into the chat for the partner
- Entry points: **Video call** in the chat header and on accepted requests

### ✅ Improved Session Experience (US-32)

- `/sessions` shows the topic, scheduled time, both participants, and a live Scheduled / In progress / ended outcome status
- Session cards connect the schedule directly to the meeting room, partner chat, and post-session AI notes
- Meeting headers show the session schedule plus a real-time participant count and names as people join or leave
- LiveKit controls manage microphone, camera, screen sharing, device selection, and leaving without ending the room for others
- Connection and media failures show actionable messages; connection failures support retry and media failures keep chat available

### ✅ AI Meeting Notes (`/messages` → ✨ Notes) — US-27

- Gemini turns the recent chat, plus the student's notes about the call, into a title, summary, topics, action items and a next-session plan
- Shared with both partners; the author can delete their own notes; the drawer opens automatically after leaving a call
- Privacy: the transcript uses "Student A" and "Student B", never names or ids; if the AI fails, template notes are saved instead

### ✅ Study Buddy Agent (`/assistant`) — US-27

- An agentic assistant: Gemini plans the steps and calls the app's own tools (goals, matching, Smart Connect, requests, session notes) in a loop, showing each step live
- Human in the loop: requests and messages are only _proposed_, and the student edits and approves each one before it is sent
- Tools run as the signed-in student, so RLS and the existing validation and rate limits apply; it is bounded to 6 steps and 4 calls per step

### ✅ Study Sessions & Outcomes (`/sessions`) — US-18

- A study session is created automatically when a request with a proposed start and end is **accepted** (database trigger; older accepted requests were backfilled)
- `/sessions` (sidebar "Study Sessions") lists the student's sessions with topic, time and a status badge
- After the session ends, each participant answers **"Did this session take place?"** (Yes / No → **Submit outcome**); one report per participant, and reports can't be changed
- Status: `unreported` → `awaiting_other` (one report) → `completed` (both yes) / `not_completed` (both no) / `needs_verification` ("The two reports disagree.")
- Errors explained in the UI: session not ended yet, already reported, not found
- API: `GET /api/v1/me/sessions`, `GET /api/v1/sessions/[id]`, `POST /api/v1/sessions/[id]/outcomes`
- Completed sessions feed US-14 recurring partner suggestions

### ✅ Small Group Study Sessions (`/groups`) — US-21

- **Start a study group** from one of your listed goals → **Create group (max 5)**
- **Open study groups** lists groups you can join; **Join group**, or "Group full" when no seats are left
- Groups hold 3–5 students (default 5); the participant count updates automatically
- Only compatible goals can join: same category and subject (and exam date) for exam-prep and skill-practice goals; otherwise same mode, institution, course and assignment/topic
- Joining is safe under concurrency (row lock) and re-joining is a no-op
- Implemented as Supabase RPCs (`create_study_group`, `join_study_group`); no sidebar link yet — open `/groups` directly

### ✅ Group Chat & Group Video (`/groups/[id]`, `/groups/[id]/meet`) — US-28

- **Members only.** Every group chat and group meeting page loads behind one server-side membership check, and RLS repeats it in the database. A student who is eligible to join but hasn't is told the group doesn't exist (`404`), so group ids can't be probed; a student who _was_ a member gets a clear "Group access ended" panel (`403 NOT_GROUP_MEMBER`)
- **Group chat.** `/groups` cards show **Open group chat** with an unread badge for groups you're in. The thread has day separators, paginated history, a 2000-character composer (Enter to send), and a member panel with join dates
- **Realtime.** New messages arrive over Supabase Realtime (`group_messages` Postgres Changes) with no refresh; because Realtime applies RLS per subscriber, a student who leaves or is removed stops receiving them immediately
- **Group video.** **Video call** signs a short-lived LiveKit token for the group's single room (`pm-group-<id>`), so all members meet in one call rather than in pairs. Starting a meeting posts a **Join** card in the chat
- **Membership changes.** Joining, leaving and removal each write a grey `system` line in the thread, so the roster and the history stay in step. **Leave group** is open to anyone; **Remove** is shown to the group's creator only, and never for themselves
- **Revocation is one step.** Leaving or being removed deletes the membership row, which revokes reading, sending, realtime delivery and video tokens at once. The removed student's open tab notices within 30 seconds (roster poll) or on their next action

### ✅ Block and Report (`/partners/profile/[goalId]`, `/messages`, `/blocked`, `/admin/reports`) — US-30

- Block or unblock from a partner's profile or a conversation; a block stops requests, messages and one-to-one meetings
- Blocked users list with unblock and report
- Report with a reason and optional description; repeat reports update the open one
- Only administrators can read reports

### ✅ Session Reminders (`/sessions`, `/groups/[id]`, `/notifications`) — US-29

- **Automatic reminders.** A scheduler runs `dispatch_session_reminders()` every 5 minutes. Each participant of an upcoming session gets their _own_ reminder notification, once their own lead time is reached — partner sessions (US-18) and group study sessions alike
- **What a reminder says.** Date, start time, duration and who it is with: the partner's name for a one-to-one session, the group's goal label and member count for a group session. Reminders for an online session carry a **Join the meeting** link straight into the LiveKit room
- **Group study sessions.** A member can **Schedule** a session for the group from the group chat page (topic, start, end; 15 minutes to 8 hours). The group chat gets a grey `system` line, every other member gets a notification, and the panel lists upcoming sessions with **Join the meeting**, **Move** and **Cancel** (the student who scheduled it, or the group's owner)
- **Moved sessions.** Either participant can **Reschedule** a partner session on `/sessions`; the other one is notified of the new details, and a fresh reminder goes out for the new start time
- **Cancelled sessions.** **Cancel** tells the other participant (or the whole group) and stops the reminder: the dispatcher skips cancelled sessions, so an outdated reminder can't be sent. A cancelled session can't be moved or reported on either
- **Preferences.** `/notifications` has a **Session reminders** panel: an on/off switch and a lead time of 10 / 15 / 30 minutes, 1 / 2 hours or 1 day before. Off silences only the optional reminders — a session that is moved or cancelled always notifies you. Turning them back on resumes reminders for any eligible upcoming session
- **Exactly once.** Every reminder is claimed in `session_reminders` before the notification is written, so running the dispatcher late, twice or from two schedulers cannot double-remind. `/sessions` shows "Reminder sent …" once it has gone out
- API: `GET|PATCH /api/v1/me/preferences`, `PATCH|DELETE /api/v1/sessions/[id]`, `GET|POST /api/v1/groups/[id]/meetings`, `PATCH|DELETE /api/v1/groups/[id]/meetings/[meetingId]`, and the scheduler-only `GET|POST /api/v1/cron/session-reminders`

### 📋 Study Session Scheduling (remaining)

- Online (meeting URL) or in-person (location text) on a session — group sessions take a topic, and every session has a video room
- Email reminders (reminders are delivered in-app today)

### 📋 Post-Session Feedback

- 1–5 star rating + optional comment after a `completed` session (the US-18 yes/no outcome is already recorded)
- Ratings aggregate to profile average

---

## Phase 4 — Engagement & Trust (Sprint 5)

### ✅ Activity Notifications (`/notifications`) — US-19

- A database trigger creates a notification for connection activity: new request (to the receiver), accepted / declined (to the requester), cancelled (to the receiver)
- `/notifications` (sidebar "Notifications"): grouped by Today / Yesterday / This week / Earlier; **All / Unread** filter; per-type labels (New request, Accepted, Declined, Cancelled) with a matching action button; refresh; **Mark all as read**
- Empty states: "You're all caught up!" / "No unread notifications"
- API: `GET /api/v1/notifications` (newest 50), `PATCH /api/v1/notifications/[id]` (mark read)
- US-29 adds reminder, "Rescheduled" and "Cancelled" cards for study sessions, plus the **Session reminders** preference panel
- Not yet: new-match notifications, a header bell with unread count

### ✅ Student Identity Verification — US-20

- **Student verification** card on `/profile`: enter your institutional email, receive a single-use link valid for 1 hour
- Only your institution's own domains are accepted (departmental subdomains OK, alumni subdomains rejected); other emails are rejected and not stored
- `/verify-student` confirms the link with a **Confirm verification** button (so email link scanners can't use it up); works signed out
- **Verified student** badge on the profile card, partner match cards and partner profiles — valid only while the profile's university still matches the verified institution
- Resend: 60 s cool-down, 5 emails per day; one mailbox can verify only one account
- Email sent over SMTP (team setup: Gmail + App Password)

### 📋 Forgot Password Flow

- Supabase built-in reset email flow
- `/reset-password?token=...` page

### 📋 Search (`/search`)

- Free-text across courses, skills, university
- Same filter set as dashboard

---

## Phase 5 — Advanced Ideas 💡

- ~~**Group Study Rooms**~~ — shipped as US-21 small group study sessions (3–5 students) and US-28 group chat and group video; invite codes are still an idea
- ~~**AI Study Session Assistant**~~ — shipped as US-27 Study Buddy and AI meeting notes
- **Course Integration** — import from NYU Albert / Canvas via OAuth
- **Real-time Presence** — "online now" indicator via Supabase Realtime
- **Mobile App** — React Native with shared types

---

## Non-goals

- No tutoring marketplace (no payments, no paid tutors)
- No general social network (no public posts, no followers)
- No public group chat or open forums — chat is one-to-one between accepted partners, or private to the members of a study group (US-28)
- No storage of call audio or video — LiveKit calls are live only; only the AI notes a student chooses to generate are saved

---

_Last updated: 2026-12-06 (Sprint 5: US-09, US-10, US-26, US-27, US-14, US-18, US-19, US-20, US-21, US-28, US-29, US-30)._
