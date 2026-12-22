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
  const home = mkdtempSync(join(tmpdir(), "onepm-exec-"));
  const job = join(home, "jobs", "task");
  const codexHome = join(home, "codex-home");
  const state = join(home, "state");
  for (const dir of [job, codexHome, state])
    mkdirSync(dir, { recursive: true });
  writeFileSync(join(state, "repository.json"), "{}");
  writeFileSync(
    join(codexHome, "config.toml"),
    '[mcp_servers.onepm]\nurl = "http://127.0.0.1:9/mcp"\n',
  );
  const server = connectAppServer({
    command: process.env.CODEX_BIN ?? "codex",
    args: appServerArgs(home),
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
    rmSync(home, { recursive: true, force: true });
  });
  await server.ready;
  const code = async (script: string) =>
    (await server.exec(["/bin/sh", "-c", script], job, 20_000)).exitCode;
  assert.equal(await code("echo ok > file && cat file"), 0);
  assert.notEqual(await code(`cat "${state}/repository.json"`), 0);
  assert.notEqual(await code(`touch "${homedir()}/.onepm-exec-check"`), 0);
  assert.equal(await code('test -z "$ONEPM_AGENT_KEY$GH_TOKEN"'), 0);
});
