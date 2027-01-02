import "./sample-network";
import "./standalone.css";
import "@omnyo/shared-ui/icon-extended";
import { createRoot } from "react-dom/client";
import { useState, useLayoutEffect } from "react";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { ModelPickerStoryQueryProvider } from "../model-picker-query-provider";
import { Interactive } from "@/components/promptbox/FollowUpPromptBox.stories";

const scenes = [
  "Handoff",
  "Queue",
  "Long draft",
  "Combined",
  "Idle",
  "Running",
  "Stopping",
  "Loading",
  "Model error",
];

const params = new URLSearchParams(location.search);

const initial =
  scenes.find((name) => name === params.get("scene")) ?? scenes[0]!;

const control =
  "rounded-lg px-2.5 py-1.5 hover:bg-state-hover aria-pressed:bg-state-active aria-pressed:text-foreground";

function Preview() {
  const [scene, select] = useState(initial);
  const [width, resize] = useState(Number(params.get("width")) || 728);
  const [dark, toggle] = useState(params.get("theme") !== "light");
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  }, [dark]);

  return (
    <main className="flex h-dvh flex-col overflow-auto bg-background text-foreground">
      <header className="mx-auto w-full max-w-4xl space-y-3 px-4 py-5 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="mr-auto text-base text-foreground">
            Composer
          </strong>
          {[728, 448, 328, 248].map((n) => (
            <button
              className={control}
              key={n}
              aria-pressed={width === n}
              onClick={() => resize(n)}
            >
              {n}
            </button>
          ))}
          <button className={control} onClick={() => toggle(!dark)}>
            {dark ? "Light" : "Dark"}
          </button>
        </div>
        <nav className="flex flex-wrap gap-1">
          {scenes.map((name) => (
            <button
              className={control}
              key={name}
              aria-pressed={scene === name}
              onClick={() => select(name)}
            >
              {name}
            </button>
          ))}
        </nav>
        <p>
          Sample data only. Switch scenes to reset. Sending, voice and file
          access are offline.
        </p>
      </header>
      <div
        className="mx-auto mt-auto w-full pb-6"
        style={{ maxWidth: width + 32 }}
      >
        <Interactive key={scene} scene={scene} />
      </div>
    </main>
  );
}

const root = document.getElementById("root");

if (root)
  createRoot(root).render(
    <MemoryRouter>
      <ModelPickerStoryQueryProvider>
        <TooltipProvider>
          <Preview />
        </TooltipProvider>
      </ModelPickerStoryQueryProvider>
    </MemoryRouter>,
  );
