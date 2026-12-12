import "./os-download.css";

import { Fragment, type ReactNode } from "react";

import { sendSiteUsage } from "../analytics/usage";
import { APPLE_LOGO } from "../landing/download";
import { usePublicMacDownload } from "../landing/mac-download-context";
import { PLATFORMS_ANCHOR, platformHref } from "../landing/platforms";
import type { PublicMacDownload } from "../landing/site";

type Os = "mac" | "windows" | "linux" | "ios" | "android";

const NAMES: Record<Os, string> = {
  mac: "macOS",
  windows: "Windows (unsigned)",
  linux: "Linux",
  ios: "iOS (TestFlight)",
  android: "Android (APK)",
};

const BUTTON_LABELS: Record<Os, string> = {
  mac: "Download",
  windows: "Download (unsigned)",
  linux: "Download AppImage",
  ios: "Join TestFlight",
  android: "Download APK",
};

const ARIA_LABELS: Record<Os, string> = {
  mac: "Download Omnyo for macOS",
  windows: "Download unsigned Omnyo Windows x64 installer",
  linux: "Download Omnyo Linux x64 AppImage",
  ios: "Join Omnyo on iOS via TestFlight",
  android: "Download Omnyo Android APK",
};

const ALSO: Record<Os, readonly Os[]> = {
  mac: ["ios", "android", "windows", "linux"],
  windows: ["android", "ios", "mac", "linux"],
  linux: ["android", "ios", "mac", "windows"],
  ios: ["mac", "android", "windows", "linux"],
  android: ["ios", "windows", "mac", "linux"],
};

const ORDER: readonly Os[] = ["mac", "windows", "linux", "ios", "android"];

function AppleMark() {
  return (
    <svg viewBox="0 0 24 24" className="osd-mark osd-mark--apple">
      <path d={APPLE_LOGO} fill="currentColor" />
    </svg>
  );
}

function WindowsMark() {
  return (
    <svg viewBox="0 0 24 24" className="osd-mark">
      <path
        d="M3 3h8.4v8.4H3zM12.6 3H21v8.4h-8.4zM3 12.6h8.4V21H3zM12.6 12.6H21V21h-8.4z"
        fill="currentColor"
      />
    </svg>
  );
}

function LinuxMark() {
  return (
    <svg viewBox="0 0 24 24" className="osd-mark">
      <path
        fillRule="evenodd"
        fill="currentColor"
        d="M12 2c-3.3 0-4.8 2.7-4.8 5.8 0 1.7-.9 3-1.9 4.6-1.1 1.8-1.4 4.2.3 6 1.4 1.5 3.7 2 6.4 2s5-.5 6.4-2c1.7-1.8 1.4-4.2.3-6-1-1.6-1.9-2.9-1.9-4.6C16.8 4.7 15.3 2 12 2Zm-1.7 4.4a1 1.15 0 1 0 0 2.3 1 1.15 0 1 0 0-2.3Zm3.4 0a1 1.15 0 1 0 0 2.3 1 1.15 0 1 0 0-2.3ZM10.9 9.6h2.2L12 10.9Zm1.1 1.9c-2.2 0-3.6 2-3.6 4.3s1.5 3.7 3.6 3.7 3.6-1.4 3.6-3.7-1.4-4.3-3.6-4.3Z"
      />
    </svg>
  );
}

function AndroidMark() {
  return (
    <svg viewBox="0 0 24 24" className="osd-mark">
      <path
        fillRule="evenodd"
        fill="currentColor"
        d="M7.2 4.3a.6.6 0 0 1 .8.2l1.2 2A7.6 7.6 0 0 1 12 6c1 0 2 .2 2.8.5l1.2-2a.6.6 0 1 1 1 .6l-1.1 2A7.2 7.2 0 0 1 19.6 13H4.4a7.2 7.2 0 0 1 3.7-5.9L7 5.1a.6.6 0 0 1 .2-.8ZM8.7 9.6a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Zm6.6 0a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8ZM4.4 14.2h15.2V18a2 2 0 0 1-2 2H6.4a2 2 0 0 1-2-2Z"
      />
    </svg>
  );
}

const MARKS: Record<Os, () => ReactNode> = {
  mac: AppleMark,
  ios: AppleMark,
  windows: WindowsMark,
  linux: LinuxMark,
  android: AndroidMark,
};

function Arrow() {
  return (
    <svg viewBox="0 0 24 24" className="osd-arrow">
      <path
        className="osd-arrow-stem"
        d="M12 3.5v11.5m0 0-4.6-4.6M12 15l4.6-4.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        className="osd-arrow-tray"
        d="M4.5 19.5h15"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function recordOsDownload(os: Os): void {
  if (os !== "linux") sendSiteUsage({ name: "download_click", os });
}

function list(items: readonly Os[], macHref: string) {
  const last = items.length - 1;

  return items.map((os, index) => {
    const href =
      os === "mac" ? macHref : (platformHref(os) ?? PLATFORMS_ANCHOR);

    return (
      <Fragment key={os}>
        {index === 0 ? "" : index === last ? " and " : ", "}
        <a href={href} onClick={() => recordOsDownload(os)}>
          {NAMES[os]}
        </a>
      </Fragment>
    );
  });
}

export function OsDownload({
  macDownload,
}: {
  macDownload?: PublicMacDownload | null;
}) {
  const resolved = usePublicMacDownload(macDownload);
  const macHref = resolved?.url ?? platformHref("mac") ?? PLATFORMS_ANCHOR;

  return (
    <div className="osd">
      {ORDER.map((os) => {
        const Mark = MARKS[os];
        const isMac = os === "mac";
        const href = isMac ? macHref : (platformHref(os) ?? PLATFORMS_ANCHOR);

        return (
          <a
            key={os}
            className={`osd-btn osd-for--${os}`}
            href={href}
            aria-label={
              isMac && resolved
                ? `Download Omnyo ${resolved.version} for macOS`
                : ARIA_LABELS[os]
            }
            data-version={isMac && resolved ? resolved.version : undefined}
            onClick={() => recordOsDownload(os)}
          >
            <span className="osd-icon" aria-hidden="true">
              <Mark />
              <Arrow />
            </span>
            <span className="osd-label">{BUTTON_LABELS[os]}</span>
          </a>
        );
      })}
      {ORDER.map((os) => (
        <p key={os} className={`osd-also osd-for--${os}`}>
          Also available on {list(ALSO[os], macHref)} ·{" "}
          <a href={PLATFORMS_ANCHOR}>ARM64 &amp; all builds</a>
        </p>
      ))}
    </div>
  );
}
