import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { connectAppServer } from "../../src/services/index.ts";

test(
  "resumes a thread, declines approval, steers a live turn and reads its final reply",
  { timeout: 5000 },
  async (t) => {
    const server = connectAppServer({
      command: process.execPath,
      args: [fileURLToPath(new URL("./fake-app-server.ts", import.meta.url))],
    });
    t.after(server.close);
    await server.ready;
    const threadId = await server.openThread(null);
    assert.equal(threadId, "thread-1");
    assert.equal(await server.openThread("previous-thread"), "previous-thread");
    const reply = server.startTurn(threadId, "OnePM assignment");
    while (!(await server.steer(threadId, "an additional comment")))
      await delay(10);
    assert.equal(await reply, "decline: an additional comment");
    assert.equal(await server.steer(threadId, "later"), false);
  },
);

test(
  "a timeout interrupts only the affected turn and leaves the server usable",
  { timeout: 5000 },
  async (t) => {
    const server = connectAppServer({
      command: process.execPath,
      args: [fileURLToPath(new URL("./fake-app-server.ts", import.meta.url))],
      turnTimeoutMs: 200,
    });
    t.after(server.close);
    await server.ready;
    // Turn deadlines run on a mocked clock, so a slow runner can't make the
    // second turn reach its own deadline: only the ticks below move time.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const started = (threadId: string, text: string) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      return {
        reply: server.startTurn(threadId, text, resolve),
        started: promise,
      };
    };
    const slow = started("slow", "first");
    const slowFailed = assert.rejects(slow.reply, /timed out/);
    await slow.started;
    t.mock.timers.tick(100);
    const other = started("other", "second");
    await other.started;
    // 200 ms after the first turn started, 100 ms after the second.
    t.mock.timers.tick(100);
    await slowFailed;
    assert.equal(server.isClosed(), false);
    assert.ok(await server.steer("other", "finish"));
    assert.match(await other.reply, /finish/);
  },
);

for (const method of ["thread/start", "thread/resume"]) {
  test(`refuses ${method} without the active OnePM profile`, async (t) => {
    const server = connectAppServer({
      command: process.execPath,
      args: [fileURLToPath(new URL("./fake-app-server.ts", import.meta.url))],
      env: { ...process.env, REJECT_PROFILE: method },
    });
    t.after(server.close);
    await server.ready;
    await assert.rejects(
      server.openThread(method === "thread/start" ? null : "existing"),
      /permission profile/,
    );
  });
}
