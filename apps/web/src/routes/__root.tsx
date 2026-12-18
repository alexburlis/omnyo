import bricolageWoff2 from "@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-standard-normal.woff2?url";
import geistWoff2 from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";
import {
  HeadContent,
  Scripts,
  createRootRoute,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect } from "react";

import consentCss from "../analytics/consent.css?url";
import { SiteConsent } from "../analytics/SiteConsent";
import blogCss from "../blog/blog.css?url";
import { DEVICE_SCRIPT } from "../landing/device";
import landingCss from "../landing/landing.css?url";
import { getPublicMacDownload } from "../landing/mac-download";
import { PublicMacDownloadProvider } from "../landing/mac-download-context";
import { SiteFooter, SiteNav } from "../landing/site-chrome";
import { canonicalHref } from "../lib/canonical";
import {
  ASSET_ERROR_RECOVERY_SCRIPT,
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  installChunkRecoveryListeners,
  isChunkLoadError,
  reloadOnceForChunkError,
} from "../lib/chunk-recovery";
import { installSpaNavigation } from "../lib/spa-navigation";
import { THEME_COLORS, THEME_INIT, watchTheme } from "../lib/theme";
import { getSiteNavigation } from "../explore/loaders";
import { ExploreNavigation } from "../explore/navigation";
import { WorkflowNavigation } from "../workflow-catalog/navigation";

export const Route = createRootRoute({
  staleTime: Infinity,
  loader: async () => {
    const [navigation, macDownload] = await Promise.all([
      getSiteNavigation(),
      getPublicMacDownload(),
    ]);

    return { ...navigation, macDownload };
  },
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Omnyo" },
    ],
  }),
  shellComponent: RootDocument,
  notFoundComponent: NotFound,
  errorComponent: RouteErrorComponent,
});

function RouteErrorComponent({
  error,
  reset,
}: {
  error: unknown;
  reset: () => void;
}) {
  useEffect(() => {
    if (isChunkLoadError(error)) {
      reloadOnceForChunkError();
    }
  }, [error]);

  return (
    <>
      <link rel="stylesheet" href={landingCss} precedence="default" />
      <link rel="stylesheet" href={blogCss} precedence="default" />
      <SiteNav />
      <div className="wrap">
        <article className="post article">
          <div className="post-body">
            <h1>Something went wrong</h1>
            <p className="lede">
              This page ran into a loading error. Reload the page to fetch the
              latest version, or return to the{" "}
              <a className="release-link" href="/">
                home page
              </a>
              .
            </p>
            <p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  reset();
                  window.location.reload();
                }}
              >
                Reload page
              </button>
            </p>
          </div>
        </article>
      </div>
      <SiteFooter />
    </>
  );
}

function NotFound() {
  return (
    <>
      <link rel="stylesheet" href={landingCss} precedence="default" />
      <link rel="stylesheet" href={blogCss} precedence="default" />
      <SiteNav />
      <div className="wrap">
        <article className="post article">
          <div className="post-body">
            <h1>Page not found</h1>
            <p className="lede">
              This page does not exist or has moved. Start from the{" "}
              <a className="release-link" href="/">
                home page
              </a>{" "}
              or browse the{" "}
              <a className="release-link" href="/features">
                features
              </a>
              .
            </p>
          </div>
        </article>
      </div>
      <SiteFooter />
    </>
  );
}

const JS_INIT = `document.documentElement.classList.add("js")`;

function RootDocument({ children }: { children: React.ReactNode }) {
  const router = useRouter();

  useEffect(() => {
    const stopTheme = watchTheme();
    const stopChunkRecovery = installChunkRecoveryListeners();
    const stopSpaNavigation = installSpaNavigation(router);

    return () => {
      stopSpaNavigation();
      stopChunkRecovery();
      stopTheme();
    };
  }, [router]);

  const navigation = Route.useLoaderData();

  const canonical = useRouterState({
    select: (state) => canonicalHref(state.matches),
  });

  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <meta
          name="theme-color"
          media="(prefers-color-scheme: light)"
          content={THEME_COLORS.dark}
        />
        <meta
          name="theme-color"
          media="(prefers-color-scheme: dark)"
          content={THEME_COLORS.dark}
        />
        {}
        <script
          data-reload-storage-key={CHUNK_RELOAD_STORAGE_KEY}
          data-reload-cooldown-ms={CHUNK_RELOAD_COOLDOWN_MS}
          dangerouslySetInnerHTML={{ __html: ASSET_ERROR_RECOVERY_SCRIPT }}
        />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
        <script dangerouslySetInnerHTML={{ __html: JS_INIT }} />
        <script dangerouslySetInnerHTML={{ __html: DEVICE_SCRIPT }} />
        {}
        {canonical === null ? null : <link rel="canonical" href={canonical} />}
        <HeadContent />
        <link
          rel="preload"
          href={bricolageWoff2}
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href={geistWoff2}
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="icon"
          type="image/png"
          sizes="32x32"
          href="/favicon-32x32.png"
          media="(prefers-color-scheme: light)"
        />
        <link
          rel="icon"
          type="image/png"
          sizes="32x32"
          href="/favicon-32x32-dark.png"
          media="(prefers-color-scheme: dark)"
        />
        <link
          rel="icon"
          type="image/png"
          sizes="16x16"
          href="/favicon-16x16.png"
          media="(prefers-color-scheme: light)"
        />
        <link
          rel="icon"
          type="image/png"
          sizes="16x16"
          href="/favicon-16x16-dark.png"
          media="(prefers-color-scheme: dark)"
        />
        <link
          rel="apple-touch-icon"
          sizes="180x180"
          href="/apple-touch-icon.png"
        />
        <link rel="stylesheet" href={consentCss} />
      </head>
      <body>
        <PublicMacDownloadProvider initial={navigation?.macDownload ?? null}>
          <WorkflowNavigation.Provider value={navigation.workflows}>
            <ExploreNavigation.Provider value={navigation.explore}>
              {children}
            </ExploreNavigation.Provider>
          </WorkflowNavigation.Provider>
        </PublicMacDownloadProvider>
        <SiteConsent />
        <Scripts />
      </body>
    </html>
  );
}
