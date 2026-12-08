import "@fontsource-variable/bricolage-grotesque/standard.css";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./shell.css";
import "./chrome-extras.css";

import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";

import { SiteFooter } from "../landing/site-chrome";
import { startStory } from "./story";

export const at = (start: number, duration = 0.08) =>
  ({ "--a": start, "--d": duration }) as CSSProperties;

export function Mark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="7 7 50 50"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M46.85 12.3a24.7 24.7 0 1 0 5.45 5.45L43.2 26.85a12.15 12.15 0 1 1-6.05-6.05Z"
        fill="currentColor"
      />
      <circle cx="49.5" cy="14.5" r="6.5" className="mark-dot" />
    </svg>
  );
}

export interface TerminalWindow {
  title: string;
  lines: readonly string[];
  wait?: string;
}

const PROMPT = /^[›$] /;

const delay = (ms: number) => ({ "--at": `${ms}ms` }) as CSSProperties;

export function Terminal({
  entry,
  index,
}: {
  entry: TerminalWindow;
  index: number;
}) {
  const lines = entry.lines.filter(Boolean);
  const [first = "", ...rest] = lines;
  const command = PROMPT.test(first) ? first.slice(2) : null;
  const output = command === null ? lines : rest;
  const last = output.length - 1;
  const typeMs = command === null ? 0 : Math.min(command.length * 26, 900);

  const printAt = (line: number) =>
    (command === null ? 160 : typeMs + 280) + line * 170;

  return (
    <div
      className={`win win-${index} ${entry.wait ? "win--wait" : ""}`}
      data-win
    >
      <div className="win-frame">
        <div className="win-bar">
          <span className="win-lights" />
          <span className="win-title">{entry.title}</span>
        </div>
        <div className="win-body">
          {command === null ? null : (
            <p
              className="win-line win-cmd"
              style={
                {
                  "--chars": command.length,
                  "--type": `${typeMs}ms`,
                } as CSSProperties
              }
            >
              <span className="win-prompt">{first.slice(0, 1)}</span>{" "}
              <span className="win-type">{command}</span>
            </p>
          )}
          {output.map((line, lineIndex) => (
            <p
              className={`win-line ${line.startsWith("✓") ? "win-ok" : ""}`}
              key={`${index}-${lineIndex}`}
              style={delay(printAt(lineIndex))}
            >
              {line}
              {command === null && !entry.wait && lineIndex === last ? (
                <span className="win-cursor win-cursor--inline" />
              ) : null}
            </p>
          ))}
          {entry.wait ? (
            <p
              className="win-line win-wait"
              style={delay(printAt(output.length))}
            >
              {entry.wait}
            </p>
          ) : command === null ? null : (
            <p
              className="win-line win-next"
              style={delay(printAt(output.length))}
            >
              <span className="win-prompt">{first.slice(0, 1)}</span>{" "}
              <span className="win-cursor" />
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const watchReducedMotion = (notify: () => void) => {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", notify);

  return () => query.removeEventListener("change", notify);
};

const readReducedMotion = () => window.matchMedia(REDUCED_MOTION).matches;

export function KineticShell({
  children,
  header,
  labels,
  onProductProgress,
  productStage = false,
  productMorph = false,
  themed = false,
  className = "",
}: {
  children: ReactNode;
  header: ReactNode;
  labels?: readonly string[];
  onProductProgress?: (progress: number) => void;
  productStage?: boolean;
  productMorph?: boolean;
  themed?: boolean;
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);

  const reduced = useSyncExternalStore(
    watchReducedMotion,
    readReducedMotion,
    () => false,
  );

  useEffect(() => {
    const root = rootRef.current;

    if (!root) return;

    return startStory(root, reduced, {
      previewNav: null,
      labels,
      onProductProgress,
      productStage,
      productMorph,
      themed,
    });
  }, [reduced, labels, onProductProgress, productStage, productMorph, themed]);

  return (
    <div
      ref={rootRef}
      className={`lab-open-5 ${className} ${reduced ? "is-reduced" : ""}`}
    >
      {reduced ? null : (
        <div className="veil" data-veil aria-hidden="true">
          <i className="veil-ring" />
          <i className="veil-fill" />
        </div>
      )}
      {reduced ? null : (
        <canvas className="particles" data-particles aria-hidden="true" />
      )}
      {header}
      <main>{children}</main>
      <SiteFooter variant="home" mark={<Mark className="foot-mark" />} />
    </div>
  );
}
