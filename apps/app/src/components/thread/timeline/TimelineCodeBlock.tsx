import { useMemo, type ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { CopyButton } from "@/components/ui/copy-button";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { highlightMarkdownCode } from "@/components/ui/markdown-code-highlight";
import "@/components/ui/markdown-code-highlight.css";

export function highlightCommand(command: string): string {
  const lines = command.split("\n");
  const first = lines[0] ?? "";

  const heredoc =
    /\b(python(?:\d(?:\.\d+)?)?|node|ruby)\b[^\n]*<<\s*['"]?(\w+)['"]?\s*$/u.exec(
      first,
    );

  const end = lines.at(-1);

  if (heredoc !== null && end?.trim() === heredoc[2] && lines.length > 2) {
    const language = heredoc[1]?.startsWith("python")
      ? "python"
      : heredoc[1] === "node"
        ? "javascript"
        : "ruby";

    return [
      highlightMarkdownCode({ code: first, language: "shell" }),
      highlightMarkdownCode({ code: lines.slice(1, -1).join("\n"), language }),
      highlightMarkdownCode({ code: end, language: "shell" }),
    ].join("\n");
  }

  return highlightMarkdownCode({ code: command, language: "shell" });
}

function isWhitespaceCodeUnit(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

export function structuredOutputLanguage(output: string): "json" | null {
  if (output.length > 128_000) return null;

  let start = 0;

  while (
    start < output.length &&
    isWhitespaceCodeUnit(output.charCodeAt(start))
  ) {
    start += 1;
  }

  if (start >= output.length) return null;

  let end = output.length - 1;

  while (end > start && isWhitespaceCodeUnit(output.charCodeAt(end))) {
    end -= 1;
  }

  const first = output[start];
  const last = output[end];

  if (!((first === "{" && last === "}") || (first === "[" && last === "]"))) {
    return null;
  }

  try {
    JSON.parse(output);

    return "json";
  } catch {
    return null;
  }
}

export function TimelineCodeBlock({
  code,
  language,
}: {
  code: string;
  language: "command" | "json";
}) {
  const html = useMemo(
    () =>
      code.length > 128_000
        ? null
        : language === "command"
          ? highlightCommand(code)
          : highlightMarkdownCode({ code, language }),
    [code, language],
  );

  if (html === null)
    return (
      <code className="block whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
        {code}
      </code>
    );

  return (
    <code
      className="omnyo-code-highlight block whitespace-pre-wrap break-words font-mono text-xs leading-relaxed"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export function TimelineDetailHeader({
  label,
  copyText,
  children,
}: {
  label: string;
  copyText: string;
  children?: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        shouldOpen={(event) =>
          isContainerContextMenuTarget(event.target, "button")
        }
      >
        <div className="flex min-h-7 items-center gap-2 px-4 text-2xs font-medium text-muted-foreground">
          <span>{label}</span>
          {children}
          <CopyButton
            text={copyText}
            label={`Copy ${label.toLowerCase()}`}
            className="ml-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="compact"
        aria-label={truncateMenuLabel(`${label} options`)}
      >
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast(copyText, {
              successMessage: `Copied ${label.toLowerCase()}`,
            });
          }}
        >
          <Icon name="Copy" aria-hidden="true" />
          {`Copy ${label.toLowerCase()}`}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function TimelineRunningIndicator() {
  return (
    <span
      role="status"
      aria-label="Running"
      className="inline-flex items-center gap-1.5 text-timeline-accent"
    >
      <StatusDot tone="active" />
      Running
    </span>
  );
}
