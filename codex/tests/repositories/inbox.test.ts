import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createInbox } from "../../src/repositories/index.ts";

test("persists event deduplication, threads and unsent replies across restarts", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "onepm-codex-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const event = { sequence: 14, chatId: "task-1", content: "hello" };
  const first = createInbox(dir);
  first.enqueue(event);
  first.remember(event.chatId, "thread-1");
  const restarted = createInbox(dir);
  restarted.enqueue(event);
  assert.deepEqual(restarted.events(), [event]);
  assert.equal(restarted.thread(event.chatId), "thread-1");
  restarted.finish(event.chatId, new Set([event.sequence]), ["reply"]);
  const final = createInbox(dir);
  assert.deepEqual(final.events(), []);
  assert.deepEqual(final.replies(), [{ chatId: event.chatId, text: "reply" }]);
});

test("restarting after a turn and steer leaves only untouched events eligible for delivery", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "onepm-in-flight-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inbox = createInbox(dir);
  for (const sequence of [1, 2, 3])
    inbox.enqueue({ sequence, chatId: "task", content: "do work" });
  inbox.enqueue({ sequence: 4, chatId: "agent:peer", content: "hello" });
  inbox.markInFlight(4, true);
  inbox.markInFlight(1, true);
  inbox.markInFlight(2, true);
  const restarted = createInbox(dir);
  assert.deepEqual(
    restarted.events().map((event) => event.sequence),
    [3],
  );
  assert.equal(restarted.replies().length, 1);
  assert.match(restarted.replies()[0].text, /partial changes/);
  assert.deepEqual(createInbox(dir).replies(), restarted.replies());
});

test("task reports survive delivery, omit peer chats and stop at ten entries", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "onepm-reports-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const notifications: string[] = [];
  const inbox = createInbox(dir, (report) => notifications.push(report.ticket));
  for (let sequence = 1; sequence <= 12; sequence++) {
    const chatId = sequence === 12 ? "agent:other" : "task";
    inbox.enqueue({
      sequence,
      chatId,
      taskKey: "MFP-" + sequence,
      content: "raw request",
    });
    inbox.finish(chatId, new Set([sequence]), ["masked outcome"]);
    inbox.acknowledgeReply(inbox.replies()[0]);
  }
  await Promise.resolve();
  assert.equal(notifications.length, 11);
  const restored = createInbox(dir);
  assert.equal(restored.reports().length, 10);
  assert.equal(restored.reports()[0].ticket, "MFP-2");
  assert.equal(restored.reports().at(-1)?.ticket, "MFP-11");
  assert.ok(
    restored.reports().every((report) => report.outcome === "masked outcome"),
  );
  assert.deepEqual(restored.replies(), []);
});
