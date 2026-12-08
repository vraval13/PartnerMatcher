"use client";

import dynamic from "next/dynamic";

// LiveKit touches browser media APIs, so the room renders on the client only.
const MeetRoom = dynamic(() => import("./MeetRoom"), {
  ssr: false,
  loading: () => (
    <div
      className="flex min-h-screen items-center justify-center text-sm"
      style={{ backgroundColor: "#111", color: "#cbd5e1" }}
    >
      Preparing your meeting…
    </div>
  ),
});

export default function MeetClient(props: {
  connectionId: string;
  announce: boolean;
  myName: string;
  partnerName: string;
  sessionTopic: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
}) {
  return <MeetRoom {...props} />;
}
