import { useState } from "react";
import { SearchField } from "@omnyo/shared-ui/search-field";

const CHATS = [
  "Fix the flaky auth test",
  "Release 1.0.368",
  "Review PR 181",
  "Move the sidebar rows",
  "Design system catalog",
];

export function SearchFieldExample() {
  const [query, setQuery] = useState("");

  const matches = CHATS.filter((chat) =>
    chat.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <div className="flex w-full max-w-xs flex-col gap-3">
      <SearchField
        aria-label="Search chats"
        placeholder="Search chats"
        value={query}
        onValueChange={setQuery}
      />
      <ul className="flex flex-col gap-1 text-sm">
        {matches.map((chat) => (
          <li key={chat}>{chat}</li>
        ))}
      </ul>
      {matches.length === 0 ? (
        <p className="text-sm text-muted-foreground">No chats match.</p>
      ) : null}
    </div>
  );
}
