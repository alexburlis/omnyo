import { renderToStaticMarkup } from "react-dom/server";
import { Route } from "./routes/privacy";

export function renderPrivacyPage() {
  const Page = Route.options.component;

  if (Page === undefined) throw new Error("The privacy route has no page");

  return renderToStaticMarkup(<Page />);
}

export function markupText(html: string): string {
  const parsed = new DOMParser().parseFromString(html, "text/html");

  return (parsed.body.textContent ?? "").replace(/\s+/gu, " ");
}
