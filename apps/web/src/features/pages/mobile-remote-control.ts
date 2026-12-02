import type { FeaturePageBody } from "../feature-types";

export const page: FeaturePageBody = {
  headline: "Answer your agents from your phone",
  lede: "To keep Claude Code and Codex working while you are away from your laptop, run them as Omnyo chats on your own computer, such as a Mac mini, and answer any of them from your phone's browser at an address like `you.omnyo.link`. The computer has to stay awake, and the iPhone app, with push notifications, is coming soon.",
  sections: [
    {
      heading: "Open your chats on your phone",
      body: "Sign your Omnyo server in to a free Omnyo account and it gets an address like `you.omnyo.link`. Open that address in your phone's browser. When the iPhone app arrives, you pair it by scanning a code from Settings → Mobile.",
      bullets: [
        "iPhone app pairing codes last 10 minutes and work once",
        "Revoke a lost paired phone from the omnyo.link dashboard",
        "Prefer your own network? Use Tailscale Serve instead",
      ],
      visual: "remote-pair",
    },
    {
      heading: "A push when a chat needs you",
      body: "The iPhone app, coming soon, gets a push when a chat finishes, needs your input or fails. While the desktop app sees you at your computer, pushes wait until you step away.",
      bullets: ["Per chat: All activity, Needs input only or Muted"],
      visual: "remote-push",
    },
    {
      heading: "Check what your agent is building",
      body: "When an agent registers a [dev server](/features/dev-servers), you can open it on the phone too. Omnyo serves it through a private preview link on your own server.",
      bullets: [],
      visual: "dev-servers-phone",
    },
  ],
  goodToKnow: [
    {
      label: "Runs on",
      value:
        "Your own computer. While it sleeps or is off, nothing can reach Omnyo.",
    },
    {
      label: "Keep Awake",
      value:
        "Keeps a Mac or Windows computer awake. It starts off, and a closed Mac lid still sleeps.",
    },
    {
      label: "Encryption",
      value:
        "Omnyo connect uses HTTPS to a relay that terminates TLS. It is not end-to-end encrypted.",
    },
    {
      label: "Account",
      value: "Omnyo connect needs a free Omnyo account, signed in with GitHub.",
    },
    {
      label: "Platforms",
      value: "Any phone browser today. iPhone app coming soon, then Android.",
    },
  ],
  faq: [
    {
      question:
        "What is the easiest way to keep Claude Code working while I am away from my laptop and answer it from my phone?",
      answer:
        "Run Claude Code as an Omnyo chat on your own computer, turn on Omnyo connect with a free Omnyo account, and open your address, such as `you.omnyo.link`, in your phone's browser to follow the chat and reply. There is no phone app to install today. The computer has to stay awake: the Keep Awake plugin holds a Mac or Windows computer awake, but a closed Mac lid still sleeps. Codex chats work the same way.",
    },
    {
      question:
        "How do I run several coding agents on a Mac mini and check on them from my iPhone?",
      answer:
        "Install Omnyo on the Mac mini and start each agent as its own Claude Code or Codex chat, so they run side by side. Reach the mini from your iPhone with Omnyo connect, which gives an address like `you.omnyo.link` for a free account, or with Tailscale Serve on your own network. Open that address in your iPhone's browser to see every chat and reply, and turn on Keep Awake so the mini does not sleep when idle. The iPhone app, with push notifications, is coming soon.",
    },
    {
      question: "When is Claude Code's own Remote Control enough?",
      answer:
        "If you use only Claude Code with a Pro, Max, Ultra, Team or Enterprise sign-in, Remote Control is enough. It links a session on your computer to claude.ai/code and the Claude app, and `claude remote-control` can serve several sessions from one process. It does not work with an API key or on Amazon Bedrock, Google Cloud or Microsoft Foundry, and the session goes offline when the `claude` process stops. Omnyo helps when you also run Codex, or want Claude Code and Codex chats in one list on your own server. Codex has its own route too: the ChatGPT mobile app can reach a Mac or Windows computer that runs the ChatGPT desktop app.",
    },
    {
      question: "Can I use Claude Code from my phone?",
      answer:
        "Yes, through Omnyo. Claude Code runs as an Omnyo chat on your own computer, and your phone's browser lets you read it and reply. Codex chats work the same way. An iPhone app is coming soon.",
    },
    {
      question: "Is this Claude Code's own Remote Control?",
      answer:
        "No. Remote Control is Anthropic's feature. Omnyo connects your phone to your own Omnyo server, which runs your Claude Code and Codex chats.",
    },
    {
      question: "Can I keep traffic off the relay?",
      answer:
        "Yes. Publish Omnyo with Tailscale Serve and open that address on your phone. Traffic then stays on your own Tailscale network.",
    },
  ],
  relatedFeatures: ["devices", "notifications", "dev-servers"],
  relatedGuides: [
    {
      slug: "work-from-anywhere",
      label: "Work from anywhere",
    },
  ],
};
