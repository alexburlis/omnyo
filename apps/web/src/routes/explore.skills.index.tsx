import { createFileRoute, redirect } from "@tanstack/react-router";

import { validatePublicSkillsSearch } from "../explore/public-skills";

/** The old skills page now lives at /skills. */
export const Route = createFileRoute("/explore/skills/")({
  validateSearch: validatePublicSkillsSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/skills", search, statusCode: 301 });
  },
});
