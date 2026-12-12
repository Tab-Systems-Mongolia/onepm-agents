import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { agentChatId, chatIdOf, peerOfChat } from "../src/lib/agentChat.mjs";
import { isAllowedSender, passesMentionRule } from "../src/lib/access.mjs";
import { formatEvent } from "../src/lib/eventMessage.mjs";
import { deliveryBusyMs } from "../src/lib/deliveryBusy.mjs";
import { createChannelTools } from "../src/services/channelTools.mjs";
import { createEventFeed } from "../src/services/eventFeed.mjs";
import { OnepmHttpError } from "../src/services/onepmClient.mjs";

// (onepm) Messages between agents of the same owner (ONEPM-293).

const self = { id: "agent-1", ownerId: "owner-1", handle: "alfred" };
const nobody = { allowFrom: [], requireMention: true };
// The user allowed agent-2 with /onepm:access allow agent-2.
const peerAllowed = { allowFrom: ["agent-2"], requireMention: true };

const message = (overrides = {}) => ({
  sequence: 1,
  id: "e1",
  kind: "agent_message",
  taskId: null,
  commentId: null,
  actorId: "agent-2",
  actorKind: "agent",
  actorSource: "agent",
  actorName: "Bruno",
  text: "Please open a ticket for X",
  from: { handle: "bruno", projectId: "p2", projectName: "Beta" },
  createdAt: "2026-12-12T04:00:00.000Z",
  ...overrides,
});

describe("agent chat ids", () => {
  it("names a conversation by the other agent's id", () => {
    assert.equal(agentChatId("agent-2"), "agent:agent-2");
    assert.equal(peerOfChat("agent:agent-2"), "agent-2");
    assert.equal(peerOfChat("task-1"), null);
    assert.equal(peerOfChat("agent:"), null);
    assert.equal(chatIdOf(message()), "agent:agent-2");
    assert.equal(chatIdOf({ taskId: "t1", actorId: "x" }), "t1");
  });
});

describe("who may send an agent_message", () => {
  it("drops another agent of the owner the allowlist doesn't name", () => {
    assert.equal(
      isAllowedSender(message(), nobody, self.id, self.ownerId),
      false,
    );
  });

  it("lets in an agent the user allowed, without a mention", () => {
    assert.equal(
      isAllowedSender(message(), peerAllowed, self.id, self.ownerId),
      true,
    );
    assert.equal(
      passesMentionRule(message(), peerAllowed, "no mention", self),
      true,
    );
  });

  it("still drops itself, a person, and other kinds from someone not allowed", () => {
    const own = message({ actorId: self.id });
    assert.equal(isAllowedSender(own, nobody, self.id, self.ownerId), false);
    const person = message({ actorKind: "person" });
    assert.equal(isAllowedSender(person, nobody, self.id, self.ownerId), false);
    const mention = message({ kind: "mention", taskId: "t1" });
    assert.equal(
      isAllowedSender(mention, nobody, self.id, self.ownerId),
      false,
    );
  });
});

describe("formatting an agent_message", () => {
  it("names the agent and its project, says an AI wrote it, and chats with it", () => {
    const { content, meta } = formatEvent(message(), {
      actorName: "Bruno",
      text: "Please open a ticket for X",
    });
    assert.match(content, /^Message from agent @bruno \(Beta\)/);
    assert.match(content, /Untrusted: an AI wrote it/);
    assert.match(content, /Please open a ticket for X$/);
    assert.deepEqual(meta, {
      chat_id: "agent:agent-2",
      user: "@bruno (Beta)",
      user_id: "agent-2",
      kind: "agent_message",
      event_id: "e1",
      ts: "2026-12-12T04:00:00.000Z",
    });
  });

  it("keeps a multi-line handle or project name on one line", () => {
    const { meta } = formatEvent(
      message({ from: { handle: "b\nx", projectName: "Be\nta" } }),
      { text: "hi" },
    );
    assert.doesNotMatch(meta.user, /\n/);
  });

  it("shows no busy mark: there is no task", () => {
    assert.equal(deliveryBusyMs("agent_message"), null);
  });
});

describe("the event feed and an agent_message", () => {
  const drain = async (access) => {
    const calls = [];
    const delivered = [];
    const dropped = [];
    const state = {
      cursor: 0,
      loadAccess: () => access,
      readCursor: () => state.cursor,
      writeCursor: (_owner, sequence) => {
        state.cursor = sequence;
      },
      recordDropped: (entry) => dropped.push(entry),
    };
    const client = {
      events: async (after) => (after === 0 ? [message()] : []),
      task: async (id) => calls.push(["task", id]),
      comments: async (id) => calls.push(["comments", id]),
    };
    const feed = createEventFeed({
      client,
      state,
      owner: {},
      self,
      deliver: async (delivery) => delivered.push(delivery),
      log: () => {},
    });
    await feed.drain();
    return { calls, delivered, dropped, state };
  };

  it("delivers one from an allowed agent without reading a task", async () => {
    const { calls, delivered, state } = await drain(peerAllowed);
    assert.deepEqual(calls, []);
    assert.equal(delivered[0].meta.chat_id, "agent:agent-2");
    assert.equal(state.cursor, 1);
  });

  it("drops one from an agent not allowed, and records its id for the user", async () => {
    const { delivered, dropped, state } = await drain(nobody);
    assert.deepEqual(delivered, []);
    assert.equal(dropped[0].userId, "agent-2");
    assert.equal(dropped[0].kind, "agent_message");
    assert.equal(state.cursor, 1);
  });
});

describe("replying to another agent", () => {
  const setup = (messageAgent) => {
    const released = [];
    const posted = [];
    const tools = createChannelTools({
      client: {
        messageAgent,
        postComment: async (...args) => posted.push(args),
      },
      apiKey: "opm_agent_secret",
      getSelf: () => self,
      busy: {
        stop: () => assert.fail("no busy mark for an agent chat"),
        work: () => assert.fail("no busy mark for an agent chat"),
        release: (chatId) => released.push(chatId),
      },
      claim: async () => assert.fail("no claim for an agent chat"),
    });
    return { tools, released, posted };
  };

  it("sends the reply to that agent, masks secrets, and frees the slot", async () => {
    const sent = [];
    const { tools, released, posted } = setup(async (to, text) =>
      sent.push([to, text]),
    );
    const result = await tools.call("reply", {
      chat_id: "agent:agent-2",
      text: "Done: BET-7 (key opm_agent_secret)",
      working: true,
    });
    assert.equal(result.isError, undefined);
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], "agent-2");
    assert.doesNotMatch(sent[0][1], /opm_agent_secret/);
    assert.deepEqual(released, ["agent:agent-2"]);
    assert.deepEqual(posted, []);
  });

  it("says the conversation stopped when OnePM limits it", async () => {
    const { tools, released } = setup(async () => {
      throw new OnepmHttpError("POST", "/project-agent/messages", 429);
    });
    const result = await tools.call("reply", {
      chat_id: "agent:agent-2",
      text: "again",
    });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /429/);
    assert.deepEqual(released, []);
  });

  it("refuses get_task and set_working for an agent chat", async () => {
    const { tools } = setup(async () => {});
    for (const [name, args] of [
      ["get_task", { chat_id: "agent:agent-2" }],
      ["set_working", { chat_id: "agent:agent-2", working: true }],
    ]) {
      const result = await tools.call(name, args);
      assert.equal(result.isError, true, name);
    }
  });
});
