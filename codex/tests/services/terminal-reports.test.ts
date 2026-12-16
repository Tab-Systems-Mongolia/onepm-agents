import assert from "node:assert/strict";
import { test } from "node:test";
import { createTerminalReports } from "../../src/services/index.ts";

const report = {
  ticket: "MFP-5",
  outcome: "Closed the task",
  finishedAt: "2026-12-16T00:00:00Z",
};
const opened = (id: string) => ({
  method: "thread/started",
  params: { thread: { id } },
});
const status = (type: string, threadId = "private") => ({
  method: "thread/status/changed",
  params: { threadId, status: { type } },
});

test("history is silent and live reports wait for private chat without crossing into a worker", () => {
  const requests: { method: string; params: object }[] = [];
  const terminal = createTerminalReports(
    [report],
    (method, params) => requests.push({ method, params }),
    assert.fail,
  );
  terminal.receive(opened("private"));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "thread/inject_items");
  assert.match(JSON.stringify(requests[0]), /Closed the task/);
  terminal.receive(status("active"));
  terminal.report(report);
  terminal.receive(opened("subagent"));
  terminal.receive(status("idle", "subagent"));
  assert.equal(requests.length, 1);
  terminal.receive(status("idle"));
  assert.deepEqual(requests[1], {
    method: "turn/start",
    params: {
      threadId: "private",
      input: [],
      toolOutput: {
        name: "onepm_activity",
        retain: true,
        output: JSON.stringify([report]),
      },
    },
  });
  terminal.report({ ...report, ticket: "MFP-6" });
  terminal.receive({ id: 2 });
  assert.equal(requests.length, 2);
  terminal.receive(status("idle"));
  assert.equal(requests.length, 3);
  assert.match(JSON.stringify(requests[2]), /MFP-6/);
});
test("a rejected notification is retained for follow-up without replaying the task", () => {
  const methods: string[] = [];
  const warnings: string[] = [];
  const terminal = createTerminalReports(
    [],
    (method) => methods.push(method),
    (message) => warnings.push(message),
  );
  terminal.report(report);
  assert.deepEqual(methods, []);
  terminal.receive(opened("private"));
  terminal.receive({ id: 1, error: { code: -1 } });
  assert.deepEqual(methods, ["turn/start", "thread/inject_items"]);
  assert.equal(warnings.length, 1);
});
