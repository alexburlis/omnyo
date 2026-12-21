import { expect, it } from "vitest";
import { createOmnyoSdk } from "../src/core.js";
import { createHttpTransport } from "../src/transport-http.js";

it("keeps checkout paths and consent in scoped POST bodies", async () => {
  const calls: unknown[] = [];
  const selector = { hostId: "worker", targetPath: "/work/repo" };

  const confirmation = {
    decisionId: "preview",
    targetPath: selector.targetPath,
  };

  const recovery = {
    ...confirmation,
    provisioningId: "startup",
    choice: "registered" as const,
  };

  const decision = {
    hostId: "worker",
    path: selector.targetPath,
    state: "registered",
    decisionId: "preview",
  };

  const conflict = {
    threadId: "chat",
    outcome: "conflict",
    message: "Check again",
  };

  const sdk = createOmnyoSdk({
    transport: createHttpTransport({
      baseUrl: "http://omnyo.test",
      runtime: "node",
      fetch: async (input, init) => {
        const request = new Request(input, init);
        calls.push([request.method, request.url, await request.json()]);

        return Response.json(
          request.url.endsWith("recover-checkout") ? conflict : decision,
        );
      },
    }),
  });

  const projectId = "project";
  expect(
    await sdk.projects.sources.inspectCheckout({ projectId, ...selector }),
  ).toEqual(decision);
  await sdk.projects.sources.adoptCheckout({
    projectId,
    ...selector,
    decisionId: "preview",
  });
  await sdk.projects.sources.add({
    projectId,
    ...selector,
    type: "clone",
    decisionId: "preview",
  });
  expect(
    await sdk.threads.experimental_recoverCheckout({
      threadId: "chat",
      ...recovery,
    }),
  ).toEqual(conflict);
  const api = "http://omnyo.test/api/v1/";
  expect(calls).toEqual([
    ["POST", api + "projects/project/sources/inspect-checkout", selector],
    [
      "POST",
      api + "projects/project/sources/adopt-checkout",
      { ...selector, decisionId: "preview" },
    ],
    [
      "POST",
      api + "projects/project/sources",
      { ...selector, type: "clone", decisionId: "preview" },
    ],
    ["POST", api + "threads/chat/recover-checkout", recovery],
  ]);
});
