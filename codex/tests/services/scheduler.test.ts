import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createInbox } from "../../src/repositories/index.ts";
import { JobRefusal } from "../../src/lib/index.ts";
import { createScheduler } from "../../src/services/index.ts";

test(
  "starts at three, resizes without cancelling active turns and routes masked replies",
  { timeout: 5000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "onepm-codex-scheduler-"));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const inbox = createInbox(dir);
    const turns: Array<{ thread: string; reply: (text: string) => void }> = [];
    const comments: [string, string][] = [];
    const messages: [string, string][] = [];
    const busy = new Set();
    const secret = "onepm-test-credential-789";
    let threadCount = 0;
    const server = {
      openThread: async (prior: string | null) =>
        prior ?? String(++threadCount),
      startTurn: async (thread: string) =>
        new Promise<string>((reply) => turns.push({ thread, reply })),
      steer: async () => false,
    };
    const scheduler = createScheduler({
      canDeliver: () => true,
      inbox,
      getServer: async () => server,
      client: {
        postComment: async (...comment) => comments.push(comment),
        messageAgent: async (...message) => messages.push(message),
      },
      busy: {
        typingFor: (chatId) => ({
          start: async () => busy.add(chatId),
          stop: async () => busy.delete(chatId),
          keepaliveIntervalMs: 15_000,
        }),
      },
      secrets: [secret],
      log: assert.fail,
    });
    t.after(() => {
      scheduler.stop();
      for (const turn of turns) turn.reply("");
    });
    for (let index = 1; index <= 6; ++index) {
      inbox.enqueue({
        sequence: index,
        chatId: index === 6 ? "agent:peer" : `task-${index}`,
        content: "hello",
      });
    }
    scheduler.wake();
    while (turns.length < 3) await delay(10);
    assert.equal(turns.length, 3);
    scheduler.setLimit(6);
    scheduler.wake();
    await delay(10);
    assert.equal(turns.length, 3);
    scheduler.setLimit(5);
    while (turns.length < 5) await delay(10);
    assert.equal(turns.length, 5);
    assert.equal(busy.size, 5);
    scheduler.setLimit(2);
    turns[0].reply(`A reply mentioning ${secret}`);
    while (busy.size > 4) await delay(10);
    assert.equal(turns.length, 5);
    turns[1].reply("finished");
    turns[2].reply("finished");
    while (busy.size > 2) await delay(10);
    assert.equal(turns.length, 5);
    turns[3].reply("finished");
    while (turns.length < 6) await delay(10);
    assert.equal(busy.size, 1);
    assert.equal(comments[0][0], "task-1");
    assert.ok(!comments[0][1].includes(secret));
    turns[5].reply("I can help");
    while (!messages.length) await delay(10);
    assert.deepEqual(messages, [["peer", "I can help"]]);
  },
);

test("a rate-limited destination backs off independently and failed turns get a reply", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "onepm-delivery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inbox = createInbox(dir);
  inbox.finish("slow", new Set(), ["part one", "part two"]);
  inbox.finish("invalid", new Set(), ["rejected"]);
  inbox.enqueue({ sequence: 1, chatId: "other", content: "hello" });
  const calls: [string, string][] = [];
  const scheduler = createScheduler({
    canDeliver: () => true,
    inbox,
    busy: { typingFor: () => null },
    getServer: async () => {
      throw new Error("disconnected");
    },
    client: {
      messageAgent: async () => assert.fail("Unexpected agent message"),
      postComment: async (chatId, text) => {
        calls.push([chatId, text]);
        if (chatId === "slow")
          throw Object.assign(new Error(), { status: 429 });
        if (chatId === "invalid")
          throw Object.assign(new Error(), { status: 400 });
      },
    },
    log: () => {},
  });
  t.after(scheduler.stop);
  scheduler.wake();
  await delay(20);
  scheduler.wake();
  await delay(20);
  assert.equal(calls.filter(([id]) => id === "slow").length, 1);
  assert.match(calls.find(([id]) => id === "other")?.[1] ?? "", /retry/);
  assert.deepEqual(
    inbox.replies().map((reply) => reply.text),
    ["part one", "part two"],
  );
  assert.ok((inbox.replies()[0].retryAt ?? 0) > Date.now());
});

test("failed peer turns do not send automatic replies", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "onepm-peer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inbox = createInbox(dir);
  inbox.enqueue({ sequence: 1, chatId: "agent:other", content: "hello" });
  const sent: string[] = [];
  const scheduler = createScheduler({
    canDeliver: () => true,
    inbox,
    getServer: async () => {
      throw new Error("failed");
    },
    client: {
      messageAgent: async (_, text) => sent.push(text),
      postComment: async (_, text) => sent.push(text),
    },
    busy: { typingFor: () => null },
    log: () => {},
  });
  t.after(scheduler.stop);
  scheduler.wake();
  await delay(20);
  assert.deepEqual(inbox.events(), []);
  assert.deepEqual(inbox.replies(), []);
  assert.deepEqual(sent, []);
});

test("a delayed follow-up blocks only its own conversation and stop cancels pending startup", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "onepm-scheduler-"));
  const inbox = createInbox(dir);
  const started: string[] = [];
  const steered: string[] = [];
  const followUp = Promise.withResolvers<boolean>();
  const opening = Promise.withResolvers<string>();
  const reply = Promise.withResolvers<string>();
  let threads = 0;
  const scheduler = createScheduler({
    canDeliver: () => true,
    inbox,
    getServer: async () => ({
      openThread: async () =>
        ++threads === 3 ? opening.promise : String(threads),
      startTurn: async (_, content) => {
        started.push(content);
        return reply.promise;
      },
      steer: async (_, content) => {
        steered.push(content);
        return followUp.promise;
      },
    }),
    busy: { typingFor: () => null },
    client: { postComment: assert.fail, messageAgent: assert.fail },
    secrets: [],
    log: assert.fail,
  });
  t.after(() => {
    scheduler.stop();
    reply.resolve("done");
    rmSync(dir, { recursive: true, force: true });
  });
  inbox.enqueue({ sequence: 1, chatId: "a", content: "first" });
  scheduler.wake();
  await delay(0);
  inbox.enqueue({ sequence: 2, chatId: "a", content: "second" });
  inbox.enqueue({ sequence: 3, chatId: "a", content: "third" });
  inbox.enqueue({ sequence: 4, chatId: "b", content: "independent" });
  inbox.enqueue({ sequence: 5, chatId: "c", content: "late" });
  scheduler.wake();
  await delay(0);
  assert.deepEqual(started, ["first", "independent"]);
  assert.deepEqual(steered, ["second"]);
  followUp.resolve(true);
  await delay(0);
  assert.deepEqual(steered, ["second", "third"]);
  scheduler.stop();
  opening.resolve("late");
  await delay(0);
  assert.deepEqual(started, ["first", "independent"]);
  assert.equal(inbox.thread("c"), null);
});

test("revoking access skips queued turns, pending startup and follow-ups", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "onepm-revoke-"));
  const inbox = createInbox(dir);
  const opening = Promise.withResolvers<string>();
  const reply = Promise.withResolvers<string>();
  const received: string[] = [];
  let allowed = true;
  let threads = 0;
  const scheduler = createScheduler({
    inbox,
    canDeliver: () => allowed,
    getServer: async () => ({
      openThread: async () => (++threads === 2 ? opening.promise : "first"),
      startTurn: async (_, content) => {
        received.push(content);
        return reply.promise;
      },
      steer: async (_, content) => {
        received.push(content);
        return true;
      },
    }),
    client: { postComment: assert.fail, messageAgent: assert.fail },
    busy: { typingFor: () => null },
    log: () => {},
  });
  t.after(() => {
    scheduler.stop();
    reply.resolve("done");
    rmSync(dir, { recursive: true, force: true });
  });
  scheduler.setLimit(2);
  inbox.enqueue({ sequence: 1, chatId: "a", content: "started" });
  inbox.enqueue({ sequence: 2, chatId: "b", content: "opening" });
  inbox.enqueue({ sequence: 3, chatId: "c", content: "queued" });
  scheduler.wake();
  await delay(0);
  inbox.enqueue({ sequence: 4, chatId: "a", content: "follow-up" });
  allowed = false;
  scheduler.wake();
  opening.resolve("second");
  await delay(0);
  assert.deepEqual(received, ["started"]);
  assert.deepEqual(
    inbox.events().map((event) => event.sequence),
    [1],
  );
  assert.equal(inbox.replies().length, 0);
});

test(
  "isolates repository work and reports the host's draft URL only on completion",
  { timeout: 3000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "onepm-pr-"));
    const inbox = createInbox(dir);
    const replies: string[] = [];
    let published = 0;
    const scheduler = createScheduler({
      inbox,
      canDeliver: () => true,
      prepareJob: async () => ({
        cwd: dir,
        publish: async (allowed) => {
          assert.ok(allowed());
          published++;
          return "https://github.com/owner/repo/pull/4";
        },
      }),
      getServer: async () => ({
        openThread: async (prior, cwd) => {
          assert.equal(prior, null);
          assert.equal(cwd, dir);
          return "isolated";
        },
        startTurn: async (_, text) => text,
        steer: async () => false,
      }),
      busy: { typingFor: () => null },
      client: {
        postComment: async (_, text) => replies.push(text),
        messageAgent: async () => assert.fail(),
      },
      log: assert.fail,
    });
    t.after(() => {
      scheduler.stop();
      rmSync(dir, { recursive: true, force: true });
    });
    inbox.enqueue({ chatId: "task", sequence: 1, content: "failed tests" });
    inbox.enqueue({
      chatId: "task",
      sequence: 2,
      content: "Passed\nREADY_FOR_PR",
    });
    scheduler.wake();
    while (replies.length < 2) await delay(10);
    assert.equal(published, 1);
    assert.deepEqual(replies, [
      "failed tests",
      "Passed\nDraft PR: https://github.com/owner/repo/pull/4",
    ]);
  },
);

test(
  "job events wait for their own turn, run setup first and post refusals",
  { timeout: 5000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "onepm-codex-job-events-"));
    const inbox = createInbox(dir);
    const steps: string[] = [];
    const replies: string[] = [];
    let finishFirst = () => {};
    const scheduler = createScheduler({
      inbox,
      canDeliver: () => true,
      needsJob: ({ content }) => content !== "chat",
      prepareJob: async ({ content }) => {
        if (content === "chat") return;
        if (content === "refused") throw new JobRefusal("Not allowed here.");
        return {
          cwd: dir,
          context: "Continue PR 4.",
          label: "Updated PR: ",
          setup: async (exec) => {
            steps.push("setup " + (await exec(["x"], dir, 1)).exitCode);
            if (content === "bad setup") throw new JobRefusal("Setup failed.");
          },
          publish: async () => "https://github.com/owner/repo/pull/4",
        };
      },
      getServer: async () => ({
        openThread: async () => "thread",
        exec: async () => ({ exitCode: 0 }),
        startTurn: async (_, text) => {
          steps.push(text);
          if (text !== "chat") return "Done\nREADY_FOR_PR";
          await new Promise<void>((resolve) => (finishFirst = resolve));
          return "chatted";
        },
        steer: async () => assert.fail("a job must not join a running turn"),
      }),
      busy: { typingFor: () => null },
      client: {
        postComment: async (_, text) => replies.push(text),
        messageAgent: async () => assert.fail(),
      },
      log: () => {},
    });
    t.after(() => {
      scheduler.stop();
      rmSync(dir, { recursive: true, force: true });
    });
    for (const [index, content] of [
      "chat",
      "job",
      "refused",
      "bad setup",
    ].entries())
      inbox.enqueue({ chatId: "task", sequence: index + 1, content });
    scheduler.wake();
    while (!steps.length) await delay(5);
    scheduler.wake();
    finishFirst();
    while (replies.length < 4) await delay(10);
    assert.deepEqual(steps, [
      "chat",
      "setup 0",
      "Continue PR 4.\n\njob",
      "setup 0",
    ]);
    assert.deepEqual(replies, [
      "chatted",
      "Done\nUpdated PR: https://github.com/owner/repo/pull/4",
      "Not allowed here.",
      "Setup failed.",
    ]);
  },
);
