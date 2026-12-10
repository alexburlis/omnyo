import "./kinetic.css";
import "./styles.css";
import "./launch.css";

import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  startTransition,
  useEffect,
  useRef,
  useState,
} from "react";

import { DownloadPanel } from "../landing/download";
import { GitHubButton } from "../landing/github";
import { usePublicMacDownload } from "../landing/mac-download-context";
import { REPO_URL, type PublicMacDownload } from "../landing/site";
import { SiteNav } from "../landing/site-chrome";
import { KineticShell, Mark, Terminal, at } from "./kinetic-shell";
import { type BeatStepper, startBeatStepper } from "./beat-stepper";
import { CTA, HERO, STEPS, STORY, STORY_LINES, WINDOWS } from "./content";
import { Desk } from "./desk";
import { Devices } from "./devices";
import { MacBook } from "./macbook";
import { startMacStage } from "./mac-stage";
import {
  Bento,
  Chapters,
  Comparison,
  Numbers,
  Pricing,
  Promises,
  Questions,
} from "./sections";
import { OsDownload } from "./os-download";
import type { RecentCommits } from "./recent-commits";
import { Switch } from "./switch";
import { Yours } from "./yours";

const order = (index: number) => ({ "--i": index }) as CSSProperties;

type LandingPageProps = {
  macDownload?: PublicMacDownload | null;
  recentCommits?: RecentCommits | null;
};

function Hero({ macDownload, recentCommits }: LandingPageProps) {
  const resolved = usePublicMacDownload(macDownload);
  const last = HERO.title.length - 1;

  return (
    <section className="hero" data-progress="local" data-scene="hero" id="top">
      <div className="hero-copy">
        <p className="eyebrow hero-in" style={order(0)}>
          <span className="eyebrow-dot" />
          {HERO.eyebrow}
        </p>
        <h1 className="hero-title">
          {HERO.title.map((line, index) => (
            <span className="line" key={line}>
              <span className="hero-in" style={order(index + 1)}>
                {line}
                {index === last ? <span className="accent-dot">.</span> : " "}
              </span>
            </span>
          ))}
        </h1>
        <p className="hero-sub hero-in" style={order(4)}>
          {HERO.sub}
        </p>
        <ul className="hero-checks hero-in" style={order(5)}>
          {HERO.checks.map((check) => (
            <li key={check}>{check}</li>
          ))}
        </ul>
        <div className="hero-actions hero-in" style={order(6)}>
          <OsDownload macDownload={resolved} />
        </div>
        {recentCommits && (
          <p className="hero-meta hero-in" style={order(7)}>
            <a className="hero-commits" href={recentCommits.href}>
              <span className="hero-live" aria-hidden="true" />
              <span
                className="hero-count"
                style={
                  {
                    "--n": recentCommits.count,
                    "--digits": String(recentCommits.count).length,
                  } as CSSProperties
                }
              >
                <span className="hero-count-num">{recentCommits.count}</span>
              </span>{" "}
              {recentCommits.count === 1 ? "commit" : "commits"} to Omnyo in the
              last {recentCommits.days} days
            </a>
          </p>
        )}
      </div>
      <div className="hero-stage" aria-hidden="true">
        <div className="hero-mark" data-anchor="hero-mark" />
        <div className="hero-spot" data-mac-spot />
      </div>
      <div className="hero-scroll" aria-hidden="true">
        <span>Scroll</span>
        <span className="hero-scroll-line" />
      </div>
    </section>
  );
}

function Word({ index, children }: { index: number; children: ReactNode }) {
  return (
    <span className="story-word">
      <span style={order(index)}>{children}</span>
    </span>
  );
}

function Story() {
  const [first, second] = STORY.title;
  const last = second.length - 1;

  return (
    <section
      className="story"
      data-progress="local"
      data-scene="story"
      id="story"
    >
      <span
        className="veil-disc veil-disc--hero"
        data-disc="hero"
        aria-hidden="true"
      />
      <div className="veil-pin" aria-hidden="true">
        <span className="veil-disc veil-disc--story" data-disc="story" />
      </div>
      <div className="pin story-pin">
        <p className="act-label story-label story-label--a">{STORY.before}</p>
        <p className="act-label story-label story-label--b">{STORY.after}</p>
        <div className="win-layer" data-win-layer aria-hidden="true">
          {WINDOWS.map((entry, index) => (
            <Terminal entry={entry} index={index} key={entry.title} />
          ))}
        </div>
        <h2 className="story-lines">
          {STORY_LINES.map((line) => (
            <span className="story-line" data-line key={line}>
              <span>{line}</span>
            </span>
          ))}
        </h2>
        <div className="story-mark" data-anchor="story-mark" aria-hidden="true">
          <svg className="story-orbit" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="49.6" />
            <circle cx="50" cy="50" r="38" className="story-orbit-faint" />
          </svg>
          <Mark className="static-mark" />
        </div>
        <div className="story-gathered">
          <h2 className="story-title">
            <span className="story-title-line">
              {first.map((word, index) => (
                <Fragment key={word}>
                  {index > 0 ? " " : null}
                  <Word index={index}>{word}</Word>
                </Fragment>
              ))}
            </span>
            <span className="story-title-line">
              {second.map((word, index) => (
                <Fragment key={word}>
                  {index > 0 ? " " : null}
                  <Word index={first.length + 1 + index}>
                    {word}
                    {index === last ? (
                      <span className="story-dot">.</span>
                    ) : null}
                  </Word>
                </Fragment>
              ))}
            </span>
          </h2>
          <p className="story-sub">{STORY.sub}</p>
        </div>
      </div>
    </section>
  );
}

const step = (index: number) => String(index + 1).padStart(2, "0");

const stateOf = (index: number, active: number) =>
  index === active ? "is-current" : index < active ? "is-past" : "";

const REPLAY_MS = 15_000;

const HERO_REPLAY_PX = 240;

function Product({ hero }: { hero: ReactNode }) {
  const [active, setActive] = useState(0);
  const [run, setRun] = useState(0);
  const [warmDesk, setWarmDesk] = useState(false);
  const [isPhone, setIsPhone] = useState(false);
  const current = STEPS[active] ?? STEPS[0];
  const sectionRef = useRef<HTMLElement>(null);
  const pinRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const stepperRef = useRef<BeatStepper | null>(null);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 820px)");
    const sync = () => setIsPhone(query.matches);

    sync();
    query.addEventListener("change", sync);

    return () => query.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (active > 0) setWarmDesk(true);
  }, [active]);

  useEffect(() => {
    if (warmDesk) return;
    const section = sectionRef.current;

    if (!section) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setWarmDesk(true);
        observer.disconnect();
      },
      { threshold: 0.02 },
    );

    observer.observe(section);

    return () => observer.disconnect();
  }, [warmDesk]);

  useEffect(() => {
    const track = trackRef.current;

    if (!track) return;

    return startMacStage(track);
  }, []);

  useEffect(() => {
    const section = sectionRef.current;
    const pin = pinRef.current;

    if (!section || !pin) return;

    const stepper = startBeatStepper({
      section,
      pin,
      count: STEPS.length,
      onBeat: setActive,
    });

    stepperRef.current = stepper;

    return () => {
      stepper.stop();
      stepperRef.current = null;
    };
  }, []);

  useEffect(() => {
    const pin = pinRef.current;

    if (!pin) return;

    const again = () => startTransition(() => setRun((value) => value + 1));

    const replay = setInterval(() => {
      const watched =
        pin.hasAttribute("data-landed") || window.scrollY < HERO_REPLAY_PX;

      if (!document.hidden && watched) again();
    }, REPLAY_MS);

    return () => {
      clearInterval(replay);
    };
  }, [active]);

  return (
    <div ref={trackRef} className="mac-track">
      {hero}
      <section
        ref={sectionRef}
        className="walk-section"
        data-progress="steps"
        data-scene="app"
        aria-label="How it works"
        id="how-it-works"
      >
        <span
          className="veil-disc veil-disc--app"
          data-disc="app"
          aria-hidden="true"
        />
        <div ref={pinRef} className="pin walkthrough">
          <div className="walk-sky" aria-hidden="true">
            <span className="kinetic-stars" />
            <span className="walk-light" />
          </div>
          <div className="walk-copy">
            <div className="kinetic-words">
              {STEPS.map((entry, index) => (
                <div
                  key={entry.id}
                  className={`kinetic-word ${stateOf(index, active)}`}
                >
                  <p className="kinetic-problem">
                    <span className="kinetic-problem-index" aria-hidden="true">
                      {step(index)}
                    </span>
                    <span className="kinetic-problem-text">
                      <span className="kinetic-sr">Problem: </span>
                      <span className="kinetic-problem-strike">
                        {entry.problem}
                        <span
                          className="kinetic-problem-ink"
                          aria-hidden="true"
                        >
                          {entry.problem}
                        </span>
                      </span>
                    </span>
                  </p>
                  <h3>
                    <span>{entry.title}</span>
                  </h3>
                  <p className="kinetic-word-detail">{entry.detail}</p>
                </div>
              ))}
            </div>
          </div>
          <div className="walk-mac-slot" data-mac-slot aria-hidden="true" />
          <ol
            className="kinetic-rail walk-rail"
            aria-label="Walkthrough steps"
            data-step={active}
          >
            {STEPS.map((entry, index) => (
              <li key={entry.id} className={stateOf(index, active)}>
                <button
                  type="button"
                  className="kinetic-rail-button"
                  aria-current={index === active ? "step" : undefined}
                  aria-label={`${step(index)} ${entry.label}`}
                  onClick={() => stepperRef.current?.goTo(index)}
                >
                  <span className="kinetic-rail-dot" aria-hidden="true" />
                  <span className="kinetic-rail-time">{step(index)}</span>
                  <span className="kinetic-rail-label" data-label={entry.label}>
                    {entry.label}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      </section>
      <div className="mac-layer">
        <div className="mac-pinned">
          <MacBook className="walk-mac" scene={current.id} phone={isPhone}>
            <Desk
              scene={current.id}
              run={run}
              warm={warmDesk}
              device={isPhone ? "phone" : "mac"}
            />
          </MacBook>
        </div>
      </div>
    </div>
  );
}

function Cta({ macDownload }: LandingPageProps) {
  const resolved = usePublicMacDownload(macDownload);

  return (
    <section className="cta" data-scene="cta" id="download">
      <div className="pin cta-pin">
        <div className="cta-mark" data-anchor="cta-mark" aria-hidden="true">
          <Mark className="static-mark" />
        </div>
        <div className="cta-copy">
          <h2 className="cta-title k" style={at(-0.3, 0.25)}>
            {CTA.title}
          </h2>
          <p className="cta-sub k" style={at(-0.25, 0.25)}>
            {CTA.sub}
          </p>
          <div className="cta-actions k" style={at(-0.2, 0.25)}>
            <DownloadPanel macDownload={resolved} />
          </div>
          <div className="cta-source k" style={at(-0.15, 0.25)}>
            <GitHubButton href={REPO_URL} label="Star on GitHub" />
          </div>
        </div>
      </div>
    </section>
  );
}

export default function Page({ macDownload, recentCommits }: LandingPageProps) {
  const resolved = usePublicMacDownload(macDownload);

  return (
    <KineticShell
      className="lab-combined-kinetic lab-combined-a-v2 lab-launch"
      header={<SiteNav path="/" macDownload={resolved} />}
      productStage
      productMorph
      themed
    >
      <Product
        hero={<Hero macDownload={resolved} recentCommits={recentCommits} />}
      />
      <Story />
      <Promises />
      <Chapters />
      <Devices />
      <Yours />
      <Bento />
      <Numbers />
      <Comparison />
      <Switch />
      <Pricing macDownload={resolved} />
      <Questions />
      <Cta macDownload={resolved} />
    </KineticShell>
  );
}
