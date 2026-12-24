import { useState } from "react";
import { Playground as DesignPlayground } from "../playground/playground";
import { Preview } from "../playground/preview";
import { EmptyState } from "@omnyo/shared-ui/empty-state";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { LIST_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import { SearchField } from "@omnyo/shared-ui/search-field";
import {
  CATALOG,
  CATALOG_EXCLUSIONS,
  CATALOG_FAMILIES,
  type CatalogEntry,
} from "./manifest";

export default { title: "Start here" };

const GROUPS: readonly {
  title: string;
  note?: string;
  families: readonly CatalogEntry["family"][];
}[] = [
  {
    title: "Patterns",
    note: "Whole pieces of Omnyo to copy and change.",
    families: ["Pattern"],
  },
  ...CATALOG_FAMILIES.map((family) => ({ title: family, families: [family] })),
  {
    title: "Foundations",
    note: "The tokens behind every component.",
    families: ["Foundation"],
  },
];

function matches(entry: CatalogEntry, query: string): boolean {
  const text = [entry.title, entry.need, entry.family, ...entry.modules]
    .join(" ")
    .toLowerCase();

  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export function Playground() {
  return <DesignPlayground />;
}

export function Sandbox() {
  return <Preview />;
}

export function Catalog() {
  const [query, setQuery] = useState("");
  const results = CATALOG.filter((entry) => matches(entry, query.trim()));

  const exclusions = Object.entries(CATALOG_EXCLUSIONS).filter(
    ([module, reason]) =>
      query.trim() !== "" &&
      `${module} ${reason}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <main className="mx-auto flex w-full max-w-[60rem] flex-col gap-6 px-6 py-8 max-md:px-4">
      <header className="flex flex-col gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Omnyo design system
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Find what you need, copy its example and change the content. Every
            page shows the component the app ships.
          </p>
        </div>
        <a
          className="w-fit text-sm font-medium underline underline-offset-4"
          href="?story=start-here--playground&mode=preview&theme=dark"
        >
          Open the design playground
        </a>
        <SearchField
          aria-label="Search the design system"
          placeholder="Search by name or need, such as “rename” or “empty”"
          value={query}
          onValueChange={setQuery}
          clearOnEscape
          className="max-w-md"
        />
      </header>
      {results.length === 0 && exclusions.length === 0 ? (
        <EmptyState message="Nothing matches. Try a shorter word." />
      ) : null}
      {GROUPS.map(({ title, note, families }) => {
        const entries = results.filter((entry) =>
          families.includes(entry.family),
        );

        if (entries.length === 0) return null;

        return (
          <section
            key={title}
            className="grid grid-cols-[13rem_minmax(0,1fr)] gap-x-6 gap-y-2 border-t border-border-hairline pt-4 max-md:grid-cols-1"
          >
            <div>
              <h2 className="text-sm font-semibold text-foreground">{title}</h2>
              {note === undefined ? null : (
                <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>
              )}
            </div>
            <ul className="-mx-2 -mt-1.5 max-md:mt-0">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <a
                    href={`?story=${entry.story}`}
                    className={cn(
                      "grid grid-cols-[11rem_minmax(0,1fr)] gap-x-4 rounded-lg px-2 py-1.5 text-sm hover:bg-state-hover pointer-coarse:py-2.5 max-sm:grid-cols-1",
                      LIST_HOVER_TRANSITION,
                      INSET_FOCUS_RING_CLASS,
                    )}
                  >
                    <span className="font-medium text-foreground">
                      {entry.title}
                    </span>
                    <span className="text-muted-foreground">{entry.need}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {exclusions.length === 0 ? null : (
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold text-foreground">
            Without a page
          </h2>
          <dl className="flex flex-col gap-1 text-sm">
            {exclusions.map(([module, reason]) => (
              <div key={module} className="flex flex-wrap gap-x-3">
                <dt className="font-mono text-xs leading-5 text-foreground">
                  {module}
                </dt>
                <dd className="text-muted-foreground">{reason}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </main>
  );
}
