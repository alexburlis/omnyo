import { createFileRoute } from "@tanstack/react-router";

import type { SkillItemDownloadFormat } from "../explore/catalog";
import { exploreCatalog } from "../explore/entries.server";

function parseFormat(request: Request): SkillItemDownloadFormat | null {
  const format = new URL(request.url).searchParams.get("format") ?? "md";

  return format === "md" || format === "pack" || format === "zip"
    ? format
    : null;
}

export const Route = createFileRoute(
  "/explore/skills/$slug_/item/$skillId/$sha256",
)({
  server: {
    handlers: {
      GET: ({ params, request }) => {
        const format = parseFormat(request);

        return format === null
          ? new Response(null, {
              status: 404,
              headers: {
                "cache-control": "no-store",
                "x-robots-tag": "noindex",
              },
            })
          : exploreCatalog.skillItemResponse(
              params.slug,
              params.skillId,
              params.sha256,
              format,
            );
      },
    },
  },
});
