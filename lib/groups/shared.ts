/**
 * US-28 — group chat & group video: types and helpers shared by the server
 * handlers and the browser (no server-only imports here).
 */

export const MAX_GROUP_MESSAGE_LENGTH = 2000;
export const GROUP_THREAD_PAGE_SIZE = 50;

/** "system" lines are written by the database (joins, departures, removals). */
export type GroupMessageKind = "text" | "call" | "system";

export type GroupMessage = {
  id: string;
  group_id: string;
  sender_id: string | null;
  kind: GroupMessageKind;
  body: string;
  created_at: string;
};

export type GroupMember = {
  user_id: string;
  display_name: string | null;
  joined_at: string;
  /** The student who created the group — the only one who can remove members. */
  is_owner: boolean;
  is_me: boolean;
};

/** One row of "my study group chats". */
export type GroupChatSummary = {
  group_id: string;
  goal_label: string;
  created_by: string;
  capacity: number;
  participant_count: number;
  joined_at: string;
  last_message: Pick<GroupMessage, "body" | "kind" | "sender_id" | "created_at"> | null;
  last_sender_name: string | null;
  unread_count: number;
};

export type GroupThreadInfo = {
  id: string;
  goal_label: string;
  capacity: number;
  participant_count: number;
  created_by: string;
  /** True while the viewer is still a member: gates sending and calls. */
  can_message: boolean;
  is_owner: boolean;
};

/** LiveKit room for a study group. Deterministic, so every member meets in one room. */
export function groupRoomName(groupId: string) {
  return `pm-group-${groupId}`;
}

/** The shape stored on matching_goals, as far as a group label needs it. */
export type GroupGoal = {
  category?: string | null;
  mode?: string | null;
  institution?: string | null;
  course_code?: string | null;
  topic?: string | null;
  assignment_id?: string | null;
  exam_date?: string | null;
  subject_or_skill?: string | null;
};

/**
 * Human label for the goal a group formed around — the same wording the
 * /groups list uses, so a group reads the same everywhere.
 */
export function groupGoalLabel(value: GroupGoal | GroupGoal[] | null | undefined): string {
  const goal = Array.isArray(value) ? value[0] : value;
  if (!goal) return "Study group";
  if (goal.category === "exam_prep")
    return `Exam prep · ${goal.subject_or_skill || "Exam"}${goal.exam_date ? ` · ${goal.exam_date}` : ""}`;
  if (goal.category === "skill_practice")
    return `Skill practice · ${goal.subject_or_skill || "Study"}`;
  const course = [goal.institution, goal.course_code].filter(Boolean).join(" · ") || "Course study";
  if (goal.mode === "assignment")
    return `${course} · Assignment ${goal.assignment_id || ""}`.trim();
  return goal.topic ? `${course} · ${goal.topic}` : course;
}
