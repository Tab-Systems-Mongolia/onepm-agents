import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { appServerArgs, terminalArgs } from "../../src/lib/index.ts";
import { readTaskLimit } from "../../src/repositories/index.ts";

test("private chat changes persist per profile and invalid limits leave the last value intact", (t) => {
  const profile = mkdtempSync(join(tmpdir(), "onepm local "));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  mkdirSync(join(profile, "terminal"));
  assert.equal(readTaskLimit(profile), 3);
  assert.ok(!appServerArgs(profile).some((arg) => arg.includes("onepm_local")));
  const config = terminalArgs(profile).find((arg) =>
    arg.startsWith("mcp_servers.onepm_local="),
  );
  assert.ok(config);
  assert.ok(config.includes('default_tools_approval_mode="prompt"'));
  const args = [
    fileURLToPath(new URL("../../src/task-limit.ts", import.meta.url)),
    profile,
  ];
  assert.ok(config.includes(JSON.stringify(args)));
  const call = (name: string, limit?: unknown) => {
    const child = spawnSync(process.execPath, args, {
      input:
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: { limit } },
        }) + "\n",
      encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout).result;
  };
  for (const limit of [1, 5, 2]) {
    assert.equal(
      JSON.parse(call("set_task_limit", limit).content[0].text).limit,
      limit,
    );
    assert.equal(readTaskLimit(profile), limit);
  }
  for (const invalid of [0, 6, 1.5, "2", null, undefined]) {
    assert.equal(call("set_task_limit", invalid).isError, true);
  }
  assert.equal(JSON.parse(call("get_task_limit").content[0].text).limit, 2);
  assert.equal(readTaskLimit(join(profile, "other")), 3);
});
