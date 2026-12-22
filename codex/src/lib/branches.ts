import {
  BASE_LINE,
  MARKDOWN_FENCE,
  MAX_REF_LENGTH,
  QUOTED_ELEMENT,
  QUOTED_OPENING,
} from "../constants/index.ts";
import { readableText } from "../../../claude-code/src/lib/eventMessage.mjs";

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

// Reads `base:` lines from the comment as its author sent it (HTML or
// Markdown), before it is flattened into the event text. Quoted and code
// blocks hold words the author repeated, not their own request, so they
// never count.
export const requestedBases = (comment: string | null | undefined) => {
  let html = comment ?? "";
  for (let previous = ""; previous !== html; ) {
    previous = html;
    html = html.replace(QUOTED_ELEMENT, "");
  }
  const unclosed = QUOTED_OPENING.exec(html);
  if (unclosed) html = html.slice(0, unclosed.index);
  const text: string = readableText(html);
  let fenced = false;
  return text
    .split("\n")
    .filter((line) => {
      if (MARKDOWN_FENCE.test(line)) fenced = !fenced;
      else if (!fenced) return true;
      return false;
    })
    .flatMap((line) => BASE_LINE.exec(line)?.[1] ?? []);
};
