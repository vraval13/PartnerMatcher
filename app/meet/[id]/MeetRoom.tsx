"use client";

import "@livekit/components-styles";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  LiveKitRoom,
  PreJoin,
  VideoConference,
  type LocalUserChoices,
} from "@livekit/components-react";
import { DisconnectReason } from "livekit-client";
import type { CallJoinInfo } from "@/lib/chat/shared";

type Phase =
  | { kind: "prejoin" }
  | { kind: "joining" }
  | { kind: "in-call"; join: CallJoinInfo; choices: LocalUserChoices }
  | { kind: "error"; message: string };

export default function MeetRoom({
  connectionId,
  announce,
  myName,
  partnerName,
  sessionTopic,
}: {
  connectionId: string;
  announce: boolean;
  myName: string;
  partnerName: string;
  sessionTopic: string | null;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "prejoin" });
  // Announce the call in chat only once, even if the user rejoins.
  const [announced, setAnnounced] = useState(!announce);
  const backHref = `/messages?c=${connectionId}`;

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
        <header className="flex items-center justify-between gap-4 px-5 py-3 text-sm text-slate-200">
          <div className="min-w-0">
            <p className="truncate font-semibold text-white">Study session with {partnerName}</p>
            {sessionTopic && <p className="truncate text-xs text-slate-400">{sessionTopic}</p>}
          </div>
          <Link
            href={backHref}
            className="shrink-0 rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10"
          >
            Open chat
          </Link>
        </header>
        <LiveKitRoom
          className="min-h-0 flex-1"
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
            // Keep the call going; the user can still listen and chat.
            console.warn("Camera or microphone unavailable.")
          }
        >
          <VideoConference />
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
