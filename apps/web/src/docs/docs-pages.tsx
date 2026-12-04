import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { SiteFooter, SiteNav } from "../landing/site-chrome";
import { TOPIC_GUIDES } from "../landing/site-links";
import { LazyPluginGuide } from "../plugin-guide/lazy-plugin-guide";
import { PluginSurfaceIndex } from "../plugin-guide/plugin-surface-index";
import {
  docsPath,
  pluginDocAreas,
  pluginDocPath,
  pluginDocsPath,
  type PluginDocArea,
} from "./docs-areas";

function DocsCrumbs({ trail }: { trail: { href: string; label: string }[] }) {
  return (
    <nav className="docs-crumbs" aria-label="Breadcrumb">
      {trail.map((crumb, index) => (
        <span key={crumb.href}>
          {index > 0 ? "/ " : null}
          <a href={crumb.href}>{crumb.label}</a>
        </span>
      ))}
    </nav>
  );
}

function AreaCards({
  areas,
  lead,
}: {
  areas: readonly PluginDocArea[];
  lead?: ReactNode;
}) {
  return (
    <div className="docs-cards">
      {lead}
      {areas.map((area) => (
        <a className="docs-card" href={pluginDocPath(area)} key={area.slug}>
          <span className="docs-card-title">{area.label}</span>
          <span className="docs-card-text">{area.summary}</span>
        </a>
      ))}
    </div>
  );
}

function DocsShell({ path, children }: { path: string; children: ReactNode }) {
  return (
    <>
      <SiteNav path={path} />
      <main className="docs-main">{children}</main>
      <SiteFooter current={path} />
    </>
  );
}

/** Scrolls the interactive map into view and opens the clicked area in it. */
function useMapOpener(initialSlideId?: string) {
  const mapRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState({ count: 0, slideId: initialSlideId });

  const openSlide = useCallback((slideId: string) => {
    setOpened((current) => ({ count: current.count + 1, slideId }));
  }, []);

  useEffect(() => {
    if (opened.count === 0) return;

    const frame = requestAnimationFrame(() =>
      mapRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );

    return () => cancelAnimationFrame(frame);
  }, [opened.count]);

  const map = (
    <div ref={mapRef} className="docs-map">
      <LazyPluginGuide key={opened.count} initialSlideId={opened.slideId} />
    </div>
  );

  return { map, openSlide };
}

export function DocsHub() {
  return (
    <DocsShell path={docsPath}>
      <header className="docs-head">
        <h1>Omnyo docs</h1>
        <p className="docs-lead">
          How to use Omnyo day to day, and how to extend it with your own
          plugins.
        </p>
      </header>
      <section className="docs-section" aria-labelledby="docs-plugins">
        <h2 id="docs-plugins">Build plugins</h2>
        <p>
          Plugins add panels, commands, composer actions, agent tools and
          backends to Omnyo.
        </p>
        <AreaCards
          areas={pluginDocAreas}
          lead={
            <a className="docs-card" href={pluginDocsPath}>
              <span className="docs-card-title">Build a plugin</span>
              <span className="docs-card-text">
                Scaffold a plugin, run it live in Omnyo and build it for
                release.
              </span>
            </a>
          }
        />
      </section>
      <section className="docs-section" aria-labelledby="docs-use">
        <h2 id="docs-use">Use Omnyo</h2>
        <p>Guides for the most common ways people run agents in Omnyo.</p>
        <div className="docs-cards">
          <a className="docs-card" href="/features">
            <span className="docs-card-title">All features</span>
            <span className="docs-card-text">
              Every part of the app, one page each.
            </span>
          </a>
          {TOPIC_GUIDES.map((guide) => (
            <a
              className="docs-card"
              href={`/guides/${guide.slug}`}
              key={guide.slug}
            >
              <span className="docs-card-title">{guide.label}</span>
            </a>
          ))}
        </div>
      </section>
    </DocsShell>
  );
}

export function PluginDocsOverview() {
  const { map, openSlide } = useMapOpener();

  return (
    <DocsShell path={pluginDocsPath}>
      <header className="docs-head">
        <DocsCrumbs trail={[{ href: docsPath, label: "Docs" }]} />
        <h1>Build an Omnyo plugin</h1>
        <p className="docs-lead">
          A plugin can add panels, commands, composer actions, agent tools and
          backends to Omnyo. Plugins are TypeScript packages that run inside the
          app on your own machines.
        </p>
      </header>
      <section className="docs-section" aria-labelledby="docs-quick-start">
        <h2 id="docs-quick-start">Quick start</h2>
        <ol className="docs-steps">
          <li>
            <p>Scaffold a private plugin.</p>
            <pre>
              <code>omnyo plugin new my-plugin</code>
            </pre>
          </li>
          <li>
            <p>Install it into Omnyo from its folder.</p>
            <pre>
              <code>cd omnyo-plugin-my-plugin{"\n"}omnyo plugin install .</code>
            </pre>
          </li>
          <li>
            <p>Rebuild and reload it on every change.</p>
            <pre>
              <code>omnyo plugin dev</code>
            </pre>
          </li>
          <li>
            <p>Compile it into dist/ when it is ready.</p>
            <pre>
              <code>omnyo plugin build</code>
            </pre>
          </li>
        </ol>
        <p className="docs-note">
          Or ask your coding agent to build it: Omnyo gives every agent the{" "}
          <code>omnyo-plugin-authoring</code> skill. Each surface in the map
          below has a “Copy for agent” button with the exact API to use.
        </p>
      </section>
      <section className="docs-section" aria-labelledby="docs-areas">
        <h2 id="docs-areas">Where a plugin can extend Omnyo</h2>
        <p>One page for each part of the app.</p>
        <AreaCards areas={pluginDocAreas} />
      </section>
      <section className="docs-section" aria-labelledby="docs-map-title">
        <h2 id="docs-map-title">Explore the map</h2>
        <p>Click a number to see what a plugin can add there.</p>
        {map}
      </section>
      <PluginSurfaceIndex onOpenSlide={openSlide} />
    </DocsShell>
  );
}

export function PluginDocsArea({ area }: { area: PluginDocArea }) {
  const { map, openSlide } = useMapOpener(area.groupId);
  const others = pluginDocAreas.filter((other) => other.slug !== area.slug);

  return (
    <DocsShell path={pluginDocPath(area)}>
      <header className="docs-head">
        <DocsCrumbs
          trail={[
            { href: docsPath, label: "Docs" },
            { href: pluginDocsPath, label: "Build a plugin" },
          ]}
        />
        <h1>{area.label} plugin API</h1>
        <p className="docs-lead">{area.summary}</p>
      </header>
      {map}
      <PluginSurfaceIndex
        groupIds={[area.groupId]}
        title={`${area.label} surfaces`}
        subtitle="Every surface in this area, with what it lets a plugin do."
        onOpenSlide={openSlide}
      />
      <section className="docs-section" aria-labelledby="docs-other-areas">
        <h2 id="docs-other-areas">Other parts of Omnyo</h2>
        <nav className="docs-links" aria-label="Other plugin areas">
          <a href={pluginDocsPath}>Build a plugin</a>
          {others.map((other) => (
            <a href={pluginDocPath(other)} key={other.slug}>
              {other.label}
            </a>
          ))}
        </nav>
      </section>
    </DocsShell>
  );
}
