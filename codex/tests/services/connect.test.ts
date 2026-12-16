import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  connectProfile,
  reconnectAgent,
  loadProfile,
} from "../../src/services/index.ts";

test("Connect signs in once, configures MCP and keeps the saved key on an identity mismatch", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "onepm-connect-"));
  const savedPath = process.env.PATH;
  const savedKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  process.env.PATH = root + ":" + savedPath;
  t.after(() => {
    process.env.PATH = savedPath;
    if (savedKey !== undefined) process.env.OPENAI_API_KEY = savedKey;
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(
    join(root, "codex"),
    `#!/bin/sh
[ "$1" = "--version" ] && exit 0
if [ "$*" = "login --with-api-key" ]; then
  IFS= read -r secret
  [ "$secret" = "test-api-secret" ] || exit 1
fi
echo "$*" >> "$CODEX_HOME/calls"
if [ "$*" = "login status" ]; then test -f "$CODEX_HOME/signed-in"; exit $?; fi
if [ "$*" = "login" ]; then touch "$CODEX_HOME/signed-in"; fi
`,
    { mode: 0o700 },
  );
  let rejectKey: string | undefined;
  let status = 401;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, init: { headers: Record<string, string> }) => {
      assert.equal(url, "https://pm.example.test/api/project-agent/self");
      assert.equal((init as RequestInit).redirect, "error");
      if (rejectKey === init.headers["x-api-key"])
        return new Response(null, { status });
      const handle = init.headers["x-api-key"] === "bad" ? "other" : "bot";
      return Response.json({ handle, id: "agent-id" });
    },
  );
  const setup = (key: string) =>
    connectProfile("https://pm.example.test", "bot", {
      root,
      readKey: async () => key,
    });
  const { profilePath } = await setup("first-key");
  const reconnect = () =>
    connectProfile("https://pm.example.test/api/", "bot", {
      root,
      readKey: async () => assert.fail("unexpected key prompt"),
    });
  const file = join(profilePath, ".env");
  const before = statSync(file).ino;
  assert.equal((await reconnect()).apiKey, "first-key");
  assert.equal(statSync(file).ino, before);
  rejectKey = "first-key";
  status = 503;
  await assert.rejects(reconnect(), /503/);
  assert.equal(statSync(file).ino, before);
  status = 401;
  assert.equal((await setup("second-key")).apiKey, "second-key");
  process.env.OPENAI_API_KEY = "test-api-secret";
  await setup("second-key");
  rejectKey = "second-key";
  status = 403;
  await assert.rejects(setup("bad"), /different agent/);
  await assert.rejects(
    connectProfile("https://pm.example.test", "bot", {
      root,
      agentId: "another-id",
      readKey: async () => "first-key",
    }),
    /different agent/,
  );
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(readFileSync(file, "utf8"), /ONEPM_AGENT_KEY=second-key/);
  const calls = readFileSync(join(profilePath, "codex-home", "calls"), "utf8");
  assert.equal(calls.match(/^login$/gm)?.length, 1);
  assert.match(
    calls,
    /mcp add onepm --url https:\/\/pm.example.test\/api\/mcp --bearer-token-env-var ONEPM_AGENT_KEY/,
  );
  assert.match(calls, /^login --with-api-key$/m);
  assert.doesNotMatch(calls, /first-key|second-key|test-api-secret/);
});

test("reconnect never sends keys across instances or silently selects another project", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "onepm-saved-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const url = "https://pm.example.test";
  for (const [id, instance] of [
    ["one", url],
    ["two", url],
    ["three", url + "/other"],
  ]) {
    const dir = join(root, "profiles", "bot", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, ".env"),
      `ONEPM_URL=${instance}\nONEPM_AGENT_KEY=key-${id}\n`,
    );
  }
  const calls: string[] = [];
  let id = "two";
  t.mock.method(
    globalThis,
    "fetch",
    async (endpoint: string, init: { headers: Record<string, string> }) => {
      assert.equal(endpoint, url + "/api/project-agent/self");
      calls.push(init.headers["x-api-key"]);
      return Response.json({ id, handle: "bot" });
    },
  );
  assert.equal(
    await reconnectAgent(root, url + "/other", "bot", "one"),
    undefined,
  );
  assert.equal(await reconnectAgent(root, url, "other"), undefined);
  await assert.rejects(reconnectAgent(root, url, "bot"), /Multiple saved/);
  assert.deepEqual(calls, []);
  assert.equal((await reconnectAgent(root, url, "bot", "two"))?.self.id, "two");
  assert.deepEqual(calls, ["key-two"]);
  id = "one";
  await assert.rejects(
    reconnectAgent(root, url, "bot", "two"),
    /different agent/,
  );
});

test("a saved key is bound to its server and requests reject redirects", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "onepm-profile-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = join(root, ".env");
  const request = t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      assert.equal(init.redirect, "error");
      assert.ok(init.signal instanceof AbortSignal);
      return Response.json({ id: "agent", handle: "bot" });
    },
  );
  writeFileSync(env, "ONEPM_AGENT_KEY=fake\n");
  await assert.rejects(loadProfile(root, {}), /Missing OnePM server/);
  writeFileSync(
    env,
    "ONEPM_URL=https://pm.example.test\nONEPM_AGENT_KEY=fake\n",
  );
  await assert.rejects(
    loadProfile(root, { ONEPM_URL: "https://other.example.test" }),
    /separate profile/,
  );
  assert.equal(request.mock.callCount(), 0);
  await loadProfile(root, { ONEPM_URL: "https://pm.example.test/api/" });
  assert.equal(request.mock.callCount(), 1);
});
