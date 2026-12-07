import { test } from "node:test";
import assert from "node:assert/strict";
import { getSessionExperienceStatus } from "../lib/sessions/types";

const start = "2026-12-16T18:00:00.000Z";
const end = "2026-12-16T19:00:00.000Z";

test("US-32: session phase changes at the exact start and end boundaries", () => {
  assert.equal(getSessionExperienceStatus(start, end, Date.parse(start) - 1), "scheduled");
  assert.equal(getSessionExperienceStatus(start, end, Date.parse(start)), "active");
  assert.equal(getSessionExperienceStatus(start, end, Date.parse(end) - 1), "active");
  assert.equal(getSessionExperienceStatus(start, end, Date.parse(end)), "ended");
});

test("US-32: status uses absolute instants across timezone offsets", () => {
  assert.equal(
    getSessionExperienceStatus(
      "2026-12-16T13:00:00-05:00",
      "2026-12-16T14:00:00-05:00",
      Date.parse("2026-12-16T18:30:00Z")
    ),
    "active"
  );
});
