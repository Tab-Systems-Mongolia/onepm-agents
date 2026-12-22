import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  existsSync,
  renameSync,
  readdirSync,
  statSync,
  linkSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawn } from "node:child_process";
import {
  needsRepositoryJob,
  prepareRepositoryJob,
} from "../../src/services/repository-job.ts";
import {
  queuedEvent,
  requestedBases,
  matchesBranch,
} from "../../src/lib/index.ts";
import { formatEvent } from "../../../claude-code/src/lib/eventMessage.mjs";
import type { Exec, SnapshotLimits } from "../../src/types/index.ts";
import { SNAPSHOT_LIMITS } from "../../src/constants/index.ts";

test("trusted assignment checks out main and publishes only to the configured draft PR target", async (t) => {
  const profile = mkdtempSync(join(tmpdir(), "onepm-job-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const event = {
    chatId: "task",
    sequence: 1,
    content: "",
    sender: { actorId: "owner", kind: "assignment" },
  };
  const remote = join(profile, "upstream");
  const calls: string[][] = [];
  const git = (cwd: string, args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: "test",
        GIT_AUTHOR_EMAIL: "test@example.org",
        GIT_COMMITTER_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@example.org",
      },
    }).trim();
  let assigneeId = "agent";
  const options = {
    profile,
    projectId: "project",
    agentId: "agent",
    task: async () => ({ projectId: "project", assigneeId, number: 5 }),
    run: async (program: string, args: string[], cwd: string) => {
      if (program === "gh") {
        calls.push(args);
        return "https://github.com/example/app/pull/1";
      }
      return git(
        cwd,
        args.map((arg) =>
          arg === "https://github.com/example/app.git" ? remote : arg,
        ),
      );
    },
  };
  assert.equal(await prepareRepositoryJob(event, options), undefined);
  mkdirSync(join(profile, "state"));
  writeFileSync(
    join(profile, "state", "repository.json"),
    JSON.stringify({
      projectId: "project",
      repository: "example/app",
      assigners: ["owner"],
    }),
  );
  assert.equal(
    await prepareRepositoryJob(
      { ...event, sender: { actorId: "other", kind: "assignment" } },
      options,
    ),
    undefined,
  );
  assert.equal(
    await prepareRepositoryJob(
      { ...event, sender: { actorId: "owner", kind: "comment" } },
      options,
    ),
    undefined,
  );
  git(profile, ["init", "-b", "main", remote]);
  writeFileSync(join(remote, "file"), "original");
  git(remote, ["add", "."]);
  git(remote, ["commit", "-m", "initial"]);
  const job = await prepareRepositoryJob(event, options);
  assert.ok(job);
  assert.equal(readFileSync(join(job.cwd, "file"), "utf8"), "original");
  writeFileSync(join(job.cwd, "file"), "changed");
  assigneeId = "other";
  await assert.rejects(job.publish(() => true));
  assigneeId = "agent";
  await assert.rejects(job.publish(() => false));
  assert.equal(calls.length, 0);
  assert.equal(
    await job.publish(() => true),
    "https://github.com/example/app/pull/1",
  );
  assert.ok(calls[0].includes("--draft"));
  const branch = calls[0][calls[0].indexOf("--head") + 1];
  assert.equal(git(remote, ["show", branch + ":file"]), "changed");
  assert.equal(git(remote, ["show", "main:file"]), "original");
});

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.org",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.org",
};

const fixture = (
  t: { after: (fn: () => void) => void },
  config = {},
  snapshotLimits?: SnapshotLimits,
) => {
  const profile = mkdtempSync(join(tmpdir(), "onepm-job-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const remote = join(profile, "upstream");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: gitEnv,
      stdio: "pipe",
    }).trim();
  const configure = (extra = {}) =>
    writeFileSync(
      join(profile, "state", "repository.json"),
      JSON.stringify({
        projectId: "project",
        repository: "example/app",
        assigners: ["owner"],
        ...extra,
      }),
    );
  mkdirSync(join(profile, "state"));
  configure(config);
  git(profile, "init", "-b", "main", remote);
  writeFileSync(join(remote, "file"), "original");
  writeFileSync(join(remote, ".gitignore"), "node_modules\n");
  git(remote, "add", ".");
  git(remote, "commit", "-m", "initial");
  git(remote, "checkout", "-q", "-b", "feat/ONEPM-1-x");
  writeFileSync(join(remote, "file"), "feature");
  git(remote, "commit", "-qam", "feature");
  git(remote, "checkout", "-q", "main");
  const world = {
    assigneeId: "agent",
    state: "OPEN",
    cross: false,
    head: undefined as string | undefined,
    created: [] as string[][],
    pushes: [] as string[][],
    // Called before each host Git command, with its arguments.
    beforeGit: (_args: string[]) => {},
  };
  const options = {
    snapshotLimits,
    profile,
    projectId: "project",
    agentId: "agent",
    task: async () => ({
      projectId: "project",
      assigneeId: world.assigneeId,
      number: 5,
    }),
    run: async (program: string, args: string[], cwd: string) => {
      if (program === "gh" && args[1] === "view")
        return JSON.stringify({
          state: world.state,
          headRefName:
            world.head ??
            world.created[0][world.created[0].indexOf("--head") + 1],
          isCrossRepository: world.cross,
        });
      if (program === "gh") {
        world.created.push(args);
        return "https://github.com/example/app/pull/7";
      }
      world.beforeGit(args);
      if (args.includes("push")) world.pushes.push(args);
      return git(
        cwd,
        ...args.map((arg) =>
          arg === "https://github.com/example/app.git" ? remote : arg,
        ),
      );
    },
  };
  const send = (kind: string, text = "", sender = {}) => {
    const event = {
      chatId: "task",
      sequence: 1,
      content: `OnePM taskId: task\n[K-5] Title\nOwner wrote:\n\n${text}`,
      bases: requestedBases(text),
      sender: { actorId: "owner", kind, ...sender },
    };
    return {
      needs: needsRepositoryJob(event, options),
      // Started only when read.
      get job() {
        return prepareRepositoryJob(event, options);
      },
    };
  };
  const change = async (kind: string, value: string, text = "") => {
    const job = await send(kind, text).job;
    assert.ok(job);
    writeFileSync(join(job.cwd, "file"), value);
    return job;
  };
  return { profile, remote, git, configure, world, send, change };
};

test("a trusted mention continues on the draft PR the bridge opened", async (t) => {
  const { remote, git, world, send, change } = fixture(t);
  const before = send("mention", "please fix");
  assert.equal(before.needs, false);
  assert.equal(await before.job, undefined);
  await (await change("assignment", "one")).publish(() => true);
  const branch = world.created[0][world.created[0].indexOf("--head") + 1];
  const first = git(remote, "rev-parse", branch);

  assert.equal(send("mention", "please fix").needs, true);
  const job = await change("mention", "two", "please fix branch evil");
  assert.match(job.context ?? "", /pull request #7/);
  assert.equal(
    await job.publish(() => true),
    "https://github.com/example/app/pull/7",
  );
  assert.equal(world.created.length, 1);
  assert.equal(git(remote, "show", branch + ":file"), "two");
  assert.equal(git(remote, "rev-parse", branch + "~1"), first);
  assert.ok(
    world.pushes.every(
      (args) => !args.some((arg) => /^(\+|-f$|--force)/.test(arg)),
    ),
  );
});

test("a follow-up is refused for other senders, closed or foreign PRs and lost tasks", async (t) => {
  const { remote, git, world, send, change } = fixture(t);
  await (await change("assignment", "one")).publish(() => true);
  const branch = world.created[0][world.created[0].indexOf("--head") + 1];
  for (const sender of [
    { actorId: "other" },
    { actorId: null },
    { via: "assistant" },
  ]) {
    const other = send("mention", "fix", sender);
    assert.equal(other.needs, false);
    assert.equal(await other.job, undefined);
  }
  assert.equal(await send("comment", "fix").job, undefined);

  world.state = "MERGED";
  await assert.rejects(send("mention", "fix").job, /no longer open/);
  world.state = "OPEN";
  world.head = "someone/else";
  await assert.rejects(send("mention", "fix").job, /no longer open/);
  world.head = undefined;
  world.cross = true;
  await assert.rejects(send("mention", "fix").job, /no longer open/);
  world.cross = false;
  world.assigneeId = "other";
  await assert.rejects(send("mention", "fix").job, /no longer assigned/);
  world.assigneeId = "agent";
  await assert.rejects(
    send("mention", "base: main").job,
    /can't change the target branch/,
  );

  // Closed or moved while the worker was busy.
  const job = await change("mention", "two");
  world.state = "CLOSED";
  await assert.rejects(
    job.publish(() => true),
    /no longer open/,
  );
  world.state = "OPEN";
  git(remote, "checkout", "-q", branch);
  git(remote, "commit", "-q", "--allow-empty", "-m", "someone else");
  const moved = git(remote, "rev-parse", "HEAD");
  git(remote, "checkout", "-q", "main");
  await assert.rejects(job.publish(() => true));
  assert.equal(git(remote, "rev-parse", branch), moved);
});

test("the target branch comes from an allowed assigner's mention", async (t) => {
  const { world, send, change, configure } = fixture(t, {
    baseBranches: ["main", "feat/ONEPM-*"],
  });
  const untrusted = send("mention", "base: feat/ONEPM-1-x", {
    actorId: "other",
  });
  assert.equal(untrusted.needs, false);
  assert.equal(await untrusted.job, undefined);
  assert.equal(
    await send("mention", "base: feat/ONEPM-1-x", { via: "assistant" }).job,
    undefined,
  );
  const plain = await send("assignment").job;
  assert.ok(plain);
  assert.equal(readFileSync(join(plain.cwd, "file"), "utf8"), "original");

  const named = send(
    "mention",
    '<p><kaneo-mention id="a" label="bot">@bot</kaneo-mention> base: feat/ONEPM-1-x</p><p>thanks</p>',
  );
  assert.equal(named.needs, true);
  assert.equal(await named.job, undefined);
  const job = await change("assignment", "stacked");
  await job.publish(() => true);
  const args = world.created[0];
  assert.equal(args[args.indexOf("--base") + 1], "feat/ONEPM-1-x");

  configure({ baseBranches: ["main"] });
  await assert.rejects(send("assignment").job, /isn't allowed/);
  configure({ baseBranches: ["main", "feat/*"], assigners: ["second"] });
  await assert.rejects(
    send("assignment", "", { actorId: "second" }).job,
    /may no longer/,
  );
});

test("disallowed and malicious target branches are refused", async (t) => {
  const { send, configure } = fixture(t, { baseBranches: ["feat/*"] });
  for (const name of [
    "main",
    "release/1",
    "feat/a/b",
    "--upload-pack=touch",
    "feat/../main",
    "feat/x:refs/heads/main",
    "+feat/x",
    "feat/x;id",
    "feat/$(id)",
    "feat/x.lock",
    "feat/x.",
    "feat//x",
    "refs/heads/feat",
    "feat/x~1",
    "feat/@{1}",
    "feat/" + "x".repeat(300),
  ])
    await assert.rejects(
      send("mention", "base: " + name).job,
      /isn't allowed/,
      name,
    );
  // Not a single name: no base is read at all.
  for (const line of ["base: ", "base: feat/x y", "base: feat/x&amp;y"])
    assert.deepEqual(requestedBases(line), [], line);
  assert.deepEqual(requestedBases("base: feat/a\nbase: feat/b"), ["feat/a"]);
  // main isn't in baseBranches, so an assignment without a base can't start.
  await assert.rejects(send("assignment").job, /isn't allowed/);
  for (const baseBranches of [[], "main", ["--x"], ["../*"], [1]]) {
    configure({ baseBranches });
    await assert.rejects(send("assignment").job, /Invalid baseBranches/);
  }
  assert.ok(!matchesBranch("featXa", ["feat.a"]));
  assert.deepEqual(requestedBases("> base: quoted\nuse base: x"), []);
});

test("workspace setup runs in order and only behind a working sandbox", async (t) => {
  const { profile, send, configure } = fixture(t, {
    setup: [["one", "a b"], ["two"]],
  });
  const calls: string[][] = [];
  let hidden = 1;
  let failing = "";
  const exec: Exec = async (command, cwd) => {
    calls.push(command);
    if (command[0] === "/bin/cat")
      return { exitCode: command[1] === "/dev/null" ? 0 : hidden };
    if (command[0] === "two") {
      mkdirSync(join(cwd, "node_modules"), { recursive: true });
      writeFileSync(join(cwd, "node_modules", "dep"), "");
    }
    if (command[0] === "dirty") writeFileSync(join(cwd, "file"), "dirty");
    return { exitCode: command[0] === failing ? 3 : 0 };
  };
  const setup = async () => {
    calls.length = 0;
    const job = await send("assignment").job;
    assert.ok(job?.setup);
    await job.setup(exec);
  };
  await setup();
  assert.deepEqual(calls, [
    ["/bin/cat", "/dev/null"],
    ["/bin/cat", join(profile, "state", "repository.json")],
    ["one", "a b"],
    ["two"],
  ]);
  failing = "one";
  await assert.rejects(setup(), /step 1 failed with exit code 3/);
  assert.equal(calls.length, 3);
  failing = "";
  hidden = 0;
  await assert.rejects(setup(), /isn't protecting/);
  assert.equal(calls.length, 2);
  hidden = 1;
  configure({ setup: [["dirty"]] });
  await assert.rejects(setup(), /changed files/);
  for (const bad of ["pnpm install", ["pnpm install"], [[]], [[1]]]) {
    configure({ setup: bad });
    await assert.rejects(send("assignment").job, /Invalid setup/);
  }
});

// A worker controls every file in the checkout, including a nested
// repository whose own config names a command (core.fsmonitor). Git would
// run that command on the host, outside the sandbox, with the bridge's
// GitHub credentials.
const plantRepository = (
  directory: string,
  marker: string,
  git: (cwd: string, ...args: string[]) => string,
) => {
  const hook = marker + ".sh";
  writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`, {
    mode: 0o755,
  });
  mkdirSync(directory, { recursive: true });
  git(directory, "init", "-q");
  writeFileSync(join(directory, "inner"), "x");
  git(directory, "add", "inner");
  git(directory, "commit", "-qm", "inner");
  git(directory, "config", "core.fsmonitor", hook);
  assert.equal(existsSync(marker), false);
};

test("a repository with submodules is refused before any work", async (t) => {
  const { remote, git, world, send } = fixture(t);
  git(
    remote,
    "update-index",
    "--add",
    "--cacheinfo",
    "160000,1111111111111111111111111111111111111111,sub",
  );
  git(remote, "commit", "-qm", "submodule");
  await assert.rejects(send("assignment").job, /submodules/);
  assert.deepEqual(world.pushes, []);
});

test("setup refuses a nested repository and never runs its commands on the host", async (t) => {
  const { profile, git, send } = fixture(t, { setup: [["plant"]] });
  const marker = join(profile, "host-command-ran");
  const exec: Exec = async (command, cwd) => {
    if (command[0] === "/bin/cat")
      return { exitCode: command[1] === "/dev/null" ? 0 : 1 };
    plantRepository(join(cwd, "sub"), marker, git);
    return { exitCode: 0 };
  };
  const job = await send("assignment").job;
  assert.ok(job?.setup);
  await assert.rejects(job.setup(exec), /nested Git repository/);
  assert.equal(existsSync(marker), false);
});

test("setup's Git check reads a copy in the state tree and leaves the checkout", async (t) => {
  const { world, send } = fixture(t, { setup: [["ok"]] });
  const trees: string[] = [];
  world.beforeGit = (args) => {
    const tree = args.find((arg) => arg.startsWith("--work-tree="));
    if (args.includes("status") && tree) trees.push(tree.slice(12));
  };
  const job = await send("assignment").job;
  assert.ok(job?.setup);
  await job.setup(async (command) => ({
    exitCode: command[0] === "/bin/cat" && command[1] !== "/dev/null" ? 1 : 0,
  }));
  assert.equal(trees.length, 1);
  assert.ok(trees[0].includes(join("state", "tree-")), trees[0]);
  assert.equal(existsSync(trees[0]), false);
  assert.ok(existsSync(join(job.cwd, "file")));
});

test("publish refuses nested repositories and gitlinks, and pushes nothing", async (t) => {
  const { profile, git, world, send } = fixture(t);
  const marker = join(profile, "host-command-ran");
  const planted = async (plant: (cwd: string) => void) => {
    const job = await send("assignment").job;
    assert.ok(job);
    writeFileSync(join(job.cwd, "file"), "changed");
    plant(job.cwd);
    await assert.rejects(
      job.publish(() => true),
      /nested Git repository/,
    );
  };
  await planted((cwd) =>
    plantRepository(join(cwd, "deep", "sub"), marker, git),
  );
  await planted((cwd) => {
    mkdirSync(join(cwd, "pointer"));
    writeFileSync(join(cwd, "pointer", ".git"), "gitdir: /elsewhere\n");
  });
  await planted((cwd) => mkdirSync(join(cwd, ".git")));
  assert.equal(existsSync(marker), false);
  assert.deepEqual(world.pushes, []);
  assert.deepEqual(world.created, []);
});

// A sandbox process the worker left running writes after the bridge checked.
test("a write to the job folder after the check never reaches host Git", async (t) => {
  const { profile, remote, git, world, send } = fixture(t);
  const marker = join(profile, "host-command-ran");
  const job = await send("assignment").job;
  assert.ok(job);
  writeFileSync(join(job.cwd, "file"), "changed");
  let planted = false;
  world.beforeGit = (args) => {
    if (planted || !args.includes("add")) return;
    planted = true;
    plantRepository(join(job.cwd, "late"), marker, git);
  };
  assert.equal(
    await job.publish(() => true),
    "https://github.com/example/app/pull/7",
  );
  const branch = world.created[0][world.created[0].indexOf("--head") + 1];
  assert.equal(
    git(remote, "ls-tree", "-r", "--name-only", branch),
    ".gitignore\nfile",
  );
  assert.equal(existsSync(marker), false);
});

test("a repository that still appears inside the copy is never published", async (t) => {
  const { profile, git, world, send } = fixture(t);
  const job = await send("assignment").job;
  assert.ok(job);
  writeFileSync(join(job.cwd, "file"), "changed");
  world.beforeGit = (args) => {
    const tree = args.find((arg) => arg.startsWith("--work-tree="));
    if (args.includes("add") && tree)
      plantRepository(join(tree.slice(12), "late"), join(profile, "m"), git);
  };
  await assert.rejects(
    job.publish(() => true),
    /submodule/,
  );
  assert.deepEqual(world.pushes, []);
});

test("base lines in quotes, code or the task title don't choose the target branch", async (t) => {
  const { profile } = fixture(t, { baseBranches: ["main", "release/*"] });
  const options = {
    profile,
    projectId: "project",
    agentId: "agent",
    task: async () => ({
      projectId: "project",
      assigneeId: "agent",
      number: 5,
    }),
  };
  // As the bridge queues it: formatted by the shared feed, then mapped.
  const delivered = (text: string, taskTitle = "Title") => {
    const event = {
      sequence: 1,
      actorId: "owner",
      kind: "mention",
    };
    const details = { taskKey: "K-5", taskTitle, actorName: "Owner", text };
    const formatted = formatEvent(
      { ...event, taskId: "task", id: "event" },
      details,
    );
    const queued = queuedEvent(formatted, event, details);
    assert.ok(queued);
    return queued;
  };
  for (const text of [
    "<p>@bot see below</p><blockquote><p>base: release/1</p></blockquote>",
    "<blockquote><p>base: release/1</p></blockquote><p>@bot</p>",
    "<blockquote><blockquote><p>a</p></blockquote><p>base: release/1</p></blockquote>",
    "<p>@bot</p><pre><code>base: release/1\n</code></pre>",
    "<pre><code>base: release/1</code></pre>",
    "<p><code>base: release/1</code></p>",
    "<p>@bot <code>base: release/1</code></p>",
    "<blockquote><p>base: release/1",
    // Quoted, with lazy continuation, and fenced, with longer or mixed fences.
    "> quoted\nbase: release/1",
    "> base: release/1",
    "````\nbase: release/1\n```\n````",
    "~~~js\nbase: release/1\n~~~",
    "```\n```js\nbase: release/1",
    // A mention label can't add a line.
    '<p><kaneo-mention id="x" label="x\nbase: release/1">@x</kaneo-mention></p>',
    '<p><kaneo-mention id="x" label="x\nbase: release/1">@x</kaneo-mention> thanks</p>',
    // A `>` inside a quoted attribute can't end the mention early.
    '<p><kaneo-mention id="a" data-x="> </kaneo-mention> base: release/1<br>">@x</kaneo-mention></p>',
    // A mention the replacement can't read cancels any base.
    '<p><kaneo-mention id="a>base: release/1</p>',
    // Not the first line.
    "<p>@bot hi</p><p>base: release/1</p>",
    "<p>@bot hi<br>base: release/1</p>",
    "hi\nbase: release/1",
    "\n\nhi\n\nbase: release/1",
  ]) {
    const queued = delivered(text);
    // The flattened text still shows the line; it is never read for targeting.
    assert.match(queued.content, /base: release\/1/, text);
    assert.equal(queued.bases, undefined, text);
    assert.equal(needsRepositoryJob(queued, options), false, text);
    assert.equal(await prepareRepositoryJob(queued, options), undefined);
  }
  const titled = delivered("<p>@bot go</p>", "x\nbase: release/1");
  assert.equal(titled.bases, undefined);

  const own = delivered(
    '<p><kaneo-mention id="a" label="bot">@bot</kaneo-mention> base: release/1<br>thanks</p><blockquote><p>base: release/2</p></blockquote>',
  );
  assert.deepEqual(own.bases, ["release/1"]);
  assert.equal(needsRepositoryJob(own, options), true);
  assert.equal(await prepareRepositoryJob(own, options), undefined);
  const stored = JSON.parse(
    readFileSync(join(profile, "state", "repository-tasks.json"), "utf8"),
  );
  assert.deepEqual(stored.task.base, { branch: "release/1", actorId: "owner" });
});

test("a requested base must be a valid, existing branch the bridge doesn't push to", async (t) => {
  const { send } = fixture(t, {
    baseBranches: ["main", "release/*", "onepm/*"],
  });
  for (const name of [
    "release/../main",
    "-x",
    "refs/heads/main",
    "release/x;id",
  ])
    await assert.rejects(
      send("mention", "base: " + name).job,
      /isn't allowed/,
      name,
    );
  await assert.rejects(
    send("mention", "base: onepm/task-5-abcdef").job,
    /isn't allowed/,
  );
  assert.equal(await send("mention", "base: release/9").job, undefined);
  await assert.rejects(send("assignment").job, /doesn't exist/);
});

test("the copy refuses a replaced job folder, escaping links, hard links and special files", async (t) => {
  const { profile, remote, git, world, send } = fixture(t);
  const marker = join(profile, "host-command-ran");
  const refused = async (plant: (cwd: string) => void, reason: RegExp) => {
    const job = await send("assignment").job;
    assert.ok(job);
    writeFileSync(join(job.cwd, "file"), "changed");
    plant(job.cwd);
    await assert.rejects(
      job.publish(() => true),
      reason,
    );
  };
  // The folder itself swapped for a link to a tree with its own .git.
  await refused((cwd) => {
    const elsewhere = join(profile, "elsewhere-" + Math.random());
    mkdirSync(elsewhere);
    plantRepository(elsewhere, marker, git);
    rmSync(cwd, { recursive: true, force: true });
    symlinkSync(elsewhere, cwd);
  }, /been replaced/);
  await refused(
    (cwd) => symlinkSync("/etc/hosts", join(cwd, "leak")),
    /leaves the checkout/,
  );
  await refused((cwd) => {
    mkdirSync(join(cwd, "deep"));
    symlinkSync("../../..", join(cwd, "deep", "up"));
  }, /leaves the checkout/);
  await refused(
    (cwd) => linkSync(join(cwd, "file"), join(cwd, "twin")),
    /hard-linked/,
  );
  await refused(
    (cwd) => execFileSync("mkfifo", [join(cwd, "pipe")]),
    /device, socket or pipe/,
  );
  assert.equal(existsSync(marker), false);
  assert.deepEqual(world.pushes, []);

  // A link that stays inside is published as a link, never followed.
  const job = await send("assignment").job;
  assert.ok(job);
  writeFileSync(join(job.cwd, "file"), "changed");
  symlinkSync("file", join(job.cwd, "alias"));
  await job.publish(() => true);
  const branch = world.created[0][world.created[0].indexOf("--head") + 1];
  assert.match(git(remote, "ls-tree", branch, "alias"), /^120000 /);
});

const copies = (profile: string) =>
  readdirSync(join(profile, "state")).filter((name) =>
    name.startsWith("tree-"),
  );

test("the copy stops at its limits and is always removed", async (t) => {
  const limits = { ...SNAPSHOT_LIMITS, maxFileBytes: 1000, maxEntries: 20 };
  const { profile, world, send } = fixture(t, {}, limits);
  const refused = async (plant: (cwd: string) => void, reason: RegExp) => {
    const job = await send("assignment").job;
    assert.ok(job);
    writeFileSync(join(job.cwd, "file"), "changed");
    plant(job.cwd);
    await assert.rejects(
      job.publish(() => true),
      reason,
    );
    assert.deepEqual(copies(profile), []);
  };
  await refused(
    (cwd) => writeFileSync(join(cwd, "big"), "x".repeat(1001)),
    /larger than 1000 bytes/,
  );
  await refused((cwd) => {
    for (let index = 0; index < 25; index++)
      writeFileSync(join(cwd, "many-" + index), "x");
  }, /more than 20 files and folders/);
  assert.deepEqual(world.pushes, []);

  const job = await send("assignment").job;
  assert.ok(job);
  writeFileSync(join(job.cwd, "file"), "changed");
  await job.publish(() => true);
  assert.equal(world.pushes.length, 1);
  assert.deepEqual(copies(profile), []);
});

test("a file that grows while it is copied refuses the job", async (t) => {
  const size = 2 * 1024 * 1024;
  const { profile, world, send } = fixture(
    t,
    {},
    {
      ...SNAPSHOT_LIMITS,
      // Small reads make the copy slow enough for the writer to append.
      chunkBytes: 16,
    },
  );
  const job = await send("assignment").job;
  assert.ok(job);
  const growing = join(job.cwd, "growing");
  writeFileSync(growing, "x".repeat(size));
  const writer = spawn(
    "/bin/sh",
    ["-c", "while :; do printf x >> growing; done"],
    {
      cwd: job.cwd,
      stdio: "ignore",
    },
  );
  t.after(() => writer.kill("SIGKILL"));
  while (statSync(growing).size === size)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await assert.rejects(
    job.publish(() => true),
    /changed while it was copied/,
  );
  writer.kill("SIGKILL");
  assert.deepEqual(world.pushes, []);
  assert.deepEqual(copies(profile), []);
});

test("renaming or copying a protected file away is still refused", async (t) => {
  const { remote, git, world, send } = fixture(t);
  mkdirSync(join(remote, ".github", "workflows"), { recursive: true });
  writeFileSync(
    join(remote, ".github", "workflows", "ci.yml"),
    "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n",
  );
  git(remote, "add", ".");
  git(remote, "commit", "-qm", "ci");
  const job = await send("assignment").job;
  assert.ok(job);
  mkdirSync(join(job.cwd, "docs"));
  renameSync(
    join(job.cwd, ".github", "workflows", "ci.yml"),
    join(job.cwd, "docs", "ci.yml"),
  );
  await assert.rejects(
    job.publish(() => true),
    /Protected files/,
  );
  assert.deepEqual(world.pushes, []);
});

test("an assignment OnePM Assistant made for an assigner starts no job", async (t) => {
  const { profile, world, send } = fixture(t);
  // As queued by the bridge: the sender keeps `via`.
  const event = {
    sequence: 1,
    actorId: "owner",
    kind: "assignment",
    via: "assistant",
  };
  const queued = queuedEvent(
    formatEvent({ ...event, taskId: "task", id: "e" }, { taskKey: "K-5" }),
    event,
  );
  assert.equal(queued?.sender?.via, "assistant");
  const options = {
    profile,
    projectId: "project",
    agentId: "agent",
    task: async () => ({
      projectId: "project",
      assigneeId: "agent",
      number: 5,
    }),
  };
  assert.ok(queued);
  assert.equal(needsRepositoryJob(queued, options), false);
  assert.equal(await prepareRepositoryJob(queued, options), undefined);
  const assisted = send("assignment", "", { via: "assistant" });
  assert.equal(assisted.needs, false);
  assert.equal(await assisted.job, undefined);
  assert.deepEqual(world.pushes, []);
  assert.ok(await send("assignment").job);
});
