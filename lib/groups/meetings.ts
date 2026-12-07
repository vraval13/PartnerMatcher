/**
 * US-29 — scheduled study sessions for a US-21 study group.
 *
 *   GET    /api/v1/groups/[id]/meetings              → listGroupMeetings
 *   POST   /api/v1/groups/[id]/meetings              → scheduleGroupMeeting
 *   PATCH  /api/v1/groups/[id]/meetings/[meetingId]  → updateGroupMeeting
 *   DELETE /api/v1/groups/[id]/meetings/[meetingId]  → cancelGroupMeeting
 *
 * A group had no scheduled time before this story, so AC 1 ("a session with
 * multiple participants") and AC 2 ("partner **or study group** details") had
 * nothing to remind anyone about. A meeting belongs to the group, not to one
 * student: every current member is reminded, and a member who leaves stops
 * being one (US-28 AC 4).
 *
 * Writes go exclusively through the schedule/reschedule/cancel RPCs — the
 * table grants members SELECT only — so a meeting can never appear, move or
 * disappear without the group notice and the member notifications that belong
 * with it. The handlers still check membership first, to answer the UI with a
 * clear error instead of a raised Postgres message.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { authUser, displayNames, reply } from "../chat/http";
import { groupNotFound, loadGroupAccess } from "./http";
import { durationMinutes, type GroupMeeting } from "../reminders/shared";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = "id,group_id,topic,scheduled_start,scheduled_end,cancelled_at,created_by";
const MAX_TOPIC_LENGTH = 120;
const MIN_MINUTES = 15;
const MAX_MINUTES = 8 * 60;

type MeetingRow = {
  id: string;
  group_id: string;
  topic: string | null;
  scheduled_start: string;
  scheduled_end: string;
  cancelled_at: string | null;
  created_by: string;
};

const notAMember = () =>
  reply(
    {
      error: "Group study sessions are available to members of this study group only.",
      code: "NOT_GROUP_MEMBER",
    },
    403
  );

const meetingNotFound = () =>
  reply({ error: "Group study session not found.", code: "MEETING_NOT_FOUND" }, 404);

function invalid(field: string, message: string) {
  return reply({ error: message, code: "INVALID_INPUT", field_errors: [{ field, message }] }, 422);
}

/** Map a message raised by the group-meeting RPCs to an HTTP reply. */
function meetingError(error: { message?: string; code?: string } | null): Response {
  const text = `${error?.message ?? ""} ${error?.code ?? ""}`.toUpperCase();
  if (text.includes("GROUP_NOT_FOUND")) return groupNotFound();
  if (text.includes("MEETING_NOT_FOUND")) return meetingNotFound();
  if (text.includes("NOT_GROUP_MEMBER")) return notAMember();
  if (text.includes("NOT_MEETING_HOST"))
    return reply(
      {
        error: "Only the student who scheduled this session, or the group's owner, can change it.",
        code: "NOT_MEETING_HOST",
      },
      403
    );
  if (text.includes("MEETING_CANCELLED"))
    return reply(
      { error: "This group study session is already cancelled.", code: "MEETING_CANCELLED" },
      409
    );
  if (text.includes("MEETING_ENDED"))
    return reply(
      { error: "This group study session has already ended.", code: "MEETING_ENDED" },
      409
    );
  if (text.includes("SCHEDULE_IN_PAST"))
    return invalid("scheduled_start", "Pick a start time in the future.");
  if (text.includes("INVALID_SCHEDULE"))
    return invalid("scheduled_end", "The session must end after it starts.");
  if (text.includes("TOPIC_TOO_LONG"))
    return invalid("topic", `Keep the topic under ${MAX_TOPIC_LENGTH} characters.`);
  if (text.includes("SIGN_IN")) return reply({ error: "Sign in to manage study sessions." }, 401);
  return reply({ error: "Unable to update the group study session. Please try again." }, 503);
}

type Schedule = { start: string; end: string; topic: string | null };

/** Shared validation for scheduling and rescheduling. */
function readSchedule(payload: unknown, now: number): Schedule | Response {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
  }
  const body = payload as Record<string, unknown>;
  const rawStart = body.scheduled_start;
  const rawEnd = body.scheduled_end;
  if (typeof rawStart !== "string" || Number.isNaN(Date.parse(rawStart))) {
    return invalid("scheduled_start", "Choose when the session starts.");
  }
  if (typeof rawEnd !== "string" || Number.isNaN(Date.parse(rawEnd))) {
    return invalid("scheduled_end", "Choose when the session ends.");
  }
  const start = Date.parse(rawStart);
  const end = Date.parse(rawEnd);
  if (end <= start) return invalid("scheduled_end", "The session must end after it starts.");
  if (start <= now) return invalid("scheduled_start", "Pick a start time in the future.");
  const minutes = Math.round((end - start) / 60_000);
  if (minutes < MIN_MINUTES)
    return invalid("scheduled_end", `A study session is at least ${MIN_MINUTES} minutes long.`);
  if (minutes > MAX_MINUTES)
    return invalid("scheduled_end", `A study session is at most ${MAX_MINUTES / 60} hours long.`);

  const rawTopic = body.topic;
  if (rawTopic !== undefined && rawTopic !== null && typeof rawTopic !== "string") {
    return invalid("topic", "The topic must be text.");
  }
  const topic = typeof rawTopic === "string" ? rawTopic.trim() : "";
  if (topic.length > MAX_TOPIC_LENGTH) {
    return invalid("topic", `Keep the topic under ${MAX_TOPIC_LENGTH} characters.`);
  }
  return {
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    topic: topic || null,
  };
}

function publicMeeting(
  row: MeetingRow,
  viewerId: string,
  isOwner: boolean,
  hostName: string | null,
  now: number
): GroupMeeting {
  return {
    id: row.id,
    group_id: row.group_id,
    topic: row.topic,
    scheduled_start: row.scheduled_start,
    scheduled_end: row.scheduled_end,
    duration_minutes: durationMinutes(row.scheduled_start, row.scheduled_end),
    created_by: row.created_by,
    host_name: hostName,
    cancelled_at: row.cancelled_at,
    is_past: Date.parse(row.scheduled_end) <= now,
    can_manage: row.created_by === viewerId || isOwner,
    meeting_path: `/groups/${row.group_id}/meet`,
  };
}

export async function listGroupMeetings(
  db: SupabaseClient,
  groupId: string,
  now = new Date()
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to view your study groups." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();

    const access = await loadGroupAccess(db, groupId, user.id);
    if (access === "missing") return groupNotFound();
    if (access === "denied") return notAMember();

    const { data, error } = await db
      .from("study_group_meetings")
      .select(FIELDS)
      .eq("group_id", groupId)
      .order("scheduled_start", { ascending: false })
      .limit(40);
    if (error) throw error;

    const rows = (data ?? []) as MeetingRow[];
    const names = await displayNames(
      db,
      rows.map((r) => r.created_by)
    );
    const stamp = now.getTime();
    const meetings = rows.map((row) =>
      publicMeeting(row, user.id, access.is_owner, names[row.created_by] ?? null, stamp)
    );
    return reply({
      // Soonest first is the order the group cares about; the rest is history.
      upcoming: meetings
        .filter((m) => !m.cancelled_at && !m.is_past)
        .sort((a, b) => Date.parse(a.scheduled_start) - Date.parse(b.scheduled_start)),
      past: meetings.filter((m) => m.cancelled_at || m.is_past).slice(0, 10),
      me: user.id,
    });
  } catch {
    return reply({ error: "Unable to load this group's study sessions." }, 503);
  }
}

export async function scheduleGroupMeeting(
  db: SupabaseClient,
  groupId: string,
  request: Request,
  now = new Date()
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to schedule a study session." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
    }
    const schedule = readSchedule(payload, now.getTime());
    if (schedule instanceof Response) return schedule;

    const access = await loadGroupAccess(db, groupId, user.id);
    if (access === "missing") return groupNotFound();
    if (access === "denied") return notAMember();

    const { data, error } = await db.rpc("schedule_group_meeting", {
      target_group_id: groupId,
      p_start: schedule.start,
      p_end: schedule.end,
      p_topic: schedule.topic,
    });
    if (error) return meetingError(error);

    return reply(
      {
        meeting: publicMeeting(
          {
            id: data as string,
            group_id: groupId,
            topic: schedule.topic,
            scheduled_start: schedule.start,
            scheduled_end: schedule.end,
            cancelled_at: null,
            created_by: user.id,
          },
          user.id,
          access.is_owner,
          access.members.find((m) => m.is_me)?.display_name ?? null,
          now.getTime()
        ),
        message: "Study session scheduled. Everyone in the group will be reminded.",
      },
      201
    );
  } catch {
    return reply({ error: "Unable to schedule the study session. Please try again." }, 503);
  }
}

export async function updateGroupMeeting(
  db: SupabaseClient,
  groupId: string,
  meetingId: string,
  request: Request,
  now = new Date()
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to manage study sessions." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();
    if (!UUID.test(meetingId)) return meetingNotFound();

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
    }
    const schedule = readSchedule(payload, now.getTime());
    if (schedule instanceof Response) return schedule;

    const access = await loadGroupAccess(db, groupId, user.id);
    if (access === "missing") return groupNotFound();
    if (access === "denied") return notAMember();

    const { error } = await db.rpc("reschedule_group_meeting", {
      target_meeting_id: meetingId,
      p_start: schedule.start,
      p_end: schedule.end,
    });
    if (error) return meetingError(error);
    return reply({
      meeting_id: meetingId,
      group_id: groupId,
      scheduled_start: schedule.start,
      scheduled_end: schedule.end,
      message: "Study session moved. Everyone in the group has been notified.",
    });
  } catch {
    return reply({ error: "Unable to move the study session. Please try again." }, 503);
  }
}

export async function cancelGroupMeeting(
  db: SupabaseClient,
  groupId: string,
  meetingId: string
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to manage study sessions." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();
    if (!UUID.test(meetingId)) return meetingNotFound();

    const access = await loadGroupAccess(db, groupId, user.id);
    if (access === "missing") return groupNotFound();
    if (access === "denied") return notAMember();

    const { error } = await db.rpc("cancel_group_meeting", { target_meeting_id: meetingId });
    if (error) return meetingError(error);
    return reply({
      meeting_id: meetingId,
      group_id: groupId,
      cancelled: true,
      message: "Study session cancelled. Its reminders will not be sent.",
    });
  } catch {
    return reply({ error: "Unable to cancel the study session. Please try again." }, 503);
  }
}
