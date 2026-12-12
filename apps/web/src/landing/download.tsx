import "./download.css";

import { sendSiteUsage } from "../analytics/usage";

import { usePublicMacDownload } from "./mac-download-context";
import {
  DIRECT_DOWNLOADS,
  DOWNLOAD_DISCLOSURE,
  FALLBACK_DOWNLOAD,
  PLATFORMS_ANCHOR,
  PLATFORMS,
  type PlatformId,
  platformHref,
} from "./platforms";
import type { PublicMacDownload } from "./site";

const GLYPHS: Record<PlatformId, readonly string[]> = {
  mac: ["M5 6.5h14v9H5z", "M2.5 18.5h19"],
  windows: ["M3.5 5h17v11h-17z", "M9 20h6", "M12 16v4"],
  linux: ["M4 5.5h16v13H4z", "M7.5 10l2.5 2-2.5 2", "M12 14h4"],
  ios: [
    "M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3Z",
    "M10.5 18.2h3",
  ],
  android: [
    "M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3Z",
    "M12 5.8h.01",
  ],
};

export function PlatformGlyph({ id }: { id: PlatformId }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="get-glyph">
      {GLYPHS[id].map((path) => (
        <path
          key={path}
          d={path}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}

export const APPLE_LOGO =
  "M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701";

function AppleGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="get-apple">
      <path d={APPLE_LOGO} fill="currentColor" />
    </svg>
  );
}

const ARROWS = {
  down: "M8 3v10m0 0-4-4m4 4 4-4",
  next: "M3 8h10m0 0L9 4m4 4-4 4",
} as const;

export function GetArrow({ kind }: { kind: keyof typeof ARROWS }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={`get-arrow get-arrow--${kind}`}
    >
      <path
        d={ARROWS[kind]}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type DownloadProps = { macDownload?: PublicMacDownload | null };

export function DownloadButton({
  size = "md",
  macDownload,
}: DownloadProps & { size?: "md" | "lg" }) {
  const resolved = usePublicMacDownload(macDownload);

  return (
    <span className="get-set">
      {DIRECT_DOWNLOADS.map((entry) => {
        const isMac = entry.id === "mac";
        const href = isMac && resolved ? resolved.url : platformHref(entry.id);

        const className = `get-btn get-btn--${size} get-for get-for--${entry.id}`;

        const body = (
          <>
            {isMac ? <AppleGlyph /> : <PlatformGlyph id={entry.id} />}
            <span className="get-label">{entry.label}</span>
            {entry.tabletLabel ? (
              <span className="get-label get-label--tablet">
                {entry.tabletLabel}
              </span>
            ) : null}
          </>
        );

        return (
          <a
            key={entry.id}
            className={className}
            href={href ?? PLATFORMS_ANCHOR}
            title={
              isMac && resolved
                ? `Download Omnyo ${resolved.version} for Mac`
                : PLATFORMS.find((platform) => platform.id === entry.id)?.title
            }
            data-version={isMac && resolved ? resolved.version : undefined}
            onClick={href ? () => recordDownload(entry.id) : undefined}
          >
            {body}
          </a>
        );
      })}
      <a
        className={`get-btn get-btn--${size} get-for get-for--any`}
        href={PLATFORMS_ANCHOR}
      >
        <span className="get-label">{FALLBACK_DOWNLOAD.label}</span>
        <GetArrow kind="next" />
      </a>
    </span>
  );
}

export function DownloadNote({ macDownload }: DownloadProps) {
  const resolved = usePublicMacDownload(macDownload);

  return (
    <span className="get-notes">
      {DIRECT_DOWNLOADS.map((entry) => (
        <span key={entry.id} className={`get-for get-for--${entry.id}`}>
          {entry.id === "mac" && resolved && <>v{resolved.version} · </>}
          {entry.note}
        </span>
      ))}
      <span className="get-for get-for--any">{FALLBACK_DOWNLOAD.note}</span>
    </span>
  );
}

function recordDownload(id: PlatformId): void {
  if (id !== "linux") sendSiteUsage({ name: "download_click", os: id });
}

export function PlatformRail({ macDownload }: DownloadProps) {
  const resolved = usePublicMacDownload(macDownload);

  return (
    <ul className="get-rail" aria-label="Omnyo platforms">
      {PLATFORMS.map((platform) => {
        const download = platform.id === "mac" ? resolved : null;
        const href = download?.url ?? platform.href;

        const body = (
          <>
            <PlatformGlyph id={platform.id} />
            <span className="get-rail-text">
              <span className="get-rail-name">{platform.name}</span>
              <span className="get-rail-action">{platform.action}</span>
              {download && (
                <span className="get-rail-version">v{download.version}</span>
              )}
              <span className="get-rail-here">This device</span>
            </span>
            <GetArrow kind={platform.external ? "next" : "down"} />
          </>
        );

        return (
          <li
            key={platform.id}
            className={`get-rail-item get-is--${platform.id}`}
          >
            <a
              className="get-rail-cell"
              href={href}
              title={
                download
                  ? `Download Omnyo ${download.version} for Mac`
                  : platform.title
              }
              onClick={() => recordDownload(platform.id)}
            >
              {body}
            </a>
            {platform.secondary ? (
              <a
                className="get-rail-alt"
                href={platform.secondary.href}
                title={platform.secondary.title}
                onClick={() => recordDownload(platform.id)}
              >
                {platform.secondary.label}
              </a>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function DownloadPanel({ macDownload }: DownloadProps) {
  const resolved = usePublicMacDownload(macDownload);

  return (
    <div className="get-panel">
      <div className="get-primary">
        <DownloadButton size="lg" macDownload={resolved} />
        <DownloadNote macDownload={resolved} />
      </div>
      <div className="get-all">
        <p className="get-all-label">
          <span className="get-pick get-pick--known">All platforms</span>
          <span className="get-pick get-pick--other">Choose your platform</span>
        </p>
        <PlatformRail macDownload={resolved} />
        <p className="get-disclosure">{DOWNLOAD_DISCLOSURE}</p>
      </div>
    </div>
  );
}
