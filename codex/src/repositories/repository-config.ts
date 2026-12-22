import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_BASE,
  MAX_SETUP_STEPS,
  REPOSITORY_CONFIG_FILE,
} from "../constants/index.ts";
import { isBranchPattern } from "../lib/index.ts";
import type { RepositoryConfig } from "../types/index.ts";

export const repositoryConfigPath = (profile: string) =>
  join(profile, "state", REPOSITORY_CONFIG_FILE);

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const isCommand = (step: unknown): step is string[] =>
  Array.isArray(step) &&
  step.length > 0 &&
  step.every((part) => typeof part === "string" && part !== "");

// Undefined while code mode is off for this project. A malformed file throws.
export const readRepositoryConfig = (
  profile: string,
  projectId: string | null | undefined,
): RepositoryConfig | undefined => {
  let raw: string;
  try {
    raw = readFileSync(repositoryConfigPath(profile), "utf8");
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  const config = JSON.parse(raw);
  if (
    !config ||
    !projectId ||
    config.projectId !== projectId ||
    !Array.isArray(config.assigners)
  )
    return;
  const { repository, baseBranches = [DEFAULT_BASE], setup = [] } = config;
  if (
    typeof repository !== "string" ||
    !/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9_.-]*$/i.test(repository)
  )
    throw new Error("Invalid GitHub repository");
  if (
    !Array.isArray(baseBranches) ||
    !baseBranches.length ||
    !baseBranches.every(isBranchPattern)
  )
    throw new Error("Invalid baseBranches");
  if (
    !Array.isArray(setup) ||
    setup.length > MAX_SETUP_STEPS ||
    !setup.every(isCommand)
  )
    throw new Error("Invalid setup");
  return {
    projectId,
    repository,
    assigners: config.assigners.filter(
      (id: unknown) => typeof id === "string" && id !== "",
    ),
    baseBranches,
    setup,
  };
};
