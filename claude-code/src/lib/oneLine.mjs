import { CONTEXT_NAME_MAX_LENGTH } from "../constants/channel.mjs";

// Line and paragraph breaks of any kind (U+0085 and U+2028 among them) and
// other control characters become spaces; invisible format characters (such
// as bidi overrides) go.
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const INVISIBLE = /\p{Cf}/gu;

// Workspace-written text as one line, at any length.
export const flatLine = (value) =>
  String(value ?? "")
    .replace(INVISIBLE, "")
    .replace(BREAKS, " ")
    .replace(/\s+/g, " ")
    .trim();

// Workspace-written text goes into the server instructions as one short line.
export const oneLine = (value) => {
  const text = flatLine(value);
  return text.length > CONTEXT_NAME_MAX_LENGTH
    ? `${text.slice(0, CONTEXT_NAME_MAX_LENGTH)}…`
    : text;
};
