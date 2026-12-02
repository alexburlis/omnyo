import type { ComparisonBody } from "../comparison-types";

export const page: ComparisonBody = {
  headline: "Vibe Kanban alternatives, and how Omnyo compares",
  lede: "Vibe Kanban still runs: its local app is free, Apache-2.0 and still getting community releases, but bloop, the company behind it, has closed and its hosted cloud has shut down, so the kanban board, issues and phone access now need a server you host yourself.[^1][^9][^10][^4][^6] If you want a replacement, Nimbalyst keeps a kanban board of agent sessions, Conductor is a free Mac app with optional cloud sandboxes, and Omnyo is a free, MIT-licensed app that runs Claude Code and Codex on your own computers, with a Mac app today and phone access from any browser.[^19][^13][^15][^29][^27][^37]",
  points: [
    {
      title: "Vibe Kanban still runs, without its hosted cloud",
      body: 'On 10 April 2026 bloop wrote "Today we\'re shutting down bloop, the company behind Vibe Kanban", and said local workspaces would keep working.[^1] Release 0.1.47, on 29 November 2026, says the hosted cloud has shut down and that "Local workspaces, agents, diffs, terminals and the preview browser work as before."[^10]',
    },
    {
      title: "The kanban board now needs your own server",
      body: "Without a server, Vibe Kanban gives you workspaces and coding agents, but no projects, issues or kanban board.[^4] To get those back, or to reach your machine from a phone, you deploy a Vibe Kanban Cloud server, and a relay for remote access, on a server you run.[^5][^6]",
    },
    {
      title: "The alternatives split on board, platform and cloud",
      body: "Nimbalyst puts agent sessions on a kanban board.[^19] Conductor runs on Macs only and offers cloud sandboxes on its Pro, Teams or Enterprise plans.[^14][^16] Omnyo has no board: it runs Claude Code and Codex on computers you own and sorts chats in an Inbox by what each one needs from you.[^29][^31]",
    },
  ],
  tablesHeading: "Vibe Kanban and Omnyo side by side",
  tablesLede:
    "Same criteria for both, checked on 2 December 2026. Where a project does not publish something, the cell says so.",
  tables: [
    {
      heading: "Agents, workspaces and review",
      rows: [
        {
          label: "Supported agents",
          left: "Ten agent CLIs: Claude Code, OpenAI Codex, GitHub Copilot, Gemini CLI, Amp, Cursor Agent CLI, OpenCode, Droid, Claude Code Router and Qwen Code. Each needs installing and signing in first.[^7]",
          right:
            "Claude Code and Codex are on by default. Pi and ACP agents such as Cursor and opencode come bundled but switched off, and each needs its own CLI.[^29]",
        },
        {
          label: "Whose account runs the agents",
          left: "Yours. The README asks you to sign in to your coding agent before you start Vibe Kanban.[^9]",
          right:
            "Yours. Omnyo runs the agent CLIs on your computers with your own subscriptions, and sells no AI service.[^29][^26]",
        },
        {
          label: "Isolation per task",
          left: "Each workspace gets Git worktrees for the repositories you pick, and you can run several workspaces at once.[^3]",
          right:
            "Each chat can start in its own Git worktree and branch. Omnyo copies the files listed in `.worktreeinclude`, then runs `.omnyo-env-setup.sh`.[^30]",
        },
        {
          label: "Reviewing changes",
          left: "A changes panel with diffs and inline comments that you send back to the agent.[^8]",
          right:
            "A side panel shows each file's diff, stacked or split.[^34] A Claude Code chat can also start a Codex chat to review its work.[^35]",
        },
        {
          label: "Preview browser",
          left: "A built-in browser with devtools, inspect mode and device emulation.[^9]",
          right:
            "The desktop app puts a browser beside each chat, where your agent clicks through its work and saves screenshots.[^33]",
        },
        {
          label: "Planning work",
          left: "Projects, issues and the kanban board need a self-hosted Vibe Kanban Cloud server. Without one you get workspaces only.[^4]",
          right:
            "No kanban board. The Inbox sorts chats from every project by what they need from you, and any of your GitHub issues can start an agent.[^31][^32]",
        },
      ],
    },
    {
      heading: "Platforms, price and access",
      rows: [
        {
          label: "How you run it",
          left: "`npx vibe-kanban` starts it and opens the UI in your browser.[^3] Release 0.1.47 ships builds for macOS, Windows and Linux, on x64 and ARM64.[^10]",
          right:
            "A Mac app for Apple silicon on macOS 13 or later, and any browser opens your Omnyo server. Windows and iPhone apps are coming soon, then Android.[^27][^28]",
        },
        {
          label: "Price",
          left: "Free to run locally. The pricing page still lists a $30 per user Pro plan, but the shutdown post says subscriptions were terminated and recent invoices refunded.[^12][^1]",
          right: "Free, with no Omnyo subscription.[^29]",
        },
        {
          label: "Licence and source",
          left: "Apache-2.0, with the source on GitHub.[^9]",
          right: "MIT, with the source on GitHub.[^26]",
        },
        {
          label: "Account needed",
          left: "None for workspaces. Team features and remote access sign in to the server you host.[^3][^5]",
          right:
            "None on your own machines. A free Omnyo account is needed only for Omnyo connect, the optional remote-access route.[^37]",
        },
        {
          label: "Phone access",
          left: "Needs your own Vibe Kanban Cloud server and a relay with wildcard DNS and TLS. You then open your server in the phone's browser and pair it with a code.[^6][^5]",
          right:
            "Any phone browser, through an address like you.omnyo.link or your own Tailscale Serve address. The Omnyo connect relay terminates TLS, so it is not end-to-end encrypted. The iPhone app is coming soon.[^37]",
        },
        {
          label: "Who maintains it",
          left: "bloop has closed and the project is community maintained.[^1] Releases 0.1.46 and 0.1.47 came out on 15 and 29 November 2026.[^11]",
          right:
            'Developed in the open on GitHub, with the Mac app published as the GitHub release "Omnyo for macOS".[^26][^27]',
        },
      ],
    },
    {
      heading: "Teams, servers and cloud",
      rows: [
        {
          label: "Team features",
          left: "Organisations, team members, shared projects and real-time issue sync, on a server you deploy with Docker Compose.[^4][^5]",
          right:
            "Omnyo's site lists no team organisations or shared boards. One server you own keeps your chats, the database and your settings.[^36]",
        },
        {
          label: "Hosted cloud",
          left: "Shut down. From 0.1.47 the app no longer connects to it, and the in-app export of hosted projects is gone.[^10][^5]",
          right:
            "No hosted workspaces or sandboxes. The only hosted piece is the optional Omnyo connect relay for remote access; the optional Modal plugin needs your own Modal account.[^30][^37]",
        },
        {
          label: "Where agents run",
          left: "On each developer's machine. The remote server and relay only hold team data and pass remote-access traffic.[^5]",
          right:
            "On your own computers. One hosts the Omnyo server, and any other Mac, Windows or Linux computer you add can join and run agents.[^36]",
        },
      ],
    },
  ],
  sections: [
    {
      heading: "What changed at Vibe Kanban, and what still works",
      paragraphs: [
        "Only what Vibe Kanban's own site, docs and GitHub say, read on 2 December 2026.",
      ],
      bullets: [
        '10 April 2026: in "Goodbye bloop", the team says bloop is shutting down, most users were free users, and the project will "live on, open source and community maintained". Remote services were to stay up for 30 days, then go, including kanban issues, comments, projects and organisations.[^1]',
        'The site, the README and the pricing page all carry the banner "Vibe Kanban is sunsetting".[^2][^9][^12]',
        "29 November 2026: release 0.1.47 says the hosted cloud, including sign-in, organisations, cloud projects and issues, export, the hosted relay and the review service, has shut down. It also fixes two high-severity security issues in the local app and asks you to upgrade with `npx vibe-kanban@latest`.[^10]",
        "Still working without a server: workspaces, coding agents, diffs and inline comments, terminals, the preview browser, and pull requests or local merges.[^10][^3]",
        "Needs a server you host: organisations, projects, issues, the kanban board and remote access from another device.[^5]",
        "If you used the hosted cloud: version 0.1.47 and newer no longer include the in-app export of hosted-cloud projects.[^5]",
      ],
      visual: null,
    },
    {
      heading: "Vibe Kanban vs Conductor for parallel Claude Code agents",
      paragraphs: [
        "Both run several Claude Code agents at once, each in its own workspace. They differ on platform, planning and cloud.",
      ],
      bullets: [
        'Platforms: Vibe Kanban ships builds for macOS, Windows and Linux.[^10] Conductor says it "is not available for Windows or Linux yet".[^14]',
        "Price: both are free to run on your computer.[^12][^13] Conductor's cloud workspaces need a Pro, Teams or Enterprise plan.[^16]",
        "Agents: Vibe Kanban supports ten agent CLIs.[^7] Conductor supports Claude Code, Codex, Cursor and OpenCode, and bundles Claude Code, Codex and OpenCode.[^13]",
        "Cloud: Vibe Kanban's hosted cloud has shut down.[^10] Conductor Cloud runs each agent in an isolated Linux sandbox that keeps working after you close your laptop.[^15]",
        "Phone: Vibe Kanban needs your own server and relay.[^6] Conductor has an iOS app whose remote control of your Mac is experimental and end-to-end encrypted.[^17]",
        "Activity: Vibe Kanban's community shipped two releases in November 2026.[^11] Conductor, which announced it was joining Meta on 4 November, shipped 0.102.0 on 1 December.[^18]",
      ],
      visual: null,
    },
    {
      heading: "Other Vibe Kanban alternatives",
      paragraphs: [
        "Each line uses the project's own page, read on 2 December 2026.",
      ],
      bullets: [
        'Nimbalyst: an MIT-licensed "visual workspace for Codex and Claude Code" that can put sessions on a kanban board by phase, with an optional Git worktree per session. It has desktop apps for macOS, Windows and Linux plus an iOS app, and is free for individuals.[^19][^20] It is the closest match if the board is what you will miss.',
        "Orca: a free, MIT-licensed app that runs Claude Code, Codex and other agents in parallel, each in its own worktree. It runs on macOS (Apple silicon and Intel), Windows x64 and ARM64, and Linux, has iOS and Android companion apps, and its bots take jobs from Slack, Linear and GitHub.[^21]",
        "Paradev (formerly Superset): an MIT-licensed, local-first desktop workspace that runs each task in its own Git worktree. The desktop app runs on macOS and Linux, and Windows is not yet available.[^22] Local workspaces are free. Pro, at $16 per user a month billed yearly ($20 monthly), adds the mobile apps, remote access and Linear. Team, at $54 billed yearly ($60 monthly), adds cloud workspaces with 150 hours per seat a month.[^23]",
        "Emdash Classic: an open-source (Apache-2.0) desktop app for macOS, Windows and Linux that runs agents in isolated Git worktrees, locally or over SSH.[^24][^25] It still gets fixes, but new development has moved to Emdash 2.0.[^24]",
        "Conductor: a free Mac app that runs Claude Code, Codex, Cursor and OpenCode in parallel workspaces, with cloud sandboxes on its Pro, Teams or Enterprise plans.[^13][^14][^16]",
      ],
      visual: null,
    },
    {
      heading: "What Omnyo does not do yet",
      paragraphs: [],
      bullets: [
        "It has no kanban board or issue tracker; the Inbox lists chats, not planned work.[^31]",
        "Its only public download is the Mac app for Apple silicon (macOS 13 or later). Windows and iPhone apps are coming soon, then Android.[^27][^28]",
        "It lists no team organisations, and it includes no cloud sandboxes.[^36][^30]",
        "The computer that hosts the Omnyo server must stay on; while it sleeps, nothing can reach Omnyo.[^36]",
      ],
      visual: null,
    },
  ],
  picksHeading: "Which one fits you",
  picks: [
    {
      heading: "Pick Vibe Kanban if",
      items: [
        "You mainly used local workspaces, diffs, inline comments and the preview browser; those keep working with no account.[^10][^3]",
        "You need Windows or Linux today and want to keep a tool you already know.[^10]",
        "You are willing to host a Vibe Kanban Cloud server to keep the kanban board, team projects and phone access.[^5]",
        "You want Apache-2.0 source you can fork.[^9]",
      ],
    },
    {
      heading: "Pick another alternative if",
      items: [
        "You want a kanban board of agent sessions without hosting a server: Nimbalyst has one.[^19]",
        "You want Windows, Linux and an Android app in one free tool: Orca lists all three.[^21]",
        "You want Linear to start agent work: Orca's bots and Paradev's Pro plan both connect to it.[^21][^23]",
        "You want hosted cloud sandboxes: Conductor on its Pro, Teams or Enterprise plans, or Paradev's Team plan with published prices.[^16][^23]",
      ],
    },
    {
      heading: "Pick Omnyo if",
      items: [
        "You want a free app whose MIT-licensed source you can read and change.[^26]",
        "You want Claude Code and Codex side by side on computers you own, with one Inbox that shows which chat needs you.[^29][^31]",
        "You want to follow and answer chats from any phone browser without deploying a server and relay yourself.[^37]",
        "You can work on a Mac today; the Windows app is coming soon, and Windows and Linux computers can already join as machines that run agents.[^27][^36]",
      ],
    },
  ],
  together: {
    heading: "Move a Vibe Kanban task to Omnyo",
    heroLink: "Move a task to Omnyo",
    lede: "Omnyo is a free, MIT-licensed app that runs Claude Code and Codex side by side on your own computers, signed in with your own subscriptions. You can try it while your local Vibe Kanban workspaces keep running.[^38] Omnyo began as a fork of [bb](https://github.com/get-bb/bb) and is developed separately.",
    visual: "app-split",
    sections: [
      {
        heading: "Bring one task over",
        paragraphs: [
          "Open Omnyo, add the repo, start a new chat in the worktree Vibe Kanban used, and paste the prompt from [the switch guide](/guides/switch-from-vibe-kanban). Your agent looks for the old Claude Code or Codex conversation on this computer, writes a handoff for you to check, then keeps going. Omnyo does not move or change anything in Vibe Kanban.",
        ],
        bullets: [],
        visual: "worktrees",
      },
      {
        heading: "Bring your setup",
        paragraphs: [
          "Put Vibe Kanban's setup script in a `.omnyo-env-setup.sh` at the repo root, list the files each worktree needs, like `.env`, in a `.worktreeinclude`, and commit both. Omnyo copies those files into every new worktree, then runs the script. See [parallel agents](/features/parallel-agents).",
        ],
        bullets: [],
        visual: null,
      },
      {
        heading: "Keep an eye on it from your phone",
        paragraphs: [
          "Sign your Omnyo server in to a free Omnyo account to get an address like you.omnyo.link, or publish it with Tailscale Serve, and open it in your phone's browser. See [remote control](/features/mobile-remote-control).",
        ],
        bullets: [],
        visual: null,
      },
    ],
  },
  faq: [
    {
      question: "Is Vibe Kanban shut down?",
      answer:
        "The company is. bloop announced on 10 April 2026 that it was shutting down, and the hosted cloud has since shut down.[^1][^10] The open-source app still runs locally and is community maintained, with a release on 29 November 2026.[^1][^11]",
    },
    {
      question: "Does Vibe Kanban still work without its cloud?",
      answer:
        "Yes, for local work. Workspaces, agents, diffs, terminals and the preview browser work as before.[^10] Projects, issues, the kanban board and remote access need a Vibe Kanban Cloud server that you host yourself.[^5]",
    },
    {
      question: "What is a free, open-source alternative to Vibe Kanban?",
      answer:
        "Nimbalyst (MIT) keeps a kanban board of sessions.[^19][^20] Orca (MIT) and Emdash Classic (Apache-2.0) run agents in parallel worktrees on macOS, Windows and Linux.[^21][^24][^25] Omnyo (MIT) runs Claude Code and Codex on your own computers, with a Mac app today.[^26][^27]",
    },
    {
      question: "Vibe Kanban or Conductor for parallel Claude Code agents?",
      answer:
        "Vibe Kanban runs on macOS, Windows and Linux and is now community maintained, with no hosted cloud.[^10][^1] Conductor runs on Macs only, is still shipping releases, and offers cloud sandboxes on its Pro, Teams or Enterprise plans.[^14][^18][^16]",
    },
    {
      question: "Does Omnyo have a kanban board?",
      answer:
        "No. Omnyo's Inbox sorts chats from every project by what they need from you, and a GitHub issue can start an agent.[^31][^32] If you want a board, Nimbalyst has one.[^19]",
    },
    {
      question: "Can I keep using my Claude and ChatGPT plans?",
      answer:
        "Yes, in both. Vibe Kanban runs the agent CLIs you have signed in to, and Omnyo runs your agents on the subscriptions you already have.[^9][^29]",
    },
  ],
  sources: [
    {
      label: "Vibe Kanban: Goodbye bloop",
      url: "https://www.vibekanban.com/blog/shutdown",
    },
    { label: "Vibe Kanban: homepage", url: "https://www.vibekanban.com/" },
    {
      label: "Vibe Kanban: Get Started",
      url: "https://www.vibekanban.com/docs/getting-started",
    },
    {
      label: "Vibe Kanban: Self-Hosted Cloud",
      url: "https://www.vibekanban.com/docs/cloud",
    },
    {
      label: "Vibe Kanban: Self-Hosting Overview",
      url: "https://www.vibekanban.com/docs/self-hosting/overview",
    },
    {
      label: "Vibe Kanban: Remote Access",
      url: "https://www.vibekanban.com/docs/remote-access",
    },
    {
      label: "Vibe Kanban: Supported Coding Agents",
      url: "https://www.vibekanban.com/docs/supported-coding-agents",
    },
    {
      label: "Vibe Kanban: Reviewing Code",
      url: "https://www.vibekanban.com/docs/reviewing-code",
    },
    {
      label: "Vibe Kanban on GitHub",
      url: "https://github.com/BloopAI/vibe-kanban",
    },
    {
      label: "Vibe Kanban: release 0.1.47",
      url: "https://github.com/BloopAI/vibe-kanban/releases/tag/v0.1.47.1795936102",
    },
    {
      label: "Vibe Kanban releases on GitHub",
      url: "https://github.com/BloopAI/vibe-kanban/releases",
    },
    {
      label: "Vibe Kanban: pricing",
      url: "https://www.vibekanban.com/pricing",
    },
    {
      label: "Conductor: Harnesses overview",
      url: "https://www.conductor.build/docs/reference/harnesses",
    },
    {
      label: "Conductor: Install",
      url: "https://www.conductor.build/docs/installation",
    },
    {
      label: "Conductor: What is Conductor Cloud?",
      url: "https://www.conductor.build/docs/cloud",
    },
    {
      label: "Conductor: Cloud FAQ",
      url: "https://www.conductor.build/docs/cloud/faq",
    },
    {
      label: "Conductor: Remote Control",
      url: "https://www.conductor.build/docs/reference/remote-control",
    },
    {
      label: "Conductor: changelog",
      url: "https://www.conductor.build/changelog",
    },
    { label: "Nimbalyst: homepage", url: "https://nimbalyst.com/" },
    {
      label: "Nimbalyst on GitHub",
      url: "https://github.com/nimbalyst/nimbalyst",
    },
    { label: "Orca: homepage", url: "https://orca.dev/" },
    { label: "Paradev: homepage", url: "https://paradev.com/" },
    { label: "Paradev: pricing", url: "https://paradev.com/pricing" },
    { label: "Emdash Classic", url: "https://emdash.com/classic" },
    {
      label: "Emdash on GitHub",
      url: "https://github.com/generalaction/emdash",
    },
    { label: "Omnyo on GitHub", url: "https://github.com/alexburlis/omnyo" },
    {
      label: "Omnyo for macOS on GitHub",
      url: "https://github.com/alexburlis/omnyo/releases/tag/macos",
    },
    { label: "Omnyo: homepage", url: "https://omnyohq.com/" },
    {
      label: "Omnyo: Free and open source",
      url: "https://omnyohq.com/features/open-source",
    },
    {
      label: "Omnyo: Parallel agents",
      url: "https://omnyohq.com/features/parallel-agents",
    },
    { label: "Omnyo: Inbox", url: "https://omnyohq.com/features/inbox" },
    {
      label: "Omnyo: Integrations",
      url: "https://omnyohq.com/features/integrations",
    },
    { label: "Omnyo: Browser", url: "https://omnyohq.com/features/browser" },
    {
      label: "Omnyo: Claude Code GUI",
      url: "https://omnyohq.com/features/claude-code-gui",
    },
    {
      label: "Omnyo: Multi-agent",
      url: "https://omnyohq.com/features/multi-agent",
    },
    {
      label: "Omnyo: Devices",
      url: "https://omnyohq.com/features/devices",
    },
    {
      label: "Omnyo: Remote control from your phone",
      url: "https://omnyohq.com/features/mobile-remote-control",
    },
    {
      label: "Omnyo: Switch from Vibe Kanban",
      url: "https://omnyohq.com/guides/switch-from-vibe-kanban",
    },
  ],
  relatedFeatures: ["parallel-agents", "inbox", "mobile-remote-control"],
  relatedGuides: [
    { slug: "switch-from-vibe-kanban", label: "Switch from Vibe Kanban" },
  ],
};
