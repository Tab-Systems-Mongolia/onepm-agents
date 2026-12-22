import {
  BASE_LINE,
  BOT_BRANCH_PREFIX,
  FIRST_PARAGRAPH,
  LEFTOVER_MENTION,
  LINE_BREAK,
  MAX_REF_LENGTH,
  MENTION_ELEMENT,
  MENTION_PLACEHOLDER,
} from "../constants/index.ts";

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

// A target branch counts only as the very first line of the comment's own
// text, read from the comment as its author sent it: the first line of a
// leading paragraph in HTML, or the first line of plain text or Markdown.
// Anywhere else (quotes, code, later lines, the task title) it is ignored, so
// no difference between parsers can matter.
export const requestedBases = (comment: string | null | undefined) => {
  const text = (comment ?? "")
    .replace(MENTION_ELEMENT, MENTION_PLACEHOLDER)
    .replace(/^\s+/, "");
  const paragraph = text.startsWith("<")
    ? FIRST_PARAGRAPH.exec(text)?.[1].trim()
    : text;
  const first = paragraph?.split(LINE_BREAK)[0] ?? "";
  // A mention the replacement couldn't read: no base at all.
  if (LEFTOVER_MENTION.test(text)) return [];
  const name = BASE_LINE.exec(first)?.[1];
  return name ? [name] : [];
};

export const isBotBranch = (name: string) =>
  name.toLowerCase().startsWith(BOT_BRANCH_PREFIX);
