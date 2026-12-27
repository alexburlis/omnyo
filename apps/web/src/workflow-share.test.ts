import { describe, expect, it } from "vitest";
import { workflowSharePage } from "./workflow-share";

const ID = "a".repeat(32);

describe("public workflow landing", () => {
  it("bounds the destination, escapes metadata and uses neutral previews", async () => {
    const urls: string[] = [];

    const response = await workflowSharePage(ID, async (input) => {
      urls.push(String(input));

      return Response.json({
        id: ID,
        title: "<script>attack</script>",
        description: "![remote](https://bad.invalid/track)",
        capabilities: ["model-text"],
      });
    });

    const html = await response.text();
    expect(urls).toEqual([`https://omnyo.link/api/workflow-shares/${ID}`]);
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain(`omnyo://workflows/import/${ID}`);
    expect(html).toContain("Omnyo 1.0.143 or later");
    expect(html).toContain("<title>Shared workflow — Omnyo</title>");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });
  it.each([
    [8192, 200],
    [8193, 503],
  ])(
    "checks the cumulative byte limit for %i bytes of valid metadata",
    async (length, status) => {
      const json = JSON.stringify({
        id: ID,
        title: "Test",
        description: "",
        capabilities: ["model-text"],
      });

      const data = new TextEncoder().encode(json.padEnd(length, " "));

      const response = await workflowSharePage(
        ID,
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(data.subarray(0, 4096));
                controller.enqueue(data.subarray(4096));
                controller.close();
              },
            }),
          ),
      );

      expect(response.status).toBe(status);
    },
  );
  it("denies invalid IDs, revoked links and malformed metadata", async () => {
    expect((await workflowSharePage("https://bad.invalid")).status).toBe(404);
    expect(
      (
        await workflowSharePage(
          ID,
          async () => new Response(null, { status: 404 }),
        )
      ).status,
    ).toBe(404);
    expect(
      (await workflowSharePage(ID, async () => new Response("x"))).status,
    ).toBe(503);
  });
});
