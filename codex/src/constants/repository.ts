export const REPOSITORY_CONFIG_FILE = "repository.json";
export const REPOSITORY_TASKS_FILE = "repository-tasks.json";
export const DEFAULT_BASE = "main";
export const MAX_REF_LENGTH = 200;
export const MAX_SETUP_STEPS = 5;
export const COMMAND_TIMEOUT_MS = 120_000;
export const SETUP_TIMEOUT_MS = 15 * 60_000;
export const HIDDEN_ENV =
  /^(ONEPM_AGENT_KEY|OPENAI_API_KEY|GH_.*|GITHUB_.*|GIT_.*)$/;
export const PROTECTED_FILES =
  /(^|\/)(\.github|\.gitmodules|\.env[^/]*|\.npmrc|\.ssh|[^/]*\.(pem|key))(\/|$)/i;
