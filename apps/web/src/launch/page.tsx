import "./launch.css";

import type { CSSProperties, MouseEvent } from "react";

import {
  REPO_URL,
  type PublicMacDownload,
  MACOS_DOWNLOAD_URL,
} from "../landing/site";
import { sendSiteUsage } from "../analytics/usage";
import { QUESTIONS } from "./content";
import { SHOTS } from "./shots";

const DOCS_URL = `${REPO_URL}/tree/main/docs`;

type DownloadProps = { downloadUrl: string };

const closeMenu = (event: MouseEvent<HTMLAnchorElement>) =>
  event.currentTarget.closest("details")?.removeAttribute("open");

const trackDownload = () =>
  sendSiteUsage({ name: "download_click", os: "mac" });

function Nav({ downloadUrl }: DownloadProps) {
  return (
    <header id="nav">
      <nav className="nav-bar" aria-label="Main">
        <a className="nav-brand" href="#hero" aria-label="Omnyo home">
          <svg viewBox="7 7 50 50" aria-hidden="true" focusable="false">
            <path
              d="M46.85 12.3a24.7 24.7 0 1 0 5.45 5.45L43.2 26.85a12.15 12.15 0 1 1-6.05-6.05Z"
              fill="currentColor"
            />
            <circle cx="49.5" cy="14.5" r="6.5" className="mark-dot" />
          </svg>
          <span>Omnyo</span>
        </a>
        <ul className="nav-links">
          <li>
            <a href="#how-it-works">How it works</a>
          </li>
          <li>
            <a href="#features">Features</a>
          </li>
          <li>
            <a href="#pricing">Pricing</a>
          </li>
          <li>
            <a href="#faq">FAQ</a>
          </li>
        </ul>
        <details className="nav-menu">
          <summary aria-label="Menu">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M4 8h16M4 16h16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </summary>
          <ul>
            <li>
              <a href="#how-it-works" onClick={closeMenu}>
                How it works
              </a>
            </li>
            <li>
              <a href="#features" onClick={closeMenu}>
                Features
              </a>
            </li>
            <li>
              <a href="#pricing" onClick={closeMenu}>
                Pricing
              </a>
            </li>
            <li>
              <a href="#faq" onClick={closeMenu}>
                FAQ
              </a>
            </li>
          </ul>
        </details>
        <a className="btn-main" href={downloadUrl} onClick={trackDownload}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M5 6.5h14v9H5z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M2.5 18.5h19"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Download for Mac
        </a>
      </nav>
    </header>
  );
}

function Hero({ downloadUrl }: DownloadProps) {
  return (
    <section id="hero" data-flow="center" data-bg="background">
      <div className="wrap">
        <div className="hero-copy">
          <h1 className="hero-title">
            A Claude Code GUI that shows which agent needs you
            <span className="dot">.</span>
          </h1>
          <p className="hero-sub">
            {
              "Omnyo runs the real Claude Code and Codex on the sign-ins you already have, and sorts every session by what it needs from you. Your team's chat and task board are in the same app, on a machine you own."
            }
          </p>
          <ul className="checks hero-checks">
            <li>
              <span className="check" aria-hidden="true">
                ✓
              </span>
              <span>
                Every command an agent runs shows in the chat, with its output
              </span>
            </li>
            <li>
              <span className="check" aria-hidden="true">
                ✓
              </span>
              <span>Your existing chats come over in one click</span>
            </li>
            <li>
              <span className="check" aria-hidden="true">
                ✓
              </span>
              <span>Free and open-source under the MIT licence</span>
            </li>
          </ul>
          <div className="hero-cta">
            <div className="actions">
              <a
                className="btn-main"
                href={downloadUrl}
                onClick={trackDownload}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M5 6.5h14v9H5z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M2.5 18.5h19"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                Download for Mac
              </a>{" "}
              <a className="btn-secondary" href={REPO_URL}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M10 20.5675C6.57143 21.7248 3.71429 20.5675 2 17"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M10 22V18.7579C10 18.1596 10.1839 17.6396 10.4804 17.1699C10.6838 16.8476 10.5445 16.3904 10.1771 16.2894C7.13394 15.4528 5 14.1077 5 9.64606C5 8.48611 5.38005 7.39556 6.04811 6.4464C6.21437 6.21018 6.29749 6.09208 6.31748 5.9851C6.33746 5.87813 6.30272 5.73852 6.23322 5.45932C5.95038 4.32292 5.96871 3.11619 6.39322 2.02823C6.39322 2.02823 7.27042 1.74242 9.26698 2.98969C9.72282 3.27447 9.95075 3.41686 10.1515 3.44871C10.3522 3.48056 10.6206 3.41384 11.1573 3.28041C11.8913 3.09795 12.6476 3 13.5 3C14.3524 3 15.1087 3.09795 15.8427 3.28041C16.3794 3.41384 16.6478 3.48056 16.8485 3.44871C17.0493 3.41686 17.2772 3.27447 17.733 2.98969C19.7296 1.74242 20.6068 2.02823 20.6068 2.02823C21.0313 3.11619 21.0496 4.32292 20.7668 5.45932C20.6973 5.73852 20.6625 5.87813 20.6825 5.9851C20.7025 6.09207 20.7856 6.21019 20.9519 6.4464C21.6199 7.39556 22 8.48611 22 9.64606C22 14.1077 19.8661 15.4528 16.8229 16.2894C16.4555 16.3904 16.3162 16.8476 16.5196 17.1699C16.8161 17.6396 17 18.1596 17 18.7579V22"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                Star on GitHub
              </a>
            </div>
            <p className="next-to-button">
              Used alone, it needs no account. Apple Silicon, macOS 13 or later.
            </p>
          </div>
        </div>
        <figure className="hero-visual">
          <div className="frame">
            <img
              {...SHOTS["inbox-who-needs-you"]}
              sizes="(max-width: 1472px) 100vw, 1320px"
              width={2880}
              height={1800}
              fetchPriority="high"
              alt={
                "The Omnyo inbox: two chats under 'Needs you' at the top, and a Codex review open with its question, 'Should the CSV export include voided invoices?', and two answer options."
              }
            />
          </div>
        </figure>
        <p id="trust-line" className="trust-line">
          <strong>Open-source under the MIT licence.</strong>
          {" 7,100+ commits since February 2026."}
        </p>
      </div>
    </section>
  );
}

function HowItWorks() {
  return (
    <section
      id="how-it-works"
      className="section hiw"
      data-flow="visual-right"
      data-bg="surface"
    >
      <div className="wrap">
        <div className="section-head">
          <h2 className="h2">
            Trade a row of terminal tabs for one list of every chat
            <span className="dot">.</span>
          </h2>
        </div>
        <ol className="hiw-steps">
          <li className="hiw-step">
            <div className="hiw-copy">
              <span className="badge">01</span>
              <h3 className="hiw-title">Bring in the chats you already have</h3>
              <p className="hiw-body">
                Import your recent Claude Code and Codex chats in one click.
                Each one continues where it was, and your original history is
                not changed.
              </p>
            </div>
            <figure className="frame is-flat hiw-shot hiw-crop">
              <img
                {...SHOTS["chat-import"]}
                sizes="(max-width: 820px) 147vw, 1210px"
                loading="lazy"
                decoding="async"
                width={2880}
                height={1800}
                style={
                  {
                    "--w": "146.939%",
                    "--x": "-38.776%",
                    "--y": "-60.204%",
                  } as CSSProperties
                }
                alt={
                  "Omnyo's chat import: six recent Claude Code chats found, each with its first prompt, project and age, all selected, above the button 'Import 6 chats'."
                }
              />
            </figure>
          </li>
          <li className="hiw-step">
            <div className="hiw-copy">
              <span className="badge">02</span>
              <h3 className="hiw-title">Answer the one that is waiting</h3>
              <p className="hiw-body">
                The inbox lists every chat by what it needs from you: working,
                waiting or done. A question from an agent sits at the top with
                its answer options, so you click one and go back to your own
                work.
              </p>
            </div>
            <figure className="frame is-flat hiw-shot hiw-crop">
              <img
                {...SHOTS["inbox-who-needs-you"]}
                sizes="(max-width: 820px) 170vw, 1400px"
                loading="lazy"
                decoding="async"
                width={2880}
                height={1800}
                style={
                  {
                    "--w": "169.412%",
                    "--x": "-53.059%",
                    "--y": "-111.765%",
                  } as CSSProperties
                }
                alt={
                  "A Codex review chat in Omnyo: the agent's two notes, then a card 'Needs your answer' asking 'Should the CSV export include voided invoices?' with two answer options."
                }
              />
            </figure>
          </li>
          <li className="hiw-step">
            <div className="hiw-copy">
              <span className="badge">03</span>
              <h3 className="hiw-title">Check what the agent really did</h3>
              <p className="hiw-body">
                Each file edit and each command is in the chat as it ran. Open a
                test run and you read the command, the exit code and the output
                yourself.
              </p>
            </div>
            <figure className="frame is-flat hiw-shot hiw-crop">
              <img
                {...SHOTS["chat-tool-call-expanded"]}
                sizes="(max-width: 820px) 157vw, 1290px"
                loading="lazy"
                decoding="async"
                width={2880}
                height={1800}
                style={
                  {
                    "--w": "156.522%",
                    "--x": "-46.739%",
                    "--y": "-14.130%",
                  } as CSSProperties
                }
                alt={
                  "A Claude Code chat in Omnyo with 'Ran pnpm test' opened: the command, exit code 0, and the test output with 32 tests passed."
                }
              />
            </figure>
          </li>
          <li className="hiw-step">
            <div className="hiw-copy">
              <span className="badge">04</span>
              <h3 className="hiw-title">
                Put the work where your team sees it
              </h3>
              <p className="hiw-body">
                A task on the board stays linked to the agent chat that works on
                it, and the team talks about it in a channel of the same app.
              </p>
            </div>
            <figure className="frame is-flat hiw-shot hiw-crop hiw-wide">
              <img
                {...SHOTS["task-board"]}
                sizes="(max-width: 820px) 118vw, 975px"
                loading="lazy"
                decoding="async"
                width={2880}
                height={1800}
                style={
                  {
                    "--w": "118.033%",
                    "--x": "-5.328%",
                    "--y": "-9.836%",
                  } as CSSProperties
                }
                alt="The Omnyo task board for Harbor Ledger with five columns, Backlog, Todo, In Progress, In Review and Done, holding eleven tasks."
              />
            </figure>
          </li>
        </ol>
      </div>
    </section>
  );
}

function PromiseStrip() {
  return (
    <section
      id="promise-strip"
      className="promise"
      data-flow="grid"
      data-bg="background"
    >
      <div className="wrap">
        <ul className="promise-list">
          <li className="promise-item">
            <h3 className="promise-title">The real Claude Code and Codex</h3>
            <p className="promise-body">
              Omnyo drives the command-line tools on your machine, on the
              sign-in each one already has. It runs no AI service and resells no
              tokens.
            </p>
          </li>
          <li className="promise-item">
            <h3 className="promise-title">No seats to count</h3>
            <p className="promise-body">
              Free and MIT-licensed. On your own server there is no limit on
              users, messages or history.
            </p>
          </li>
          <li className="promise-item">
            <h3 className="promise-title">One server to look after</h3>
            <p className="promise-body">
              It runs on a machine that stays on, keeps its data in one folder
              and updates itself. There is no separate database to run.
            </p>
          </li>
          <li className="promise-item">
            <h3 className="promise-title">Your old chats stay as they were</h3>
            <p className="promise-body">
              Importing copies your chats in. The original Claude Code and Codex
              history is not changed.
            </p>
          </li>
        </ul>
      </div>
    </section>
  );
}

function Features({ downloadUrl }: DownloadProps) {
  return (
    <section
      id="features"
      className="section"
      data-flow="visual-left"
      data-bg="surface"
    >
      <div className="wrap">
        <div className="feat-intro">
          <h2 className="h2">
            Everything you do around the agents happens in the same app
            <span className="dot">.</span>
          </h2>
          <nav aria-label="Feature chapters">
            <ol className="feat-index">
              <li>
                <a href="#feat-inbox">
                  <span className="feat-index-num">01</span>{" "}
                  <span className="feat-index-name">Inbox</span>
                </a>
              </li>
              <li>
                <a href="#feat-team-chat">
                  <span className="feat-index-num">02</span>{" "}
                  <span className="feat-index-name">Team chat</span>
                </a>
              </li>
              <li>
                <a href="#feat-board">
                  <span className="feat-index-num">03</span>{" "}
                  <span className="feat-index-name">Kanban board</span>
                </a>
              </li>
              <li>
                <a href="#feat-github">
                  <span className="feat-index-num">04</span>{" "}
                  <span className="feat-index-name">GitHub and Sentry</span>
                </a>
              </li>
              <li>
                <a href="#feat-canvas">
                  <span className="feat-index-num">05</span>{" "}
                  <span className="feat-index-name">Canvas</span>
                </a>
              </li>
              <li>
                <a href="#feat-automations">
                  <span className="feat-index-num">06</span>{" "}
                  <span className="feat-index-name">Automations</span>
                </a>
              </li>
              <li>
                <a href="#feat-machines">
                  <span className="feat-index-num">07</span>{" "}
                  <span className="feat-index-name">Shared machines</span>
                </a>
              </li>
            </ol>
          </nav>
        </div>
        <div className="feat-list">
          <article id="feat-inbox" className="feat-chapter">
            <header className="feat-head">
              <span className="feat-num">01</span>
              <h3 className="feat-title">
                Ten agents moving, and you can say where each one stands
              </h3>
              <p className="feat-name label">
                <span aria-hidden="true">·</span>Inbox
              </p>
              <p className="feat-sub">
                One list of every chat, with the ones that need you on top.
              </p>
            </header>
            <div className="feat-body">
              <figure className="feat-shot">
                <div className="frame is-flat">
                  <img
                    {...SHOTS["chat-tool-calls"]}
                    sizes="(max-width: 900px) 100vw, 950px"
                    loading="lazy"
                    decoding="async"
                    width={2880}
                    height={1800}
                    alt={
                      "A Claude Code chat in Omnyo: the request to add a CSV export, then the agent's three file edits and its test and typecheck runs. On the left, two chats wait under 'Needs you' above eight finished ones."
                    }
                  />
                </div>
              </figure>
              <ul className="feat-points">
                <li>
                  <strong>Coding agents:</strong>
                  {
                    " Claude Code and Codex are built in, and five more agents run when you switch them on."
                  }
                </li>
                <li>
                  <strong>Parallel agents:</strong>
                  {
                    " give a chat its own Git worktree and branch when you want one."
                  }
                </li>
                <li>
                  <strong>Agents that work together:</strong>
                  {
                    " one chat starts another on a different agent, for example Codex to review what Claude Code wrote, and hears back when it finishes."
                  }
                </li>
                <li>
                  <strong>Notifications:</strong>
                  {" an alert when a chat finishes, needs you or fails."}
                </li>
              </ul>
            </div>
          </article>

          <article id="feat-team-chat" className="feat-chapter">
            <header className="feat-head">
              <span className="feat-num">02</span>
              <h3 className="feat-title">
                Your team talks where the agents work
              </h3>
              <p className="feat-name label">
                <span aria-hidden="true">·</span>Team chat
              </p>
              <p className="feat-sub">
                Channels, direct messages and threads for the people, next to
                the chats of the agents they are talking about.
              </p>
            </header>
            <div className="feat-body is-flip">
              <figure className="feat-shot">
                <div className="frame is-flat">
                  <img
                    {...SHOTS["team-chat-channel"]}
                    sizes="(max-width: 900px) 100vw, 950px"
                    loading="lazy"
                    decoding="async"
                    width={2880}
                    height={1800}
                    alt={
                      "The #harbor-ledger channel in Omnyo's team chat: seven messages between Maya and Jonas about a CSV export an agent built and the question its review agent asked."
                    }
                  />
                </div>
              </figure>
              <ul className="feat-points is-plain">
                <li>{"Search and file sharing across the team's channels."}</li>
                <li>
                  Bring over the workspace of the chat tool your team uses
                  today.
                </li>
              </ul>
            </div>
          </article>

          <article id="feat-board" className="feat-chapter">
            <header className="feat-head">
              <span className="feat-num">03</span>
              <h3 className="feat-title">
                Every task knows which agent is on it
              </h3>
              <p className="feat-name label">
                <span aria-hidden="true">·</span>Kanban board
              </p>
              <p className="feat-sub">
                Plan the work on a board, hand a task to an agent from there,
                and open its chat from the card.
              </p>
            </header>
            <div className="feat-body">
              <figure className="feat-shot">
                <div
                  className="frame is-flat feat-crop-top"
                  style={{ "--ratio": "2880 / 1180" } as CSSProperties}
                >
                  <img
                    {...SHOTS["task-board"]}
                    sizes="(max-width: 900px) 100vw, 950px"
                    loading="lazy"
                    decoding="async"
                    width={2880}
                    height={1800}
                    alt={
                      "Omnyo's task board: five columns from Backlog to Done holding eleven tasks."
                    }
                  />
                </div>
              </figure>
              <ul className="feat-points is-plain">
                <li>
                  Subtasks, priorities, due dates and comments on every task.
                </li>
                <li>Assign a task to a teammate or to an agent.</li>
              </ul>
            </div>
          </article>

          <div className="feat-trio">
            <article id="feat-github" className="feat-mini">
              <div
                className="frame is-placeholder"
                data-stand-in={
                  "A repository's issues with a 'hand to agent' action"
                }
              >
                <p>{"A repository's issues with a 'hand to agent' action"}</p>
              </div>

              <header className="feat-head">
                <span className="feat-num">04</span>
                <h3 className="feat-title">
                  {
                    "An issue, a pull request or an error becomes an agent's job in one click"
                  }
                </h3>
                <p className="feat-name label">
                  <span aria-hidden="true">·</span>GitHub issues and pull
                  requests, Sentry
                </p>
              </header>
              <ul className="feat-points is-plain">
                <li>
                  Browse the issues and pull requests of every project
                  repository, and hand one to an agent.
                </li>
                <li>
                  Each chat shows its branch, its changes, its commits and its
                  pull request.
                </li>
                <li>
                  Open a Sentry issue and start a Solve chat from it, or let
                  Sentry Auto-Solve start one for you.
                </li>
                <li>
                  {
                    "Company automations open pull requests as the Omnyo bot, through a GitHub App on your organization, so no pull request hangs on one person's login."
                  }
                </li>
              </ul>
            </article>

            <article id="feat-canvas" className="feat-mini">
              <div className="frame is-flat feat-mini-crop">
                <img
                  {...SHOTS["canvas-dashboard"]}
                  sizes="(max-width: 900px) 301vw, 1260px"
                  loading="lazy"
                  decoding="async"
                  width={2880}
                  height={1800}
                  style={
                    {
                      "--w": "300.626%",
                      "--x": "-132.777%",
                      "--y": "-58.455%",
                    } as CSSProperties
                  }
                  alt="A project canvas in Omnyo with a dashboard: invoices sent, the share paid on time, the number overdue, and a bar chart of invoices paid per week."
                />
              </div>
              <header className="feat-head">
                <span className="feat-num">05</span>
                <h3 className="feat-title">
                  Ask for a dashboard and it appears beside the chat
                </h3>
                <p className="feat-name label">
                  <span aria-hidden="true">·</span>Canvas
                </p>
                <p className="feat-sub">
                  You can open a board next to any chat, and each project has a
                  dashboard. The agents fill them with designs and with
                  dashboards that stay live.
                </p>
              </header>
              <ul className="feat-points">
                <li>Share a whole canvas or one item on it with a teammate.</li>

                <li>
                  <strong>Stats:</strong>
                  {
                    " running agents, token totals, throughput and model speed across every chat and machine, on one page."
                  }
                </li>
                <li>
                  <strong>Usage and accounts:</strong>
                  {
                    " the allowance of each Claude and Codex account, and the order in which chats use them."
                  }
                </li>
              </ul>
            </article>

            <article id="feat-automations" className="feat-mini">
              <div className="frame is-flat feat-mini-crop">
                <img
                  {...SHOTS["state-machine"]}
                  sizes="(max-width: 900px) 243vw, 1020px"
                  loading="lazy"
                  decoding="async"
                  width={2880}
                  height={1800}
                  style={
                    {
                      "--w": "242.628%",
                      "--x": "-50.548%",
                      "--y": "-66.292%",
                    } as CSSProperties
                  }
                  alt={
                    "A state machine in Omnyo, drawn as a graph: 'Waiting for new commits' leads to a 'Gate' step that runs a check, and a manual 'Production promotion' step waits for a person."
                  }
                />
              </div>
              <header className="feat-head">
                <span className="feat-num">06</span>
                <h3 className="feat-title">
                  Agents that start when something happens
                </h3>
                <p className="feat-name label">
                  <span aria-hidden="true">·</span>Automations
                </p>
                <p className="feat-sub">
                  Run a prompt or a script on a schedule, or wake a chat when a
                  URL answers, a file appears or a command succeeds.
                </p>
              </header>
              <ul className="feat-points">
                <li>
                  <strong>Workflows:</strong>
                  {
                    " several agents working through the same steps, on any agent provider."
                  }
                </li>
                <li>
                  <strong>State machines:</strong>
                  {
                    " loops of waits, agent steps, commands and approvals, with templates such as Sentry Auto-Solve."
                  }
                </li>
                <li>
                  <strong>Goals and waits:</strong>
                  {" a chat keeps working until its goal is met."}
                </li>
                <li>
                  <strong>Shared skills, workflows and integrations:</strong>
                  {
                    " set up tools and connections once for the whole team, not on every machine."
                  }
                </li>
              </ul>
            </article>
          </div>

          <article id="feat-machines" className="feat-chapter">
            <header className="feat-head">
              <span className="feat-num">07</span>
              <h3 className="feat-title">
                That Mac mini in the office can do the work
              </h3>
              <p className="feat-name label">
                <span aria-hidden="true">·</span>Shared machines
              </p>
              <p className="feat-sub">
                Any computer can host the server, and every enrolled machine
                runs agents. The one that sits idle most of the day is a good
                start.
              </p>
            </header>
            <div className="feat-body is-flip">
              <figure className="feat-shot">
                <div className="frame is-flat">
                  <img
                    {...SHOTS["storage-cleanup"]}
                    sizes="(max-width: 900px) 100vw, 950px"
                    loading="lazy"
                    decoding="async"
                    width={2880}
                    height={1800}
                    alt={
                      "Omnyo's Storage and retention page: machine storage for one MacBook Pro, and the worktrees and branches of two repositories, atlas-notes and harbor-ledger."
                    }
                  />
                </div>
              </figure>
              <ul className="feat-points">
                <li>
                  <strong>Self-hosting:</strong>
                  {
                    " the server runs on a machine your team owns. Chats stay there, and prompts go to the AI provider you choose."
                  }
                </li>
                <li>
                  {
                    "A teammate runs agents on a shared company machine without getting its owner's credentials."
                  }
                </li>

                <li>
                  <strong>User permissions:</strong>
                  {
                    " invite teammates and decide what each one can reach. A new chat or canvas is private to its creator until it is shared."
                  }
                </li>

                <li>
                  <strong>Storage cleanup:</strong>
                  {
                    " see what agents left on disk and in memory on each machine, and let old chat files be archived or deleted automatically."
                  }
                </li>
                <li>
                  <strong>Remote and mobile:</strong>
                  {" follow and answer chats from a phone or any browser."}
                </li>
                <li>
                  <strong>RunShelf sandboxes:</strong>
                  {
                    " agents call one tool to run light Windows, Linux, Mac, iOS and Android sandboxes and all major browsers."
                  }
                </li>
              </ul>
            </div>
          </article>
        </div>
        <div className="feat-cta">
          <div className="actions is-center">
            <a className="btn-main" href={downloadUrl} onClick={trackDownload}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="M5 6.5h14v9H5z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M2.5 18.5h19"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Download for Mac
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

function Numbers() {
  return (
    <section
      id="numbers"
      className="band-dark"
      data-flow="center"
      data-bg="dark"
    >
      <div className="wrap">
        <div className="section-head is-center num-head">
          <h2 className="h2">
            Omnyo is built with Omnyo<span className="dot">.</span>
          </h2>
          <p className="section-sub">
            {
              "These are the founder's own numbers, from one person's use, read on 4 December 2026."
            }
          </p>
        </div>
        <ul className="num-grid">
          <li className="num-item">
            <p className="num-figure">13</p>
            <p className="num-caption">
              agents running at once on the day we counted
            </p>
          </li>
          <li className="num-item">
            <p className="num-figure">
              4,900<span className="num-plus">+</span>
            </p>
            <p className="num-caption">agent chats since September 2026</p>
          </li>
          <li className="num-item">
            <p className="num-figure">
              1<span className="num-point">.</span>1
              <span className="num-unit">
                {" "}
                million<span className="num-plus">+</span>
              </span>
            </p>
            <p className="num-caption">tool calls</p>
          </li>
          <li className="num-item">
            <p className="num-figure">
              7,000<span className="num-plus">+</span>
            </p>
            <p className="num-caption">hours of agent work</p>
          </li>
          <li className="num-item">
            <p className="num-figure">
              85<span className="num-unit"> ms</span>
            </p>
            <p className="num-caption">or less to switch between chats</p>
          </li>
        </ul>
      </div>
    </section>
  );
}

function Comparison() {
  return (
    <section
      id="comparison"
      className="section"
      data-flow="grid"
      data-bg="background"
    >
      <div className="wrap">
        <div className="section-head">
          <h2 className="h2">
            One app, or a terminal tab for every agent and a window for
            everything else.
          </h2>
        </div>
        <div
          className="cmp-table"
          role="table"
          aria-label="Omnyo compared with a terminal tab for every agent"
        >
          <div className="cmp-row is-head" role="row">
            <span className="cmp-name" role="columnheader"></span>
            <div className="cmp-without" role="columnheader">
              <p className="cmp-col-title">Without</p>
            </div>
            <div className="cmp-with" role="columnheader">
              <p className="cmp-col-title">
                <svg viewBox="7 7 50 50" aria-hidden="true" focusable="false">
                  <path
                    d="M46.85 12.3a24.7 24.7 0 1 0 5.45 5.45L43.2 26.85a12.15 12.15 0 1 1-6.05-6.05Z"
                    fill="currentColor"
                  />
                  <circle cx="49.5" cy="14.5" r="6.5" className="mark-dot" />
                </svg>
                With Omnyo
              </p>
            </div>
          </div>
          <div className="cmp-row" role="row">
            <h3 className="cmp-name" role="rowheader">
              Finding the agent that needs you
            </h3>
            <p className="cmp-without" role="cell">
              <span className="cmp-tag">Without</span> You click through
              terminal tabs until one of them is waiting.
            </p>
            <p className="cmp-with" role="cell">
              <span className="cmp-tag">
                <span className="cmp-tag-dot"></span>With Omnyo
              </span>{" "}
              {"It is at the top of the inbox, under 'Needs you'."}
            </p>
          </div>
          <div className="cmp-row" role="row">
            <h3 className="cmp-name" role="rowheader">
              Everything that belongs to one task
            </h3>
            <p className="cmp-without" role="cell">
              <span className="cmp-tag">Without</span> A terminal, a pull
              request tab and an issue tab for each task.
            </p>
            <p className="cmp-with" role="cell">
              <span className="cmp-tag">
                <span className="cmp-tag-dot"></span>With Omnyo
              </span>{" "}
              The chat, its branch, its pull request and its card on the board
              are in one place.
            </p>
          </div>
          <div className="cmp-row" role="row">
            <h3 className="cmp-name" role="rowheader">
              Talking about the work
            </h3>
            <p className="cmp-without" role="cell">
              <span className="cmp-tag">Without</span> The team talks in a chat
              tool, and the agent sits in a terminal on one laptop.
            </p>
            <p className="cmp-with" role="cell">
              <span className="cmp-tag">
                <span className="cmp-tag-dot"></span>With Omnyo
              </span>{" "}
              {"The team's channels are in the same app as the agents' chats."}
            </p>
          </div>
          <div className="cmp-row" role="row">
            <h3 className="cmp-name" role="rowheader">
              A second pair of eyes
            </h3>
            <p className="cmp-without" role="cell">
              <span className="cmp-tag">Without</span> You copy the change from
              one terminal into another.
            </p>
            <p className="cmp-with" role="cell">
              <span className="cmp-tag">
                <span className="cmp-tag-dot"></span>With Omnyo
              </span>{" "}
              One agent starts another to review its work, from the chat.
            </p>
          </div>
          <div className="cmp-row" role="row">
            <h3 className="cmp-name" role="rowheader">
              {"What the team's tools cost"}
            </h3>
            <p className="cmp-without" role="cell">
              <span className="cmp-tag">Without</span> A chat tool and an issue
              tracker, each billed per person.
            </p>
            <p className="cmp-with" role="cell">
              <span className="cmp-tag">
                <span className="cmp-tag-dot"></span>With Omnyo
              </span>{" "}
              Free and open-source, with no price per seat.
            </p>
          </div>
          <div className="cmp-row" role="row">
            <h3 className="cmp-name" role="rowheader">
              {"Where the team's data lives"}
            </h3>
            <p className="cmp-without" role="cell">
              <span className="cmp-tag">Without</span>{" "}
              {"On the servers of each tool's vendor."}
            </p>
            <p className="cmp-with" role="cell">
              <span className="cmp-tag">
                <span className="cmp-tag-dot"></span>With Omnyo
              </span>{" "}
              On a server you run.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

function Pricing({ downloadUrl }: DownloadProps) {
  return (
    <section
      id="pricing"
      className="section"
      data-flow="center"
      data-bg="surface"
    >
      <div className="wrap">
        <div className="section-head is-center">
          <h2 className="h2">
            Free to run on your own machines<span className="dot">.</span>
          </h2>
        </div>
        <article className="price-card">
          <div className="price-main">
            <div>
              <h3 className="label">Self-hosted</h3>
              <p className="price-amount">Free</p>
            </div>
            <div className="price-cta">
              <div className="actions">
                <a
                  className="btn-main"
                  href={downloadUrl}
                  onClick={trackDownload}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d="M5 6.5h14v9H5z"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M2.5 18.5h19"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  Download for Mac
                </a>{" "}
                <a className="btn-secondary" href={REPO_URL}>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d="M10 20.5675C6.57143 21.7248 3.71429 20.5675 2 17"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M10 22V18.7579C10 18.1596 10.1839 17.6396 10.4804 17.1699C10.6838 16.8476 10.5445 16.3904 10.1771 16.2894C7.13394 15.4528 5 14.1077 5 9.64606C5 8.48611 5.38005 7.39556 6.04811 6.4464C6.21437 6.21018 6.29749 6.09208 6.31748 5.9851C6.33746 5.87813 6.30272 5.73852 6.23322 5.45932C5.95038 4.32292 5.96871 3.11619 6.39322 2.02823C6.39322 2.02823 7.27042 1.74242 9.26698 2.98969C9.72282 3.27447 9.95075 3.41686 10.1515 3.44871C10.3522 3.48056 10.6206 3.41384 11.1573 3.28041C11.8913 3.09795 12.6476 3 13.5 3C14.3524 3 15.1087 3.09795 15.8427 3.28041C16.3794 3.41384 16.6478 3.48056 16.8485 3.44871C17.0493 3.41686 17.2772 3.27447 17.733 2.98969C19.7296 1.74242 20.6068 2.02823 20.6068 2.02823C21.0313 3.11619 21.0496 4.32292 20.7668 5.45932C20.6973 5.73852 20.6625 5.87813 20.6825 5.9851C20.7025 6.09207 20.7856 6.21019 20.9519 6.4464C21.6199 7.39556 22 8.48611 22 9.64606C22 14.1077 19.8661 15.4528 16.8229 16.2894C16.4555 16.3904 16.3162 16.8476 16.5196 17.1699C16.8161 17.6396 17 18.1596 17 18.7579V22"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  Star on GitHub
                </a>
              </div>
              <p className="next-to-button">
                Used alone, it needs no account. Apple Silicon, macOS 13 or
                later.
              </p>
            </div>
          </div>
          <ul className="checks price-list">
            <li>
              <span className="check" aria-hidden="true">
                ✓
              </span>
              <span>The whole app on this page, under the MIT licence</span>
            </li>
            <li>
              <span className="check" aria-hidden="true">
                ✓
              </span>
              <span>
                No limit on users, messages or history on your own server
              </span>
            </li>
            <li>
              <span className="check" aria-hidden="true">
                ✓
              </span>
              <span>
                {"Your own Claude Code and Codex sign-ins. "}
                <span className="muted">
                  Omnyo sells no AI, so you pay your AI provider as you do
                  today.
                </span>
              </span>
            </li>
            <li>
              <span className="check" aria-hidden="true">
                ✓
              </span>
              <span>
                A free Omnyo account for a team or for remote access: up to 5
                servers and 20 machines
              </span>
            </li>
          </ul>
        </article>
        <p className="price-note">
          There is no paid plan today. If one comes, it will cover hosting or
          extras, and what is open-source today stays open-source.
        </p>
      </div>
    </section>
  );
}

function Faq() {
  return (
    <section
      id="faq"
      className="section"
      data-flow="visual-left"
      data-bg="background"
    >
      <div className="wrap faq-grid">
        <div className="section-head faq-head">
          <h2 className="h2">Questions before you download</h2>
        </div>
        <div className="faq-list">
          {QUESTIONS.map((entry, index) => (
            <details
              className="faq-item"
              key={entry.question}
              open={index === 0}
            >
              <summary>
                <span className="faq-q">{entry.question}</span>
                <span className="faq-plus" aria-hidden="true">
                  +
                </span>
              </summary>
              <p className="faq-a">{entry.answer}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function FinalCta({ downloadUrl }: DownloadProps) {
  return (
    <section
      id="final-cta"
      className="band-dark"
      data-flow="center"
      data-bg="dark"
    >
      <div id="download" className="wrap cta-inner">
        <figure className="cta-visual">
          <div className="frame is-flat cta-crop">
            <img
              {...SHOTS["inbox-who-needs-you"]}
              sizes="(max-width: 620px) 1422px, 1956px"
              loading="lazy"
              decoding="async"
              width={2880}
              height={1800}
              alt={
                "The Omnyo sidebar: under 'Needs you', two chats, 'Fix invoice rounding' and 'Review: Add CSV export', each with an orange dot."
              }
            />
          </div>
        </figure>
        <h2 className="cta-title">
          Download it, import your chats, and see which one is waiting
          <span className="dot">.</span>
        </h2>
        <div className="actions is-center cta-actions">
          <a
            className="btn-on-dark is-large"
            href={downloadUrl}
            onClick={trackDownload}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M5 6.5h14v9H5z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M2.5 18.5h19"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Download for Mac
          </a>{" "}
          <a className="btn-secondary is-large" href={REPO_URL}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M10 20.5675C6.57143 21.7248 3.71429 20.5675 2 17"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M10 22V18.7579C10 18.1596 10.1839 17.6396 10.4804 17.1699C10.6838 16.8476 10.5445 16.3904 10.1771 16.2894C7.13394 15.4528 5 14.1077 5 9.64606C5 8.48611 5.38005 7.39556 6.04811 6.4464C6.21437 6.21018 6.29749 6.09208 6.31748 5.9851C6.33746 5.87813 6.30272 5.73852 6.23322 5.45932C5.95038 4.32292 5.96871 3.11619 6.39322 2.02823C6.39322 2.02823 7.27042 1.74242 9.26698 2.98969C9.72282 3.27447 9.95075 3.41686 10.1515 3.44871C10.3522 3.48056 10.6206 3.41384 11.1573 3.28041C11.8913 3.09795 12.6476 3 13.5 3C14.3524 3 15.1087 3.09795 15.8427 3.28041C16.3794 3.41384 16.6478 3.48056 16.8485 3.44871C17.0493 3.41686 17.2772 3.27447 17.733 2.98969C19.7296 1.74242 20.6068 2.02823 20.6068 2.02823C21.0313 3.11619 21.0496 4.32292 20.7668 5.45932C20.6973 5.73852 20.6625 5.87813 20.6825 5.9851C20.7025 6.09207 20.7856 6.21019 20.9519 6.4464C21.6199 7.39556 22 8.48611 22 9.64606C22 14.1077 19.8661 15.4528 16.8229 16.2894C16.4555 16.3904 16.3162 16.8476 16.5196 17.1699C16.8161 17.6396 17 18.1596 17 18.7579V22"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Star on GitHub
          </a>
        </div>
        <p className="next-to-button">
          Free and open-source. Used alone, it needs no account. Apple Silicon,
          macOS 13 or later.
        </p>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer id="footer" className="foot">
      <div className="wrap">
        <div className="foot-top">
          <a className="foot-brand" href="#hero" aria-label="Omnyo home">
            <svg viewBox="7 7 50 50" aria-hidden="true" focusable="false">
              <path
                d="M46.85 12.3a24.7 24.7 0 1 0 5.45 5.45L43.2 26.85a12.15 12.15 0 1 1-6.05-6.05Z"
                fill="currentColor"
              />
              <circle cx="49.5" cy="14.5" r="6.5" className="mark-dot" />
            </svg>
            <span>Omnyo</span>
          </a>
          <nav aria-label="Footer">
            <ul className="foot-links">
              <li>
                <a href={REPO_URL}>Star on GitHub</a>
              </li>
              <li>
                <a href="/features">Features</a>
              </li>
              <li>
                <a href="/guides/claude-code-and-codex-together">
                  Claude Code and Codex guide
                </a>
              </li>
              <li>
                <a href={DOCS_URL}>Docs</a>
              </li>
              <li>
                <a href="/privacy">Privacy</a>
              </li>
              <li>
                <a href="/features/open-source">Open source</a>
              </li>
            </ul>
          </nav>
        </div>
        <div className="foot-bottom">
          <span>© 2026 Omnyo</span>
          <ul className="foot-legal" aria-label="Legal">
            <li>
              <a href="/terms">Terms</a>
            </li>
            <li>
              <a href="/imprint">Imprint</a>
            </li>
            <li>
              <a href="/cookies">Cookies</a>
            </li>
            <li>
              <button type="button" data-cookie-settings>
                Cookie settings
              </button>
            </li>
          </ul>
        </div>
      </div>
    </footer>
  );
}

export default function LaunchPage({
  macDownload,
}: {
  macDownload?: PublicMacDownload | null;
}) {
  const downloadUrl = macDownload?.url ?? MACOS_DOWNLOAD_URL;

  return (
    <div className="lp">
      <Nav downloadUrl={downloadUrl} />
      <main>
        <Hero downloadUrl={downloadUrl} />
        <HowItWorks />
        <PromiseStrip />
        <Features downloadUrl={downloadUrl} />
        <Numbers />
        <Comparison />
        <Pricing downloadUrl={downloadUrl} />
        <Faq />
        <FinalCta downloadUrl={downloadUrl} />
      </main>
      <Footer />
    </div>
  );
}
