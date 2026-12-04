import {
  AUTOMATION_EVENT_TEXT,
  AUTOMATIONS_HEADING,
  NO_AUTOMATIONS_TEXT,
} from "../constants/channel.mjs";
import { oneLine } from "./oneLine.mjs";

const connectionLine = ({ provider, repository, branchPattern, moves }) => {
  const where = [oneLine(provider), repository ? oneLine(repository) : null]
    .filter(Boolean)
    .join(" ");
  const pattern = branchPattern
    ? ` (a branch names its task as ${oneLine(branchPattern)})`
    : "";
  const steps = (Array.isArray(moves) ? moves : [])
    .filter(({ event }) => AUTOMATION_EVENT_TEXT[event])
    .map(
      ({ event, status }) =>
        `${AUTOMATION_EVENT_TEXT[event]} → ${oneLine(status)}`,
    )
    .join(", ");
  return `- ${where}${pattern}: ${steps}`;
};

// The project's status automations as a few lines, from OnePM's
// /project-agent/automations. Null when they couldn't be read, so an older
// OnePM leaves them out instead of claiming there are none.
export const formatAutomations = (automations) => {
  if (!Array.isArray(automations)) return null;
  if (automations.length === 0) return NO_AUTOMATIONS_TEXT;
  return [AUTOMATIONS_HEADING, ...automations.map(connectionLine)].join("\n");
};
