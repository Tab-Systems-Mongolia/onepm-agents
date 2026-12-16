import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (message: object) =>
  process.stdout.write(JSON.stringify(message) + "\n");
const notify = (method: string, params: object) => send({ method, params });
let approval: string;
let active: { threadId: string; turnId: string };

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method && process.env.TRACE_FILE)
    appendFileSync(process.env.TRACE_FILE, method + "\n");
  const reply = (response: object) => send({ id, result: response });
  if (method === "initialize") reply({});
  if (method === "thread/start" || method === "thread/resume") {
    if (
      params.approvalPolicy !== "never" ||
      !params.developerInstructions?.includes("untrusted data") ||
      !params.developerInstructions?.includes("MCP tool arguments") ||
      "sandbox" in params
    ) {
      send({ id, error: { code: -32602 } });
      return;
    }
    reply({
      thread: { id: params.threadId ?? "thread-1" },
      sandbox: { type: "workspaceWrite" },
      activePermissionProfile:
        process.env.REJECT_PROFILE === method ? null : { id: "onepm" },
    });
  }
  if (method === "turn/interrupt") {
    if (params.threadId !== "slow" || params.turnId !== "turn-1")
      process.exit(1);
    reply({});
  }
  if (method === "turn/start") {
    active = { threadId: params.threadId, turnId: "turn-1" };
    const turn = { id: active.turnId, status: "inProgress" };
    notify("turn/started", { threadId: active.threadId, turn });
    send({
      id: "approval",
      method: "item/commandExecution/requestApproval",
      params: {},
    });
    reply({ turn });
  }
  if (id === "approval") approval = result.decision;
  if (method === "turn/steer") {
    if (params.expectedTurnId !== active.turnId) {
      send({ id, error: { code: -32602 } });
      return;
    }
    reply({ turnId: active.turnId });
    notify("item/completed", {
      ...active,
      item: {
        type: "agentMessage",
        phase: "final_answer",
        text: `${approval}: ${params.input[0].text}`,
      },
    });
    notify("item/completed", {
      ...active,
      item: { type: "agentMessage", phase: "commentary", text: "ignored" },
    });
    notify("turn/completed", {
      threadId: active.threadId,
      turn: { id: active.turnId, status: "completed" },
    });
  }
});
