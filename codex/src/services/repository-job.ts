import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rename } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  BOT_BRANCH_PREFIX,
  COMMAND_TIMEOUT_MS,
  DEFAULT_BASE,
  GITLINK_MODE,
  PRIVATE_DIR_MODE,
  PROTECTED_FILES,
  SAFE_GIT_CONFIG,
  SETUP_TIMEOUT_MS,
} from "../constants/index.ts";
import {
  findNestedGit,
  isBotBranch,
  isSafeBranch,
  JobRefusal,
  matchesBranch,
} from "../lib/index.ts";
import {
  createRepositoryTasks,
  readRepositoryConfig,
  repositoryConfigPath,
} from "../repositories/index.ts";
import type {
  Exec,
  QueuedEvent,
  RepositoryJob,
  RepositoryPull,
} from "../types/index.ts";

const execute = promisify(execFile);
const command = async (program: string, args: string[], cwd: string) =>
  (
    await execute(program, args, {
      cwd,
      timeout: COMMAND_TIMEOUT_MS,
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

// Events name the actor OnePM authenticated. The comment list doesn't say
// when a comment was imported under someone's account, so authority is only
// ever taken from an event. Words the Assistant wrote carry none.
const trustedRequest = (
  event: QueuedEvent,
  { profile, projectId }: Pick<Options, "profile" | "projectId">,
) => {
  const { kind, actorId, via } = event.sender ?? {};
  if ((kind !== "assignment" && kind !== "mention") || !actorId) return;
  if (kind === "mention" && via) return;
  const config = readRepositoryConfig(profile, projectId);
  if (!config?.assigners.includes(actorId)) return;
  return { kind, actorId, config };
};

// Whether the event needs a turn of its own, not a place in a running one.
export const needsRepositoryJob = (
  event: QueuedEvent,
  options: Pick<Options, "profile" | "projectId">,
) => {
  try {
    const request = trustedRequest(event, options);
    if (!request) return false;
    return (
      request.kind === "assignment" ||
      Boolean(event.bases?.length) ||
      Boolean(createRepositoryTasks(options.profile).get(event.chatId).pull)
    );
  } catch {
    // prepareRepositoryJob reports the broken file.
    return true;
  }
};

// Owner patterns, and never a branch the bridge itself pushes to.
const allowedBase = (name: string, patterns: string[]) =>
  !isBotBranch(name) && matchesBranch(name, patterns);

const singleBase = (bases: string[] = [], patterns: string[]) => {
  if (!bases.length) return;
  if (bases.length > 1)
    throw new JobRefusal("Name one target branch only. I did not start.");
  if (!allowedBase(bases[0], patterns))
    throw new JobRefusal(
      "That target branch isn't allowed by baseBranches in this agent's repository.json. I did not start.",
    );
  return bases[0];
};

export const prepareRepositoryJob = async (
  event: QueuedEvent,
  { profile, projectId, agentId, task, run = command }: Options,
): Promise<RepositoryJob | undefined> => {
  const request = trustedRequest(event, { profile, projectId });
  if (!request) return;
  const { kind, actorId, config } = request;
  const repo = config.repository;
  const tasks = createRepositoryTasks(profile);
  const record = tasks.get(event.chatId);

  let pull: RepositoryPull | undefined;
  let base = DEFAULT_BASE;
  if (kind === "mention") {
    const requested = singleBase(event.bases, config.baseBranches);
    pull = record.pull;
    if (!pull) {
      if (requested)
        tasks.update(event.chatId, { base: { branch: requested, actorId } });
      return;
    }
    if (requested)
      throw new JobRefusal(
        "I can't change the target branch of a pull request I already opened. Mention me again without the base line to continue on it.",
      );
    if (pull.repository !== repo || !isSafeBranch(pull.branch))
      throw new JobRefusal(
        "The pull request I opened for this task belongs to another repository. I did not start.",
      );
  } else {
    if (record.base) {
      if (!config.assigners.includes(record.base.actorId))
        throw new JobRefusal(
          "The person who chose this task's target branch may no longer do so. Mention me with a new base line, then assign the task again.",
        );
      base = record.base.branch;
    }
    if (!allowedBase(base, config.baseBranches))
      throw new JobRefusal(
        `The target branch ${base} isn't allowed by baseBranches in this agent's repository.json. Mention me with an allowed base line, then assign the task again.`,
      );
  }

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
      throw new JobRefusal(
        "This task is no longer assigned to me, so I left the code alone.",
      );
    return current.number;
  };
  const number = await assigned();

  const root = join(profile, "jobs");
  await mkdir(root, { recursive: true, mode: PRIVATE_DIR_MODE });
  // Git metadata stays in the profile's denied state tree. Never execute
  // worker-provided hooks, commands, remotes, or PR arguments on the host.
  const metadata = await mkdtemp(join(profile, "state", "git-"));
  const checkOpen = async ({ number: id, branch: head }: RepositoryPull) => {
    const found = JSON.parse(
      await run(
        "gh",
        [
          "pr",
          "view",
          String(id),
          "--repo",
          "github.com/" + repo,
          "--json",
          "state,headRefName,isCrossRepository",
        ],
        metadata,
      ),
    );
    if (
      found.state !== "OPEN" ||
      found.headRefName !== head ||
      found.isCrossRepository !== false
    )
      throw new JobRefusal(
        "The pull request I opened for this task is no longer open. Assign the task to me again to start a new one.",
      );
  };
  if (pull) await checkOpen(pull);

  const cwd = await mkdtemp(join(root, "task-" + number + "-"));
  // Host Git reads the worker's files only here, in the denied state tree,
  // where no sandbox process left running can still change them.
  const sealed = metadata + "-tree";
  let tree = cwd;
  const remote = "https://github.com/" + repo + ".git";
  const branch =
    pull?.branch ?? BOT_BRANCH_PREFIX + "task-" + number + "-" + metadata.slice(-6);
  const git = (...args: string[]) =>
    run(
      "git",
      [
        ...SAFE_GIT_CONFIG.flatMap((setting) => ["-c", setting]),
        "--git-dir=" + metadata,
        "--work-tree=" + tree,
        ...args,
      ],
      metadata,
    );
  await git("init", "--quiet");
  if (
    !pull &&
    !(await git("ls-remote", "--heads", remote, "refs/heads/" + base))
  )
    throw new JobRefusal(
      `The target branch ${base} doesn't exist in ${repo}. I did not start.`,
    );
  await git(
    "fetch",
    "--depth=1",
    remote,
    "refs/heads/" + (pull?.branch ?? base),
  );
  await git("checkout", "--detach", "FETCH_HEAD");
  if (
    (await git("ls-files", "-s", "-z"))
      .split("\0")
      .some((entry) => entry.startsWith(GITLINK_MODE + " "))
  )
    throw new JobRefusal(
      "This repository uses Git submodules, which I don't work on. I did not start.",
    );
  const title =
    event.taskKey && /^[A-Za-z0-9_]+-\d+$/.test(event.taskKey)
      ? event.taskKey
      : "Task " + number;

  // Moves the checkout out of the worker's reach, then refuses a nested
  // repository before any Git command reads the files.
  const seal = async (outcome: string) => {
    if (tree !== sealed) {
      await rename(cwd, sealed);
      tree = sealed;
    }
    if (await findNestedGit(sealed))
      throw new JobRefusal(
        `The checkout contains a nested Git repository (a .git file or folder below its root), so I left it alone. ${outcome}`,
      );
  };
  const unseal = async () => {
    await rename(sealed, cwd);
    tree = cwd;
  };

  const setup = async (exec: Exec) => {
    // Fail closed: these commands run repository code, so first prove that
    // the sandbox works and hides the bridge's own state.
    const cat = async (path: string) =>
      (await exec(["/bin/cat", path], cwd, COMMAND_TIMEOUT_MS)).exitCode;
    if (
      (await cat("/dev/null")) !== 0 ||
      (await cat(repositoryConfigPath(profile))) === 0
    )
      throw new JobRefusal(
        "The workspace setup sandbox isn't protecting this agent's files. I did not start.",
      );
    for (const [index, step] of config.setup.entries()) {
      const { exitCode } = await exec(step, cwd, SETUP_TIMEOUT_MS);
      if (exitCode !== 0)
        throw new JobRefusal(
          `Workspace setup step ${index + 1} failed with exit code ${exitCode}. I did not start.`,
        );
    }
    await seal("I did not start.");
    if (await git("status", "--porcelain", "--ignore-submodules=all"))
      throw new JobRefusal(
        "Workspace setup changed files that Git tracks or doesn't ignore. I did not start.",
      );
    // The worker needs it back; Git has finished reading it.
    await unseal();
  };

  const publish = async (allowed: () => boolean) => {
    const check = async () => {
      const current = trustedRequest(event, { profile, projectId })?.config;
      if (
        current?.repository !== repo ||
        (!pull && !allowedBase(base, current.baseBranches)) ||
        (await assigned()) !== number ||
        !allowed()
      )
        throw new Error("Publication disabled");
      if (pull) await checkOpen(pull);
    };
    await check();
    // Stays sealed: whatever happens next, the worker is done with it.
    await seal("I did not publish it.");
    await git("add", "-A");
    const raw = await git(
      "diff",
      "--cached",
      "--raw",
      "-z",
      "--ignore-submodules=none",
    );
    if (
      raw
        .split("\0")
        .some(
          (field) =>
            field.startsWith(":") &&
            field.slice(1).split(" ").slice(0, 2).includes(GITLINK_MODE),
        )
    )
      throw new JobRefusal(
        "The changes add, change or remove a submodule, which I don't publish. I did not publish them.",
      );
    const paths = (await git("diff", "--cached", "--name-only", "-z"))
      .split("\0")
      .filter(Boolean);
    if (!paths.length) throw new Error("No changes");
    if (paths.some((path) => PROTECTED_FILES.test(path)))
      throw new Error("Protected files");
    await git("diff", "--cached", "--check");
    await git(
      "commit",
      "-m",
      title + (pull ? " follow-up" : " implementation"),
    );
    await check();
    // Never forced: GitHub refuses it when the branch moved meanwhile.
    await git("push", remote, "HEAD:refs/heads/" + branch);
    if (pull) return `https://github.com/${repo}/pull/${pull.number}`;
    await check();
    const url = await run(
      "gh",
      [
        "pr",
        "create",
        "--repo",
        "github.com/" + repo,
        "--base",
        base,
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
    const id = url.split("/pull/")[1];
    if (
      !url
        .toLowerCase()
        .startsWith("https://github.com/" + repo.toLowerCase() + "/pull/") ||
      !/^\d+$/.test(id)
    )
      throw new Error("Unexpected PR response");
    tasks.update(event.chatId, {
      pull: { repository: repo, branch, number: Number(id) },
    });
    return url;
  };
  return {
    cwd,
    publish,
    ...(config.setup.length ? { setup } : {}),
    ...(pull
      ? {
          label: "Updated PR: ",
          context: `This checkout is the branch of pull request #${pull.number}, which you opened earlier for this task. Make the requested follow-up changes on top of it. READY_FOR_PR adds them to that pull request.`,
        }
      : {}),
  };
};
