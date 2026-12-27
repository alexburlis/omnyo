import { useMemo, useState } from "react";
import Convert from "ansi-to-html";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { CONTROL_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import { isBenignNonZeroCommandExit } from "@omnyo/thread-view";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  TimelineCodeBlock,
  TimelineDetailHeader,
  TimelineRunningIndicator,
  structuredOutputLanguage,
} from "./TimelineCodeBlock.js";
import { TimelineDetailScroll } from "./TimelineDetailScroll.js";

export interface TerminalOutputBlockProps {
  output: string;
  commandLine: string;
  exitCode: number | null;
  metadataLines: readonly string[];
  streaming: boolean;
}

const ANSI_THEME_COLORS: Record<number, string> = {
  0: "var(--ansi-0)",
  1: "var(--ansi-1)",
  2: "var(--ansi-2)",
  3: "var(--ansi-3)",
  4: "var(--ansi-4)",
  5: "var(--ansi-5)",
  6: "var(--ansi-6)",
  7: "var(--ansi-7)",
  8: "var(--ansi-8)",
  9: "var(--ansi-9)",
  10: "var(--ansi-10)",
  11: "var(--ansi-11)",
  12: "var(--ansi-12)",
  13: "var(--ansi-13)",
  14: "var(--ansi-14)",
  15: "var(--ansi-15)",
};

const ANSI_COLOR_INDEXES = Object.keys(ANSI_THEME_COLORS).map(Number);

const BACKGROUND_RESET_STYLE = "background-color:var(--background)";

const BACKGROUND_RESET_CONTRAST_STYLE = `${BACKGROUND_RESET_STYLE};color:var(--foreground)`;

function addBackgroundContrastToStyle(style: string): string {
  if (!style.includes("background-color:")) return style;

  let out = style;

  for (const colorIndex of ANSI_COLOR_INDEXES) {
    const backgroundStyle = `background-color:var(--ansi-${colorIndex})`;
    out = out.replaceAll(
      backgroundStyle,
      `${backgroundStyle};color:var(--ansi-bg-fg-${colorIndex})`,
    );
  }

  return out.replaceAll(
    BACKGROUND_RESET_STYLE,
    BACKGROUND_RESET_CONTRAST_STYLE,
  );
}

function addBackgroundContrastColors(html: string): string {
  if (!html.includes("background-color:")) return html;

  return html.replace(
    /<span style="([^"]*)">/gu,
    (_match, style: string) =>
      `<span style="${addBackgroundContrastToStyle(style)}">`,
  );
}

const ANSI_TO_HTML = new Convert({
  escapeXML: true,
  newline: false,
  stream: false,
  fg: "var(--muted-foreground)",
  bg: "var(--background)",
  colors: ANSI_THEME_COLORS,
});

function stringLengthSum(values: readonly string[]): number {
  let length = 0;

  for (const value of values) {
    length += value.length;
  }

  return length;
}

function terminalScrollContentKey(
  commandLine: string,
  exitCode: number | null,
  metadataLines: readonly string[],
  output: string,
): string {
  return [
    commandLine.length,
    stringLengthSum(metadataLines),
    output.length,
    exitCode ?? "",
  ].join(":");
}

function hasMoreThanLines(text: string, limit: number): boolean {
  let newlines = 0;
  let index = text.indexOf("\n");

  while (index !== -1) {
    newlines += 1;

    if (newlines >= limit) return true;
    index = text.indexOf("\n", index + 1);
  }

  return false;
}

export function TerminalOutputBlock({
  commandLine,
  exitCode,
  metadataLines,
  output,
  streaming,
}: TerminalOutputBlockProps) {
  const [expandedCommand, setExpandedCommand] = useState(false);

  const isLongCommand = useMemo(
    () => hasMoreThanLines(commandLine, 6),
    [commandLine],
  );

  const outputLanguage = useMemo(
    () => (streaming ? null : structuredOutputLanguage(output)),
    [output, streaming],
  );

  const hasAnsi = useMemo(() => output.includes("\u001b"), [output]);

  const renderedOutputHtml = useMemo(
    () =>
      output.length > 0 && outputLanguage === null && hasAnsi
        ? addBackgroundContrastColors(ANSI_TO_HTML.toHtml(output))
        : null,
    [hasAnsi, output, outputLanguage],
  );

  const outputContentKey = terminalScrollContentKey(
    commandLine,
    exitCode,
    metadataLines,
    output,
  );

  const cleanCommand = useMemo(
    () => commandLine.replace(/^\$ /u, ""),
    [commandLine],
  );

  const benignExit =
    exitCode !== null &&
    exitCode !== 0 &&
    isBenignNonZeroCommandExit(cleanCommand, exitCode, output);

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        shouldOpen={(event) =>
          isContainerContextMenuTarget(event.target, "button, a")
        }
      >
        <div className="overflow-hidden rounded-2xl border border-border bg-card">
          {commandLine ? (
            <div className="border-b border-border-hairline bg-surface-recessed pb-2">
              <TimelineDetailHeader label="Command" copyText={cleanCommand}>
                {streaming ? <TimelineRunningIndicator /> : null}
              </TimelineDetailHeader>
              <div
                className={cn(
                  "overflow-auto px-4 font-mono text-xs leading-relaxed",
                  expandedCommand ? "max-h-[16lh]" : "max-h-[7lh]",
                )}
              >
                <TimelineCodeBlock code={commandLine} language="command" />
              </div>
              {isLongCommand ? (
                <button
                  type="button"
                  aria-expanded={expandedCommand}
                  onClick={() => setExpandedCommand(!expandedCommand)}
                  className={cn(
                    "cursor-pointer px-4 py-1.5 text-2xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    CONTROL_HOVER_TRANSITION,
                  )}
                >
                  {expandedCommand ? "Show less" : "Show full command"}
                </button>
              ) : null}
            </div>
          ) : null}
          <TimelineDetailHeader label="Output" copyText={output}>
            {commandLine === "" && streaming ? (
              <TimelineRunningIndicator />
            ) : null}
            {exitCode !== null ? (
              <span
                className={
                  exitCode === 0 || benignExit
                    ? "text-muted-foreground"
                    : "text-destructive-text"
                }
              >
                exit code {exitCode}
              </span>
            ) : null}
          </TimelineDetailHeader>
          {metadataLines.map((line, index) => (
            <div
              key={`${index}:${line}`}
              className="px-4 pb-1 font-mono text-2xs text-muted-foreground"
            >
              {line}
            </div>
          ))}
          {output.length > 0 ? (
            <TimelineDetailScroll
              size="base"
              streaming={streaming}
              contentKey={outputContentKey}
              scrollClassName="px-4 pb-3 font-mono text-xs leading-relaxed text-muted-foreground"
            >
              {outputLanguage !== null ? (
                <TimelineCodeBlock code={output} language={outputLanguage} />
              ) : renderedOutputHtml !== null ? (
                <div
                  className="whitespace-pre"
                  dangerouslySetInnerHTML={{ __html: renderedOutputHtml }}
                />
              ) : (
                <div className="whitespace-pre">{output}</div>
              )}
            </TimelineDetailScroll>
          ) : (
            <div className="px-4 pb-3 text-xs text-subtle-foreground">
              {streaming ? "Waiting for output…" : "No output"}
            </div>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent size="compact" aria-label="Command output options">
        {cleanCommand ? (
          <ContextMenuItem
            onSelect={() => {
              void copyToClipboardWithToast(cleanCommand, {
                successMessage: "Copied command",
              });
            }}
          >
            <Icon name="Terminal" aria-hidden="true" />
            Copy command
          </ContextMenuItem>
        ) : null}
        {output.length > 0 ? (
          <ContextMenuItem
            onSelect={() => {
              void copyToClipboardWithToast(output, {
                successMessage: "Copied output",
              });
            }}
          >
            <Icon name="Copy" aria-hidden="true" />
            Copy output
          </ContextMenuItem>
        ) : null}
        {isLongCommand ? (
          <ContextMenuItem
            onSelect={() => setExpandedCommand(!expandedCommand)}
          >
            <Icon
              name={expandedCommand ? "ChevronUp" : "ChevronDown"}
              aria-hidden="true"
            />
            {expandedCommand ? "Show less" : "Show full command"}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
