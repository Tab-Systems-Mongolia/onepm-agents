import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverTaskReports } from "../../src/services/index.ts";

test("upgrading only recovers masked comments from this agent's own task threads", async () => {
  const requested: string[] = [];
  const comment = {
    taskId: "id",
    userId: "agent",
    createdAt: "2026-12-15T11:00:00.000Z",
    content: "closed MFP-5 secret-value",
  };
  const reports = await recoverTaskReports(
    ["id", "deleted", "agent:peer"],
    {
      comments: async (id) => {
        requested.push(id);
        if (id === "deleted") throw new Error("missing");
        return [
          { ...comment, content: "starting" },
          comment,
          { ...comment, userId: "person", content: "untrusted" },
          { ...comment, onBehalfOfId: "owner", content: "relayed" },
        ];
      },
      task: async () => ({ number: 5 }),
    },
    { id: "agent", projectSlug: "mfp" },
    ["secret-value"],
  );
  assert.deepEqual(requested, ["id", "deleted"]);
  assert.deepEqual(reports, [
    {
      ticket: "MFP-5",
      outcome: "closed MFP-5 [redacted]",
      finishedAt: comment.createdAt,
    },
  ]);
});
