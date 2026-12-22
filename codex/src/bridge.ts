import { peerOfChat } from "../../claude-code/src/lib/agentChat.mjs";

import { appServerArgs } from "./lib/index.ts";
import { mkdirSync, realpathSync, watchFile, unwatchFile } from "node:fs";
import { resolve } from "node:path";
import { SELF_RETRY_MS } from "../../openclaw/src/constants/onepm.mjs";
import { connectAgentSocket } from "../../openclaw/src/services/agentSocket.mjs";
import { createBusyMarker } from "../../openclaw/src/services/busyTyping.mjs";
import {
  isAllowedSender,
  ownerAccess,
} from "../../claude-code/src/lib/access.mjs";
import { createAccessReporter } from "../../claude-code/src/services/accessReporter.mjs";
import { createEventFeed } from "../../claude-code/src/services/eventFeed.mjs";
import { createStateFiles } from "../../claude-code/src/services/stateFiles.mjs";
import {
  needsRepositoryJob,
  prepareRepositoryJob,
  connectAppServer,
  connectProfile,
  createAgentClient,
  loadProfile,
  createScheduler,
  openTerminal,
  recoverTaskReports,
} from "./services/index.ts";
import {
  createInbox,
  readRepositoryConfig,
  readTaskLimit,
  taskLimitPath,
} from "./repositories/index.ts";
import {
  PRIVATE_DIR_MODE,
  FAILURE_EXIT,
  TASK_LIMIT_REFRESH_MS,
  REPORT_RECOVERY_MS,
} from "./constants/index.ts";
import type { Delivery, EventIdentity } from "./types/index.ts";

let terminal: Awaited<ReturnType<typeof openTerminal>> | undefined;
const log = (message = "") => {
  if (!terminal) process.stderr.write(`[onepm-codex] ${message}\n`);
};

const [mode, instance, handle, agentId] = process.argv.slice(2);
const { profilePath, baseUrl, apiKey, client, self } = await (
  mode === "--connect"
    ? connectProfile(instance, handle, { agentId })
    : loadProfile(mode)
).catch((error) => {
  log(error.message);
  process.exit(FAILURE_EXIT);
});
const profile = createStateFiles(resolve(profilePath), log);
const owner = { url: baseUrl, agentId: self.id };
const access = ownerAccess(self);
if (access) profile.createAccessIfMissing(access);

const stateDir = resolve(
  profile.dir,
  "state",
  encodeURIComponent(baseUrl),
  encodeURIComponent(self.id),
);
const cwd = resolve(profile.dir, "workspace");
const codexHome = resolve(profile.dir, "codex-home");
for (const dir of [stateDir, cwd, codexHome])
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
const profileRoot = realpathSync(profile.dir);
const codexEnv = {
  ...process.env,
  CODEX_HOME: codexHome,
  ONEPM_AGENT_KEY: apiKey,
};
const state = {
  ...createStateFiles(stateDir, log),
  loadAccess: profile.loadAccess,
  recordDropped: profile.recordDropped,
};
const reporter = createAccessReporter({ client, log });
let server: ReturnType<typeof connectAppServer> | undefined;
const getServer = async () => {
  if (!server || server.isClosed()) {
    server = connectAppServer({
      args: appServerArgs(profileRoot),
      cwd,
      env: codexEnv,
      codeMode: () => {
        try {
          return Boolean(readRepositoryConfig(profileRoot, self.projectId));
        } catch {
          return false;
        }
      },
    });
  }
  await server.ready;
  return server;
};

await getServer();
const inbox = createInbox(stateDir, (report) => terminal?.report(report));
const secrets = [apiKey, process.env.OPENAI_API_KEY];
const scheduler = createScheduler({
  inbox,
  needsJob: (event) =>
    needsRepositoryJob(event, {
      profile: profileRoot,
      projectId: self.projectId,
    }),
  prepareJob: (event) =>
    prepareRepositoryJob(event, {
      profile: profileRoot,
      projectId: self.projectId,
      agentId: self.id,
      task: (id) => client.task(id),
    }),
  canDeliver: ({ sender }) =>
    Boolean(
      sender &&
      isAllowedSender(sender, state.loadAccess(), self.id, self.ownerId),
    ),
  getServer,
  client,
  busy: createBusyMarker({ client, log }),
  secrets,
  log,
});
const limitFile = taskLimitPath(profileRoot);
const refreshLimit = () => {
  try {
    scheduler.setLimit(readTaskLimit(profileRoot));
  } catch {
    log("Could not read the local task limit. Keeping the current limit.");
  }
};
let stopped = false;
const feed = createEventFeed({
  client,
  state,
  owner,
  self,
  log,
  admits: () => !stopped,
  deliver: ({ content, meta }: Delivery, event: EventIdentity) => {
    if (meta.chat_id)
      inbox.enqueue({
        sequence: event.sequence,
        sender: {
          actorId: event.actorId,
          actorKind: event.actorKind,
          actorSource: event.actorSource,
          kind: event.kind,
          via: event.via,
        },
        chatId: meta.chat_id,
        taskKey: meta.task_key,
        content: peerOfChat(meta.chat_id)
          ? content
          : `OnePM taskId: ${meta.chat_id}\n${content}`,
      });
    scheduler.wake();
  },
});

try {
  await feed.skipHistory();
} catch (error) {
  server?.close();
  throw error;
}
const interactive = process.stdin.isTTY && process.stdout.isTTY;
if (interactive && inbox.legacyTasks().length) {
  const signal = AbortSignal.timeout(REPORT_RECOVERY_MS);
  const reader = createAgentClient(baseUrl, apiKey, signal);
  inbox.restore(
    await recoverTaskReports(inbox.legacyTasks(), reader, self, secrets),
  );
}
let starting = true;
const wake = () => {
  if (stopped || starting) return;
  void reporter.sync(state.loadAccess());
  void feed.drain();
  scheduler.wake();
};
const socket = connectAgentSocket({
  baseUrl,
  apiKey,
  onWake: wake,
  onReplaced: () => stop(),
  log,
});
const poll = setInterval(wake, SELF_RETRY_MS);
const stop = () => {
  if (stopped) return;
  stopped = true;
  terminal?.close();
  unwatchFile(limitFile, refreshLimit);
  clearInterval(poll);
  socket.stop();
  scheduler.stop();
  server?.close();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
if (interactive) {
  log(
    `Listening for @${self.handle}. Private Codex chat opens now. Exit Codex to disconnect.`,
  );
  const directory = resolve(profileRoot, "terminal");
  mkdirSync(directory, { recursive: true, mode: PRIVATE_DIR_MODE });
  try {
    terminal = await openTerminal(
      profileRoot,
      directory,
      codexEnv,
      inbox.reports(),
      (code) => {
        terminal = undefined;
        if (!stopped && code) process.exitCode = code;
        stop();
      },
    );
    if (stopped) terminal.close();
  } catch {
    log("Could not open the Codex terminal.");
    process.exitCode = FAILURE_EXIT;
    stop();
  }
} else {
  log(`Listening for @${self.handle}. Press Ctrl+C to stop.`);
}
if (!stopped) {
  starting = false;
  refreshLimit();
  watchFile(limitFile, { interval: TASK_LIMIT_REFRESH_MS }, refreshLimit);
  wake();
}
