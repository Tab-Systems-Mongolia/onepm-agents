import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createEventFeed } from "../src/services/eventFeed.mjs";
import { OnepmHttpError } from "../src/services/onepmClient.mjs";

const self = {
  id: "agent-1",
  ownerId: "owner-1",
  handle: "claudeagent",
  projectSlug: "onepm",
};
const owner = { url: "https://pm.example.com", agentId: "agent-1" };

const memoryState = (access, cursor = null) => {
  const state = {
    cursor,
    dropped: [],
    loadAccess: () => access,
    readCursor: () => state.cursor,
    writeCursor: (_owner, sequence) => {
      state.cursor = sequence;
    },
    recordDropped: (entry) => state.dropped.push(entry),
  };
  return state;
};

const fakeClient = (events, { task, comments } = {}) => {
  const calls = [];
  return {
    calls,
    events: async (after) => {
      calls.push(["events", after]);
      return events
        .filter((event) => after === null || event.sequence > after)
        .slice(0, 2);
    },
    task: async (taskId) => {
      calls.push(["task", taskId]);
      if (!task) throw new OnepmHttpError("GET", "/task", 404);
      if (task instanceof Error) throw task;
      return task;
    },
    comments: async (taskId) => {
      calls.push(["comments", taskId]);
      return comments ?? [];
    },
  };
};

const event = (sequence, overrides = {}) => ({
  sequence,
  id: `e${sequence}`,
  kind: "mention",
  taskId: "t1",
  commentId: `c${sequence}`,
  actorId: "owner-1",
  actorSource: "browser",
  ...overrides,
});

const run = async ({ events, access, cursor = 0, task, comments, admits }) => {
  const state = memoryState(access, cursor);
  const client = fakeClient(events, { task, comments });
  const delivered = [];
  const feed = createEventFeed({
    client,
    state,
    owner,
    self,
    deliver: async (message) => delivered.push(message),
    admits,
    log: () => {},
  });
  await feed.drain();
  return { state, client, delivered, feed };
};

describe("createEventFeed", () => {
  const allowed = { allowFrom: ["owner-1"], requireMention: true };

  it("holds a task's event while admits refuses it, without moving the cursor past it", async () => {
    const busyTasks = new Set(["t1"]);
    const { delivered, state, client } = await run({
      access: allowed,
      events: [
        event(1, { taskId: "t1" }),
        event(2, { taskId: "t2" }),
        event(3, { taskId: "t1" }),
      ],
      admits: (held) => busyTasks.has(held.taskId),
    });
    assert.deepEqual(
      delivered.map(({ meta }) => meta.chat_id),
      ["t1"],
    );
    assert.equal(state.cursor, 1);
    // Nothing about the held event is read until it can be delivered.
    assert.ok(!client.calls.some(([, id]) => id === "t2"));
  });

  it("delivers allowed events with the server's details and moves the cursor", async () => {
    const { delivered, state, client } = await run({
      access: allowed,
      events: [
        event(1, {
          actorName: "Owner",
          taskTitle: "Fix login",
          taskKey: "ONEPM-3",
          text: "please look",
        }),
        event(2, { kind: "finished", commentId: null }),
        event(3, {
          kind: "assignment",
          commentId: null,
          actorName: "Owner",
          taskTitle: "T",
          taskKey: "ONEPM-4",
          text: null,
        }),
      ],
    });
    assert.deepEqual(
      delivered.map(({ meta }) => [meta.event_id, meta.task_key, meta.user]),
      [
        ["e1", "ONEPM-3", "Owner"],
        ["e3", "ONEPM-4", "Owner"],
      ],
    );
    assert.equal(state.cursor, 3);
    assert.equal(
      client.calls.some(([name]) => name !== "events"),
      false,
    );
  });

  it("drops senders not on the list and remembers them", async () => {
    const { delivered, state } = await run({
      access: allowed,
      events: [event(1, { actorId: "stranger", actorName: "Stranger" })],
    });
    assert.equal(delivered.length, 0);
    assert.equal(state.cursor, 1);
    assert.equal(state.dropped[0].userId, "stranger");
  });

  // ONEPM-202: the owner's place on the list is for the owner in person.
  it("drops another agent's event that an older server named as the owner", async () => {
    const { delivered, state } = await run({
      access: allowed,
      events: [
        event(1, {
          kind: "assignment",
          commentId: null,
          actorId: "owner-1",
          actorSource: "agent",
        }),
        event(2, {
          kind: "assignment",
          commentId: null,
          actorId: "owner-1",
          actorSource: "agent",
          actorKind: "agent",
        }),
      ],
    });
    assert.equal(delivered.length, 0);
    assert.equal(state.cursor, 2);
  });

  it("delivers the owner's own event, and another agent's only when listed", async () => {
    const { delivered } = await run({
      access: { allowFrom: ["owner-1", "agent-2"], requireMention: false },
      events: [
        event(1, { kind: "assignment", commentId: null, actorKind: "person" }),
        event(2, {
          kind: "assignment",
          commentId: null,
          actorId: "agent-2",
          actorSource: "agent",
          actorKind: "agent",
        }),
        event(3, {
          kind: "assignment",
          commentId: null,
          actorId: "agent-3",
          actorSource: "agent",
          actorKind: "agent",
        }),
      ],
    });
    assert.deepEqual(
      delivered.map(({ meta }) => meta.event_id),
      ["e1", "e2"],
    );
  });

  it("drops everything with an empty allowlist", async () => {
    const { delivered } = await run({
      access: { allowFrom: [], requireMention: true },
      events: [event(1), event(2)],
    });
    assert.equal(delivered.length, 0);
  });

  it("delivers trigger events with an empty allowlist and skips unknown kinds", async () => {
    const { delivered, state } = await run({
      access: { allowFrom: [], requireMention: true },
      events: [
        event(1, {
          kind: "pull_request",
          commentId: null,
          actorId: null,
          actorSource: "trigger",
          taskKey: "ONEPM-7",
          taskTitle: "Fix login",
          pullRequest: {
            action: "merged",
            url: "https://github.com/acme/repo/pull/5",
            number: 5,
            title: null,
            repository: "acme/repo",
            branch: null,
          },
        }),
        event(2, { kind: "review_requested", actorSource: "trigger" }),
      ],
    });
    assert.deepEqual(
      delivered.map(({ content }) => content),
      [
        "[ONEPM-7] Fix login\nPull request #5 (acme/repo) was merged.\nhttps://github.com/acme/repo/pull/5",
      ],
    );
    assert.equal(delivered[0].meta.user, "OnePM");
    assert.equal(state.cursor, 2);
  });

  it("reads the task and comment when an older server leaves them out", async () => {
    const { delivered } = await run({
      access: allowed,
      events: [event(1)],
      task: { title: "Fix login", number: 7 },
      comments: [{ id: "c1", content: "hi there", user: { name: "Owner" } }],
    });
    assert.equal(
      delivered[0].content,
      "[ONEPM-7] Fix login\nOwner mentioned you:\n\nhi there",
    );
  });

  it("applies requireMention to plain comments", async () => {
    const comment = (sequence, text) =>
      event(sequence, {
        kind: "comment",
        actorName: "Owner",
        taskTitle: "T",
        taskKey: "ONEPM-1",
        text,
      });
    const events = [
      comment(1, "no mention"),
      comment(2, "@claudeagent can you"),
    ];
    const strict = await run({ access: allowed, events });
    assert.deepEqual(
      strict.delivered.map(({ meta }) => meta.event_id),
      ["e2"],
    );
    const open = await run({
      access: { ...allowed, requireMention: false },
      events,
    });
    assert.deepEqual(
      open.delivered.map(({ meta }) => meta.event_id),
      ["e1", "e2"],
    );
  });

  it("keeps the cursor on a failed delivery", async () => {
    const state = memoryState(allowed, 0);
    const feed = createEventFeed({
      client: fakeClient([
        event(1, { taskTitle: "T", taskKey: "K-1", actorName: "O", text: "x" }),
      ]),
      state,
      owner,
      self,
      deliver: async () => {
        throw new Error("transport closed");
      },
      log: () => {},
    });
    await feed.drain();
    assert.equal(state.cursor, 0);
  });

  it("skips history on the first start", async () => {
    const state = memoryState(allowed, null);
    const feed = createEventFeed({
      client: fakeClient([event(1), event(2), event(3)]),
      state,
      owner,
      self,
      deliver: async () => assert.fail("nothing is delivered"),
      log: () => {},
    });
    await feed.skipHistory();
    assert.equal(state.cursor, 3);
    await feed.drain();
  });
});

describe("createEventFeed seen reaction (ONEPM-318)", () => {
  const allowed = { allowFrom: ["owner-1"], requireMention: false };
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  const feedWith = (events, react, access = allowed) => {
    const client = { ...fakeClient(events), react };
    const state = memoryState(access, 0);
    const delivered = [];
    const logged = [];
    const feed = createEventFeed({
      client,
      state,
      owner,
      self,
      deliver: async (message) => delivered.push(message),
      log: (line) => logged.push(line),
    });
    return { feed, state, delivered, logged };
  };

  it("reacts 👀 on a delivered mention or comment, and nothing else", async () => {
    const reacted = [];
    const { feed } = feedWith(
      [
        event(1, { text: "hi" }),
        event(2, { kind: "comment", text: "on your task" }),
        event(3, { kind: "assignment", commentId: null }),
        event(4, { kind: "agent_message", commentId: "c4", text: "x" }),
      ],
      async (commentId, emoji) => reacted.push([commentId, emoji]),
    );
    await feed.drain();
    await settle();
    assert.deepEqual(reacted, [
      ["c1", "👀"],
      ["c2", "👀"],
    ]);
  });

  it("doesn't react on a dropped event", async () => {
    const reacted = [];
    const { feed, delivered } = feedWith(
      [event(1, { actorId: "stranger", text: "hi" })],
      async (commentId) => reacted.push(commentId),
    );
    await feed.drain();
    await settle();
    assert.equal(delivered.length, 0);
    assert.deepEqual(reacted, []);
  });

  it("keeps delivering when the reaction fails", async () => {
    const { feed, state, delivered, logged } = feedWith(
      [event(1, { text: "a" }), event(2, { text: "b" })],
      async () => {
        throw new Error("PUT /comment-reaction/c1: HTTP 403");
      },
    );
    await feed.drain();
    await settle();
    assert.equal(delivered.length, 2);
    assert.equal(state.cursor, 2);
    assert.ok(
      logged.some((line) => line.startsWith("couldn't react on comment c1")),
    );
  });

  it("doesn't wait for the reaction before the next event", async () => {
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const { feed, delivered } = feedWith(
      [event(1, { text: "a" }), event(2, { text: "b" })],
      () => pending,
    );
    await feed.drain();
    assert.equal(delivered.length, 2);
    release();
  });
});

describe("comments without a mention", () => {
  const access = { allowFrom: ["owner-1"], requireMention: true };
  const comment = event(1, {
    kind: "comment",
    text: "please check this",
    actorName: "Sura",
    taskTitle: "Title",
    taskKey: "ONEPM-1",
  });

  it("arrive on a task assigned to the agent", async () => {
    const { delivered, state } = await run({
      events: [comment],
      access,
      task: { title: "Title", number: 1, assigneeId: "agent-1" },
    });
    assert.equal(delivered.length, 1);
    assert.equal(state.cursor, 1);
  });

  it("are dropped on a task the agent only took part in, or can't read", async () => {
    for (const task of [
      { title: "Title", number: 1, assigneeId: "someone" },
      { title: "Title", number: 1, assigneeId: null },
      undefined,
    ]) {
      const { delivered, state } = await run({
        events: [comment],
        access,
        task,
      });
      assert.equal(delivered.length, 0);
      assert.equal(state.cursor, 1);
    }
  });

  it("still need a sender on the allowlist", async () => {
    const { delivered, client } = await run({
      events: [{ ...comment, actorId: "stranger" }],
      access,
      task: { title: "Title", number: 1, assigneeId: "agent-1" },
    });
    assert.equal(delivered.length, 0);
    assert.equal(
      client.calls.some(([name]) => name === "task"),
      false,
    );
  });

  it("are tried again when OnePM can't answer", async () => {
    const { delivered, state } = await run({
      events: [comment],
      access,
      task: new OnepmHttpError("GET", "/task", 503),
    });
    assert.equal(delivered.length, 0);
    assert.equal(state.cursor, 0);
  });
});
