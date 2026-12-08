import { formatErrorWithCode, normalizeErrorCodeToken } from "@omnyo/domain";
import { useSearchParams } from "react-router-dom";
import { Icon } from "@omnyo/shared-ui/icon";

const STATUS_CONTENT = {
  success: {
    title: "Authentication completed",
    message: "You can close this window.",
  },
  error: {
    title: "Authentication failed",
    message:
      "Sign-in could not be completed. Please close this window and try again.",
  },
} as const;

export function AuthCallbackView() {
  const [searchParams] = useSearchParams();
  const status = searchParams.get("status") === "error" ? "error" : "success";
  const content = STATUS_CONTENT[status];
  const rawError = searchParams.get("error")?.trim() || null;

  const rawCode =
    normalizeErrorCodeToken(searchParams.get("code")) ??
    (status === "error" ? "auth_callback_failed" : null);

  const description =
    status === "error"
      ? formatErrorWithCode(rawError ?? content.message, rawCode)
      : content.message;

  return (
    <div className="flex justify-center bg-background px-4 pt-12">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card px-4 py-3">
        <div className="flex items-center gap-2">
          {status === "error" ? (
            <Icon
              name="CircleX"
              className="size-4 shrink-0 text-destructive-text"
            />
          ) : (
            <Icon name="CircleCheck" className="size-4 shrink-0" />
          )}
          <h1 className="text-sm font-semibold">{content.title}</h1>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>
    </div>
  );
}
