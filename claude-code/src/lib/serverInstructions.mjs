import {
  ESSENTIAL_INSTRUCTIONS,
  MORE_INSTRUCTIONS,
} from "../constants/channel.mjs";

// The summary goes in the middle: at the end it would be cut (ONEPM-360).
export const serverInstructions = (summary) =>
  [ESSENTIAL_INSTRUCTIONS, summary, MORE_INSTRUCTIONS]
    .filter(Boolean)
    .join("\n\n");
