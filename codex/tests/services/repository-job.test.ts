import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { prepareRepositoryJob } from "../../src/services/repository-job.ts";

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
