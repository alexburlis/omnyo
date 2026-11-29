import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { z } from "zod";
import type {
  EmptyInput,
  Endpoint,
} from "../../src/hono-typed-routes/endpoint.js";
import {
  binaryResponse,
  defineRoute,
  formRequest,
  jsonRequest,
  jsonResponse,
  noRequest,
  optionalQueryRequest,
  queryRequest,
  typedRoutes,
  type ApiSchemaFromRouteDescriptors,
  type PathParamInput,
} from "../../src/hono-typed-routes/index.js";

type TestSchema = {
  "/search": {
    $get: Endpoint<{ query: { q: string } }, { q: string }>;
  };
  "/ping": {
    $get: Endpoint<{}, { ok: true }>;
  };
};

const testRoutes = {
  search: defineRoute({
    path: "/search",
    method: "get",
    request: optionalQueryRequest<Record<never, never>, { q: string }>(
      z.object({ q: z.string().min(1) }),
    ),
    response: jsonResponse<{ q: string }>(),
  }),
};

type DescriptorTestSchema = ApiSchemaFromRouteDescriptors<typeof testRoutes>;

function createApp() {
  const app = new Hono();
  app.onError((error, context) => {
    return context.json({ message: error.message }, 400);
  });

  return app;
}

describe("typedRoutes", () => {
  it("parses GET query inputs instead of requiring a JSON body", async () => {
    const app = createApp();

    const { get } = typedRoutes<TestSchema>(app, {
      onValidationError: (message) => new Error(message),
    });

    get("/search", z.object({ q: z.string().min(1) }), (context, query) =>
      context.json({ q: query.q }),
    );

    const success = await app.request("/search?q=needle");
    expect(success.status).toBe(200);
    expect(await success.json()).toEqual({ q: "needle" });

    const missingQuery = await app.request("/search", { method: "GET" });
    expect(missingQuery.status).toBe(400);
    expect(await missingQuery.json()).toEqual({ message: "Required" });
  });

  it("supports GET handlers with no query schema", async () => {
    const app = createApp();

    const { get } = typedRoutes<TestSchema>(app, {
      onValidationError: (message) => new Error(message),
    });

    get("/ping", (context) => context.json({ ok: true }));

    const response = await app.request("/ping");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("registers descriptor routes with their request schema", async () => {
    const app = createApp();

    const { get } = typedRoutes<DescriptorTestSchema>(app, {
      onValidationError: (message) => new Error(message),
    });

    get(testRoutes.search, (context, query) => context.json({ q: query.q }));

    const success = await app.request("/search?q=needle");
    expect(success.status).toBe(200);
    expect(await success.json()).toEqual({ q: "needle" });

    const missingQuery = await app.request("/search", { method: "GET" });
    expect(missingQuery.status).toBe(400);
    expect(await missingQuery.json()).toEqual({ message: "Required" });
  });

  it("infers path params and request inputs without manual InputPrefix threading", async () => {
    const inferredRoutes = {
      ping: defineRoute({
        path: "/ping",
        method: "get",
        request: noRequest(),
        response: jsonResponse<{ ok: true }>(),
      }),
      getItem: defineRoute({
        path: "/items/:id",
        method: "get",
        request: noRequest(),
        response: jsonResponse<{ id: string }>(),
      }),
      updateItem: defineRoute({
        path: "/items/:id",
        method: "post",
        request: jsonRequest(z.object({ label: z.string().min(1) })),
        response: jsonResponse<{ id: string; label: string }>(),
      }),
      searchItems: defineRoute({
        path: "/projects/:projectId/items/:itemId",
        method: "get",
        request: queryRequest(z.object({ q: z.string().min(1) })),
        response: jsonResponse<{
          projectId: string;
          itemId: string;
          q: string;
        }>(),
      }),
      downloadFile: defineRoute({
        path: "/projects/:id/hosts/:hostId/files/:filePath{.+}",
        method: "get",
        request: noRequest(),
        response: binaryResponse<Uint8Array>(),
      }),
      upload: defineRoute({
        path: "/projects/:id/upload",
        method: "post",
        request: formRequest<{ file: File }>(),
        response: jsonResponse<{ ok: true }>(),
      }),
    };

    type InferredSchema = ApiSchemaFromRouteDescriptors<typeof inferredRoutes>;

    type AssertEqual<Actual, Expected> =
      (<T>() => T extends Actual ? 1 : 2) extends <T>() => T extends Expected
        ? 1
        : 2
        ? true
        : never;

    const _checkEmpty: AssertEqual<PathParamInput<"/ping">, EmptyInput> = true;

    const _checkSingle: AssertEqual<
      PathParamInput<"/items/:id">,
      { param: { id: string } }
    > = true;

    const _checkConstrained: AssertEqual<
      PathParamInput<"/projects/:id/hosts/:hostId/files/:filePath{.+}">,
      { param: { id: string; hostId: string; filePath: string } }
    > = true;

    const _checkGetInput: AssertEqual<
      InferredSchema["/items/:id"]["$get"]["input"],
      { param: { id: string } }
    > = true;

    const _checkPostInput: AssertEqual<
      InferredSchema["/items/:id"]["$post"]["input"],
      { param: { id: string } } & { json: { label: string } }
    > = true;

    const _checkQueryInput: AssertEqual<
      InferredSchema["/projects/:projectId/items/:itemId"]["$get"]["input"],
      { param: { projectId: string; itemId: string } } & {
        query: { q: string };
      }
    > = true;

    const _checkFormInput: AssertEqual<
      InferredSchema["/projects/:id/upload"]["$post"]["input"],
      { param: { id: string } } & { form: { file: File } }
    > = true;

    expect([
      _checkEmpty,
      _checkSingle,
      _checkConstrained,
      _checkGetInput,
      _checkPostInput,
      _checkQueryInput,
      _checkFormInput,
    ]).toEqual([true, true, true, true, true, true, true]);

    const app = createApp();

    const { get, post } = typedRoutes<InferredSchema>(app, {
      onValidationError: (message) => new Error(message),
    });

    get(inferredRoutes.getItem, (context) =>
      context.json({ id: context.req.param("id") }),
    );
    post(inferredRoutes.updateItem, (context, body) =>
      context.json({ id: context.req.param("id"), label: body.label }),
    );
    get(inferredRoutes.searchItems, (context, query) =>
      context.json({
        projectId: context.req.param("projectId"),
        itemId: context.req.param("itemId"),
        q: query.q,
      }),
    );

    const itemRes = await app.request("/items/abc");
    expect(itemRes.status).toBe(200);
    expect(await itemRes.json()).toEqual({ id: "abc" });

    const postRes = await app.request("/items/abc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "hello" }),
    });

    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({ id: "abc", label: "hello" });

    const queryRes = await app.request("/projects/p1/items/i2?q=ok");
    expect(queryRes.status).toBe(200);
    expect(await queryRes.json()).toEqual({
      projectId: "p1",
      itemId: "i2",
      q: "ok",
    });
  });
});
