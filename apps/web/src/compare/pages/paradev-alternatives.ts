import type { ComparisonBody } from "../comparison-types";

export const page: ComparisonBody = {
  headline: "Paradev alternatives, and how Omnyo compares",
  lede: "Paradev, formerly called Superset, is an MIT-licensed desktop workspace that runs many coding agents at once, each in its own Git worktree. Its Free plan covers local workspaces, and its phone apps, remote access and cloud workspaces come with paid plans.[^1][^2] If you want a free, open-source alternative that runs Claude Code and Codex on your own computers, Omnyo is one: it is MIT-licensed, has no paid plan, needs no Omnyo account on your own machines, and its public download today is for Macs with Apple silicon.[^9][^10] If you need Windows today, T3 Code, Orca and Emdash Classic list Windows builds; Paradev does not yet, and Omnyo's Windows app is coming soon.[^20][^21][^22][^4][^11]",
  points: [
    {
      title: "Paradev is Superset, renamed",
      body: 'Paradev\'s homepage calls it "Paradev (formerly Superset)", and its README says "Paradev was previously named Superset, so the command is still `superset`".[^1][^3] It is unrelated to Apache Superset, the business-intelligence tool.[^1]',
    },
    {
      title: "Paradev's phone and remote access are paid; Omnyo's are free",
      body: "Paradev's Free plan covers one user with local workspaces, the desktop app and the CLI. The mobile app, remote access and automations start with Pro, at $16 per user a month billed yearly.[^2] Omnyo has no Omnyo subscription or paid plan, and you follow your chats from any phone browser at no cost.[^9][^13]",
    },
    {
      title: "Paradev offers cloud workspaces; Omnyo stays on your computers",
      body: "Paradev's Team and Ultra plans add workspaces that run in the cloud without keeping your own computer connected.[^1][^2] Omnyo runs agents only on computers you own, and the one that hosts the Omnyo server must stay awake.[^11][^14]",
    },
  ],
  tablesHeading: "Paradev and Omnyo side by side",
  tablesLede:
    "Same criteria for both, checked on 2 December 2026. Where a project does not publish something, the cell says so.",
  tables: [
    {
      heading: "Agents and where they run",
      rows: [
        {
          label: "Your AI plans",
          left: "You bring your own agent accounts or API keys on every plan. Paradev never proxies model calls, and your provider bills you directly.[^2][^5]",
          right:
            "Omnyo uses the Claude Code and Codex sign-ins already on your machine, and Codex also works with an OpenAI API key. Omnyo sells no AI service.[^9][^11]",
        },
        {
          label: "Supported agents",
          left: "Any CLI coding agent. The README names Claude Code, Codex, OpenCode, Gemini CLI and Cursor Agent among about 20 built-in agents, and you can add others.[^3]",
          right:
            "Claude Code and Codex are on by default. Pi and ACP agents such as Cursor and opencode come bundled but switched off, and each needs its own CLI.[^11]",
        },
        {
          label: "Isolation per task",
          left: 'Each task runs in its own Git worktree and branch. Paradev notes that "Worktrees do not sandbox processes".[^1][^3]',
          right: "Each chat can start in its own Git worktree and branch.[^12]",
        },
        {
          label: "Setup for each worktree",
          left: "A setup script runs in each new workspace. New repos keep their config in `.paradev/config.json`, and Paradev still reads an older `.superset/` folder.[^3][^8][^5]",
          right:
            "Omnyo copies the untracked files listed in `.worktreeinclude`, such as `.env`, then runs `.omnyo-env-setup.sh`.[^12]",
        },
        {
          label: "Where agents run",
          left: "On your Mac, on another machine you add as a host through the Paradev relay (Pro), or in cloud workspaces (Team and Ultra).[^1][^2]",
          right:
            "On your own computers. One of them is the server and keeps your chats; other Mac, Windows or Linux machines can join it to run agents.[^14]",
        },
      ],
    },
    {
      heading: "Platforms, price and access",
      rows: [
        {
          label: "Desktop platforms",
          left: 'macOS on Apple silicon or Intel. A Linux x64 AppImage ships with each release but is experimental, and "Windows is not yet available".[^4][^7]',
          right:
            "A Mac app for Apple silicon on macOS 13 or later, and any browser, which opens the app from your own Omnyo server. The Windows app is coming soon.[^10][^11]",
        },
        {
          label: "Price",
          left: "Free for one user with local workspaces. Pro is $16 per user a month billed yearly ($20 monthly), Team is $54 per user a month billed yearly ($60 monthly), Ultra is $200 per user a month, and Enterprise is custom.[^2]",
          right:
            "Free, with no Omnyo subscription. Your agents run on the plans or API keys you already have.[^9][^11]",
        },
        {
          label: "Licence and source",
          left: 'MIT, with the source on GitHub. The README says "You can inspect, modify, and self-host it."[^3]',
          right: "MIT, with the source on GitHub.[^9]",
        },
        {
          label: "Account needed",
          left: "The install guide does not say whether local work needs a Paradev account; Paradev sign-in uses GitHub or Google. Remote access and the phone apps need the same Paradev account and organization on every device.[^4][^5][^6]",
          right:
            "None on your own machines. A free Omnyo account, signed in with GitHub, is needed only for Omnyo connect, the optional remote-access route.[^11][^13]",
        },
        {
          label: "Phone access",
          left: "Native apps for iPhone, iPad and Android, on Pro and above.[^1][^2]",
          right:
            "Any phone browser, through Omnyo connect or your own Tailscale Serve address. An iPhone app is coming soon, then Android.[^13]",
        },
        {
          label: "Remote access",
          left: 'Through the Paradev relay, on Pro and above. The docs do not say whether relay traffic is end-to-end encrypted, and they ask you to "Keep the computer awake, online, and running Paradev".[^2][^6]',
          right:
            "Omnyo connect gives your server an address like you.omnyo.link through a relay that terminates TLS, so it is not end-to-end encrypted. Tailscale Serve keeps traffic on your own network. The server must stay awake.[^13][^14][^11]",
        },
        {
          label: "Notifications",
          left: 'Paradev says "Push notifications are coming". The iPhone Lock Screen Live Activity updates only while the app is open.[^1]',
          right:
            "Mac desktop notifications and alerts in a browser tab today. Phone push needs the iPhone app, which is coming soon.[^15]",
        },
      ],
    },
    {
      heading: "Cloud, servers and control",
      rows: [
        {
          label: "Cloud workspaces",
          left: "On Team, with 150 hours per seat a month and 5 cloud environments, and on Ultra, with 500 hours and 10 environments.[^2] The homepage does not name the cloud provider.[^1]",
          right:
            "Not included. The optional Modal plugin needs your own Modal account.[^12]",
        },
        {
          label: "Your own machines as hosts",
          left: "Yes, on Pro: add another machine as a host through the Paradev relay. A headless host runs `paradev start --daemon`.[^1][^6]",
          right:
            "Yes. The Omnyo server runs on a computer you own, and other computers you own join it to run agents.[^14]",
        },
        {
          label: "Team features",
          left: "Pro adds team collaboration and Linear and Slack integrations. Enterprise adds SAML SSO, SCIM, audit logs and a SOC 2 Type II report.[^2]",
          right:
            "No team plan or paid tier. Omnyo is self-hosted on your own computers.[^9][^14]",
        },
        {
          label: "Scripting",
          left: "A CLI, a TypeScript SDK and an MCP server.[^1]",
          right:
            "The `omnyo` CLI, for example `omnyo thread spawn --new-environment worktree`.[^12]",
        },
      ],
    },
  ],
  sections: [
    {
      heading: "Paradev, Superset and Apache Superset",
      paragraphs: [
        "Only what Paradev's own pages say, read on 2 December 2026.",
      ],
      bullets: [
        'Paradev\'s homepage names the product "Paradev (formerly Superset)", and the README says the CLI command is still `superset`.[^1][^3]',
        "The FAQ says an updated app, CLI or host moves its folder from `~/.superset` to `~/.paradev` the first time it starts, and leaves a link so old paths keep working.[^5]",
        "A repo's existing `.superset/` config still works; new repos get `.paradev/`.[^5]",
        "Paradev is unrelated to Apache Superset, the business-intelligence tool.[^1]",
        "Paradev is still shipping: desktop release 2.0.13 came out on 30 November 2026, with Mac builds for Apple silicon and Intel and a Linux AppImage.[^7]",
      ],
      visual: null,
    },
    {
      heading: "What is the same in both",
      paragraphs: [],
      bullets: [
        "Both are MIT-licensed, with the source on GitHub.[^3][^9]",
        "Both run Claude Code and Codex on the plans or API keys you already have, and neither resells model usage.[^2][^5][^9]",
        "Both can give each task its own Git worktree and branch.[^1][^12]",
        "In both, remote access needs the host computer to stay awake.[^6][^11]",
        "Neither sends phone push notifications today.[^1][^15]",
      ],
      visual: null,
    },
    {
      heading: "Other Paradev alternatives",
      paragraphs: [
        "Each line uses the project's own page, read on 2 December 2026.",
      ],
      bullets: [
        'Conductor: a free Mac app that runs Claude Code, Codex, Cursor and OpenCode in isolated workspaces, and does not bill or resell model usage.[^17] It "is not available for Windows or Linux yet".[^18] Its cloud workspaces run in Vercel sandboxes in us-east-1 on Pro, Teams or Enterprise plans, with no extra fee "right now".[^19] See [Conductor alternatives](/compare/conductor-alternatives).',
        "T3 Code: a free, MIT-licensed app from T3 Tools Inc. that runs Claude Code, Codex, Grok Build, OpenCode, Antigravity and other agents. It has installers for macOS, Windows and Linux, a web app, and iOS and Android apps.[^20]",
        "Orca: an MIT-licensed app from Stably AI that runs Claude Code, Codex and other agent CLIs in parallel, each in its own worktree. It runs on macOS (Apple silicon and Intel), Windows (x64 and ARM64) and Linux, has iOS and Android companion apps, works on remote servers over SSH, and its bots take jobs from Slack, Linear or GitHub.[^21]",
        "Emdash Classic: an open-source desktop app for macOS, Windows and Linux that runs coding agents in parallel Git worktrees, locally or over SSH. It still gets fixes, but new development has moved to Emdash 2.0.[^22]",
      ],
      visual: null,
    },
    {
      heading: "What Omnyo does not do yet",
      paragraphs: [],
      bullets: [
        "Its only public download is the Mac app for Apple silicon (macOS 13 or later). Windows and iPhone apps are coming soon, then Android.[^10][^11][^13]",
        "It includes no cloud workspaces.[^12]",
        "Phone push notifications wait for the iPhone app.[^15]",
        "The computer that hosts the Omnyo server must stay awake.[^11]",
      ],
      visual: null,
    },
  ],
  picksHeading: "Which one fits you",
  picks: [
    {
      heading: "Pick Paradev if",
      items: [
        "You want cloud workspaces that keep running without your computer, at published prices: Team includes 150 cloud hours per seat a month.[^1][^2]",
        "You want native iPhone, iPad and Android apps today, and a paid Pro plan is fine.[^1][^2]",
        "Your team wants Linear and Slack integrations, or SAML SSO, SCIM and audit logs on Enterprise.[^2]",
        "You want a TypeScript SDK and an MCP server to drive it from code.[^1]",
      ],
    },
    {
      heading: "Pick another alternative if",
      items: [
        "You need Windows today: T3 Code, Orca and Emdash Classic all list Windows builds.[^20][^21][^22]",
        "You want free phone apps: T3 Code is free and has iOS and Android apps.[^20]",
        "You want agents on a remote server over SSH: Orca and Emdash Classic support that.[^21][^22]",
        "You want a Mac app with vendor-run cloud sandboxes and no published cloud price yet: Conductor.[^17][^19]",
      ],
    },
    {
      heading: "Pick Omnyo if",
      items: [
        "You want a free app with no paid tier, whose MIT-licensed source you can read and change.[^9][^11]",
        "You want agents to run on your own Mac, Windows or Linux computers, joined to one self-hosted server you run.[^14]",
        "You want to follow and answer chats from any phone browser at no cost, through Omnyo connect or your own Tailscale address.[^13]",
        "You want the real Claude Code and Codex CLIs, with your own sign-ins.[^16][^9]",
      ],
    },
  ],
  together: {
    heading: "Move a Paradev task to Omnyo",
    heroLink: "Move a task to Omnyo",
    lede: "Omnyo is a free, MIT-licensed app that runs Claude Code and Codex side by side on your own computers, signed in with your own subscriptions. You can try it while Paradev keeps working. Omnyo began as a fork of [bb](https://github.com/get-bb/bb) and is developed separately.[^9]",
    visual: "app-split",
    sections: [
      {
        heading: "Bring one task over",
        paragraphs: [
          "Open Omnyo, add the repo, start a new chat in the worktree Paradev used (Paradev keeps them in `~/.paradev/worktrees/`), and paste the prompt from [the switch guide](/guides/switch-from-superset).[^5] Your agent finds the old Claude Code or Codex conversation on this computer, writes a handoff and keeps going. Omnyo does not move or change anything in Paradev.",
        ],
        bullets: [],
        visual: "worktrees",
      },
      {
        heading: "Bring your setup",
        paragraphs: [
          "Move the setup commands from `.paradev/config.json`, or `.superset/config.json` in older repos, into a `.omnyo-env-setup.sh` at the repo root. List files each worktree needs, such as `.env`, in a `.worktreeinclude`, and commit both. See [parallel agents](/features/parallel-agents).",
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
      question: "Is Paradev the same as Superset?",
      answer:
        'Yes. Paradev\'s homepage calls it "Paradev (formerly Superset)", and its README says the CLI command is still named superset.[^1][^3] Existing Superset folders and repo config keep working after the rename.[^5]',
    },
    {
      question: "Is Paradev related to Apache Superset?",
      answer:
        "No. Paradev says it is unrelated to Apache Superset, the business-intelligence tool.[^1]",
    },
    {
      question: "Is Paradev free?",
      answer:
        "Its Free plan covers one user with local workspaces, the desktop app and the CLI. The mobile app, remote access and automations need Pro, at $16 per user a month billed yearly, and cloud workspaces need Team or Ultra.[^2] The source is MIT-licensed.[^3]",
    },
    {
      question: "Does Paradev work on Windows?",
      answer:
        'Not yet. Its install guide says "Windows is not yet available", and its FAQ says Windows is planned with no date.[^4][^5] T3 Code, Orca and Emdash Classic offer Windows builds.[^20][^21][^22] Omnyo\'s Windows app is coming soon.[^11]',
    },
    {
      question: "Is there a free, open-source alternative to Paradev?",
      answer:
        "Yes. Omnyo, T3 Code and Orca are MIT-licensed, and Emdash Classic is open source.[^9][^20][^21][^22] Omnyo and T3 Code are free to use.[^9][^20]",
    },
    {
      question: "What is the difference between Paradev and Omnyo?",
      answer:
        "Paradev is a Mac app, with an experimental Linux build, that adds paid phone apps, remote access, cloud workspaces and team features on top of a free local plan.[^4][^2] Omnyo is a free, MIT-licensed app that runs your own Claude Code and Codex CLIs on your own computers, with phone access through any browser and no Omnyo account needed on your own machines.[^9][^11][^13]",
    },
    {
      question: "Can I keep using my Claude and ChatGPT plans?",
      answer:
        "Yes, in both. Paradev uses your existing accounts or API keys on every plan, and Omnyo runs your agents on the subscriptions or API keys you already have.[^2][^9]",
    },
  ],
  sources: [
    { label: "Paradev: homepage", url: "https://paradev.com/" },
    { label: "Paradev: pricing", url: "https://paradev.com/pricing" },
    {
      label: "Paradev on GitHub (README and licence)",
      url: "https://github.com/ParadevAI/Paradev",
    },
    { label: "Paradev: Install", url: "https://docs.paradev.com/install" },
    { label: "Paradev: FAQ", url: "https://docs.paradev.com/faq" },
    {
      label: "Paradev: Remote access",
      url: "https://docs.paradev.com/remote-access",
    },
    {
      label: "Paradev Desktop 2.0.13 release on GitHub",
      url: "https://github.com/ParadevAI/Paradev/releases/tag/desktop-v2.0.13",
    },
    {
      label: "Paradev: Your first workspace",
      url: "https://docs.paradev.com/first-workspace",
    },
    { label: "Omnyo on GitHub", url: "https://github.com/alexburlis/omnyo" },
    {
      label: "Omnyo for macOS release on GitHub",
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
      label: "Omnyo: Run agents on all your computers",
      url: "https://omnyohq.com/features/devices",
    },
    {
      label: "Omnyo: Notifications",
      url: "https://omnyohq.com/features/notifications",
    },
    {
      label: "Omnyo: Claude Code GUI",
      url: "https://omnyohq.com/features/claude-code-gui",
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
      label: "Conductor: Cloud FAQ",
      url: "https://www.conductor.build/docs/cloud/faq",
    },
    { label: "T3 Code: llms.txt", url: "https://t3.codes/llms.txt" },
    { label: "Orca: homepage", url: "https://orca.dev/" },
    { label: "Emdash Classic", url: "https://emdash.com/classic" },
  ],
  relatedFeatures: ["parallel-agents", "mobile-remote-control", "open-source"],
  relatedGuides: [
    { slug: "switch-from-superset", label: "Switch from Superset" },
  ],
};
