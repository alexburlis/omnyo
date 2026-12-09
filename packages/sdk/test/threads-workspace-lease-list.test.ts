import { expect, it } from "vitest";
import { threadListQuerySchema } from "@omnyo/server-contract";
import { createThreadsArea } from "../src/areas/threads.js";
import { createHttpTransport } from "../src/transport-http.js";

it("sends the workspace lease filter only when explicitly requested", async () => {
  const requests: URL[] = [];

  const threads = createThreadsArea({
    transport: createHttpTransport({
      baseUrl: "http://omnyo.test",
      runtime: "browser",
      fetch: async (input) => {
        requests.push(new URL(String(input)));

        return Response.json([]);
      },
    }),
  });

  await threads.list();
  await threads.list({ experimental_workspaceLeaseOnly: true });
  await threads.list({ experimental_workspaceLeaseOnly: false });
  expect(
    requests.map((url) => url.searchParams.get("workspaceLeaseOnly")),
  ).toEqual([null, "true", "false"]);
  expect(threadListQuerySchema.parse({ workspaceLeaseOnly: "true" })).toEqual({
    workspaceLeaseOnly: "true",
  });
});
