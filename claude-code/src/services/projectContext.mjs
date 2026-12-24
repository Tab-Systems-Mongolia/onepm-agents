import { errorMessage } from "../lib/errorMessage.mjs";
import { formatAutomations } from "../lib/automations.mjs";
import { formatProjectContext } from "../lib/projectContext.mjs";

const settled = (outcome) =>
  outcome.status === "fulfilled" ? outcome.value : undefined;

// Reads the agent's project with its own key: who it is, then the project,
// its columns, its GitHub repositories, its wiki's titles and where git events
// move its tasks. Gives up after timeoutMs so the
// session isn't held up; the server then starts with plain instructions.
export const loadProjectContext = async ({ client, timeoutMs, log }) => {
  const controller = new AbortController();
  const init = { signal: controller.signal };
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`timed out after ${timeoutMs} ms`));
    }, timeoutMs);
  });

  const load = async () => {
    const self = await client.self(init);
    const [project, columns, repositories, automations, pages] =
      await Promise.allSettled([
        client.project(self.projectId, init),
        client.columns(self.projectId, init),
        client.repositories(self.projectId, init),
        client.automations(init),
        client.pages(self.projectId, init),
      ]);
    const statuses = settled(columns);
    return {
      self,
      // Slugs of the final columns, or null when they couldn't be read.
      finalStatuses: Array.isArray(statuses)
        ? statuses.filter((column) => column.isFinal).map(({ slug }) => slug)
        : null,
      summary: formatProjectContext({
        self,
        project: settled(project),
        columns: settled(columns),
        repositories: settled(repositories),
        automations: settled(automations),
        pages: settled(pages),
      }),
      // The same automations for get_task, or null when they couldn't be read.
      automations: formatAutomations(settled(automations)),
    };
  };

  try {
    return await Promise.race([load(), timeout]);
  } catch (error) {
    log(`starting without the project summary: ${errorMessage(error)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
};
