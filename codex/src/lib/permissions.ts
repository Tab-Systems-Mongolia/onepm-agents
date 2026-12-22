import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  HIDDEN_HOME_PATHS,
  PERMISSION_PROFILE,
  WORKER_ENV,
} from "../constants/index.ts";

// Whether a variable is one event workers inherit.
export const isWorkerEnv = (name: string) =>
  WORKER_ENV.some((pattern) =>
    new RegExp("^" + pattern.replaceAll("*", ".*") + "$", "i").test(name),
  );

// Supply the profile for this process only. Passing the legacy sandbox field
// on a thread would silently discard these read restrictions.
export const codexArgs = (
  profile: string,
  home: string,
  interactive: boolean,
) => {
  const profiles = join(home, ".onepm-codex", "profiles");
  const protectedPaths = [
    ...["state/**", "access.json", "dropped.json"].flatMap((path) => [
      join(profile, path),
      join(profiles, "**", path),
    ]),
    join(profile, ".env"),
    join(profile, "codex-home", "**"),
    join(profiles, "**", ".env"),
    join(profiles, "**", "codex-home", "**"),
    ...(!interactive
      ? [
          ...HIDDEN_HOME_PATHS.map((path) => join(home, path)),
          join(profile, "terminal", "**"),
          join(profiles, "**", "terminal", "**"),
        ]
      : []),
    join(home, ".ssh", "**"),
    join(home, ".codex", "auth.json"),
  ];
  const filesystem = protectedPaths
    .map((path) => `${JSON.stringify(path)} = "deny"`)
    .join(", ");
  return [
    "-c",
    interactive
      ? 'mcp_servers.onepm.default_tools_approval_mode="prompt"'
      : 'mcp_servers.onepm.default_tools_approval_mode="approve"',
    "-c",
    "features.memories=false",
    "-c",
    interactive
      ? 'shell_environment_policy.exclude=["ONEPM_AGENT_KEY","OPENAI_API_KEY"]'
      : `shell_environment_policy.include_only=${JSON.stringify(WORKER_ENV)}`,
    "-c",
    `default_permissions="${PERMISSION_PROFILE}"`,
    "-c",
    `permissions.${PERMISSION_PROFILE}={ extends = ":workspace", filesystem = { ${filesystem} } }`,
  ];
};

export const appServerArgs = (profile: string, home = homedir()) => [
  ...codexArgs(profile, home, false),
  "app-server",
  "--listen",
  "stdio://",
];

export const terminalArgs = (profile: string, home = homedir()) => [
  ...codexArgs(profile, home, true),
  "-c",
  `mcp_servers.onepm_local={command=${JSON.stringify(process.execPath)},args=${JSON.stringify([fileURLToPath(new URL("../task-limit.ts", import.meta.url)), profile])},default_tools_approval_mode="prompt"}`,
  "--ask-for-approval",
  "on-request",
];
