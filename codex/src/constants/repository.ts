export const REPOSITORY_CONFIG_FILE = "repository.json";
export const REPOSITORY_TASKS_FILE = "repository-tasks.json";
export const DEFAULT_BASE = "main";
export const MAX_REF_LENGTH = 200;
export const MAX_SETUP_STEPS = 5;
export const COMMAND_TIMEOUT_MS = 120_000;
export const SETUP_TIMEOUT_MS = 15 * 60_000;
export const PROTECTED_FILES =
  /(^|\/)(\.github|\.gitmodules|\.env[^/]*|\.npmrc|\.ssh|[^/]*\.(pem|key))(\/|$)/i;
// Applied to every host-side Git command. The worker controls the checkout,
// so Git must never enter a nested repository or submodule there: its config
// (core.fsmonitor and others) would run commands on the host.
export const SAFE_GIT_CONFIG = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "diff.ignoreSubmodules=all",
  "status.submoduleSummary=false",
  "submodule.recurse=false",
  "fetch.recurseSubmodules=false",
  "push.recurseSubmodules=no",
];
export const GITLINK_MODE = "160000";
// Mentions become this fixed text before a base line is read, so a label
// can't add a line of its own.
export const MENTION_PLACEHOLDER = "@mention";
// Opening tags may hold `>` inside quoted attribute values.
export const MENTION_ELEMENT =
  /<kaneo-mention\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/kaneo-mention\s*>/gi;
export const LEFTOVER_MENTION = /kaneo-mention/i;
export const FIRST_PARAGRAPH =
  /^<p\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/p\s*>/i;
export const LINE_BREAK = /<br\s*\/?>|\r?\n/i;
// The whole line: mentions, then the base. No markup, entities or spaces.
export const BASE_LINE = /^(?:@mention\s+)*base:\s*([^\s<>&]+)\s*$/;
// Branches the bridge creates and pushes to. Never a target.
export const BOT_BRANCH_PREFIX = "onepm/";
const MEGABYTE = 1024 * 1024;
// What host Git's copy of a checkout may hold, and how long copying may block
// the bridge, before the job is refused.
export const SNAPSHOT_LIMITS = {
  maxFileBytes: 50 * MEGABYTE,
  maxTotalBytes: 1024 * MEGABYTE,
  maxEntries: 200_000,
  deadlineMs: 120_000,
  chunkBytes: MEGABYTE,
};
export const EXECUTABLE_BIT = 0o100;
// Not copied for host Git unless Git tracks files inside: installed
// dependencies are never published.
export const UNCOPIED_DIRECTORY = "node_modules";
