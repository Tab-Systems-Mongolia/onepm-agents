import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appServerArgs,
  isWorkerEnv,
  terminalArgs,
} from "../../src/lib/index.ts";
import {
  CODE_MODE_OFF,
  CODE_MODE_UNSTARTED,
  WORKER_ENV,
  replyInstructions,
} from "../../src/constants/index.ts";

test("a custom workspace protects its own credentials and all standard OnePM profiles", () => {
  const args = appServerArgs("/srv/custom agent", "/users/service");
  assert.ok(args.includes('default_permissions="onepm"'));
  const profile = args.find((option) =>
    option.startsWith("permissions.onepm="),
  );
  assert.ok(profile);
  assert.match(profile, /extends = ":workspace"/);
  for (const path of [
    "/srv/custom agent/state/**",
    "/srv/custom agent/access.json",
    "/users/service/.onepm-codex/profiles/**/state/**",
    "/users/service/.onepm-codex/profiles/**/dropped.json",
    "/srv/custom agent/.env",
    "/srv/custom agent/codex-home/**",
    "/users/service/.onepm-codex/profiles/**/.env",
    "/users/service/.onepm-codex/profiles/**/codex-home/**",
    "/users/service/.codex/auth.json",
    "/users/service/.ssh/**",
  ]) {
    assert.ok(profile.includes(`"${path}" = "deny"`), path);
  }
});

test("only OnePM MCP tools can run unattended", () => {
  const args = appServerArgs("/srv/agent", "/users/service");
  assert.deepEqual(
    args.filter((option) => option.includes("approval_mode")),
    ['mcp_servers.onepm.default_tools_approval_mode="approve"'],
  );
});

test("terminal and event workers isolate prompts and approvals", () => {
  const worker = appServerArgs("/srv/profile", "/users/service");
  const terminal = terminalArgs("/srv/profile", "/users/service");
  for (const args of [worker, terminal]) {
    assert.ok(args.includes("features.memories=false"));
    assert.ok(args.join(" ").includes('"/srv/profile/.env" = "deny"'));
  }
  assert.ok(
    terminal.includes(
      'shell_environment_policy.exclude=["ONEPM_AGENT_KEY","OPENAI_API_KEY"]',
    ),
  );
  assert.ok(worker.join(" ").includes('"/srv/profile/terminal/**" = "deny"'));
  assert.ok(
    !terminal.join(" ").includes('"/srv/profile/terminal/**" = "deny"'),
  );
  assert.ok(
    terminal.includes('mcp_servers.onepm.default_tools_approval_mode="prompt"'),
  );
  assert.ok(!terminal.includes("app-server"));
  assert.deepEqual(terminal.slice(-2), ["--ask-for-approval", "on-request"]);
});

test("a turn without code access answers coding requests with one plain sentence", () => {
  assert.ok(replyInstructions().includes(CODE_MODE_OFF));
  assert.match(CODE_MODE_OFF, /repository\.json/);
  assert.ok(!replyInstructions(false, true).includes(CODE_MODE_OFF));
  assert.ok(replyInstructions(false, true).includes(CODE_MODE_UNSTARTED));
  assert.ok(!replyInstructions(true).includes("can't change code"));
});

test("event workers can't read common credential stores", () => {
  const worker = appServerArgs("/srv/profile", "/users/service").join(" ");
  for (const path of [
    "/users/service/.netrc",
    "/users/service/.npmrc",
    "/users/service/.aws/**",
    "/users/service/.docker/**",
    "/users/service/.onepm-agent/**",
    "/users/service/.config/**",
    "/users/service/.expo/**",
    "/users/service/Library/Keychains/**",
    "/users/service/**/.env",
    "/users/service/**/.env.*",
    "/users/service/.git-credentials",
    "/users/service/.claude/**",
    "/users/service/.claude.json",
    "/users/service/.openclaw/**",
    "/users/service/.hermes/**",
    "/users/service/.codex/**",
    "/users/service/.kube/**",
    "/users/service/.gnupg/**",
    "/users/service/.ssh/**",
  ])
    assert.ok(worker.includes(`"${path}" = "deny"`), path);
  // Each path once: a repeated key would make the TOML invalid.
  const keys = [...worker.matchAll(/"([^"]+)" = "deny"/g)].map((m) => m[1]);
  assert.equal(new Set(keys).size, keys.length);
  const terminal = terminalArgs("/srv/profile", "/users/service").join(" ");
  assert.ok(!terminal.includes('"/users/service/.npmrc" = "deny"'));
});

test("event workers and setup inherit only an allowlist of variables", () => {
  const worker = appServerArgs("/srv/profile", "/users/service");
  const policy = worker.find((arg) =>
    arg.startsWith("shell_environment_policy."),
  );
  assert.equal(
    policy,
    `shell_environment_policy.include_only=${JSON.stringify(WORKER_ENV)}`,
  );
  for (const name of ["PATH", "HOME", "LC_ALL", "TMPDIR"])
    assert.ok(isWorkerEnv(name), name);
  for (const name of [
    "ONEPM_AGENT_KEY",
    "OPENAI_API_KEY",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GIT_ASKPASS",
    "SSH_AUTH_SOCK",
    "AWS_SECRET_ACCESS_KEY",
    "NPM_TOKEN",
    "MY_PASSWORD",
    "XPATH",
    "PATHX",
  ])
    assert.ok(!isWorkerEnv(name), name);
});
