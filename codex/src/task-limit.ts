import { createInterface } from "node:readline";
import { TASK_LIMIT_TOOLS, UNSUPPORTED_METHOD } from "./constants/index.ts";
import { readTaskLimit, saveTaskLimit } from "./repositories/index.ts";

// Local stdio MCP runs only in the foreground Codex CLI. No OnePM key or network required.
const profile = process.argv[2];
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const reply = (result: unknown) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  switch (method) {
    case "initialize":
      reply({
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "onepm_local", version: "1.0.0" },
      });
      break;
    case "ping":
      reply({});
      break;
    case "tools/list":
      reply({ tools: TASK_LIMIT_TOOLS });
      break;
    case "tools/call":
      try {
        if (params.name === "set_task_limit")
          saveTaskLimit(profile, params.arguments?.limit);
        else if (params.name !== "get_task_limit")
          throw new RangeError("Unknown tool.");
        reply({
          content: [
            {
              type: "text",
              text: JSON.stringify({ limit: readTaskLimit(profile) }),
            },
          ],
        });
      } catch (error) {
        reply({
          isError: true,
          content: [
            {
              type: "text",
              text:
                error instanceof RangeError
                  ? error.message
                  : "Could not access the local task limit.",
            },
          ],
        });
      }
      break;
    default:
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: UNSUPPORTED_METHOD, message: "Unsupported method" },
        }) + "\n",
      );
  }
}
