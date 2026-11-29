import "@fontsource-variable/bricolage-grotesque/standard.css";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./features.css";

import type { ReactNode } from "react";

import { DownloadPanel } from "../landing/download";
import {
  OmnyoMark,
  SiteFooter,
  SiteNav,
  type SiteSection,
} from "../landing/site-chrome";

export function FeatureClosing() {
  return (
    <section className="fx-closing" id="download">
      <OmnyoMark className="fx-closing-mark" />
      <h2>Close the other terminals.</h2>
      <p>Every agent, branch and preview in one window, on any device.</p>
      <DownloadPanel />
    </section>
  );
}

export function FeatureShell({
  children,
  current,
  path,
}: {
  children: ReactNode;
  current?: SiteSection;
  path: string;
}) {
  return (
    <div className="fx">
      <SiteNav current={current} path={path} />
      <main>{children}</main>
      <SiteFooter variant="feature" current={path} />
    </div>
  );
}
