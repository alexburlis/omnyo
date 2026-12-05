import "./kinetic.css";
import "./styles.css";
import "./launch.css";

import {
  type CSSProperties,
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
import { KineticShell, Mark, at } from "./kinetic-shell";
import { type BeatStepper, startBeatStepper } from "./beat-stepper";
import { CTA, HERO, STEPS } from "./content";
import { AppMock } from "../components/app-mock/app-mock";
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
import { Switch } from "./switch";
import { Yours } from "./yours";

const order = (index: number) => ({ "--i": index }) as CSSProperties;

type LandingPageProps = {
  macDownload?: PublicMacDownload | null;
  weeklyCommits?: number | null;
};

function Hero({ macDownload, weeklyCommits }: LandingPageProps) {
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
          {weeklyCommits != null && (
            <span>
              {weeklyCommits} {weeklyCommits === 1 ? "commit" : "commits"} by
              Alex Burlis in the last 7 days
            </span>
          )}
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
      className="walk-section"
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
      <div ref={pinRef} className="pin walkthrough">
        <div className="walk-copy">
          <div
            className="walk-tabs"
            aria-label="Walkthrough steps"
            role="group"
          >
            {STEPS.map((entry, index) => (
              <button
                type="button"
                key={entry.id}
                aria-current={active === index ? "step" : undefined}
                onClick={() => stepperRef.current?.goTo(index)}
              >
                {entry.label}
              </button>
            ))}
          </div>
          <div className="walk-caption" key={current.id}>
            <h2>{current.title}</h2>
            <p>{current.detail}</p>
          </div>
        </div>
        <div className="walk-window" data-anchor="product-frame">
          <AppMock view={current.id} />
        </div>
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

export default function Page({ macDownload, weeklyCommits }: LandingPageProps) {
  const resolved = usePublicMacDownload(macDownload);

  return (
    <KineticShell
      className="lab-combined-kinetic lab-combined-a-v2 lab-launch"
      header={<SiteNav path="/" macDownload={resolved} />}
      productStage
      productMorph
      themed
    >
      <Hero macDownload={resolved} weeklyCommits={weeklyCommits} />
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
