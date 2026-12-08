import "./sections.css";

import { useEffect, useRef, type CSSProperties } from "react";

import { featureMetas } from "../features/features";
import { meta as terminal } from "../features/pages/terminal.meta";
import {
  DeferredHomeTerminalDemo,
  DeferredHomeVisual,
} from "../features/visuals/home-visuals-lazy";
import { DownloadButton } from "../landing/download";
import { GitHubButton } from "../landing/github";
import { REPO_URL, type PublicMacDownload } from "../landing/site";
import {
  BENTO_ORDER,
  CHAPTERS,
  COMPARISON,
  COMPARISON_TITLE,
  type ChapterVisual,
  FEATURES_TITLE,
  HERO,
  NUMBERS,
  NUMBERS_NOTE,
  NUMBERS_SUB,
  NUMBERS_TITLE,
  PRICING,
  PROMISES,
  QUESTIONS,
} from "./content";
import { Mark } from "./kinetic-shell";
import { SHOTS } from "./shots";

const TILE_STAGGER_MS = 40;

const TILE_STAGGER_CAP = 5;

const order = (index: number) => ({ "--i": index }) as CSSProperties;

const chapterNumber = (index: number) => String(index + 1).padStart(2, "0");

function useTileEntrance() {
  const grid = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = grid.current;

    if (!element) return;

    const tiles = [...element.querySelectorAll<HTMLElement>(".tile")];

    const observer = new IntersectionObserver(
      (entries) => {
        const arrived = entries
          .filter(
            (entry) => entry.isIntersecting || entry.boundingClientRect.top < 0,
          )
          .map((entry) => entry.target)
          .filter((target) => target instanceof HTMLElement)
          .sort((a, b) => tiles.indexOf(a) - tiles.indexOf(b));

        arrived.forEach((tile, index) => {
          const delay = Math.min(index, TILE_STAGGER_CAP) * TILE_STAGGER_MS;
          tile.style.setProperty("--tile-delay", `${delay}ms`);
          tile.dataset.tileIn = "";
          observer.unobserve(tile);
        });
      },
      { rootMargin: "0px 0px -6% 0px" },
    );

    for (const tile of tiles) observer.observe(tile);

    return () => observer.disconnect();
  }, []);

  return grid;
}

function Promises() {
  return (
    <section
      className="band promises"
      data-flow
      data-progress="local"
      data-wipe="base"
      data-act="What stays yours"
      aria-label="What stays yours"
    >
      <ul className="promise-grid">
        {PROMISES.map((entry, index) => (
          <li key={entry.title} style={order(index)}>
            <h3>{entry.title}</h3>
            <p>{entry.body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ChapterFigure({ visual }: { visual: ChapterVisual }) {
  if (visual.kind === "art") {
    return (
      <div className="chapter-visual chapter-visual--art" aria-hidden="true">
        <span className="tile-visual">
          <DeferredHomeVisual id={visual.id} />
        </span>
      </div>
    );
  }

  const shot = SHOTS[visual.shot];

  return (
    <div className="chapter-visual">
      <img
        src={shot.src}
        srcSet={shot.srcSet}
        sizes="(max-width: 900px) 92vw, 700px"
        width={2880}
        height={1800}
        alt={visual.alt}
        loading="lazy"
        decoding="async"
      />
    </div>
  );
}

function Chapters() {
  return (
    <>
      <section
        className="band chapters"
        data-flow
        data-progress="local"
        data-act="Features"
        id="features"
      >
        <header className="band-head">
          <p className="act-label">Features</p>
          <h2 className="h2">{FEATURES_TITLE}</h2>
        </header>
      </section>
      {CHAPTERS.map((chapter, index) => (
        <article
          className="band chapter"
          data-flow
          data-progress="local"
          data-act={chapter.feature}
          key={chapter.feature}
        >
          <div className="chapter-copy">
            <p className="act-label">
              <span>{chapterNumber(index)}</span>
              {chapter.feature}
            </p>
            <h3>{chapter.title}</h3>
            {"sub" in chapter ? (
              <p className="chapter-sub">{chapter.sub}</p>
            ) : null}
            <ul className="chapter-points">
              {chapter.points.map((point) => (
                <li key={point.text}>
                  {"name" in point ? <b>{point.name}: </b> : null}
                  {point.text}
                </li>
              ))}
            </ul>
            {"link" in chapter ? (
              <a className="chapter-link" href={chapter.link.href}>
                {chapter.link.label} <span aria-hidden="true">→</span>
              </a>
            ) : null}
          </div>
          <ChapterFigure visual={chapter.visual} />
        </article>
      ))}
    </>
  );
}

function Bento() {
  const metas = featureMetas();
  const grid = useTileEntrance();

  const tiles = BENTO_ORDER.map((slug) =>
    metas.find((meta) => meta.slug === slug),
  ).filter((meta) => meta !== undefined);

  return (
    <section
      className="band bento"
      data-flow
      data-progress="local"
      data-wipe="base"
      data-act="Everything else"
      id="more-features"
    >
      <header className="band-head">
        <p className="act-label">Also built in</p>
        <h2 className="h2">The rest of the work around your agents.</h2>
        <p className="body">
          Usage, automation, a browser, voice, GitHub and more, in the same
          window. Each one has its own page.
        </p>
      </header>
      <div ref={grid} className="bento-grid">
        <article className="terminal-spotlight">
          <div className="terminal-spotlight-copy">
            <p className="act-label">{terminal.name}</p>
            <h3>Run commands without leaving chat.</h3>
            <p>
              Type <code>!</code> before a command to run it in the chat’s
              workspace. Your conversation stays in view.
            </p>
            <a href={`/features/${terminal.slug}`}>
              Explore the terminal <span aria-hidden="true">→</span>
            </a>
          </div>
          <DeferredHomeTerminalDemo />
        </article>
        {tiles.map((meta) => (
          <a
            className={`tile tile--${meta.tile ?? "regular"}`}
            href={`/features/${meta.slug}`}
            key={meta.slug}
          >
            <span className="tile-visual">
              <DeferredHomeVisual id={meta.visual} />
            </span>
            <span className="tile-name">
              {meta.name}
              <span className="tile-arrow" aria-hidden="true">
                →
              </span>
            </span>
            <span className="tile-tagline">{meta.tagline}</span>
          </a>
        ))}
        <a className="tile tile--all" href="/features">
          <span className="tile-all-count">{metas.length}</span>
          <span className="tile-name">
            All features
            <span className="tile-arrow" aria-hidden="true">
              →
            </span>
          </span>
          <span className="tile-tagline">
            Inbox, remote control, chat import, dev servers and every other part
            of Omnyo, each on its own page.
          </span>
        </a>
      </div>
    </section>
  );
}

function Numbers() {
  return (
    <section
      className="band speed numbers"
      data-flow
      data-progress="local"
      data-act="Numbers"
      id="numbers"
    >
      <header className="band-head">
        <p className="act-label">Numbers</p>
        <h2 className="h2">{NUMBERS_TITLE}</h2>
        <p className="body">{NUMBERS_SUB}</p>
      </header>
      <ul className="speed-grid">
        {NUMBERS.map((entry, index) => (
          <li key={entry.caption} style={order(index)}>
            <p className="speed-num">
              {entry.prefix ? (
                <span className="speed-prefix">{entry.prefix}</span>
              ) : null}
              {entry.value}
              {entry.unit ? (
                <span
                  className={`speed-unit ${entry.unit === "+" ? "speed-unit--plus" : ""}`}
                >
                  {entry.unit === "+" ? "" : " "}
                  {entry.unit}
                </span>
              ) : null}
            </p>
            <p className="speed-cap">{entry.caption}</p>
          </li>
        ))}
      </ul>
      <p className="speed-note">
        {NUMBERS_NOTE} <a href="/features/performance">How we measured</a>
      </p>
    </section>
  );
}

function Comparison() {
  return (
    <section
      className="band compare"
      data-flow
      data-progress="local"
      data-act="Compared"
      id="comparison"
    >
      <header className="band-head">
        <p className="act-label">Compared</p>
        <h2 className="h2">{COMPARISON_TITLE}</h2>
      </header>
      <div
        className="compare-table"
        role="table"
        aria-label="Omnyo compared with a terminal tab for every agent"
      >
        <div className="compare-row compare-row--head" role="row">
          <span role="columnheader" />
          <p role="columnheader">Without</p>
          <p className="compare-with" role="columnheader">
            <Mark className="compare-mark" />
            With Omnyo
          </p>
        </div>
        {COMPARISON.map((entry) => (
          <div className="compare-row" role="row" key={entry.row}>
            <h3 role="rowheader">{entry.row}</h3>
            <p className="compare-without" role="cell">
              <span className="compare-tag">Without </span>
              {entry.without}
            </p>
            <p className="compare-with" role="cell">
              <span className="compare-tag">With Omnyo </span>
              {entry.with}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

function Pricing({ macDownload }: { macDownload?: PublicMacDownload | null }) {
  return (
    <section
      className="band pricing"
      data-flow
      data-progress="local"
      data-act="Pricing"
      id="pricing"
    >
      <header className="band-head">
        <p className="act-label">Pricing</p>
        <h2 className="h2">{PRICING.title}</h2>
      </header>
      <article className="price-card">
        <div className="price-plan">
          <p className="act-label">{PRICING.plan}</p>
          <p className="price-figure">{PRICING.price}</p>
          <div className="price-actions">
            <DownloadButton macDownload={macDownload} />
            <GitHubButton
              href={REPO_URL}
              label="Star on GitHub"
              short="GitHub"
            />
          </div>
          <p className="price-next">{HERO.note}</p>
        </div>
        <ul className="price-points">
          {PRICING.points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      </article>
      <p className="price-note">{PRICING.note}</p>
    </section>
  );
}

function Questions() {
  return (
    <section
      className="band questions"
      data-flow
      data-progress="local"
      data-act="Questions"
      id="faq"
    >
      <header className="band-head">
        <p className="act-label">Questions</p>
        <h2 className="h2">Questions before you download.</h2>
      </header>
      <div className="questions-list">
        {QUESTIONS.map((entry) => (
          <details key={entry.question}>
            <summary>{entry.question}</summary>
            <p>{entry.answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export { Bento, Chapters, Comparison, Numbers, Pricing, Promises, Questions };
