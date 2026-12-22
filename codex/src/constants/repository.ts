export const REPOSITORY_CONFIG_FILE = "repository.json";
export const REPOSITORY_TASKS_FILE = "repository-tasks.json";
export const DEFAULT_BASE = "main";
export const MAX_REF_LENGTH = 200;
export const MAX_SETUP_STEPS = 5;
export const COMMAND_TIMEOUT_MS = 120_000;
export const SETUP_TIMEOUT_MS = 15 * 60_000;
export const HIDDEN_ENV =
  /^(ONEPM_AGENT_KEY|OPENAI_API_KEY|GH_.*|GITHUB_.*|GIT_.*|SSH_AUTH_SOCK)$/;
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
// An innermost quote or code element: one that holds no element of its kind.
export const QUOTED_ELEMENT =
  /<(blockquote|pre|code)\b[^>]*>(?:(?!<\1\b)[\s\S])*?<\/\1\s*>/gi;
export const QUOTED_OPENING = /<(blockquote|pre|code)\b/i;
export const MARKDOWN_FENCE = /^ {0,3}(```|~~~)/;
// Indented four spaces or quoted with `>`, a Markdown line is not a request.
export const BASE_LINE = /^ {0,3}base:\s*(.*?)\s*$/;
