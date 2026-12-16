import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createStateFiles } from "../../../claude-code/src/services/stateFiles.mjs";

export const findSavedAgent = (
  root: string,
  baseUrl: string,
  handle: string,
  agentId?: string,
) => {
  const directory = join(root, "profiles", handle);
  if (!existsSync(directory)) return;
  let match;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      (agentId && entry.name !== encodeURIComponent(agentId))
    )
      continue;
    const path = join(directory, entry.name);
    const settings: Record<string, string> =
      createStateFiles(path).readEnvValues();
    if (settings.ONEPM_URL !== baseUrl || !settings.ONEPM_AGENT_KEY) continue;
    if (match)
      throw new Error(
        "Multiple saved agents have this handle. Copy the command from the project's Connect dialog to select one.",
      );
    match = { id: entry.name, apiKey: settings.ONEPM_AGENT_KEY };
  }
  return match;
};
