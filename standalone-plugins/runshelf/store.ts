import type { PluginApi } from "@omnyo/plugin-sdk";
import { sessionReferenceSchema, type SessionReference } from "./contracts.ts";

const PREFIX = "refs/";

export function refKey(taskId: string, sessionId: string): string {
  return `${PREFIX}${encodeURIComponent(taskId)}/${encodeURIComponent(sessionId)}`;
}

export function createReferenceStore(kv: PluginApi["storage"]["kv"]) {
  async function loadAll(): Promise<SessionReference[]> {
    const keys = await kv.list(PREFIX);
    const items: SessionReference[] = [];

    for (const key of keys) {
      const parsed = sessionReferenceSchema.safeParse(await kv.get(key));

      if (parsed.success) items.push(parsed.data);
    }

    return items;
  }

  return {
    async save(ref: SessionReference): Promise<void> {
      await kv.set(refKey(ref.taskId, ref.sessionId), ref);
    },
    async listAll(): Promise<SessionReference[]> {
      return loadAll();
    },
    async listByTask(taskId: string): Promise<SessionReference[]> {
      const all = await loadAll();

      return all.filter((ref) => ref.taskId === taskId);
    },
    async listByMachine(machineId: string): Promise<SessionReference[]> {
      const all = await loadAll();

      return all.filter((ref) => ref.machineId === machineId);
    },
    async find(taskId: string, sessionIdOrName: string): Promise<SessionReference | null> {
      const byTask = await this.listByTask(taskId);

      const exact = byTask.find(
        (ref) =>
          ref.sessionId.toLowerCase() === sessionIdOrName.toLowerCase() && ref.state !== "closed",
      );

      if (exact) return exact;

      const byName = byTask.find(
        (ref) => ref.sessionName === sessionIdOrName && ref.state !== "closed",
      );

      return byName ?? null;
    },
  };
}
