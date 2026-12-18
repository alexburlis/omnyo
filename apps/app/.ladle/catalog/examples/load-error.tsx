import { useState } from "react";
import { LoadError } from "@omnyo/shared-ui/load-error";

export function LoadErrorExample() {
  const [isRetrying, setIsRetrying] = useState(false);

  return (
    <LoadError
      className="w-full max-w-md"
      title="Couldn’t load chats"
      message="Mac Pro did not answer within 10 seconds."
      retryLabel={isRetrying ? "Retrying" : "Try again"}
      retryDisabled={isRetrying}
      onRetry={() => {
        setIsRetrying(true);
        window.setTimeout(() => setIsRetrying(false), 1500);
      }}
    />
  );
}
