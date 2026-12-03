import { describe, expect, it } from "vitest";
import { getProject } from "@omnyo/db";
import { seedHost, seedProjectWithSource } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";

describe("public project custom icons", () => {
  it("saves and returns a custom icon, rejects malformed images, and resets", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const update = (customIcon: string | null) =>
        harness.app.request(`/api/v1/projects/${project.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ customIcon }),
        });

      const saved = await update(PNG);
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ customIcon: PNG });
      expect(getProject(harness.db, project.id)?.customIcon).toBe(PNG);

      const compactSidebar = await harness.app.request(
        "/api/v1/sidebar-bootstrap",
        {
          headers: { "x-omnyo-boot-compact": "1" },
        },
      );

      expect(compactSidebar.status).toBe(200);

      const compactBody = (await compactSidebar.json()) as {
        projects: Array<{
          id: string;
          customIcon?: string | null;
          customIconUrl?: string | null;
        }>;
      };

      const compactProject = compactBody.projects.find(
        (entry) => entry.id === project.id,
      );

      expect(compactProject?.customIcon).toBeNull();
      expect(compactProject?.customIconUrl).toMatch(
        new RegExp(
          `^/api/v1/projects/${project.id}/custom-icon\\?v=[a-f0-9]{12}$`,
        ),
      );

      const iconResponse = await harness.app.request(
        compactProject!.customIconUrl!,
      );

      expect(iconResponse.status).toBe(200);
      expect(iconResponse.headers.get("content-type")).toBe("image/png");
      expect(iconResponse.headers.get("cache-control")).toBe(
        "private, immutable, max-age=31536000",
      );
      const etag = iconResponse.headers.get("etag");
      expect(etag).toBeTruthy();

      const notModified = await harness.app.request(
        compactProject!.customIconUrl!,
        {
          headers: { "if-none-match": etag! },
        },
      );

      expect(notModified.status).toBe(304);

      const legacySidebar = await harness.app.request(
        "/api/v1/sidebar-bootstrap",
      );

      expect(legacySidebar.status).toBe(200);

      const legacyBody = (await legacySidebar.json()) as {
        projects: Array<{
          id: string;
          customIcon?: string | null;
          customIconUrl?: string | null;
        }>;
      };

      expect(
        legacyBody.projects.find((entry) => entry.id === project.id)
          ?.customIcon,
      ).toBe(PNG);

      const invalid = await update("data:image/png;base64,aGVsbG8=");
      expect(invalid.status).toBeGreaterThanOrEqual(400);
      expect(invalid.status).toBeLessThan(500);
      expect(getProject(harness.db, project.id)?.customIcon).toBe(PNG);
      const reset = await update(null);
      expect(reset.status).toBe(200);
      expect(await reset.json()).toMatchObject({ customIcon: null });
      expect(getProject(harness.db, project.id)?.customIcon).toBeNull();

      const missingIcon = await harness.app.request(
        `/api/v1/projects/${project.id}/custom-icon`,
      );

      expect(missingIcon.status).toBe(404);
    });
  });
});
