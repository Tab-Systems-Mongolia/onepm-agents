import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appServerArgs } from "../src/lib/index.ts";
import { connectAppServer } from "../src/services/index.ts";

// Drive the pinned CLI through a local Responses endpoint. A fake app-server
// alone cannot catch Codex rejecting tools before a request reaches OnePM.
test("unattended Codex turns reach OnePM read and write tools", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "onepm-mcp-"));
  const cwd = join(home, "workspace");
  const codexHome = join(home, "codex-home");
  mkdirSync(cwd);
  mkdirSync(codexHome);
  const calls: string[] = [];
  const names = ["get_task", "create_task", "update_task_status"];
  let turn = 0;
  const api = createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url === "/mcp") {
      const { id, method, params } = JSON.parse(body);
      if (id === undefined) {
        response.writeHead(202).end();
        return;
      }
      if (method === "tools/call") calls.push(params.name);
      const reply =
        method === "initialize"
          ? {
              protocolVersion: params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "onepm", version: "1" },
            }
          : method === "tools/list"
            ? {
                tools: names.map((name) => ({
                  name,
                  description: name,
                  inputSchema: { type: "object", properties: {} },
                })),
              }
            : { content: [{ type: "text", text: "ok" }] };
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result: reply }));
      return;
    }
    if (request.url !== "/v1/responses") {
      response.writeHead(404).end();
      return;
    }
    const index = turn++;
    const id = "response_" + index;
    const item = names[index]
      ? {
          type: "function_call",
          namespace: "mcp__onepm",
          name: names[index],
          arguments: "{}",
          call_id: "call_" + index,
          id: "fc_" + index,
        }
      : {
          type: "message",
          role: "assistant",
          id: "msg_final",
          content: [{ type: "output_text", text: "done" }],
        };
    response.setHeader("Content-Type", "text/event-stream");
    for (const event of [
      { type: "response.created", response: { id } },
      { type: "response.output_item.done", item },
      {
        type: "response.completed",
        response: { id, status: "completed", output: [item] },
      },
    ])
      response.write(
        "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n",
      );
    response.end();
  });
  t.after(() => {
    api.close();
    api.closeAllConnections();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const address = api.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  writeFileSync(
    join(codexHome, "config.toml"),
    `model_provider="mock"
model="gpt-5.1-codex"
[model_providers.mock]
name="mock"
base_url="${url}/v1"
wire_api="responses"
[mcp_servers.onepm]
url="${url}/mcp"
`,
  );
  const server = connectAppServer({
    args: appServerArgs(home, home),
    cwd,
    env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: codexHome },
    turnTimeoutMs: 15000,
  });
  try {
    await server.ready;
    const thread = await server.openThread(null);
    await server.startTurn(thread, "Exercise task tools");
    assert.deepEqual(calls, names);
  } finally {
    server.close();
  }
});
