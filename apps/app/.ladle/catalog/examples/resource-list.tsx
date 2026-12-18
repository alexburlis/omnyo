import { useState } from "react";
import {
  ResourceListPanel,
  ResourceListState,
  ResourceRow,
  ResourceToolbar,
} from "@omnyo/shared-ui/resource-list";
import {
  ResourcePagination,
  useResourcePagination,
} from "@omnyo/shared-ui/resource-pagination";

const PLUGINS = ["Git", "Stats", "Tasks", "Memory", "Canvas", "Skills"];

export function ResourceListExample() {
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState("");

  const matches = PLUGINS.filter((name) =>
    name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const pages = useResourcePagination(matches, {
    pageSize: 4,
    resetKey: query,
  });

  return (
    <div className="flex flex-col gap-3">
      <ResourceToolbar
        searchValue={query}
        searchPlaceholder="Search plugins"
        onSearchChange={setQuery}
      />
      {matches.length === 0 ? (
        <ResourceListState state="empty" message="No plugins match." />
      ) : (
        <ResourceListPanel>
          {pages.items.map((name) => (
            <ResourceRow
              key={name}
              title={name}
              description={name === opened ? "Opened" : "Installed on Mac Pro"}
              openLabel={`Open ${name}`}
              onOpen={() => setOpened(name)}
            />
          ))}
        </ResourceListPanel>
      )}
      <ResourcePagination
        page={pages.page}
        pageSize={pages.pageSize}
        total={pages.total}
        visibleCount={pages.visibleCount}
        onPageChange={pages.setPage}
      />
    </div>
  );
}
