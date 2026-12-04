import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { OnepmHttpError } from "../src/services/onepmClient.mjs";
import { createTaskClaim } from "../src/services/taskClaim.mjs";

const setup = (answer) => {
  const calls = [];
  const logged = [];
  const claim = createTaskClaim({
    client: {
      claim: async (taskId) => {
        calls.push(taskId);
        return answer(taskId);
      },
    },
    getSelfId: () => "agent-1",
    log: (line) => logged.push(line),
  });
  return { claim, calls, logged };
};

describe("createTaskClaim", () => {
  it("says the agent now has a task nobody had", async () => {
    const { claim } = setup(() => ({ assigned: true, assigneeId: "agent-1" }));

    assert.match(await claim("t1"), /now assigned to you/);
  });

  it("names someone else's task as theirs, with their id", async () => {
    const { claim } = setup(() => ({ assigned: false, assigneeId: "u-9" }));

    const note = await claim("t1");

    assert.match(note, /stays with its assignee/);
    assert.match(note, /Ask on the task/);
    assert.match(note, /u-9/);
  });

  it("says nothing when the task is already the agent's", async () => {
    const { claim } = setup(() => ({ assigned: false, assigneeId: "agent-1" }));

    assert.equal(await claim("t1"), null);
  });

  it("asks about each task once", async () => {
    const { claim, calls } = setup(() => ({
      assigned: false,
      assigneeId: "agent-1",
    }));

    await claim("t1");
    await claim("t1");
    await claim("t2");

    assert.deepEqual(calls, ["t1", "t2"]);
  });

  it("logs a failure instead of failing the reply, and retries after a rate limit", async () => {
    let fail = true;
    const { claim, calls, logged } = setup(() => {
      if (fail) throw new OnepmHttpError("POST", "/project-agent/claim", 429);
      return { assigned: true, assigneeId: "agent-1" };
    });

    assert.equal(await claim("t1"), null);
    fail = false;
    assert.match(await claim("t1"), /now assigned to you/);
    assert.equal(calls.length, 2);
    assert.equal(logged.length, 1);
  });

  it("doesn't ask again after an older OnePM refuses", async () => {
    const { claim, calls } = setup(() => {
      throw new OnepmHttpError("POST", "/project-agent/claim", 404);
    });

    assert.equal(await claim("t1"), null);
    assert.equal(await claim("t1"), null);
    assert.equal(calls.length, 1);
  });
});
