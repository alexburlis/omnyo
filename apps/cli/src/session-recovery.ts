import { readCliSession } from "@omnyo/config/cli";
import { createCliOmnyoSdk } from "./client.js";

type Binding = ReturnType<typeof readCliSession>;

export async function recoverCliSession(
  binding: Binding,
  env: NodeJS.ProcessEnv,
  lookup: (context: Binding) => Promise<{
    id: string;
    status: string;
    environmentId: string | null;
    projectId: string;
    archivedAt: number | null;
    deletedAt: number | null;
  }> = (context) =>
    createCliOmnyoSdk(context.serverUrl, { requestAccess: false }).threads.get({
      threadId: context.threadId,
    }),
) {
  const values: Record<string, string> = {
    OMNYO_THREAD_ID: binding.threadId,
    OMNYO_PROJECT_ID: binding.projectId,
    OMNYO_ENVIRONMENT_ID: binding.environmentId,
    OMNYO_SERVER_URL: binding.serverUrl,
  };

  if (
    env.OMNYO_SERVER_HEADERS ||
    env.OMNYO_RUN_TOKEN ||
    env.OMNYO_AUTOMATION_ID ||
    env.OMNYO_AUTOMATION_RUN_ID ||
    env.OMNYO_AGENT_ISOLATION_MODE ||
    Object.entries(values).some(
      ([key, value]) => env[key] && env[key] !== value,
    )
  ) {
    throw new Error("Cannot replace existing Omnyo session context.");
  }

  const thread = await lookup(binding);

  if (
    thread.id !== binding.threadId ||
    thread.status !== "active" ||
    thread.environmentId !== binding.environmentId ||
    thread.projectId !== binding.projectId ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null
  ) {
    throw new Error("Omnyo session is no longer active in this environment.");
  }

  Object.assign(env, values);
}

export async function applyCliSession(key: string) {
  let binding: Binding;

  try {
    binding = readCliSession(key);
  } catch {
    throw new Error("Omnyo CLI session is unavailable or expired.");
  }

  await recoverCliSession(binding, process.env);
}
