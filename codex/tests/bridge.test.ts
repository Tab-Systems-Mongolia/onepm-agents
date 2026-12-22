import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const waitFor = async (
  condition: () => unknown,
  label: string,
  timeout = 5000,
) => {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail("Timed out waiting for " + label);
    await delay(15);
  }
};

test("bridge admits mentions, steers via WebSocket and recovers a failed comment after restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "onepm-bridge-"));
  const key = "opm_fake_private_test_key_294";
  const requests: [string | undefined, string | string[] | undefined][] = [];
  const feed: Array<{
    sequence: number;
    id: string;
    kind: string;
    actorId: string;
    taskId: string;
    taskTitle: string;
    taskKey: string;
    actorName: string;
    text: string;
  }> = [];
  const comments: string[] = [];
  const busy: unknown[] = [];
  const self = { id: "bot", handle: "bot", ownerId: "owner" };
  let available = false;
  let socket: import("node:stream").Duplex | null = null;
  let bridge: ReturnType<typeof spawn> | undefined;
  let logs = "";
  const api = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    requests.push([url.pathname, request.headers["x-api-key"]]);
    let body = "";
    for await (const chunk of request) body += chunk;
    const payload = body && JSON.parse(body);
    let value = {};
    switch (url.pathname) {
      case "/api/project-agent/self":
        value = self;
        break;
      case "/api/project-agent/access":
        assert.deepEqual(payload.allowFrom, ["owner"]);
        break;
      case "/api/project-agent/events":
        value = feed.filter(
          (event) => event.sequence > Number(url.searchParams.get("after")),
        );
        break;
      case "/api/project-agent/busy":
        busy.push(payload);
        break;
      // Assigned to someone else, so its comments need a mention.
      case "/api/task/task":
        response.end(JSON.stringify({ id: "task", assigneeId: "someone" }));
        return;
      case "/api/comment/task":
        comments.push(payload.content);
        if (!available) response.statusCode = 503;
        break;
      default:
        assert.fail("Unexpected API read or write: " + url.pathname);
    }
    response.end(JSON.stringify(value));
  });

  // Accept the real Node WebSocket client and send small unmasked wake frames.
  api.on("upgrade", (request, connection) => {
    requests.push([request.url, request.headers["x-api-key"]]);
    const accept = createHash("sha1")
      .update(
        request.headers["sec-websocket-key"] +
          "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
      )
      .digest("base64");
    connection.on("error", () => connection.destroy());
    connection.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
        accept +
        "\r\n\r\n",
    );
    socket = connection;
  });
  const wake = () => {
    const frame = Buffer.from('{"type":"AGENT_EVENT"}');
    assert.ok(socket);
    socket.write(Buffer.concat([Buffer.from([0x81, frame.length]), frame]));
  };
  const event = (kind: string, text: string, actorId = "owner") => {
    const sequence = feed.length + 1;
    feed.push({
      id: String(sequence),
      sequence,
      kind,
      actorId,
      taskId: "task",
      taskTitle: "Example",
      taskKey: "ONE-1",
      actorName: actorId,
      text,
    });
  };
  const stop = async () => {
    if (bridge && bridge.exitCode === null && bridge.signalCode === null) {
      const exited = once(bridge, "exit");
      bridge.kill("SIGTERM");
      socket?.destroy();
      await exited;
    }
    socket = null;
  };
  t.after(async () => {
    await stop();
    api.close();
    api.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const address = api.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = "http://127.0.0.1:" + address.port;
  const trace = join(dir, "methods");
  writeFileSync(
    join(dir, "codex"),
    '#!/bin/sh\nexec "$NODE_BIN" "$FAKE_SERVER"\n',
    { mode: 0o700 },
  );
  const start = async () => {
    bridge = spawn(
      process.execPath,
      [fileURLToPath(new URL("../src/bridge.ts", import.meta.url)), dir],
      {
        env: {
          PATH: dir + ":" + process.env.PATH,
          NODE_BIN: process.execPath,
          FAKE_SERVER: fileURLToPath(
            new URL("./services/fake-app-server.ts", import.meta.url),
          ),
          TRACE_FILE: trace,
          ONEPM_AGENT_KEY: key,
          ONEPM_URL: baseUrl,
        },
      },
    );
    bridge.stderr?.on("data", (chunk) => {
      logs += chunk;
    });
    await waitFor(() => socket && logs.includes("connected"), "agent socket");
  };
  const methods = () => readFileSync(trace, "utf8").trim().split("\n");
  event("mention", "skip historical request");
  await start();
  event("mention", "untrusted", "outsider");
  event("comment", "no mention");
  event("mention", "self", "bot");
  event("mention", "first request");
  wake();
  await waitFor(
    () => busy.length && methods().includes("turn/start"),
    "first turn",
  );
  event("comment", "@bot follow up " + key);
  wake();
  await waitFor(() => logs.includes("will be retried"), "failed comment");
  assert.deepEqual(busy, [
    { taskId: "task", busy: true },
    { taskId: "task", busy: false },
  ]);
  assert.equal(
    JSON.parse(readFileSync(join(dir, "dropped.json"), "utf8"))[0].userId,
    "outsider",
  );
  assert.match(comments[0], /OnePM taskId: task/);
  assert.match(comments[0], /follow up \[redacted\]/);
  assert.ok(!logs.includes(key));
  await stop();
  available = true;
  logs = "";
  await start();
  await waitFor(() => comments.length === 2, "pending comment", 35000);
  assert.equal(comments[1], comments[0]);
  assert.equal(methods().filter((method) => method === "turn/start").length, 1);
  event("assignment", "new assignment");
  event("comment", "@bot finish");
  wake();
  await waitFor(() => comments.length === 3, "second reply");
  assert.ok(methods().includes("thread/resume"));
  assert.match(comments[2], /OnePM taskId: task/);
  assert.match(comments[2], /@bot finish/);
  assert.equal(methods().filter((method) => method === "turn/steer").length, 2);
  assert.ok(requests.every(([, credential]) => credential === key));
});
