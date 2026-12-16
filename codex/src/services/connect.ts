import type { ConnectOptions } from "../types/index.ts";
import type { StdioOptions } from "node:child_process";
import {
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  HTTP_UNAUTHORIZED,
  HTTP_FORBIDDEN,
  RPC_TIMEOUT_MS,
} from "../constants/index.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { normalizeBaseUrl } from "../../../claude-code/src/lib/config.mjs";
import { createStateFiles } from "../../../claude-code/src/services/stateFiles.mjs";
import { findSavedAgent } from "../repositories/index.ts";
import {
  createOnepmClient,
  OnepmHttpError,
} from "../../../claude-code/src/services/onepmClient.mjs";

const promptKey = async () => {
  if (!process.stdin.isTTY)
    throw new Error("Run Connect in an interactive terminal.");
  const terminal = createInterface({
    input: process.stdin,
    output: new Writable({ write: (_chunk, _encoding, done) => done() }),
    terminal: true,
  });
  const cancel = new AbortController();
  terminal.once("SIGINT", () => cancel.abort());
  process.stderr.write("Paste the OnePM agent key (hidden): ");
  try {
    return (await terminal.question("", { signal: cancel.signal })).trim();
  } finally {
    terminal.close();
    process.stderr.write("\n");
  }
};

export const createAgentClient = (
  baseUrl: string,
  apiKey: string,
  signal?: AbortSignal,
) =>
  createOnepmClient(baseUrl, apiKey, (url, init) =>
    fetch(url, {
      ...init,
      redirect: "error",
      signal: signal ?? AbortSignal.timeout(RPC_TIMEOUT_MS),
    }),
  );

const assertProfileUrl = (savedUrl: string | undefined, baseUrl: string) => {
  if (savedUrl && normalizeBaseUrl(savedUrl) !== baseUrl)
    throw new Error("Use a separate profile for a different OnePM server.");
};

const identifyAgent = async (
  baseUrl: string,
  handle: string | undefined,
  apiKey: string,
  agentId?: string,
) => {
  if (!apiKey || /\s/.test(apiKey))
    throw new Error("Enter a single agent key.");
  const client = createAgentClient(baseUrl, apiKey);
  const self = await client.self();
  if (
    (handle && self.handle !== handle) ||
    typeof self.id !== "string" ||
    !self.id ||
    self.id === "." ||
    self.id === ".." ||
    (agentId && self.id !== agentId)
  )
    throw new Error("This key belongs to a different agent.");
  return { apiKey, client, self };
};

export const loadProfile = async (
  profilePath: string,
  env: NodeJS.ProcessEnv = process.env,
) => {
  if (!profilePath)
    throw new Error("Usage: node src/bridge.ts <profile-directory>");
  const settings: Record<string, string> =
    createStateFiles(profilePath).readEnvValues();
  const apiKey = env.ONEPM_AGENT_KEY || settings.ONEPM_AGENT_KEY;
  if (!apiKey) throw new Error("Set ONEPM_AGENT_KEY or run Connect.");
  const instance = env.ONEPM_URL || settings.ONEPM_URL;
  if (!instance || (settings.ONEPM_AGENT_KEY && !settings.ONEPM_URL))
    throw new Error("Missing OnePM server URL. Run Connect again.");
  const baseUrl = normalizeBaseUrl(instance);
  assertProfileUrl(settings.ONEPM_URL, baseUrl);
  return {
    profilePath,
    baseUrl,
    ...(await identifyAgent(baseUrl, undefined, apiKey)),
  };
};

export const reconnectAgent = async (
  root: string,
  baseUrl: string,
  handle: string,
  agentId?: string,
) => {
  const saved = findSavedAgent(root, baseUrl, handle, agentId);
  if (!saved) return;
  try {
    return await identifyAgent(
      baseUrl,
      handle,
      saved.apiKey,
      decodeURIComponent(saved.id),
    );
  } catch (error) {
    if (
      !(error instanceof OnepmHttpError) ||
      (error.status !== HTTP_UNAUTHORIZED && error.status !== HTTP_FORBIDDEN)
    )
      throw error;
    process.stderr.write(
      "OnePM rejected the saved key. Enter the current key to reconnect.\n",
    );
  }
};

export const connectProfile = async (
  instance: string,
  handle: string,
  {
    readKey = promptKey,
    root = join(homedir(), ".onepm-codex"),
    agentId,
  }: ConnectOptions = {},
) => {
  const baseUrl = normalizeBaseUrl(instance);
  if (!/^[a-z0-9_-]+$/.test(handle ?? ""))
    throw new Error("Invalid agent handle.");
  if (spawnSync("codex", ["--version"], { stdio: "ignore" }).status !== 0)
    throw new Error("Install Codex CLI and run Connect again.");
  process.stderr.write(`Connecting @${handle} to ${baseUrl}\n`);
  const saved = await reconnectAgent(root, baseUrl, handle, agentId);
  const { apiKey, client, self } =
    saved ?? (await identifyAgent(baseUrl, handle, await readKey(), agentId));

  const profilePath = join(
    root,
    "profiles",
    handle,
    encodeURIComponent(self.id),
  );
  const settings: Record<string, string> =
    createStateFiles(profilePath).readEnvValues();
  assertProfileUrl(settings.ONEPM_URL, baseUrl);
  const codexHome = join(profilePath, "codex-home");
  mkdirSync(codexHome, { recursive: true, mode: PRIVATE_DIR_MODE });
  const run = (args: string[], stdio: StdioOptions, input?: string) =>
    spawnSync("codex", args, {
      env: { ...process.env, CODEX_HOME: codexHome },
      stdio,
      input,
    }).status === 0;
  const signedIn = process.env.OPENAI_API_KEY
    ? run(
        ["login", "--with-api-key"],
        ["pipe", "ignore", "ignore"],
        process.env.OPENAI_API_KEY + "\n",
      )
    : run(["login", "status"], "ignore") || run(["login"], "inherit");
  if (!signedIn)
    throw new Error("Codex login failed. Run Connect again to retry.");
  if (
    !run(
      [
        "mcp",
        "add",
        "onepm",
        "--url",
        baseUrl + "/api/mcp",
        "--bearer-token-env-var",
        "ONEPM_AGENT_KEY",
      ],
      "inherit",
    )
  )
    throw new Error("Could not configure OnePM tools in Codex.");

  if (saved) {
    process.stderr.write("Reconnected with the saved OnePM key.\n");
    return { profilePath, baseUrl, apiKey, client, self };
  }
  const temporary = join(profilePath, `.env.${process.pid}`);
  writeFileSync(
    temporary,
    `ONEPM_URL=${baseUrl}\nONEPM_AGENT_KEY=${apiKey}\n`,
    {
      flag: "wx",
      mode: PRIVATE_FILE_MODE,
    },
  );
  renameSync(temporary, join(profilePath, ".env"));
  process.stderr.write(`Profile saved in ${profilePath}\n`);
  return { profilePath, baseUrl, apiKey, client, self };
};
