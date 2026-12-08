import * as reporting from "@omnyo/process-utils/error-reporting";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServerErrorHandler } from "../src/errors.js";
import { testLogger } from "./helpers/test-app.js";

afterEach(() => vi.restoreAllMocks());

function createErrorTestApp() {
  const app = new Hono();
  app.onError(createServerErrorHandler(testLogger));

  return app;
}

describe("createServerErrorHandler", () => {
  it("classifies SQLITE_BUSY and filesystem errors with coded 500 JSON and safe diagnostics", async () => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    const app = createErrorTestApp();
    app.post("/api/v1/threads/:id/retry", () => {
      throw Object.assign(new Error("database is locked"), {
        code: "SQLITE_BUSY",
      });
    });
    app.post("/api/v1/projects/:id/files", () => {
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    });

    const busyRes = await app.request("/api/v1/threads/thr_secret/retry", {
      method: "POST",
    });

    expect(busyRes.status).toBe(500);
    expect(await busyRes.json()).toEqual({
      code: "db_busy",
      message: "The database is temporarily busy. Please retry.",
    });
    expect(capture).toHaveBeenLastCalledWith(
      expect.any(Error),
      expect.objectContaining({
        level: "error",
        stage: "request",
        diagnostic: expect.objectContaining({
          operation: "request",
          stage: "execute",
          failureClass: "internal",
          dependency: "storage",
          failureCode: "db_busy",
          httpMethod: "POST",
          httpRoute: "/api/v1/threads/:id/retry",
          status: 500,
        }),
      }),
    );

    const diskRes = await app.request("/api/v1/projects/proj_secret/files", {
      method: "POST",
    });

    expect(diskRes.status).toBe(500);
    expect(await diskRes.json()).toEqual({
      code: "fs_enospc",
      message: "Disk space is full on the server host.",
    });
    expect(capture).toHaveBeenLastCalledWith(
      expect.any(Error),
      expect.objectContaining({
        diagnostic: expect.objectContaining({
          failureCode: "fs_enospc",
          commandErrorCode: "ENOSPC",
          httpMethod: "POST",
          httpRoute: "/api/v1/projects/:id/files",
        }),
      }),
    );
  });

  it("keeps unexpected errors at internal_error while recording classified request diagnostics", async () => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    const app = createErrorTestApp();
    app.get("/api/v1/inbox", () => {
      throw new Error("private prompt text");
    });

    const response = await app.request("/api/v1/inbox");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      code: "internal_error",
      message: "Internal server error",
    });
    expect(capture).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        diagnostic: expect.objectContaining({
          operation: "request",
          failureClass: "internal",
          failureCode: "server_internal_error",
          httpMethod: "GET",
          httpRoute: "/api/v1/inbox",
          status: 500,
        }),
      }),
    );
  });
});
