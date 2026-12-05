import "./kinetic.css";
import "./styles.css";
import "./launch.css";

import {
  type CSSProperties,
  type ReactNode,
  startTransition,
  useEffect,
  useRef,
  useState,
} from "react";

import { DownloadButton, DownloadPanel } from "../landing/download";
import { GitHubButton } from "../landing/github";
import { usePublicMacDownload } from "../landing/mac-download-context";
import { REPO_URL, type PublicMacDownload } from "../landing/site";
import { SiteNav } from "../landing/site-chrome";
import { KineticShell, Mark, Terminal, at } from "./kinetic-shell";
import { type BeatStepper, startBeatStepper } from "./beat-stepper";
import {
  CTA,
  HERO,
  STEPS,
  STORY_LINES,
  STORY_TITLE,
  type StepVisual,
  WINDOWS,
} from "./content";
import { Devices } from "./devices";
import {
  Bento,
  Chapters,
  Comparison,
  Numbers,
  Pricing,
  Promises,
  Questions,
} from "./sections";
import { SHOTS } from "./shots";
import { Switch } from "./switch";
import { Yours } from "./yours";

const order = (index: number) => ({ "--i": index }) as CSSProperties;

const step = (index: number) => String(index + 1).padStart(2, "0");

const stateOf = (index: number, active: number) =>
  index === active ? "is-current" : index < active ? "is-past" : "";

type LandingPageProps = { macDownload?: PublicMacDownload | null };

function Hero({ macDownload }: LandingPageProps) {
  const resolved = usePublicMacDownload(macDownload);
  const last = HERO.title.length - 1;

  return (
    <section className="hero" data-progress="local" data-scene="hero" id="top">
      <div className="hero-copy">
        <p className="eyebrow hero-in" style={order(0)}>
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
          <DownloadButton macDownload={resolved} />
          <GitHubButton href={REPO_URL} label="Star on GitHub" short="GitHub" />
        </div>
        <p className="hero-meta hero-in" style={order(7)}>
          <span className="hero-note">{HERO.note}</span>
          <span>{HERO.trust}</span>
        </p>
      </div>
      <div className="hero-stage" aria-hidden="true">
        <div className="hero-mark" data-anchor="hero-mark">
          <svg className="hero-orbit" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="49.6" />
            <circle cx="50" cy="50" r="38" className="hero-orbit-faint" />
          </svg>
          <Mark className="static-mark" />
        </div>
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

function StoryTitle() {
  const [first, second] = STORY_TITLE;
  const lastWord = second.length - 1;

  return (
    <h2 className="story-title">
      <span className="story-title-line">
        {first.map((word, index) => (
          <span key={word}>
            <Word index={index}>{word}</Word>{" "}
          </span>
        ))}
      </span>
      <span className="story-title-line">
        {second.map((word, index) => (
          <span key={word}>
            <Word index={first.length + 1 + index}>
              {word}
              {index === lastWord ? <span className="story-dot">.</span> : null}
            </Word>{" "}
          </span>
        ))}
      </span>
    </h2>
  );
}

function Story() {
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
        <p className="act-label story-label story-label--a">Before Omnyo</p>
        <p className="act-label story-label story-label--b">With Omnyo</p>
        <div className="win-layer" data-win-layer aria-hidden="true">
          {WINDOWS.map((entry, index) => (
            <Terminal entry={entry} index={index} key={entry.title} />
          ))}
        </div>
        <p className="story-lines">
          {STORY_LINES.map((line) => (
            <span className="story-line" data-line key={line}>
              <span>{line}</span>
            </span>
          ))}
        </p>
        <div className="story-mark" data-anchor="story-mark" aria-hidden="true">
          <svg className="story-orbit" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="49.6" />
            <circle cx="50" cy="50" r="38" className="story-orbit-faint" />
          </svg>
          <Mark className="static-mark" />
        </div>
        <div className="story-gathered">
          <StoryTitle />
        </div>
      </div>
    </section>
  );
}

function StepFrame({ visual }: { visual: StepVisual }) {
  const shot = SHOTS[visual.shot];

  return (
    <img
      className="step-shot"
      src={shot.src}
      srcSet={shot.srcSet}
      sizes="(max-width: 1440px) 92vw, 1290px"
      width={2880}
      height={1800}
      alt={visual.alt}
      loading="lazy"
      decoding="async"
    />
  );
}

function Product() {
  const [active, setActive] = useState(0);
  const current = STEPS[active] ?? STEPS[0];
  const sectionRef = useRef<HTMLElement>(null);
  const pinRef = useRef<HTMLDivElement>(null);
  const stepperRef = useRef<BeatStepper | null>(null);

  useEffect(() => {
    const section = sectionRef.current;
    const pin = pinRef.current;

    if (!section || !pin) return;

    const stepper = startBeatStepper({
      section,
      pin,
      count: STEPS.length,
      onBeat: (index) => startTransition(() => setActive(index)),
    });

    stepperRef.current = stepper;

    return () => {
      stepper.stop();
      stepperRef.current = null;
    };
  }, []);

  return (
    <section
      ref={sectionRef}
      className="kinetic-workspace"
      data-progress="local"
      data-scene="app"
      aria-label="How it works"
      id="how-it-works"
    >
      <span
        className="veil-disc veil-disc--app"
        data-disc="app"
        aria-hidden="true"
      />
      <div ref={pinRef} className="pin kinetic-workspace-pin">
        <div className="kinetic-stars" aria-hidden="true" />
        <div className="kinetic-copy">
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
        <div className={`kinetic-product is-${current.id}`}>
          <div className="kinetic-product-light" aria-hidden="true" />
          <div className="kinetic-product-frame" data-anchor="product-frame">
            {STEPS.map((entry, index) => (
              <div
                key={entry.id}
                className={`step-frame ${index === active ? "is-current" : ""}`}
                aria-hidden={index === active ? undefined : true}
              >
                <StepFrame visual={entry.visual} />
              </div>
            ))}
          </div>
        </div>
        <ol
          className="kinetic-rail"
          aria-label="How it works"
          style={{ "--beat": active, "--beats": STEPS.length } as CSSProperties}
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
                <span className="kinetic-rail-label">{entry.label}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </section>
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

export default function Page({ macDownload }: LandingPageProps) {
  const resolved = usePublicMacDownload(macDownload);

  return (
    <KineticShell
      className="lab-combined-kinetic lab-combined-a-v2 lab-launch"
      header={<SiteNav path="/" macDownload={resolved} />}
      productStage
      productMorph
      themed
    >
      <Hero macDownload={resolved} />
      <Story />
      <Product />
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
