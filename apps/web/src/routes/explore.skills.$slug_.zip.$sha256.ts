import { createFileRoute } from "@tanstack/react-router";

import { exploreCatalog } from "../explore/entries.server";

export const Route = createFileRoute("/explore/skills/$slug_/zip/$sha256")({
  server: {
    handlers: {
      GET: ({ params }) =>
        exploreCatalog.skillZipResponse(params.slug, params.sha256),
    },
  },
});
