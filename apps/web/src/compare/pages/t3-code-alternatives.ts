import type { ComparisonBody } from "../comparison-types";

export const page: ComparisonBody = {
  headline: "T3 Code alternatives, and how Omnyo compares",
  lede: "T3 Code is free and MIT-licensed, runs Claude Code, Codex and many other agents, and has apps for macOS, Windows, Linux, the web, iOS and Android, so it is hard to beat on platforms.[^1][^3][^4] If you want something different, Omnyo is a free, MIT-licensed alternative that keeps one server for all your computers and runs Claude Code and Codex on your own subscriptions; its public download today is a Mac app for Apple silicon, and its Windows, iPhone and Android apps are coming soon.[^21][^22][^23] Orca and Paseo are other free, open-source options with desktop and phone apps, Conductor adds cloud sandboxes on a Mac, and Paradev sells cloud workspaces at published prices.[^16][^17][^18][^11][^13][^20]",
  points: [
    {
      title: "T3 Code is free, open source and on every platform",
      body: 'T3 Code\'s FAQ answers "How much does T3 Code cost?" with "Nothing. You pay your own model/agent providers."[^5] Its source is MIT-licensed, and it has desktop builds for macOS, Windows and Linux, a web app, and iOS and Android apps.[^4][^2][^3]',
    },
    {
      title: "The differences are phone apps, relays and how machines connect",
      body: "T3 Code has native iOS and Android apps, and its push notifications go through a T3 Connect account.[^5][^7] Omnyo works in any phone browser today, with no phone push until its iPhone app arrives, and one Omnyo server keeps the chats from every computer that joins it.[^25][^28][^26]",
    },
    {
      title: "Several free alternatives cover the same job",
      body: "Orca (MIT) and Paseo (Apache 2.0) are free, run several coding agents side by side, and have desktop and phone apps.[^16][^17][^18] Conductor is free too but runs only on macOS, and Paradev charges for its mobile app and cloud workspaces.[^12][^11][^20]",
    },
  ],
  tablesHeading: "T3 Code and Omnyo side by side",
  tablesLede:
    "Same criteria for both, checked on 2 December 2026. Where a project does not publish something, the cell says so.",
  tables: [
    {
      heading: "Agents and where they run",
      rows: [
        {
          label: "Supported agents",
          left: "Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx and any ACP agent.[^4]",
          right:
            "Claude Code and Codex are on by default. Pi and ACP agents such as Cursor and opencode come bundled but switched off, and each needs its own CLI.[^23]",
        },
        {
          label: "Who runs the agents",
          left: 'The agent CLIs on your machine, signed in with your own credentials. "T3 Code doesn\'t resell tokens."[^1][^4]',
          right:
            "The Claude Code and Codex CLIs installed on your machine, signed in with your own account. Omnyo runs no AI service and resells no tokens.[^23][^27]",
        },
        {
          label: "Where agents run",
          left: "Wherever you start the T3 Code server: a desktop, a server or a VPS. The host must stay on while you work.[^5][^6]",
          right:
            "On your own computers. One of them hosts the Omnyo server and keeps your chats; other Mac, Windows or Linux computers join it to run agents. Nothing runs while the server is asleep.[^26][^23]",
        },
        {
          label: "Isolation per task",
          left: '"Every agent thread writes to its own branch," and a checked-in `t3.json` can run a script when a new worktree is created.[^1][^10]',
          right:
            "Each chat can start in its own Git worktree and branch. Omnyo copies files listed in `.worktreeinclude`, such as `.env`, then runs `.omnyo-env-setup.sh`.[^24]",
        },
      ],
    },
    {
      heading: "Platforms, price and licence",
      rows: [
        {
          label: "Desktop platforms",
          left: "macOS (Apple silicon, with a separate Intel build), Windows 10 and 11, and Linux as a .deb or AppImage on x86_64 and ARM64.[^2][^9]",
          right:
            'A Mac app for Apple silicon on macOS 13 or later, from the GitHub release "Omnyo for macOS". The Windows app is coming soon.[^22][^23]',
        },
        {
          label: "Web and phone",
          left: "A web app at app.t3.codes, plus an iPhone and iPad app on the App Store and an Android app on Google Play.[^3][^2]",
          right:
            "A web UI that any browser, including a phone's, opens from your own Omnyo server. iPhone, iPad and Android apps are coming soon.[^25][^23]",
        },
        {
          label: "Install channels",
          left: "Homebrew, winget, Scoop, the AUR and Nix, a one-line install script, or `npx t3@latest` to try it without installing.[^9][^2]",
          right:
            "The Mac app from GitHub. Other computers join with a one-line command from Settings → Machines, and you can also run Omnyo from source.[^22][^26][^21]",
        },
        {
          label: "Price",
          left: "Free. T3 Connect is free for up to 3 host machines per account; a paid T3 Chat Pro or Premier account raises that to 10 or 100. The docs list no prices for those plans.[^5][^6]",
          right:
            "Free, with no Omnyo subscription. The optional Omnyo account for remote access is free too.[^23][^25]",
        },
        {
          label: "Licence and source",
          left: "MIT for the source code. The licence does not cover the T3 Code name or logos, so forks need their own branding.[^5][^4]",
          right: "MIT, with the source on GitHub.[^21]",
        },
      ],
    },
    {
      heading: "Remote access, alerts and data",
      rows: [
        {
          label: "Remote access",
          left: "T3 Connect links your host to your other devices without port forwarding: traffic goes over a Cloudflare tunnel from `cloudflared` on your host, and T3's relay sets up the link without proxying your sessions. You can also connect over your local network, Tailscale or SSH.[^5][^6]",
          right:
            "Omnyo connect gives your server an address like you.omnyo.link through a relay that terminates TLS, so it is not end-to-end encrypted. Tailscale Serve keeps traffic on your own network instead.[^27][^25]",
        },
        {
          label: "Account needed",
          left: "None for T3 Code itself; it needs one agent that is installed and signed in. T3 Connect, and the phone pushes that depend on it, need a T3 Connect sign-in on each device.[^4][^6][^7]",
          right:
            "None on your own machines. A free Omnyo account is needed only for Omnyo connect.[^27][^25]",
        },
        {
          label: "Notifications",
          left: "Phone pushes when an agent finishes, errors or needs approval or input, with live progress on iOS and Android and an iOS widget. They need T3 Connect on phone and host; direct and Tailscale connections alone do not deliver them.[^7]",
          right:
            "Mac desktop notifications and alerts in an open browser tab. Phone push needs the iPhone app, which is coming soon, and there is no web push.[^28]",
        },
        {
          label: "Usage data",
          left: "Code and prompts go straight to your provider. T3 Code sends product usage events such as provider, model and token counts, which you turn off with `T3CODE_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1`.[^5][^8]",
          right:
            "Chats stay on your own computer and your AI provider processes your prompts. Updated builds can send one identifier-free weekly activity count, which you can turn off; product analytics stays off until you allow it, and crash reports have their own control.[^27][^33]",
        },
      ],
    },
  ],
  sections: [
    {
      heading: "Conductor vs T3 Code",
      paragraphs: [
        "Both are free apps that run Claude Code and Codex in parallel. They differ on platforms, source and cloud, read from each project's own pages on 2 December 2026.",
      ],
      bullets: [
        'Platforms: Conductor "is not available for Windows or Linux yet", and its remote-control docs name only an iOS app.[^11][^14] T3 Code runs on macOS, Windows, Linux and the web, with iOS and Android apps.[^2][^3]',
        'Source: T3 Code is MIT-licensed.[^4] Conductor is not open source, and its terms say "Conductor reserves all rights not expressly granted to Customer".[^15]',
        "Agents: Conductor runs Claude Code, Codex, Cursor and OpenCode.[^12] T3 Code lists those four plus Grok Build, Antigravity, Kiro, Pi and any ACP agent.[^4]",
        "Cloud: Conductor runs cloud workspaces in sandboxes it manages, on Pro, Teams and Enterprise plans.[^13] T3 Code runs agents wherever you start its server, including your own server or VPS.[^5]",
        "Phone access: Conductor's remote control is experimental and end-to-end encrypted, and it needs Conductor open on an awake Mac.[^14] T3 Code's phone apps also need the host on, and T3 Connect carries traffic over a Cloudflare tunnel that T3's relay sets up without proxying your sessions.[^5][^6]",
      ],
      visual: null,
    },
    {
      heading: "Other T3 Code alternatives",
      paragraphs: [
        "Each line uses the project's own page, read on 2 December 2026.",
      ],
      bullets: [
        'Orca: a free, MIT-licensed "agent IDE" from Stably AI for macOS (Apple silicon and Intel), Windows x64 and ARM64, and Linux. It runs Claude Code, Codex and other agent CLIs in parallel, each in its own worktree, works with remote servers and SSH hosts, and has iOS and Android companion apps.[^16]',
        'Paseo: free and open source under Apache 2.0. It runs Claude Code, Codex, OpenCode, Pi, Cursor and other agents, with desktop builds for macOS, Windows and Linux, a web app, and native iOS and Android apps.[^17][^18] Its hosted relay is "end-to-end encrypted, Paseo can\'t read your traffic", and it says "No telemetry, tracking, or forced login."[^17]',
        "Conductor: a free Mac app that runs Claude Code, Codex, Cursor and OpenCode, with cloud workspaces on paid plans and an iOS app for remote control.[^12][^13][^14] Pick it if you work only on a Mac and want agents to keep running in the cloud.",
        "Paradev (formerly Superset): an MIT-licensed, local-first workspace for Claude Code, Codex and other CLI agents. The desktop app runs on macOS and Linux, and Windows is not yet available.[^19] The free plan covers local workspaces. Pro, which adds the phone apps and remote access, is $16 per user a month billed yearly ($20 monthly), and Team, which adds 150 cloud hours per seat a month, is $54 billed yearly ($60 monthly).[^20]",
      ],
      visual: null,
    },
    {
      heading: "What is the same in T3 Code and Omnyo",
      paragraphs: [],
      bullets: [
        "Both are free and MIT-licensed.[^4][^21]",
        "Both run Claude Code and Codex with the subscriptions you already have, and neither resells tokens.[^1][^27]",
        "Both can give each task its own Git worktree and run a setup script when it is created.[^10][^24]",
        "Both keep agents on a computer you choose, and both need that computer to stay on.[^6][^26]",
        "Both offer Tailscale as a way to reach that computer from elsewhere.[^6][^25]",
        "Both let you follow chats from a phone browser: T3 Code through its web app, Omnyo through your own server's address.[^6][^25]",
        "Both can run tasks on a schedule.[^32][^30]",
      ],
      visual: null,
    },
    {
      heading: "What Omnyo does not do yet",
      paragraphs: [],
      bullets: [
        "Its only public download is the Mac app for Apple silicon (macOS 13 or later). Windows, iPhone, iPad and Android apps are coming soon.[^22][^23]",
        "It cannot push notifications to a phone yet; that comes with the iPhone app.[^28]",
        "It runs fewer agents than T3 Code out of the box: Claude Code and Codex are on, and Pi and ACP agents must be switched on.[^23][^4]",
      ],
      visual: null,
    },
  ],
  picksHeading: "Which one fits you",
  picks: [
    {
      heading: "Pick T3 Code if",
      items: [
        "You need a desktop app on Windows, Linux or an Intel Mac today.[^2]",
        "You want native iOS and Android apps with push notifications and live progress, plus an iOS home-screen widget.[^7]",
        "You want the widest agent list, including Grok Build, Antigravity, Kiro and any ACP agent.[^4]",
        "You install apps with Homebrew, winget, Scoop, the AUR or Nix.[^9]",
      ],
    },
    {
      heading: "Pick another alternative if",
      items: [
        "You want a free, open-source app on every desktop platform and both phones, with an end-to-end encrypted relay and no forced login: Paseo.[^17][^18]",
        "You want an MIT-licensed agent IDE on Windows ARM64 as well as macOS and Linux, with remote servers and SSH hosts: Orca.[^16]",
        "You want agents to keep running in vendor-run cloud sandboxes: Conductor on its paid plans, or Paradev's Team plan with published prices.[^13][^20]",
      ],
    },
    {
      heading: "Pick Omnyo if",
      items: [
        "You want one server that keeps every chat while your other Mac, Windows and Linux computers join it to run agents.[^26]",
        "You want to bring over recent chats from Cursor, opencode, Grok Build or Hermes Agent as well as Claude Code, Codex and Pi, and continue them with the agent that started them.[^29]",
      ],
    },
  ],
  together: {
    heading: "Move a T3 Code task to Omnyo",
    heroLink: "Move a task to Omnyo",
    lede: "Omnyo is a free, MIT-licensed app that runs Claude Code and Codex side by side on your own computers, signed in with your own subscriptions. You can try it while T3 Code keeps working. Omnyo began as a fork of [bb](https://github.com/get-bb/bb) and is developed separately.",
    visual: "app-split",
    sections: [
      {
        heading: "Bring one task over",
        paragraphs: [
          "Open Omnyo, add the repo, start a new chat in the worktree T3 Code used, and paste the prompt from [the switch guide](/guides/switch-from-t3-code). Your agent finds the old Claude Code, Codex or OpenCode conversation on this computer, writes a handoff and keeps going. Omnyo does not move or change anything in T3 Code.[^31]",
        ],
        bullets: [],
        visual: "worktrees",
      },
      {
        heading: "Bring your setup",
        paragraphs: [
          "Move the script that `t3.json` runs when a worktree is created into a `.omnyo-env-setup.sh` at the repo root, list files like `.env` in a `.worktreeinclude`, and commit both.[^10][^24] See [parallel agents](/features/parallel-agents).",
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
      question: "What are the best T3 Code alternatives?",
      answer:
        "It depends on what you need beyond T3 Code. Paseo and Orca are free and open source with desktop and phone apps.[^17][^16] Conductor is a free Mac app with paid cloud workspaces.[^12][^13] Paradev sells cloud workspaces at published prices.[^20] Omnyo is free and MIT-licensed, keeps one server for all your computers, and has a Mac app today, with Windows and phone apps coming soon.[^21][^23]",
    },
    {
      question: "Is T3 Code free?",
      answer:
        "Yes. T3 Code costs nothing and you pay your own model providers. T3 Connect, its remote-access service, is free for up to 3 host machines per account; more machines need a paid T3 Chat account.[^5]",
    },
    {
      question: "Conductor vs T3 Code: which should I use?",
      answer:
        "Conductor runs only on macOS, is not open source, and offers cloud workspaces on paid plans.[^11][^15][^13] T3 Code is MIT-licensed and runs on macOS, Windows, Linux, the web, iOS and Android.[^4][^2][^3] Pick Conductor for vendor-run cloud sandboxes on a Mac, and T3 Code for platforms and open source.",
    },
    {
      question: "Does T3 Code work on Windows and Linux?",
      answer:
        "Yes. T3 Code has desktop builds for Windows 10 and 11 and for Linux as a .deb or AppImage.[^2] Omnyo's Windows app is coming soon, though Windows and Linux computers can already join an Omnyo server to run agents.[^23][^26]",
    },
    {
      question: "What is the difference between Omnyo and T3 Code?",
      answer:
        "Both are free and MIT-licensed. T3 Code supports more agents and has desktop apps for all three systems plus native phone apps with push notifications through T3 Connect.[^4][^2][^7] Omnyo runs Claude Code and Codex on your own computers through one server that keeps every chat, and today ships a Mac app and a web UI for any browser.[^26][^22][^25]",
    },
    {
      question: "Can I keep using my Claude and ChatGPT plans?",
      answer:
        "Yes, in both. T3 Code uses the credentials you already have and does not resell tokens, and Omnyo runs your agents on your own subscriptions and resells no tokens.[^1][^27]",
    },
  ],
  sources: [
    { label: "T3 Code: homepage", url: "https://t3.codes/" },
    { label: "T3 Code: download", url: "https://t3.codes/download" },
    { label: "T3 Code: llms.txt", url: "https://t3.codes/llms.txt" },
    { label: "T3 Code on GitHub", url: "https://github.com/pingdotgg/t3code" },
    {
      label: "T3 Code: FAQ",
      url: "https://github.com/pingdotgg/t3code/blob/main/docs/user/faq.md",
    },
    {
      label: "T3 Code: Remote access",
      url: "https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md",
    },
    {
      label: "T3 Code: Mobile notifications",
      url: "https://github.com/pingdotgg/t3code/blob/main/docs/user/mobile-notifications.md",
    },
    {
      label: "T3 Code: Telemetry",
      url: "https://github.com/pingdotgg/t3code/blob/main/docs/user/telemetry.md",
    },
    {
      label: "T3 Code: Install",
      url: "https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md",
    },
    {
      label: "T3 Code: t3.json",
      url: "https://github.com/pingdotgg/t3code/blob/main/docs/user/t3-json.md",
    },
    {
      label: "Conductor: Install",
      url: "https://www.conductor.build/docs/installation",
    },
    {
      label: "Conductor: Harnesses overview",
      url: "https://www.conductor.build/docs/reference/harnesses",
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
      label: "Conductor: Terms of service",
      url: "https://www.conductor.build/terms",
    },
    { label: "Orca: homepage", url: "https://orca.dev/" },
    { label: "Paseo: homepage", url: "https://paseo.sh/" },
    { label: "Paseo: download", url: "https://paseo.sh/download" },
    { label: "Paradev: homepage", url: "https://paradev.com/" },
    { label: "Paradev: pricing", url: "https://paradev.com/pricing" },
    { label: "Omnyo on GitHub", url: "https://github.com/alexburlis/omnyo" },
    {
      label: "Omnyo for macOS on GitHub",
      url: "https://github.com/alexburlis/omnyo/releases/tag/macos",
    },
    {
      label: "Omnyo: Free and open source",
      url: "https://omnyohq.com/features/open-source",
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
      label: "Omnyo: Every device",
      url: "https://omnyohq.com/features/devices",
    },
    { label: "Omnyo: Privacy", url: "https://omnyohq.com/features/privacy" },
    {
      label: "Omnyo: Notifications",
      url: "https://omnyohq.com/features/notifications",
    },
    {
      label: "Omnyo: Chat import",
      url: "https://omnyohq.com/features/chat-import",
    },
    {
      label: "Omnyo: Automations",
      url: "https://omnyohq.com/features/automations",
    },
    {
      label: "Omnyo: Switch from T3 Code",
      url: "https://omnyohq.com/guides/switch-from-t3-code",
    },
    {
      label: "T3 Code: Project settings (scheduled tasks)",
      url: "https://github.com/pingdotgg/t3code/blob/main/docs/user/project-settings.md",
    },
    { label: "Omnyo: Privacy policy", url: "https://omnyohq.com/privacy" },
  ],
  relatedFeatures: ["parallel-agents", "mobile-remote-control", "open-source"],
  relatedGuides: [
    { slug: "switch-from-t3-code", label: "Switch from T3 Code" },
  ],
};
