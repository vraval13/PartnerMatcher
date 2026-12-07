"use client";

import dynamic from "next/dynamic";

// LiveKit touches browser media APIs, so the room renders on the client only.
const GroupMeetRoom = dynamic(() => import("./GroupMeetRoom"), {
  ssr: false,
  loading: () => (
    <div
      className="flex min-h-screen items-center justify-center text-sm"
      style={{ backgroundColor: "#111", color: "#cbd5e1" }}
    >
      Preparing your group meeting…
    </div>
  ),
});

export default function GroupMeetClient(props: {
  groupId: string;
  announce: boolean;
  myName: string;
  goalLabel: string;
  memberCount: number;
}) {
  return <GroupMeetRoom {...props} />;
}
