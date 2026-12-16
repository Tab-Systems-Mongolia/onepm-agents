import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_TASK_LIMIT,
  MAX_TASK_LIMIT,
  MIN_TASK_LIMIT,
  PRIVATE_FILE_MODE,
} from "../constants/index.ts";

export const taskLimitPath = (profile: string) =>
  join(profile, "terminal", ".onepm-task-limit");

export const validTaskLimit = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= MIN_TASK_LIMIT &&
  value <= MAX_TASK_LIMIT;

export const readTaskLimit = (profile: string) => {
  try {
    const value = Number(readFileSync(taskLimitPath(profile), "utf8"));
    if (validTaskLimit(value)) return value;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }
  return DEFAULT_TASK_LIMIT;
};

export const saveTaskLimit = (profile: string, value: unknown) => {
  if (!validTaskLimit(value))
    throw new RangeError(
      `Use a whole number from ${MIN_TASK_LIMIT} to ${MAX_TASK_LIMIT}.`,
    );
  const path = taskLimitPath(profile);
  const temporary = path + "." + process.pid;
  writeFileSync(temporary, String(value), {
    mode: PRIVATE_FILE_MODE,
    flag: "wx",
  });
  renameSync(temporary, path);
};
