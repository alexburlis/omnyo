import type { ComponentProps } from "react";

import landingCss from "./landing.css?url";
import { unfurlMeta } from "./site";

export function siteHeadLinks(
  ...stylesheets: string[]
): Array<ComponentProps<"link">> {
  return [
    { rel: "stylesheet", href: landingCss },
    ...stylesheets.map((href) => ({ rel: "stylesheet", href })),
  ];
}

export function pageMeta(title: string, description: string, path: string) {
  return [
    { title },
    { name: "description", content: description },
    ...unfurlMeta(title, description, path),
  ];
}
