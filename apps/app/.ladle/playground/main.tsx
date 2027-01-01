import { createRoot } from "react-dom/client";
import "@omnyo/shared-ui/icon-extended";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { Playground } from "./playground";
import iconUrl from "../../public/favicon-32x32-dev.png?inline";
import "./standalone.css";

const favicon = document.createElement("link");

favicon.rel = "icon";

favicon.href = iconUrl;

document.head.appendChild(favicon);

const root = document.getElementById("playground");

if (!root) throw new Error("Missing playground root");

const frame = new URLSearchParams(location.search).has("scene");

if (frame) await import("./sample-network");

const Preview = frame ? (await import("./preview")).Preview : null;

createRoot(root).render(
  <TooltipProvider>
    {Preview ? <Preview standalone /> : <Playground standalone />}
  </TooltipProvider>,
);
