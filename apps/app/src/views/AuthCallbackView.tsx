import { useSearchParams } from "react-router-dom";
import { Icon } from "@omnyo/shared-ui/icon";

const STATUS_CONTENT = {
  success: {
    title: "Authentication completed",
    message: "You can close this window.",
  },
  error: {
    title: "Authentication failed",
    message: "Something went wrong. Please close this window and try again.",
  },
} as const;

export function resolveAuthCallbackContent(statusParam: string | null) {
  const key = (statusParam ?? "success").toLowerCase();
  const entry = STATUS_CONTENT[key as keyof typeof STATUS_CONTENT];

  return {
    status: key === "error" ? ("error" as const) : ("success" as const),
    title: entry.title,
    message: entry.message,
  };
}

export function AuthCallbackView() {
  const [searchParams] = useSearchParams();
  const content = resolveAuthCallbackContent(searchParams.get("status"));

  return (
    <div className="flex justify-center bg-background px-4 pt-12">
      <div className="w-full max-w-sm rounded-lg border border-border bg-card px-4 py-3">
        <div className="flex items-center gap-2">
          {content.status === "error" ? (
            <Icon name="CircleX" className="size-4 shrink-0 text-destructive" />
          ) : (
            <Icon name="CircleCheck" className="size-4 shrink-0" />
          )}
          <h1 className="text-sm font-semibold">{content.title}</h1>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{content.message}</p>
      </div>
    </div>
  );
}
