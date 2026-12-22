import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { basename, join } from "node:path";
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
  SNAPSHOT_LIMITS,
  UNCOPIED_DIRECTORY,
} from "../constants/index.ts";
import {
  findNestedGit,
  isBotBranch,
  isSafeBranch,
  JobRefusal,
  matchesBranch,
  snapshotCheckout,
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
  SnapshotLimits,
} from "../types/index.ts";

const execute = promisify(execFile);
const command = async (program: string, args: string[], cwd: string) =>
  (
    await execute(program, args, {
      cwd,
      timeout: COMMAND_TIMEOUT_MS,
      env: {
        // No inherited GIT_DIR, GIT_CONFIG_* or similar redirects Git.
        ...Object.fromEntries(
          Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)),
        ),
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
  snapshotLimits?: SnapshotLimits;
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
  // Only the person's own action counts, never one the Assistant made for
  // them: that event stays an ordinary, code-free turn.
  if (via) return;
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

const singleBase = (bases: string[] | undefined, patterns: string[]) => {
  if (!bases?.length) return;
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
  {
    profile,
    projectId,
    agentId,
    task,
    run = command,
    snapshotLimits = SNAPSHOT_LIMITS,
  }: Options,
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
  // A worker could swap its folder for a link: snapshots check it is still
  // this directory.
  const { dev, ino } = await lstat(cwd);
  const remote = "https://github.com/" + repo + ".git";
  const branch =
    pull?.branch ??
    BOT_BRANCH_PREFIX + "task-" + number + "-" + metadata.slice(-6);
  // Always the bridge's own metadata; the work tree is named on each call.
  const gitIn = (tree: string, ...args: string[]) =>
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
  // Only before the worker has started: init, fetch and checkout.
  const git = (...args: string[]) => gitIn(cwd, ...args);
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

  // Host Git never reads the worker's folder. It reads a copy in the state
  // tree, which no sandbox can reach, so nothing can change it any more.
  const snapshot = async (outcome: string) => {
    const tree = await mkdtemp(join(profile, "state", "tree-"));
    try {
      return await fillSnapshot(tree, outcome);
    } catch (error) {
      await rm(tree, { recursive: true, force: true });
      throw error;
    }
  };
  const fillSnapshot = async (tree: string, outcome: string) => {
    const trackedDirectories = new Set(
      (await gitIn(tree, "ls-files", "--cached", "-z"))
        .split("\0")
        .flatMap((path) =>
          path
            .split("/")
            .slice(0, -1)
            .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
        ),
    );
    try {
      snapshotCheckout(
        cwd,
        { dev, ino },
        tree,
        (path) =>
          basename(path) === UNCOPIED_DIRECTORY &&
          !trackedDirectories.has(path),
        snapshotLimits,
      );
      if (await findNestedGit(tree))
        throw new JobRefusal("The checkout has a nested Git repository.");
    } catch (error) {
      if (error instanceof JobRefusal)
        throw new JobRefusal(error.message + " " + outcome);
      throw error;
    }
    const [gitDir, workTree] = (
      await gitIn(tree, "rev-parse", "--absolute-git-dir", "--show-toplevel")
    ).split("\n");
    if (
      gitDir !== (await realpath(metadata)) ||
      workTree !== (await realpath(tree))
    )
      throw new Error("Git is not using the bridge's own repository");
    return tree;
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
    // Setup's processes have ended: command/exec ends each one's whole
    // process tree when it returns.
    const tree = await snapshot("I did not start.");
    try {
      if (await gitIn(tree, "status", "--porcelain", "--ignore-submodules=all"))
        throw new JobRefusal(
          "Workspace setup changed files that Git tracks or doesn't ignore. I did not start.",
        );
    } finally {
      await rm(tree, { recursive: true, force: true });
    }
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
    const tree = await snapshot("I did not publish it.");
    try {
      return await publishFrom(tree, check);
    } finally {
      await rm(tree, { recursive: true, force: true });
    }
  };
  const publishFrom = async (tree: string, check: () => Promise<void>) => {
    const git = (...args: string[]) => gitIn(tree, ...args);
    await git("add", "-A");
    // Without rename detection both sides of a move are listed, so a
    // protected file moved elsewhere still counts as touched.
    const raw = await git(
      "diff",
      "--cached",
      "--raw",
      "-z",
      "--no-renames",
      "--no-ext-diff",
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
    const paths = (
      await git(
        "diff",
        "--cached",
        "--name-only",
        "-z",
        "--no-renames",
        "--no-ext-diff",
      )
    )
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
