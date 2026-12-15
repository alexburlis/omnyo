import { closeHistoryCacheWriter } from "../../src/services/threads/history-cache-writer.js";
import { createTestAppHarness, type TestAppHarness } from "./test-app.js";

export async function withStorageDatabase<T>(
  databaseSource: string,
  run: (h: TestAppHarness) => Promise<T>,
) {
  const h = await createTestAppHarness({ databaseSource });

  try {
    return await run(h);
  } finally {
    await closeHistoryCacheWriter(h.db);
    await h.cleanup();
    h.db.$client.close();
  }
}
