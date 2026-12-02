import type { ComparisonBody } from "../comparison-types";

export const page: ComparisonBody = {
  headline: "Conductor alternatives, and how Omnyo compares",
  lede: "If you want a free, open-source alternative to Conductor that runs Claude Code and Codex on your own computers, Omnyo is one: it is MIT-licensed, needs no Omnyo account on your own machines, and its public download today is for Macs with Apple silicon.[^16][^25] Conductor's own app is still free to use and still being developed after joining Meta, so pick it for cloud sandboxes and team workspaces, or pick T3 Code, Orca, Emdash Classic, Nimbalyst or Pane if you need Windows or Linux today.[^1][^11][^3][^26][^32][^29][^34][^35]",
  points: [
    {
      title: "Conductor is still free, and still running",
      body: 'Conductor\'s docs say "Conductor is free to use" and that it does not bill or resell model usage.[^1] After announcing it was joining Meta on 4 November 2026, Conductor posted "Conductor isn\'t shutting down" on 13 November.[^10][^11]',
    },
    {
      title:
        "The real differences are where agents run and who holds the source",
      body: 'Conductor runs agents on your Mac or in cloud sandboxes it manages, and its terms say "Conductor reserves all rights not expressly granted to Customer".[^5][^9] Omnyo runs agents on your own computers, with no Omnyo-run cloud, and its code is MIT-licensed on GitHub.[^16][^24]',
    },
    {
      title: "Conductor does not run on Windows; several alternatives do",
      body: 'Conductor says it "is not available for Windows or Linux yet".[^3] T3 Code, Orca, Emdash Classic, Nimbalyst and Pane all list Windows and Linux builds on their own sites.[^26][^32][^29][^34][^35] Omnyo\'s Windows app is coming soon.',
    },
  ],
  tablesHeading: "Conductor and Omnyo side by side",
  tablesLede:
    "Same criteria for both, checked on 1 December 2026. Where a project does not publish something, the cell says so.",
  tables: [
    {
      heading: "Agents and where they run",
      rows: [
        {
          label: "Who runs the agents",
          left: "Conductor bundles managed copies of Claude Code, Codex and OpenCode, and you can point it at your own install instead; its FAQ asks you not to update or modify the bundled copies. Cursor sessions use the Cursor API.[^1][^2]",
          right:
            "Omnyo runs the Claude Code and Codex CLIs installed on your machine, signed in with your own account. It sells no AI service and resells no tokens.[^17][^16]",
        },
        {
          label: "Where agents run",
          left: "Local workspaces run on your Mac. Cloud workspaces run in isolated Linux sandboxes (Vercel Sandbox, us-east-1) and keep working after you close the app.[^5][^6]",
          right:
            "On your own computers. One of them is the server and keeps your chats; others can join to run agents. Nothing runs while the server is asleep.[^16]",
        },
        {
          label: "Isolation per task",
          left: "Each workspace gets its own Git worktree and branch.[^15]",
          right: "Each chat can start in its own Git worktree and branch.[^18]",
        },
        {
          label: "Supported agents",
          left: "Claude Code, Codex, Cursor and OpenCode.[^1]",
          right:
            "Claude Code and Codex are on by default. Pi and ACP agents such as Cursor and opencode come bundled but switched off, and each needs its own CLI.[^16]",
        },
        {
          label: "Sandboxing on your machine",
          left: '"Agents run directly on your system without sandboxing."[^2]',
          right:
            "For Claude Code chats, Omnyo's own Claude Code sandbox setting is on by default. That sandbox covers shell commands only, and can read most of the machine, including ~/.ssh, unless you add deny rules.[^22]",
        },
      ],
    },
    {
      heading: "Platforms, price and access",
      rows: [
        {
          label: "Desktop platforms",
          left: 'macOS only. Conductor "is not available for Windows or Linux yet".[^3]',
          right:
            'A Mac app for Apple silicon on macOS 13 or later, from the GitHub release "Omnyo for macOS". Windows and iPhone apps are coming soon. You can also run Omnyo from source with Git, Node.js 22 and pnpm, and open it in a browser.[^16][^25][^24]',
        },
        {
          label: "Price",
          left: '"Conductor is free to use." Cloud workspaces need a Pro, Teams or Enterprise plan. The docs list no prices for those plans, and the Cloud FAQ says cloud workspaces carry no additional fee "right now", with usage-based pricing for cloud compute planned.[^1][^6]',
          right:
            "Free, with no Omnyo subscription. Your agents run on the plans or API keys you already have.[^21]",
        },
        {
          label: "Licence and source",
          left: 'Not open source: conductor.build links no source code, and its terms say "Conductor reserves all rights not expressly granted to Customer".[^9]',
          right: "MIT, with the source on GitHub.[^24]",
        },
        {
          label: "Account needed",
          left: "The install checks ask for GitHub sign-in in your terminal and at least one agent. The homepage's Get Conductor button opens a Conductor sign-up page, and remote control needs the same Conductor account on Mac and iPhone.[^3][^4][^8]",
          right:
            "None on your own machines. A free Omnyo account, signed in with GitHub, is needed only for Omnyo connect, the optional remote-access route.[^16][^19]",
        },
        {
          label: "Phone access",
          left: "The Conductor iOS app. Remote control of your Mac's local workspaces is experimental; it needs Conductor open on an awake Mac, and traffic is end-to-end encrypted through Conductor's relay.[^8]",
          right:
            "Any phone browser, through Omnyo connect or your own Tailscale Serve address. The Omnyo connect relay terminates TLS, so it is not end-to-end encrypted. An iPhone app is coming soon.[^19]",
        },
      ],
    },
    {
      heading: "Cloud and servers",
      rows: [
        {
          label: "Cloud sandboxes",
          left: "Yes, on Pro, Teams and Enterprise plans. Each sandbox has 4 vCPUs, 8 GB of RAM and 32 GB of storage. Chat messages from cloud workspaces are stored on Conductor's servers, and cloud supports GitHub repositories only.[^6]",
          right:
            "Not included. The optional Modal plugin needs your own Modal account.[^18]",
        },
        {
          label: "Your own servers",
          left: '"Not yet"; Conductor says it is building a self-hosted cloud offering.[^6]',
          right:
            "Yes. The Omnyo server runs on a computer you own, and other computers you own can join it to run agents.[^16]",
        },
      ],
    },
  ],
  sections: [
    {
      heading: "What changed when Conductor joined Meta",
      paragraphs: ["Only what conductor.build says, read on 1 December 2026."],
      bullets: [
        '4 November 2026: release 0.93.0 announced "Conductor is joining Meta". Its original plan, that Conductor Cloud would go read-only on 13 November and shut down on 20 November, with local Conductor getting new models and critical fixes until early 2027, is now struck through on the page, under the update "Conductor isn\'t shutting down".[^10]',
        '13 November 2026: release 0.94.2, "Conductor is back", says "Conductor isn\'t shutting down" and "we\'re building again".[^11]',
        'The announcement page strikes through its Cloud shutdown paragraph and adds "Plans have changed! We\'ll still be developing Conductor." It also says Conductor has "never sold or trained on Conductor user data" and still won\'t, and that you can export all your data from Settings → Account → Export data.[^12]',
        'Since then, the changelog lists 10 dated releases from 0.94.2 on 13 November to 0.102.0 on 1 December, not counting patch notes, including the move from Tauri to Electron in 0.95.0 and multi-repo workspaces in 0.101.0. The homepage now carries the banner "Building Conductor at Meta" and the footer "Conductor from Meta".[^13][^14][^4]',
        "The pages above say nothing about changes to prices, plans or platforms.",
      ],
      visual: null,
    },
    {
      heading: "What is the same in both",
      paragraphs: [],
      bullets: [
        "Both run Claude Code and Codex with your own subscriptions or API keys.[^2][^16]",
        "Both can give each task its own Git worktree and copy gitignored files such as `.env` into it.[^15][^18]",
        "In both, agents can start chats with other agents and wait for their replies.[^14][^23]",
        "Both let you follow chats from a phone.[^8][^19]",
      ],
      visual: null,
    },
    {
      heading: "Other Conductor alternatives",
      paragraphs: [
        "Each line uses the project's own page, read on 1 December 2026.",
      ],
      bullets: [
        "T3 Code: a free, MIT-licensed app from T3 Tools Inc. that runs Claude Code, Codex, Grok Build, OpenCode, Antigravity and other agents. It has installers for macOS, Windows and Linux, a web app, and iOS and Android apps. It is a good fit if you need every platform today.[^26]",
        'Orca: a free, MIT-licensed "agent IDE" for macOS (Apple silicon and Intel), Windows x64 and ARM64, and Linux. Each agent gets its own worktree, there are iOS and Android companion apps, and bots take jobs from Slack, Linear or GitHub.[^32]',
        'Paseo: free and open source under Apache 2.0. It runs many coding agents at once on any machine, "from your desk and from your phone".[^33]',
        "Emdash Classic: an open-source desktop app for macOS, Windows and Linux that runs agents in parallel Git worktrees, locally or over SSH.[^31][^29] It still gets fixes, but new development has moved to Emdash 2.0, which runs agents for whole teams on your own infrastructure or on Emdash cloud and is in early access.[^30]",
        "Paradev (formerly Superset): an MIT-licensed workspace for Claude Code, Codex and other agents, run locally or in the cloud. The desktop app runs on macOS and Linux, with Windows not yet available, and there are phone apps for Apple and Android devices.[^27] The free tier covers local workspaces. Pro, which adds the mobile app and remote access, is $16 per user a month billed yearly ($20 monthly), and Team, which adds cloud workspaces with 150 hours per seat a month, is $54 billed yearly ($60 monthly).[^28] It is the closest match if you want Conductor-style cloud workspaces with published prices.",
        "Nimbalyst: an MIT-licensed visual workspace that runs Claude Code, Codex and other agents in parallel sessions. It has desktop apps for macOS, Windows and Linux plus an iOS app, and is free for individuals.[^34]",
        "Pane: an open-source (AGPL-3.0), terminal-first agent manager for Windows, macOS and Linux on x64 and ARM64, with iPhone and Android apps.[^35]",
        'Vibe Kanban: a kanban board for coding agents. Its site says "Vibe Kanban is sunsetting" and that the project continues as open source and community-maintained.[^39]',
        "cmux: a free, open-source (GPL) macOS terminal built on Ghostty, with vertical tabs and notification rings when an agent needs attention. Pick it if you want to stay in a terminal.[^38]",
        "Claude Code on desktop: Anthropic's own desktop app runs Claude Code sessions in parallel, each optionally in its own worktree.[^40]",
        'Happy: an MIT-licensed app that "reuses the subscriptions you already pay for" across Claude, Codex and Grok, with a Mac app and native iOS and Android apps.[^37][^36]',
      ],
      visual: null,
    },
    {
      heading: "What Omnyo does not do yet",
      paragraphs: [],
      bullets: [
        "Its only public download is the Mac app for Apple silicon (macOS 13 or later). Windows and iPhone apps are coming soon.[^25][^16]",
        "It includes no cloud sandboxes.[^18]",
        "The computer that hosts the Omnyo server must stay awake.[^16]",
      ],
      visual: null,
    },
  ],
  picksHeading: "Which one fits you",
  picks: [
    {
      heading: "Pick Conductor if",
      items: [
        "You want agents to keep running in cloud sandboxes after you close your Mac; Conductor Cloud does that on Pro, Teams and Enterprise plans.[^6]",
        "Your team wants shared workspaces and chats, live presence, and reassigning work to a teammate.[^7]",
        "You want phone access that is end-to-end encrypted through the vendor's relay.[^8]",
        "You want Cursor sessions through the Cursor API, an HTTP API and an MCP server for cloud workspaces, or a vendor whose site footer links a SOC 2 Type II trust page.[^1][^15][^4]",
      ],
    },
    {
      heading: "Pick another alternative if",
      items: [
        "You need Windows or Linux today: T3 Code, Orca, Emdash Classic, Nimbalyst and Pane all list both.[^26][^32][^29][^34][^35]",
        "You want an Android app: T3 Code, Orca, Pane and Happy have one, and Paradev includes one on its paid Pro plan and above.[^26][^32][^35][^36][^27][^28]",
        "You want cloud workspaces with published prices: Paradev's Team plan includes 150 cloud hours per seat a month.[^28]",
        "You would rather stay in a terminal: cmux and Pane are built for that.[^38][^35]",
      ],
    },
    {
      heading: "Pick Omnyo if",
      items: [
        "You want a free app whose MIT-licensed source you can read and change.[^24]",
        "You want agents to run on your own computers, with one server you run for all of them and no Omnyo-run cloud.[^16]",
        "You want the Claude Code and Codex CLIs you already use, with the same CLAUDE.md, AGENTS.md, skills, MCP servers and sign-ins.[^21]",
        "You want to follow and answer chats from any phone browser, or run a Claude Code or Codex prompt on a cron schedule.[^19][^20]",
      ],
    },
  ],
  together: {
    heading: "Move a Conductor task to Omnyo",
    heroLink: "Move a task to Omnyo",
    lede: "Omnyo is a free, MIT-licensed app that runs Claude Code and Codex side by side on your own computers, signed in with your own subscriptions. You can try it while Conductor keeps working. Omnyo began as a fork of [bb](https://github.com/get-bb/bb) and is developed separately.",
    visual: "app-split",
    sections: [
      {
        heading: "Bring one task over",
        paragraphs: [
          "Open Omnyo, add the repo, start a new chat in the worktree Conductor used, and paste the prompt from [the switch guide](/guides/switch-from-conductor). Your agent finds the old Claude Code or Codex conversation on this computer, writes a handoff and keeps going. Omnyo does not move or change anything in Conductor.",
        ],
        bullets: [],
        visual: "worktrees",
      },
      {
        heading: "Bring your setup",
        paragraphs: [
          "Move Conductor's setup script into a `.omnyo-env-setup.sh` at the repo root and its Files to copy list into a `.worktreeinclude`, and commit both. Omnyo copies those files into every new worktree, then runs the script. See [parallel agents](/features/parallel-agents).",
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
      question: "Is there a free alternative to Conductor?",
      answer:
        "Conductor itself is free to use; only its cloud workspaces need a Pro, Teams or Enterprise plan.[^1][^6] Free, open-source alternatives include Omnyo (MIT), T3 Code (MIT), Orca (MIT), Paseo (Apache 2.0) and Pane (AGPL-3.0).[^24][^26][^32][^33][^35]",
    },
    {
      question: "Is Conductor shutting down after joining Meta?",
      answer:
        'No. Conductor announced it was joining Meta on 4 November 2026, then posted "Conductor isn\'t shutting down" on 13 November, and it has shipped releases since.[^10][^11][^13]',
    },
    {
      question: "Does Conductor work on Windows?",
      answer:
        "No. Conductor's install guide says it \"is not available for Windows or Linux yet\".[^3] T3 Code, Orca, Emdash Classic, Nimbalyst and Pane offer Windows builds.[^26][^32][^29][^34][^35] Omnyo's Windows app is coming soon.",
    },
    {
      question: "What is the difference between Omnyo and Conductor?",
      answer:
        "Conductor is a Mac app that is not open source. It runs bundled or your own agent CLIs locally, or in cloud sandboxes it manages, with team features on paid plans.[^9][^1][^5] Omnyo is a free, MIT-licensed app that runs your own Claude Code and Codex CLIs on your own computers, with no Omnyo-run cloud and no Omnyo account needed there.[^16]",
    },
    {
      question: "Conductor vs T3 Code: which should I use?",
      answer:
        "Conductor is a macOS app with an iOS app, cloud workspaces and team features.[^3][^5] T3 Code is free and MIT-licensed, and runs on macOS, Windows, Linux, the web, iOS and Android.[^26] Pick by platform and by whether you need a vendor-run cloud.",
    },
    {
      question: "Vibe Kanban or Conductor for parallel Claude Code agents?",
      answer:
        "Vibe Kanban's site says it is sunsetting and will continue as a community-maintained open-source project, while Conductor is still shipping releases.[^39][^13]",
    },
    {
      question: "Can I keep using my Claude and ChatGPT plans?",
      answer:
        "Yes, in both. Conductor uses the sign-ins already saved on your machine or an API key, and Omnyo runs your agents on the subscriptions or API keys you already have.[^2][^21]",
    },
  ],
  sources: [
    {
      label: "Conductor: Harnesses overview",
      url: "https://www.conductor.build/docs/reference/harnesses",
    },
    { label: "Conductor: FAQ", url: "https://www.conductor.build/docs/faq" },
    {
      label: "Conductor: Install",
      url: "https://www.conductor.build/docs/installation",
    },
    { label: "Conductor: homepage", url: "https://www.conductor.build/" },
    {
      label: "Conductor: What is Conductor Cloud?",
      url: "https://www.conductor.build/docs/cloud",
    },
    {
      label: "Conductor: Cloud FAQ",
      url: "https://www.conductor.build/docs/cloud/faq",
    },
    {
      label: "Conductor: Multiplayer",
      url: "https://www.conductor.build/docs/cloud/collaboration",
    },
    {
      label: "Conductor: Remote Control",
      url: "https://www.conductor.build/docs/reference/remote-control",
    },
    {
      label: "Conductor: Terms of service",
      url: "https://www.conductor.build/terms",
    },
    {
      label: "Conductor: 0.93.0, Conductor is joining Meta",
      url: "https://www.conductor.build/changelog/0.93.0-conductor-is-joining-meta",
    },
    {
      label: "Conductor: 0.94.2, Conductor is back",
      url: "https://www.conductor.build/changelog/0.94.2-conductor-is-back",
    },
    {
      label: "Conductor: announcement",
      url: "https://www.conductor.build/announcement",
    },
    {
      label: "Conductor: changelog",
      url: "https://www.conductor.build/changelog",
    },
    {
      label: "Conductor: 0.95.0, Agents that manage your local workspaces",
      url: "https://www.conductor.build/changelog/0.95.0-agents-that-manage-your-local-workspaces",
    },
    {
      label: "Conductor: llms.txt docs index",
      url: "https://www.conductor.build/llms.txt",
    },
    {
      label: "Omnyo: Free and open source",
      url: "https://omnyohq.com/features/open-source",
    },
    {
      label: "Omnyo: Claude Code GUI",
      url: "https://omnyohq.com/features/claude-code-gui",
    },
    {
      label: "Omnyo: Parallel agents",
      url: "https://omnyohq.com/features/parallel-agents",
    },
    {
      label: "Omnyo: Remote control from your phone",
      url: "https://omnyohq.com/features/mobile-remote-control",
    },
    {
      label: "Omnyo: Automations",
      url: "https://omnyohq.com/features/automations",
    },
    {
      label: "Omnyo: Switch from Conductor",
      url: "https://omnyohq.com/guides/switch-from-conductor",
    },
    {
      label: "Omnyo: Codex vs Claude Code",
      url: "https://omnyohq.com/compare/codex-vs-claude-code",
    },
    { label: "Omnyo: homepage", url: "https://omnyohq.com/" },
    { label: "Omnyo on GitHub", url: "https://github.com/alexburlis/omnyo" },
    {
      label: "Omnyo releases on GitHub",
      url: "https://github.com/alexburlis/omnyo/releases",
    },
    { label: "T3 Code: llms.txt", url: "https://t3.codes/llms.txt" },
    { label: "Paradev: homepage", url: "https://paradev.com/" },
    { label: "Paradev: pricing", url: "https://paradev.com/pricing" },
    { label: "Emdash Classic", url: "https://emdash.com/classic" },
    { label: "Emdash: homepage", url: "https://emdash.com/" },
    {
      label: "Emdash on GitHub",
      url: "https://github.com/generalaction/emdash",
    },
    { label: "Orca: homepage", url: "https://orca.dev/" },
    { label: "Paseo: homepage", url: "https://paseo.sh/" },
    { label: "Nimbalyst: homepage", url: "https://nimbalyst.com/" },
    { label: "Pane: homepage", url: "https://runpane.com/" },
    { label: "Happy: homepage", url: "https://happy.engineering/" },
    { label: "Happy on GitHub", url: "https://github.com/slopus/happy" },
    { label: "cmux: homepage", url: "https://cmux.com/" },
    { label: "Vibe Kanban: homepage", url: "https://www.vibekanban.com/" },
    {
      label: "Anthropic: Claude Code on desktop",
      url: "https://code.claude.com/docs/en/desktop",
    },
  ],
  relatedFeatures: ["parallel-agents", "mobile-remote-control", "open-source"],
  relatedGuides: [
    { slug: "switch-from-conductor", label: "Switch from Conductor" },
  ],
};
