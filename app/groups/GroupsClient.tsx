"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { GroupChatSummary } from "@/lib/groups/shared";

type Goal = {
  id: string;
  category: string;
  mode: string | null;
  institution: string | null;
  course_code: string | null;
  topic: string | null;
  assignment_id: string | null;
  exam_date: string | null;
  subject_or_skill: string | null;
};
type Group = {
  id: string;
  matching_goal_id: string;
  capacity: number;
  participant_count: number;
  created_at: string;
  matching_goals: Goal | Goal[] | null;
};

let browserClient: ReturnType<typeof createClient> | null = null;
function getSupabase() {
  if (!browserClient) browserClient = createClient();
  return browserClient;
}

function goalLabel(value: Goal | Goal[] | null) {
  const goal = Array.isArray(value) ? value[0] : value;
  if (!goal) return "Study session";
  if (goal.category === "exam_prep")
    return (
      "Exam prep · " +
      (goal.subject_or_skill || "Exam") +
      (goal.exam_date ? " · " + goal.exam_date : "")
    );
  if (goal.category === "skill_practice")
    return "Skill practice · " + (goal.subject_or_skill || "Study");
  const course = [goal.institution, goal.course_code].filter(Boolean).join(" · ") || "Course study";
  return (
    course +
    (goal.mode === "assignment"
      ? " · Assignment " + (goal.assignment_id || "")
      : goal.topic
        ? " · " + goal.topic
        : "")
  );
}

function errorMessage(error: { message?: string; code?: string } | null) {
  const message = ((error?.message || "") + " " + (error?.code || "")).toUpperCase();
  if (message.includes("GROUP_FULL")) return "This study group is full (5 of 5).";
  if (message.includes("GROUP_NOT_ELIGIBLE"))
    return "You can't join this group. Your active course, assignment, or exam goal does not match.";
  if (message.includes("ALREADY") || message.includes("DUPLICATE"))
    return "You are already in this group.";
  return error?.message || "Something went wrong. Please try again.";
}

type GroupsData = {
  goals: Goal[] | null;
  groups: Group[] | null;
  /** US-28 — the groups I belong to, keyed by group id, with unread counts. */
  mine: Map<string, GroupChatSummary>;
  error: string;
};

/** US-28 — my group chats. Empty on failure: the list still renders. */
async function fetchMyGroupChats(): Promise<Map<string, GroupChatSummary>> {
  try {
    const res = await fetch("/api/v1/groups", { cache: "no-store" });
    if (!res.ok) return new Map();
    const data = (await res.json()) as { groups?: GroupChatSummary[] };
    return new Map((data.groups ?? []).map((g) => [g.group_id, g]));
  } catch {
    return new Map();
  }
}

async function fetchGroupsData(): Promise<GroupsData> {
  const supabase = getSupabase();
  const [goalResult, groupResult, mine] = await Promise.all([
    supabase
      .from("matching_goals")
      .select(
        "id,category,mode,institution,course_code,topic,assignment_id,exam_date,subject_or_skill"
      )
      .eq("is_listed", true)
      .is("archived_at", null),
    supabase
      .from("study_groups")
      .select(
        "id,matching_goal_id,capacity,participant_count,created_at,matching_goals(category,mode,institution,course_code,topic,assignment_id,exam_date,subject_or_skill)"
      )
      .order("created_at", { ascending: false }),
    fetchMyGroupChats(),
  ]);
  return {
    goals: goalResult.error ? null : ((goalResult.data || []) as Goal[]),
    groups: groupResult.error ? null : ((groupResult.data || []) as Group[]),
    mine,
    error: groupResult.error?.message || goalResult.error?.message || "",
  };
}

const card = { backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" };
const muted = { color: "var(--text-muted)" };
const sub = { color: "var(--text-sub)" };

export function GroupsClient() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [mine, setMine] = useState<Map<string, GroupChatSummary>>(new Map());
  const [selectedGoal, setSelectedGoal] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const applyData = useCallback((data: GroupsData) => {
    if (data.goals) {
      const goals = data.goals;
      setGoals(goals);
      setSelectedGoal((current) => current || goals[0]?.id || "");
    }
    if (data.groups) setGroups(data.groups);
    setMine(data.mine);
    setError(data.error);
    setLoading(false);
  }, []);

  useEffect(() => {
    let active = true;
    void fetchGroupsData().then((data) => {
      if (active) applyData(data);
    });
    return () => {
      active = false;
    };
  }, [applyData]);

  async function refresh() {
    setLoading(true);
    setError("");
    applyData(await fetchGroupsData());
  }

  async function createGroup() {
    if (!selectedGoal) return;
    setBusyId("create");
    setError("");
    setNotice("");
    const { error: rpcError } = await getSupabase().rpc("create_study_group", {
      target_goal_id: selectedGoal,
    });
    if (rpcError) setError(errorMessage(rpcError));
    else {
      setNotice("Study group created. You are the first participant.");
      await refresh();
    }
    setBusyId(null);
  }

  async function joinGroup(groupId: string) {
    setBusyId(groupId);
    setError("");
    setNotice("");
    const { error: rpcError } = await getSupabase().rpc("join_study_group", {
      target_group_id: groupId,
    });
    if (rpcError) setError(errorMessage(rpcError));
    else {
      setNotice("You joined the study group.");
      await refresh();
    }
    setBusyId(null);
  }

  return (
    <div className="px-4 py-8 sm:px-8 lg:px-10">
      {/* Page header */}
      <div className="mb-8">
        <p className="text-xs font-semibold uppercase tracking-widest" style={muted}>
          Dashboard / Study Groups
        </p>
        <h1
          className="mt-2 text-2xl font-bold sm:text-3xl"
          style={{ color: "var(--text-heading)" }}
        >
          Study Groups
        </h1>
        <p className="mt-1 max-w-2xl text-sm" style={sub}>
          Create a study group around an active course, assignment, or exam goal. Groups hold up to
          five students, and membership is checked against the goal.
        </p>
      </div>

      {/* Alerts */}
      {error && (
        <div
          role="alert"
          className="mb-5 rounded-xl border p-4 text-sm"
          style={{
            borderColor: "var(--color-red-200, #fecaca)",
            backgroundColor: "var(--color-red-50, #fef2f2)",
            color: "var(--color-red-800, #991b1b)",
          }}
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="mb-5 rounded-xl border p-4 text-sm"
          style={{
            borderColor: "var(--color-green-200, #bbf7d0)",
            backgroundColor: "var(--color-green-50, #f0fdf4)",
            color: "var(--color-green-800, #166534)",
          }}
        >
          {notice}
        </div>
      )}

      {/* Create group panel */}
      <section className="mb-8 rounded-2xl border p-5 sm:p-6" style={card}>
        <h2 className="text-base font-semibold" style={{ color: "var(--text-heading)" }}>
          Start a study group
        </h2>
        <p className="mt-1 text-sm" style={sub}>
          Choose one of your listed goals. You will be added as participant 1; the group can grow to
          five students.
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <select
            aria-label="Matching goal for the study group"
            className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-sm"
            style={{
              borderColor: "var(--border-card)",
              backgroundColor: "var(--bg-input, var(--bg-card))",
              color: "var(--text-heading)",
            }}
            value={selectedGoal}
            onChange={(e) => setSelectedGoal(e.target.value)}
            disabled={!goals.length || busyId === "create"}
          >
            {goals.length ? (
              goals.map((goal) => (
                <option key={goal.id} value={goal.id}>
                  {goalLabel(goal)}
                </option>
              ))
            ) : (
              <option value="">No active listed goals</option>
            )}
          </select>
          <button
            onClick={() => void createGroup()}
            disabled={!selectedGoal || busyId === "create"}
            className="shrink-0 rounded-xl px-5 py-2 text-sm font-semibold transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
            style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
          >
            {busyId === "create" ? "Creating…" : "Create group (max 5)"}
          </button>
        </div>
        {!goals.length && !loading && (
          <p className="mt-3 text-sm" style={{ color: "var(--text-warning, #b45309)" }}>
            Create or list a course, assignment, or exam matching goal first.
          </p>
        )}
      </section>

      {/* Open groups list */}
      <div className="mb-5 flex items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold" style={{ color: "var(--text-heading)" }}>
            Open study groups
          </h2>
          <p className="mt-0.5 text-sm" style={sub}>
            Joining is allowed only when your active goal matches the group.
          </p>
        </div>
        <button
          onClick={() => void refresh()}
          disabled={loading}
          className="rounded-xl border px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50"
          style={{
            borderColor: "var(--border-card)",
            backgroundColor: "var(--bg-card)",
            color: "var(--text-muted)",
          }}
        >
          Refresh
        </button>
      </div>

      {loading ? (
        <div className="rounded-2xl border p-8 text-center text-sm" style={{ ...card, ...muted }}>
          Loading study groups…
        </div>
      ) : groups.length === 0 ? (
        <div className="rounded-2xl border p-8 text-center text-sm" style={{ ...card, ...muted }}>
          No study groups yet. Start one from your active matching goal above.
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {groups.map((group) => {
            const full = group.participant_count >= group.capacity;
            const spots = group.capacity - group.participant_count;
            // US-28 — chat and video belong to members of this group only.
            const membership = mine.get(group.id);
            const unread = membership?.unread_count ?? 0;
            return (
              <article
                key={group.id}
                className="rounded-2xl border p-5 transition-shadow"
                style={card}
              >
                <div className="flex items-start justify-between gap-3">
                  <h3
                    className="text-sm font-semibold leading-snug"
                    style={{ color: "var(--text-heading)" }}
                  >
                    {goalLabel(group.matching_goals)}
                  </h3>
                  <span
                    className="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold"
                    style={
                      full
                        ? { backgroundColor: "var(--bg-row)", color: "var(--text-muted)" }
                        : { backgroundColor: "var(--brand-soft-bg)", color: "var(--brand-strong)" }
                    }
                  >
                    {group.participant_count}/{group.capacity}
                  </span>
                </div>
                <p className="mt-2 text-sm" style={muted}>
                  {membership
                    ? "You are a member — group chat and video are open to you."
                    : full
                      ? "This group has reached its five-student limit."
                      : String(spots) + " spot" + (spots === 1 ? "" : "s") + " available"}
                </p>
                {membership ? (
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Link
                      href={`/groups/${group.id}`}
                      className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold"
                      style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
                    >
                      Open group chat
                      {unread > 0 && (
                        <span
                          className="rounded-full px-1.5 text-xs font-bold"
                          style={{
                            backgroundColor: "var(--brand-fg)",
                            color: "var(--brand-strong)",
                          }}
                          aria-label={`${unread} unread message${unread === 1 ? "" : "s"}`}
                        >
                          {unread}
                        </span>
                      )}
                    </Link>
                    <Link
                      href={`/groups/${group.id}/meet?start=1`}
                      className="rounded-xl border px-4 py-2 text-sm font-semibold"
                      style={{ borderColor: "var(--brand)", color: "var(--brand)" }}
                    >
                      Video call
                    </Link>
                  </div>
                ) : (
                  <button
                    onClick={() => void joinGroup(group.id)}
                    disabled={full || busyId === group.id}
                    className="mt-4 rounded-xl border px-4 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                    style={
                      full
                        ? { borderColor: "var(--border-card)", color: "var(--text-muted)" }
                        : { borderColor: "var(--brand)", color: "var(--brand)" }
                    }
                  >
                    {busyId === group.id ? "Joining…" : full ? "Group full" : "Join group"}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
