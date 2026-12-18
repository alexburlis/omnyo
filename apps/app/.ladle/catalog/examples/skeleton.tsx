import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";
import { Skeleton } from "@omnyo/shared-ui/skeleton";

const CHATS = ["Fix the sidebar scroll", "Release 1.0.368", "Review PR 182"];

export function LoadingExample() {
  const [isLoading, setIsLoading] = useState(false);

  return (
    <div className="flex flex-col items-start gap-3">
      {isLoading ? (
        <div role="status" aria-label="Loading chats" className="w-64">
          <DelayedLoading>
            <div className="flex flex-col gap-3 py-0.5">
              <Skeleton aria-hidden className="h-3 w-3/4" />
              <Skeleton aria-hidden className="h-3 w-1/2" />
              <Skeleton aria-hidden className="h-3 w-2/3" />
            </div>
          </DelayedLoading>
        </div>
      ) : (
        <ul className="flex w-64 flex-col gap-2 text-sm">
          {CHATS.map((chat) => (
            <li key={chat}>{chat}</li>
          ))}
        </ul>
      )}
      <Button
        variant="outline"
        disabled={isLoading}
        onClick={() => {
          setIsLoading(true);
          window.setTimeout(() => setIsLoading(false), 1800);
        }}
      >
        Reload
      </Button>
    </div>
  );
}
