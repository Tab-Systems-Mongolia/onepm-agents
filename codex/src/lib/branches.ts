import { MAX_REF_LENGTH } from "../constants/index.ts";

// Stricter than git: the name is also a command argument and part of a refspec.
export const isSafeBranch = (name: string) =>
  name.length <= MAX_REF_LENGTH &&
  /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/.test(name) &&
  !name.includes("..") &&
  !/^refs\//i.test(name) &&
  !/^HEAD$/i.test(name) &&
  !name.split("/").some((part) => /(\.|\.lock)$/i.test(part));

export const isBranchPattern = (pattern: unknown): pattern is string =>
  typeof pattern === "string" && isSafeBranch(pattern.replaceAll("*", "x"));

// `*` stands for any characters inside one path segment.
export const matchesBranch = (name: string, patterns: string[]) =>
  isSafeBranch(name) &&
  patterns.some((pattern) =>
    new RegExp(
      "^" +
        pattern
          .split("*")
          .map((part) => part.replace(/[.\-/]/g, "\\$&"))
          .join("[^/]*") +
        "$",
    ).test(name),
  );

// Event content is a header (task title, sender), a blank line, then the
// comment. Only the comment counts: anyone may have written the title.
export const requestedBases = (content: string) => {
  const start = content.indexOf("\n\n");
  if (start < 0) return [];
  return content
    .slice(start)
    .split("\n")
    .flatMap((line) => /^\s*base:\s*(.*?)\s*$/.exec(line)?.[1] ?? []);
};
