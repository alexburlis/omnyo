import { createRoot } from "react-dom/client";
import "@omnyo/shared-ui/icon-extended";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { Playground } from "./playground";
import { Preview } from "./preview";
import "./standalone.css";

const root = document.getElementById("playground");

if (!root) throw new Error("Missing playground root");

const frame = new URLSearchParams(location.search).has("scene");

createRoot(root).render(
  <TooltipProvider>
    {frame ? <Preview /> : <Playground standalone />}
  </TooltipProvider>,
);
