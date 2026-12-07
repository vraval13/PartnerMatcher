"use client";

import "@livekit/components-styles";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  LiveKitRoom,
  PreJoin,
  VideoConference,
  useParticipants,
  type LocalUserChoices,
} from "@livekit/components-react";
import { DisconnectReason } from "livekit-client";
import type { CallJoinInfo } from "@/lib/chat/shared";

type Phase =
  | { kind: "prejoin" }
  | { kind: "joining" }
  | { kind: "in-call"; join: CallJoinInfo; choices: LocalUserChoices }
  | { kind: "error"; message: string };

function formatSchedule(start: string | null, end: string | null) {
  if (!start || !end) return null;
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).formatRange(new Date(start), new Date(end));
}

function SessionHeader({
  partnerName,
  sessionTopic,
  schedule,
  chatHref,
}: {
  partnerName: string;
  sessionTopic: string | null;
  schedule: string | null;
  chatHref: string;
}) {
  const participants = useParticipants();
  const participantNames = participants
    .map((participant) => participant.name || participant.identity)
    .filter(Boolean);

  return (
    <header className="border-b border-white/10 bg-black/20 px-5 py-3 text-sm text-slate-200">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate font-semibold text-white">Study session with {partnerName}</p>
            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-300">
              In progress
            </span>
          </div>
          {sessionTopic && <p className="truncate text-xs text-slate-400">{sessionTopic}</p>}
          {schedule && <p className="mt-0.5 text-xs text-slate-500">Scheduled {schedule}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <Link
            href={`${chatHref}&notes=1`}
            className="rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10"
          >
            Session notes
          </Link>
          <Link
            href={chatHref}
            className="rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10"
          >
            Open chat
          </Link>
        </div>
      </div>
      <p className="mt-2 text-xs text-slate-400" aria-live="polite">
        {participants.length} {participants.length === 1 ? "participant" : "participants"} live
        {participantNames.length > 0 ? ` · ${participantNames.join(", ")}` : ""}
      </p>
    </header>
  );
}

export default function MeetRoom({
  connectionId,
  announce,
  myName,
  partnerName,
  sessionTopic,
  scheduledStart,
  scheduledEnd,
}: {
  connectionId: string;
  announce: boolean;
  myName: string;
  partnerName: string;
  sessionTopic: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "prejoin" });
  // Announce the call in chat only once, even if the user rejoins.
  const [announced, setAnnounced] = useState(!announce);
  const [mediaWarning, setMediaWarning] = useState("");
  const backHref = `/messages?c=${connectionId}`;
  const schedule = formatSchedule(scheduledStart, scheduledEnd);

  const join = async (choices: LocalUserChoices) => {
    setPhase({ kind: "joining" });
    try {
      const res = await fetch(`/api/v1/connections/${connectionId}/call`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ announce: !announced }),
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as Partial<CallJoinInfo> & {
        error?: string;
      };
      if (!res.ok || !data.token || !data.url)
        throw new Error(data.error || "Unable to start the meeting.");
      if (!announced) {
        setAnnounced(true);
        // Drop ?start=1 so a refresh doesn't announce a second call.
        router.replace(`/meet/${connectionId}`, { scroll: false });
      }
      setPhase({ kind: "in-call", join: data as CallJoinInfo, choices });
    } catch (e) {
      setPhase({ kind: "error", message: (e as Error).message });
    }
  };

  if (phase.kind === "in-call") {
    const { join: info, choices } = phase;
    return (
      <div
        data-lk-theme="default"
        className="flex h-screen flex-col"
        style={{ background: "#111" }}
      >
        <LiveKitRoom
          className="flex min-h-0 flex-1 flex-col"
          serverUrl={info.url}
          token={info.token}
          connect
          audio={choices.audioEnabled}
          video={choices.videoEnabled}
          options={{
            adaptiveStream: true,
            dynacast: true,
            audioCaptureDefaults: { deviceId: choices.audioDeviceId || undefined },
            videoCaptureDefaults: { deviceId: choices.videoDeviceId || undefined },
          }}
          onDisconnected={(reason) => {
            if (reason === DisconnectReason.CLIENT_INITIATED || reason === undefined)
              // Offer AI notes right after the call ends.
              router.push(`${backHref}&notes=1`);
            else
              setPhase({
                kind: "error",
                message: "The meeting connection was lost. Rejoin to continue.",
              });
          }}
          onError={(error) => setPhase({ kind: "error", message: error.message })}
          onMediaDeviceFailure={() =>
            setMediaWarning(
              "Your camera or microphone is unavailable. You can stay in the session, use chat, or check your browser permissions and retry the device control."
            )
          }
        >
          <SessionHeader
            partnerName={partnerName}
            sessionTopic={sessionTopic}
            schedule={schedule}
            chatHref={backHref}
          />
          {mediaWarning && (
            <div
              className="flex items-start justify-between gap-4 border-b border-amber-300/20 bg-amber-400/10 px-5 py-2 text-xs text-amber-100"
              role="alert"
            >
              <span>{mediaWarning}</span>
              <button
                type="button"
                className="shrink-0 font-semibold underline"
                onClick={() => setMediaWarning("")}
              >
                Dismiss
              </button>
            </div>
          )}
          <div className="min-h-0 flex-1">
            <VideoConference />
          </div>
        </LiveKitRoom>
      </div>
    );
  }

  return (
    <main
      data-lk-theme="default"
      className="flex min-h-screen flex-col items-center justify-center gap-6 px-4 py-10"
      style={{ background: "#111", color: "#e2e8f0" }}
    >
      <div className="text-center">
        <p className="text-xs font-semibold uppercase tracking-widest text-teal-400">
          PartnerMatcher meeting
        </p>
        <h1 className="mt-2 text-2xl font-bold text-white">Study session with {partnerName}</h1>
        {sessionTopic && <p className="mt-1 text-sm text-slate-400">{sessionTopic}</p>}
        {schedule && <p className="mt-1 text-xs text-slate-500">Scheduled {schedule}</p>}
      </div>

      {phase.kind === "error" ? (
        <div className="max-w-sm rounded-2xl border border-white/10 bg-white/5 p-6 text-center">
          <p className="text-sm text-slate-200">{phase.message}</p>
          <div className="mt-5 flex justify-center gap-3">
            <button
              onClick={() => setPhase({ kind: "prejoin" })}
              className="rounded-xl bg-teal-600 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-500"
            >
              Try again
            </button>
            <Link
              href={backHref}
              className="rounded-xl border border-white/15 px-4 py-2 text-sm font-semibold text-slate-200"
            >
              Back to chat
            </Link>
          </div>
        </div>
      ) : (
        <div className="pm-prejoin w-full max-w-xl" aria-busy={phase.kind === "joining"}>
          <PreJoin
            defaults={{ username: myName, videoEnabled: true, audioEnabled: true }}
            joinLabel={phase.kind === "joining" ? "Joining…" : "Join meeting"}
            micLabel="Microphone"
            camLabel="Camera"
            onSubmit={(choices) => void join(choices)}
            onError={() => undefined}
          />
          <p className="mt-3 text-center text-xs text-slate-500">
            Check your camera and microphone, then join. You&apos;ll appear as {myName}.
          </p>
          <p className="mt-1 text-center text-xs text-slate-500">
            Leaving later disconnects only you; other participants can continue the session.
          </p>
        </div>
      )}

      <Link href={backHref} className="text-xs text-slate-400 underline hover:text-slate-200">
        Cancel and return to messages
      </Link>

      {/* Your display name comes from your profile, so the name field is hidden. */}
      <style>{`.pm-prejoin .lk-username-container input{display:none}`}</style>
    </main>
  );
}
