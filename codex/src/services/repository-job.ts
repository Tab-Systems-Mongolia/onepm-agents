import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import type { QueuedEvent } from "../types/index.ts";

const execute = promisify(execFile);
const command = async (program: string, args: string[], cwd: string) =>
  (
    await execute(program, args, {
      cwd,
      timeout: 120000,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GH_PROMPT_DISABLED: "1",
      },
    })
  ).stdout.trim();

type Task = {
  projectId: string;
  assigneeId?: string | null;
  userId?: string | null;
  number: number;
};
type Options = {
  profile: string;
  projectId: string;
  agentId: string;
  task: (id: string) => Promise<Task>;
  run?: typeof command;
};

export const prepareRepositoryJob = async (
  event: QueuedEvent,
  { profile, projectId, agentId, task, run = command }: Options,
) => {
  if (event.sender?.kind !== "assignment" || !event.sender.actorId) return;
  const actor = event.sender.actorId;
  const file = join(profile, "state", "repository.json");
  const readConfig = async () => {
    const raw = await readFile(file, "utf8").catch(
      (err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return "null";
        throw err;
      },
    );
    const config = JSON.parse(raw);
    if (
      !config ||
      !projectId ||
      config.projectId !== projectId ||
      !Array.isArray(config.assigners) ||
      !config.assigners.includes(actor)
    )
      return;
    const repo: unknown = config.repository;
    if (
      typeof repo !== "string" ||
      !/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9_.-]*$/i.test(repo)
    )
      throw new Error("Invalid GitHub repository");
    return repo;
  };
  const repo = await readConfig();
  if (!repo) return;
  const assigned = async () => {
    const current = await task(event.chatId);
    const assignee =
      current.assigneeId === undefined ? current.userId : current.assigneeId;
    if (
      current.projectId !== projectId ||
      assignee !== agentId ||
      !Number.isSafeInteger(current.number) ||
      current.number < 1
    )
      throw new Error("Assignment changed");
    return current.number;
  };
  const number = await assigned();
  const root = join(profile, "jobs");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const cwd = await mkdtemp(join(root, "task-" + number + "-"));
  // Git metadata stays in the profile's denied state tree. Never execute
  // worker-provided hooks, commands, remotes, or PR arguments on the host.
  const metadata = await mkdtemp(join(profile, "state", "git-"));
  const remote = "https://github.com/" + repo + ".git";
  const branch = "onepm/task-" + number + "-" + metadata.slice(-6);
  const git = (...args: string[]) =>
    run(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "--git-dir=" + metadata,
        "--work-tree=" + cwd,
        ...args,
      ],
      metadata,
    );
  await git("init", "--quiet");
  await git("fetch", "--depth=1", remote, "refs/heads/main");
  await git("checkout", "--detach", "FETCH_HEAD");
  const title =
    event.taskKey && /^[A-Za-z0-9_]+-\d+$/.test(event.taskKey)
      ? event.taskKey
      : "Task " + number;
  const publish = async (allowed: () => boolean) => {
    const check = async () => {
      if (
        (await readConfig()) !== repo ||
        (await assigned()) !== number ||
        !allowed()
      )
        throw new Error("Publication disabled");
    };
    await check();
    await git("add", "-A");
    const paths = (await git("diff", "--cached", "--name-only", "-z"))
      .split("\0")
      .filter(Boolean);
    if (!paths.length) throw new Error("No changes");
    if (
      paths.some((p) =>
        /(^|\/)(\.github|\.gitmodules|\.env[^/]*|\.npmrc|\.ssh|[^/]*\.(pem|key))(\/|$)/i.test(
          p,
        ),
      )
    )
      throw new Error("Protected files");
    await git("diff", "--cached", "--check");
    await git("commit", "-m", title + " implementation");
    await check();
    await git("push", remote, "HEAD:refs/heads/" + branch);
    await check();
    const url = await run(
      "gh",
      [
        "pr",
        "create",
        "--repo",
        "github.com/" + repo,
        "--base",
        "main",
        "--head",
        branch,
        "--draft",
        "--title",
        title + " implementation",
        "--body",
        "Automated changes for " +
          title +
          ". Review the diff and CI before merging.",
      ],
      metadata,
    );
    if (
      !url
        .toLowerCase()
        .startsWith("https://github.com/" + repo.toLowerCase() + "/pull/") ||
      !/^\d+$/.test(url.split("/pull/")[1])
    )
      throw new Error("Unexpected PR response");
    return url;
  };
  return { cwd, publish };
};
