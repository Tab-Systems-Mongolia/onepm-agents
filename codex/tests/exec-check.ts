import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appServerArgs } from "../src/lib/index.ts";
import { connectAppServer } from "../src/services/index.ts";

// Workspace setup runs repository code: only the real CLI can show that
// command/exec applies the bridge's permission profile.
test("command/exec runs inside the worker's sandbox", async (t) => {
  // A stand-in home with fake credential files; real ones are never read.
  const fakeHome = mkdtempSync(join(tmpdir(), "onepm-exec-"));
  const home = join(fakeHome, ".onepm-codex", "profiles", "check");
  const job = join(home, "jobs", "task");
  const codexHome = join(home, "codex-home");
  const state = join(home, "state");
  const secrets = [
    ".config/tool/credentials.json",
    ".expo/state.json",
    "Library/Keychains/login.keychain-db",
    "Documents/app/.env",
    "Documents/app/deep/.env.local",
  ];
  for (const dir of [job, codexHome, state])
    mkdirSync(dir, { recursive: true });
  for (const path of [...secrets, "Documents/app/readme.txt"]) {
    mkdirSync(join(fakeHome, path, ".."), { recursive: true });
    writeFileSync(join(fakeHome, path), "fake");
  }
  writeFileSync(join(job, ".env.example"), "fake");
  writeFileSync(join(state, "repository.json"), "{}");
  writeFileSync(
    join(codexHome, "config.toml"),
    '[mcp_servers.onepm]\nurl = "http://127.0.0.1:9/mcp"\n',
  );
  const server = connectAppServer({
    command: process.env.CODEX_BIN ?? "codex",
    args: appServerArgs(home, fakeHome),
    cwd: home,
    env: {
      ...process.env,
      CODEX_HOME: codexHome,
      ONEPM_AGENT_KEY: "test",
      GH_TOKEN: "test",
    },
  });
  t.after(() => {
    server.close();
    // The killed app-server may still be writing to codex-home/.tmp (plugin
    // clones) for a moment, so removal retries on ENOTEMPTY instead of failing.
    rmSync(fakeHome, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 250,
    });
  });
  await server.ready;
  const code = async (script: string) =>
    (await server.exec(["/bin/sh", "-c", script], job, 20_000)).exitCode;
  assert.equal(await code("echo ok > file && cat file"), 0);
  assert.notEqual(await code(`cat "${state}/repository.json"`), 0);
  assert.notEqual(await code(`touch "${homedir()}/.onepm-exec-check"`), 0);
  assert.equal(await code('test -z "$ONEPM_AGENT_KEY$GH_TOKEN"'), 0);
  for (const path of secrets)
    assert.notEqual(await code(`cat "${join(fakeHome, path)}"`), 0, path);
  assert.equal(await code(`cat "${fakeHome}/Documents/app/readme.txt"`), 0);
  // The job keeps its own checkout, except env files, which are hidden too.
  assert.equal(await code("git init -q && git status --porcelain"), 0);
  assert.notEqual(await code("cat .env.example"), 0);
});
