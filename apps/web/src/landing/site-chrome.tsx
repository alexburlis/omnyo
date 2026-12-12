import "./site-chrome.css";

import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import Menu01Icon from "@hugeicons/core-free-icons/Menu01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { guideFooterLinks, guideMenu, type ContentLink } from "./content-links";
import { DownloadButton } from "./download";
import { GitHubButton, GitHubGlyph } from "./github";
import { usePublicMacDownload } from "./mac-download-context";
import {
  ANDROID_DOWNLOAD_URL,
  BB_URL,
  GITHUB_URL,
  IOS_TESTFLIGHT_URL,
  LINUX_X64_DOWNLOAD_URL,
  MACOS_DOWNLOAD_URL,
  REPO_URL,
  TERMS_URL,
  WINDOWS_X64_DOWNLOAD_URL,
  type PublicMacDownload,
} from "./site";
import { SWITCH_GUIDES, TOPIC_GUIDES } from "./site-links";
import { ThemeToggle } from "./theme-toggle";

import { comparisonMetas, comparisonPath } from "../compare/comparisons";
import { developerLinks } from "../docs/docs-areas";
import { marketplacePaths } from "../explore/marketplace";
import { ExploreNavigation } from "../explore/navigation";
import { featureGroups, getFeatureMeta } from "../features/features";
import { workflowGalleryPath } from "../workflow-catalog/catalog";
import { WorkflowNavigation } from "../workflow-catalog/navigation";

export type SiteSection =
  | "features"
  | "guides"
  | "explore"
  | "skills"
  | "workflows"
  | "connectors";

const FEATURES_PATH = "/features";

const NAV_HIDE_AFTER = 240;

const NAV_SCROLL_SLOP = 6;

export function OmnyoMark({ className }: { className?: string }) {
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
      <circle cx="49.5" cy="14.5" r="6.5" fill="#ff4f17" />
    </svg>
  );
}

function SiteBrand({ href = "/" }: { href?: string }) {
  return (
    <a className="site-brand" href={href} aria-label="Omnyo home">
      <OmnyoMark className="site-brand-mark" />
      <span>Omnyo</span>
    </a>
  );
}

function useDismissableDetails(path?: string) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    ref.current?.removeAttribute("open");
  }, [path]);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !ref.current?.contains(event.target)
      ) {
        ref.current?.removeAttribute("open");
      }
    };

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && ref.current?.open) {
        ref.current.removeAttribute("open");
        ref.current.querySelector("summary")?.focus();
      }
    };

    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", closeOnEscape);

    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  return {
    ref,
    onBlur: (event: ReactFocusEvent<HTMLDetailsElement>) => {
      if (
        event.relatedTarget instanceof Node &&
        !event.currentTarget.contains(event.relatedTarget)
      ) {
        event.currentTarget.removeAttribute("open");
      }
    },
  };
}

function opensOnHover(event: ReactPointerEvent<HTMLElement>) {
  return event.pointerType === "mouse";
}

function GuidesMenu({
  inSection,
  path,
}: {
  inSection: boolean;
  path?: string;
}) {
  const details = useDismissableDetails(path);

  const [openGroup, setOpenGroup] = useState(
    guideMenu().find(
      (item) =>
        "links" in item && item.links.some((link) => link.href === path),
    )?.label ?? null,
  );

  return (
    <details className="site-nav-menu" {...details}>
      <summary className={inSection ? "is-current" : undefined}>
        Guides
        <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden />
      </summary>
      <div className="site-nav-panel">
        {guideMenu().map((group) => {
          if (!("links" in group)) {
            return (
              <a
                key={group.href}
                href={group.href}
                aria-current={path === group.href ? "page" : undefined}
                onPointerEnter={(event) => {
                  if (opensOnHover(event)) setOpenGroup(null);
                }}
              >
                {group.label}
              </a>
            );
          }

          const open = openGroup === group.label;

          return (
            <div
              key={group.label}
              className={open ? "site-nav-sub open" : "site-nav-sub"}
              onPointerEnter={(event) => {
                if (opensOnHover(event)) setOpenGroup(group.label);
              }}
            >
              <button
                type="button"
                className="site-nav-sub-trigger"
                aria-expanded={open}
                onClick={() => setOpenGroup(open ? null : group.label)}
              >
                {group.label}
                <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden />
              </button>
              <div className="site-nav-sub-panel">
                {group.links.map((link) => (
                  <a
                    key={link.href}
                    href={link.href}
                    aria-current={path === link.href ? "page" : undefined}
                  >
                    {link.label}
                  </a>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}

function SectionLink({
  href,
  label,
  inSection,
  path,
}: {
  href: string;
  label: string;
  inSection: boolean;
  path?: string;
}) {
  return (
    <a
      className={inSection ? "is-current" : undefined}
      href={href}
      aria-current={path === href ? "page" : undefined}
    >
      {label}
    </a>
  );
}

interface SectionTarget {
  section: SiteSection;
  href: string;
  label: string;
}

function primaryLinks(
  showWorkflows: boolean,
  showExplore: boolean,
): SectionTarget[] {
  const features: SectionTarget = {
    section: "features",
    href: FEATURES_PATH,
    label: "Features",
  };

  const workflows: SectionTarget = {
    section: "workflows",
    href: workflowGalleryPath,
    label: "Workflows",
  };

  if (showExplore) {
    return [
      features,
      { section: "skills", href: marketplacePaths.skill, label: "Skills" },
      workflows,
      {
        section: "connectors",
        href: marketplacePaths.connector,
        label: "Connectors",
      },
    ];
  }

  return showWorkflows ? [features, workflows] : [features];
}

function inCurrentSection(section: SiteSection, current?: SiteSection) {
  return current === section;
}

function glideTo(nav: HTMLElement, target: EventTarget | null) {
  if (!(target instanceof Element)) return;

  const item = target.closest(".site-nav-links > a, .site-nav-menu > summary");

  if (!(item instanceof HTMLElement) || !nav.contains(item)) return;

  const navBox = nav.getBoundingClientRect();
  const box = item.getBoundingClientRect();

  nav.style.setProperty("--glide-x", `${box.left - navBox.left}px`);
  nav.style.setProperty("--glide-w", `${box.width}px`);
  nav.dataset.glide = nav.dataset.glide ? "move" : "show";
}

export function SiteNavLinks({
  current,
  path,
}: {
  current?: SiteSection;
  path?: string;
}) {
  const showWorkflows = useContext(WorkflowNavigation);
  const showExplore = useContext(ExploreNavigation);
  const [first, ...rest] = primaryLinks(showWorkflows, showExplore);

  return (
    <nav
      className="site-nav-links"
      aria-label="Site"
      onPointerOver={(event) => {
        if (opensOnHover(event)) glideTo(event.currentTarget, event.target);
      }}
      onPointerLeave={(event) => {
        delete event.currentTarget.dataset.glide;
      }}
    >
      <span className="site-nav-glide" aria-hidden="true" />
      {first ? (
        <SectionLink
          {...first}
          inSection={current === first.section}
          path={path}
        />
      ) : null}
      <GuidesMenu inSection={current === "guides"} path={path} />
      {rest.map((link) => (
        <SectionLink
          key={link.href}
          {...link}
          inSection={inCurrentSection(link.section, current)}
          path={path}
        />
      ))}
      <a className="site-nav-gh" href={REPO_URL} aria-label="Omnyo on GitHub">
        <GitHubGlyph className="site-nav-gh-glyph" />
      </a>
    </nav>
  );
}

export function SiteNavMenu({
  current,
  path,
}: {
  current?: SiteSection;
  path?: string;
}) {
  const showWorkflows = useContext(WorkflowNavigation);
  const showExplore = useContext(ExploreNavigation);
  const details = useDismissableDetails(path);

  return (
    <details className="site-nav-mobile" {...details}>
      <summary aria-label="Menu">
        <HugeiconsIcon icon={Menu01Icon} aria-hidden />
      </summary>
      <nav className="site-nav-sheet" aria-label="Site">
        <div className="site-nav-sheet-group site-nav-sheet-primary">
          {primaryLinks(showWorkflows, showExplore).map((link) => (
            <a
              key={link.href}
              className={
                inCurrentSection(link.section, current)
                  ? "is-current"
                  : undefined
              }
              href={link.href}
              aria-current={path === link.href ? "page" : undefined}
            >
              {link.label}
            </a>
          ))}
        </div>
        {guideMenu().map((group) =>
          "links" in group ? (
            <div className="site-nav-sheet-group" key={group.label}>
              <p className="site-nav-sheet-head">{group.label}</p>
              {group.links.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  aria-current={path === link.href ? "page" : undefined}
                >
                  {link.label}
                </a>
              ))}
            </div>
          ) : (
            <div className="site-nav-sheet-group" key={group.href}>
              <p className="site-nav-sheet-head">Guides</p>
              <a
                href={group.href}
                aria-current={path === group.href ? "page" : undefined}
              >
                {group.label}
              </a>
            </div>
          ),
        )}
        <div className="site-nav-sheet-group site-nav-sheet-end">
          <a className="site-nav-sheet-gh" href={GITHUB_URL}>
            <GitHubGlyph className="site-nav-gh-glyph" />
            <span>Releases on GitHub</span>
          </a>
        </div>
      </nav>
    </details>
  );
}

export function SiteNav({
  current,
  path,
  macDownload,
}: {
  current?: SiteSection;
  path?: string;
  macDownload?: PublicMacDownload | null;
}) {
  const header = useRef<HTMLElement>(null);
  const resolved = usePublicMacDownload(macDownload);

  useEffect(() => {
    let last = scrollY;
    let appliedHidden: boolean | null = null;
    let appliedScrolled: boolean | null = null;
    let pendingHidden: boolean | null = null;
    let pendingScrolled: boolean | null = null;
    let frame = 0;

    const flush = () => {
      const node = header.current;

      if (!node) return;

      if (pendingHidden !== null && pendingHidden !== appliedHidden) {
        appliedHidden = pendingHidden;
        node.toggleAttribute("data-hidden", pendingHidden);
      }

      if (pendingScrolled !== null && pendingScrolled !== appliedScrolled) {
        appliedScrolled = pendingScrolled;
        node.toggleAttribute("data-scrolled", pendingScrolled);
      }
    };

    const read = (immediate = false) => {
      const node = header.current;

      if (!node) return;

      const y = scrollY;

      if (Math.abs(y - last) > NAV_SCROLL_SLOP || y <= NAV_SCROLL_SLOP) {
        pendingHidden =
          y > NAV_HIDE_AFTER &&
          y > last &&
          (pendingHidden === true ||
            node.querySelector("details[open]") === null);

        last = y;
      }

      pendingScrolled = y > NAV_SCROLL_SLOP;

      if (
        pendingHidden === appliedHidden &&
        pendingScrolled === appliedScrolled
      ) {
        return;
      }

      if (immediate) {
        flush();

        return;
      }

      if (frame) return;

      frame = requestAnimationFrame(() => {
        frame = 0;
        flush();
      });
    };

    const onScroll = () => read(false);

    read(true);
    addEventListener("scroll", onScroll, { passive: true });

    return () => {
      removeEventListener("scroll", onScroll);

      if (frame) cancelAnimationFrame(frame);
    };
  }, [path]);

  return (
    <header ref={header} className="site-nav">
      <SiteBrand href={path === "/" ? "#top" : "/"} />
      <SiteNavLinks current={current} path={path} />
      <ThemeToggle />
      <DownloadButton macDownload={resolved} />
      <SiteNavMenu current={current} path={path} />
    </header>
  );
}

const HOME_FOOT_FEATURES = [
  "claude-code-gui",
  "codex-gui",
  "parallel-agents",
  "mobile-remote-control",
  "usage-tracking",
  "voice-coding",
  "open-source",
] as const;

const LEGAL_LINKS: readonly ContentLink[] = [
  { href: TERMS_URL, label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/imprint", label: "Imprint" },
  { href: "/cookies", label: "Cookies" },
];

const SITE_LEGAL_LINKS: readonly ContentLink[] = [
  { href: "/privacy", label: "Privacy" },
  { href: TERMS_URL, label: "Terms" },
  { href: "/imprint", label: "Imprint" },
  { href: "/cookies", label: "Cookies" },
];

function FooterColumn({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="footer-column">
      <h2 className="footer-title">{title}</h2>
      <ul>{children}</ul>
    </div>
  );
}

function FooterLinks({
  links,
  current,
}: {
  links: readonly ContentLink[];
  current: string | undefined;
}) {
  return links.map((link) => (
    <li key={link.href}>
      <a
        href={link.href}
        aria-current={link.href === current ? "page" : undefined}
      >
        {link.label}
      </a>
    </li>
  ));
}

export function useSiteFooterProductLinks() {
  const showWorkflows = useContext(WorkflowNavigation);
  const showExplore = useContext(ExploreNavigation);

  return primaryLinks(showWorkflows, showExplore).map(({ href, label }) => ({
    href,
    label,
  }));
}

function GuideAndSwitchCols({ headClass }: { headClass: string }) {
  return (
    <>
      <div>
        <p className={headClass}>Guides</p>
        {comparisonMetas().map((comparison) => (
          <a href={comparisonPath(comparison.slug)} key={comparison.slug}>
            {comparison.name}
          </a>
        ))}
        {TOPIC_GUIDES.map((guide) => (
          <a href={`/guides/${guide.slug}`} key={guide.slug}>
            {guide.label}
          </a>
        ))}
      </div>
      <div>
        <p className={headClass}>Switch to Omnyo</p>
        {SWITCH_GUIDES.map((guide) => (
          <a href={`/guides/${guide.slug}`} key={guide.slug}>
            From {guide.label}
          </a>
        ))}
      </div>
    </>
  );
}

function LegalColumn({
  headClass,
  buttonClass,
}: {
  headClass: string;
  buttonClass?: string;
}) {
  return (
    <div>
      <p className={headClass}>Legal</p>
      {LEGAL_LINKS.map((link) => (
        <a href={link.href} key={link.href}>
          {link.label}
        </a>
      ))}
      <button type="button" data-cookie-settings className={buttonClass}>
        Cookie settings
      </button>
    </div>
  );
}

function FooterBottom({
  className,
  showReleases = false,
  year = "2026",
}: {
  className: string;
  showReleases?: boolean;
  year?: string | number;
}) {
  return (
    <div className={className}>
      <span>
        Began as a fork of <a href={BB_URL}>bb</a> (MIT License)
      </span>
      {showReleases ? <a href={GITHUB_URL}>Releases</a> : null}
      <span>© {year} Omnyo</span>
    </div>
  );
}

export function SiteFooter({
  current,
  variant = "site",
  mark,
  macDownload,
}: {
  current?: string;
  variant?: "site" | "feature" | "home";
  mark?: ReactNode;
  macDownload?: PublicMacDownload | null;
}) {
  const product = useSiteFooterProductLinks();
  const resolved = usePublicMacDownload(macDownload);

  if (variant === "feature" || variant === "home") {
    const prefix = variant === "feature" ? "fx-foot" : "foot";
    const headClass = `${prefix}-head`;

    return (
      <footer
        className={prefix}
        data-scene={variant === "home" ? "footer" : undefined}
      >
        <div className={`${prefix}-top`}>
          <div className={`${prefix}-brand`}>
            {mark ?? <OmnyoMark className={`${prefix}-mark`} />}
            <p className={variant === "home" ? "foot-tag" : undefined}>
              Free, MIT-licensed app for running Claude Code and Codex side by
              side on your own machines.
            </p>
            {variant === "home" ? (
              <>
                <div className="foot-get">
                  <DownloadButton size="md" macDownload={resolved} />
                  <GitHubButton iconOnly />
                </div>
                {resolved ? (
                  <p className="foot-version">
                    Version {resolved.version} for macOS
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
          <nav className={`${prefix}-cols`} aria-label="Footer">
            {variant === "feature" ? (
              <>
                <div>
                  <p className={headClass}>Product</p>
                  {product.map((link) => (
                    <a
                      href={link.href}
                      key={link.href}
                      aria-current={current === link.href ? "page" : undefined}
                    >
                      {link.label}
                    </a>
                  ))}
                </div>
                {featureGroups().map((entry) => (
                  <div key={entry.group}>
                    <p className={headClass}>{entry.group}</p>
                    {entry.features.map((feature) => (
                      <a href={`/features/${feature.slug}`} key={feature.slug}>
                        {feature.name}
                      </a>
                    ))}
                  </div>
                ))}
              </>
            ) : (
              <div>
                <p className={headClass}>Product</p>
                {HOME_FOOT_FEATURES.map((slug) => getFeatureMeta(slug))
                  .filter((meta) => meta !== undefined)
                  .map((meta) => (
                    <a href={`/features/${meta.slug}`} key={meta.slug}>
                      {meta.name}
                    </a>
                  ))}
                {product.map(({ href, label }) => (
                  <a href={href} key={href}>
                    {label}
                  </a>
                ))}
              </div>
            )}
            <GuideAndSwitchCols headClass={headClass} />
            <div>
              <p className={headClass}>Docs</p>
              {developerLinks.map((link) => (
                <a
                  href={link.href}
                  key={link.href}
                  aria-current={current === link.href ? "page" : undefined}
                >
                  {link.label}
                </a>
              ))}
            </div>
            <LegalColumn
              headClass={headClass}
              buttonClass={variant === "feature" ? "fx-foot-button" : undefined}
            />
          </nav>
        </div>
        {variant === "home" ? (
          <p className="foot-word" aria-hidden="true">
            omnyo
          </p>
        ) : null}
        <FooterBottom
          className={`${prefix}-bottom`}
          showReleases={variant === "feature"}
        />
      </footer>
    );
  }

  return (
    <footer className="site-footer">
      <div className="site-footer-top">
        <div className="site-footer-brand">
          <SiteBrand />
          <p className="site-footer-tag">
            Free, MIT-licensed app for running Claude Code and Codex side by
            side on your own machines.
          </p>
        </div>
        <div className="site-footer-cols">
          <FooterColumn title="Product">
            <FooterLinks links={product} current={current} />
            <li>
              <a
                href={resolved?.url ?? MACOS_DOWNLOAD_URL}
                data-version={resolved?.version}
                onClick={() =>
                  sendSiteUsage({ name: "download_click", os: "mac" })
                }
              >
                {resolved
                  ? `Download for Mac (v${resolved.version})`
                  : "Download for Mac"}
              </a>
            </li>
            <li>
              <a
                href={WINDOWS_X64_DOWNLOAD_URL}
                onClick={() =>
                  sendSiteUsage({ name: "download_click", os: "windows" })
                }
              >
                Windows (unsigned x64)
              </a>
            </li>
            <li>
              <a href={LINUX_X64_DOWNLOAD_URL}>Linux (x64 AppImage)</a>
            </li>
            <li>
              <a
                href={IOS_TESTFLIGHT_URL}
                onClick={() =>
                  sendSiteUsage({ name: "download_click", os: "ios" })
                }
              >
                iOS (TestFlight)
              </a>
            </li>
            <li>
              <a
                href={ANDROID_DOWNLOAD_URL}
                onClick={() =>
                  sendSiteUsage({ name: "download_click", os: "android" })
                }
              >
                Android (APK)
              </a>
            </li>
            <li>
              <a href={GITHUB_URL}>Releases</a>
            </li>
          </FooterColumn>
          <FooterColumn title="Guides">
            <FooterLinks links={guideFooterLinks()} current={current} />
          </FooterColumn>
          <FooterColumn title="Docs">
            <FooterLinks links={developerLinks} current={current} />
          </FooterColumn>
          <FooterColumn title="Legal">
            <FooterLinks links={SITE_LEGAL_LINKS} current={current} />
            <li>
              <button
                type="button"
                className="site-footer-button"
                data-cookie-settings
              >
                Cookie settings
              </button>
            </li>
          </FooterColumn>
        </div>
      </div>
      <FooterBottom
        className="site-footer-bottom"
        year={new Date().getFullYear()}
      />
    </footer>
  );
}

import { sendSiteUsage } from "../analytics/usage";
