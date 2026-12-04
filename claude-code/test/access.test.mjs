import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  borrowsOwner,
  isAllowedSender,
  isDeliverableKind,
  mentionsAgent,
  normalizeAccess,
  passesMentionRule,
} from "../src/lib/access.mjs";

const self = { id: "agent-1", handle: "claudeagent" };
const event = (overrides = {}) => ({
  id: "e1",
  sequence: 1,
  kind: "mention",
  taskId: "t1",
  commentId: "c1",
  actorId: "owner-1",
  actorSource: "browser",
  ...overrides,
});

describe("normalizeAccess", () => {
  it("defaults to nobody allowed and mentions required", () => {
    assert.deepEqual(normalizeAccess(null), {
      allowFrom: [],
      requireMention: true,
    });
    assert.deepEqual(normalizeAccess([]), {
      allowFrom: [],
      requireMention: true,
    });
    assert.deepEqual(normalizeAccess({}), {
      allowFrom: [],
      requireMention: true,
    });
  });

  it("keeps string ids only and turns mentions off only when false", () => {
    assert.deepEqual(
      normalizeAccess({ allowFrom: [" a ", 3, "", "b"], requireMention: "no" }),
      { allowFrom: ["a", "b"], requireMention: true },
    );
    assert.equal(
      normalizeAccess({ requireMention: false }).requireMention,
      false,
    );
  });
});

describe("isAllowedSender", () => {
  const access = { allowFrom: ["owner-1"], requireMention: true };

  it("lets only listed senders through", () => {
    assert.equal(isAllowedSender(event(), access, self.id), true);
    assert.equal(
      isAllowedSender(event({ actorId: "other" }), access, self.id),
      false,
    );
  });

  it("drops everything when the list is empty", () => {
    assert.equal(isAllowedSender(event(), normalizeAccess({}), self.id), false);
  });

  it("drops events without an actor and the agent's own", () => {
    assert.equal(
      isAllowedSender(event({ actorId: null }), access, self.id),
      false,
    );
    const listedSelf = { allowFrom: ["agent-1"], requireMention: true };
    assert.equal(
      isAllowedSender(event({ actorId: "agent-1" }), listedSelf, self.id),
      false,
    );
  });
});

describe("isDeliverableKind", () => {
  it("ignores finished and unassigned", () => {
    for (const kind of ["mention", "assignment", "comment"])
      assert.equal(isDeliverableKind(kind), true);
    for (const kind of ["finished", "unassigned", "other"])
      assert.equal(isDeliverableKind(kind), false);
  });
});

describe("passesMentionRule", () => {
  const strict = { allowFrom: ["owner-1"], requireMention: true };
  const open = { allowFrom: ["owner-1"], requireMention: false };

  it("with requireMention, delivers mentions and assignments", () => {
    assert.equal(
      passesMentionRule(event({ kind: "mention" }), strict, null, self),
      true,
    );
    assert.equal(
      passesMentionRule(event({ kind: "assignment" }), strict, null, self),
      true,
    );
  });

  it("with requireMention, delivers a comment only when it mentions the agent", () => {
    const comment = event({ kind: "comment" });
    assert.equal(passesMentionRule(comment, strict, "looks good", self), false);
    assert.equal(
      passesMentionRule(
        comment,
        strict,
        '<kaneo-mention id="agent-1" label="claudeagent"></kaneo-mention> look',
        self,
      ),
      true,
    );
    assert.equal(
      passesMentionRule(comment, strict, "hey @ClaudeAgent please", self),
      true,
    );
  });

  it("without requireMention, delivers every comment", () => {
    assert.equal(
      passesMentionRule(event({ kind: "comment" }), open, "looks good", self),
      true,
    );
  });
});

describe("mentionsAgent", () => {
  it("doesn't match a longer handle or an email", () => {
    assert.equal(mentionsAgent("@claudeagent2 hi", self), false);
    assert.equal(mentionsAgent("mail me@claudeagent", self), false);
    assert.equal(mentionsAgent(null, self), false);
  });
});

describe("trigger events", () => {
  const trigger = event({
    kind: "status",
    commentId: null,
    actorId: "someone-else",
    actorSource: "trigger",
  });
  const access = { allowFrom: [], requireMention: true };

  it("reach the agent whoever caused them", () => {
    assert.equal(isDeliverableKind("status"), true);
    assert.equal(isDeliverableKind("pull_request"), true);
    assert.equal(isDeliverableKind("reassigned"), true);
    const reassigned = { ...trigger, kind: "reassigned" };
    assert.equal(isAllowedSender(reassigned, access, self.id), true);
    assert.equal(passesMentionRule(reassigned, access, null, self), true);
    assert.equal(isAllowedSender(trigger, access, self.id), true);
    assert.equal(
      isAllowedSender({ ...trigger, actorId: null }, access, self.id),
      true,
    );
    assert.equal(passesMentionRule(trigger, access, null, self), true);
  });

  it("only when OnePM marked them as a trigger", () => {
    assert.equal(
      isAllowedSender({ ...trigger, actorSource: "browser" }, access, self.id),
      false,
    );
    assert.equal(
      isAllowedSender(
        { ...trigger, kind: "comment", commentId: "c1" },
        access,
        self.id,
      ),
      false,
    );
  });
});

describe("borrowsOwner", () => {
  const owner = "owner-1";

  it("catches another agent named as the owner, old server or new", () => {
    assert.equal(
      borrowsOwner({ actorId: owner, actorSource: "agent" }, owner),
      true,
    );
    assert.equal(
      borrowsOwner(
        { actorId: owner, actorSource: "agent", actorKind: "agent" },
        owner,
      ),
      true,
    );
  });

  it("leaves the owner in person, and anyone else, alone", () => {
    assert.equal(
      borrowsOwner({ actorId: owner, actorSource: "browser" }, owner),
      false,
    );
    assert.equal(
      borrowsOwner(
        { actorId: owner, actorSource: "api_key", actorKind: "person" },
        owner,
      ),
      false,
    );
    assert.equal(
      borrowsOwner({ actorId: "agent-2", actorSource: "agent" }, owner),
      false,
    );
    assert.equal(
      borrowsOwner({ actorId: owner, actorSource: "agent" }, null),
      false,
    );
  });

  it("keeps the owner out when an agent borrows their place", () => {
    const access = { allowFrom: [owner], requireMention: false };
    assert.equal(
      isAllowedSender(
        { kind: "assignment", actorId: owner, actorSource: "agent" },
        access,
        self.id,
        owner,
      ),
      false,
    );
  });
});
