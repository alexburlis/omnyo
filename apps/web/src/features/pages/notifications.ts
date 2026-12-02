import type { FeaturePageBody } from "../feature-types";

export const page: FeaturePageBody = {
  headline: "Hear when an agent finishes or needs you",
  lede: "Omnyo notifies you when a Claude Code or Codex chat needs your input, finishes or fails, today with Mac desktop notifications and alerts in an open browser tab. Phone push needs the iPhone app, which is coming soon, and Omnyo has no web push.",
  sections: [
    {
      heading: "Your phone stays quiet at your desk",
      body: "With the iPhone app, coming soon, phone pushes wait while the desktop app sees you active. Lock the screen or step away and they go out, minus the chats you already read.",
      bullets: [
        "Active: under 2 minutes idle and the screen unlocked",
        "Unanswered questions still reach your phone",
      ],
      visual: "notifications-away",
    },
    {
      heading: "Choose how loud each chat is",
      body: "Set any chat to All activity, Needs input only or Muted from its menu. Sub-chats start at Needs input only, and a parent's level caps every chat below it.",
      bullets: [],
      visual: "notifications-levels",
    },
    {
      heading: "Sounds instead of banners",
      body: "Chime plays a short sound when a turn starts, completes, waits for an answer, needs approval or fails, and lights up that chat's row. Pick a theme or a sound per event.",
      bullets: ["Themes: Tap, Calm, Glass, Wood and Minimal"],
      visual: "notifications-chime",
    },
  ],
  goodToKnow: [
    {
      label: "Platforms",
      value:
        "Mac desktop notifications and browser tabs today; iPhone push with the iPhone app, coming soon.",
    },
    {
      label: "Needs",
      value:
        "The desktop app, to hold phone pushes once the iPhone app is out. Without it, every push goes out.",
    },
    {
      label: "Finished",
      value:
        "Sent only once the chat and every sub-chat it started have no work left.",
    },
    {
      label: "In the app",
      value:
        "The chat you have open never notifies you. Other chats show a card you can answer.",
    },
    {
      label: "CLI",
      value: "`omnyo push-notifications test` sends a test notification.",
    },
  ],
  faq: [
    {
      question:
        "How do I get a notification on my phone when Claude Code needs my input?",
      answer:
        "Omnyo cannot push to a phone yet. Run Claude Code as an Omnyo chat and you get an alert when it needs your input, as a desktop notification from the Mac app or as an alert in a browser tab that stays open on an HTTPS address with notifications allowed. Phone push arrives with the iPhone app, which is coming soon.",
    },
    {
      question: "When are Claude Code's own phone notifications enough?",
      answer:
        "If you use Claude Code with a Pro, Max, Ultra, Team or Enterprise sign-in, its own phone push is enough: start Remote Control, install the Claude app and turn on Push when actions required in `/config`. A `Notification` hook can also run a command you choose, such as a call to a push service you already use. For Codex, the `notify` setting runs a program when a turn completes, and `tui.notifications` can alert you in the terminal when approval is requested. Omnyo helps when you run both on your own machines and want per-chat alert levels, but its phone push waits for the iPhone app.",
    },
    {
      question: "How do I get notified when Claude Code finishes a task?",
      answer:
        "Run the task in an Omnyo chat. Omnyo notifies you when it finishes, needs input or fails, in the desktop app or a browser tab, and on your iPhone once the iPhone app is out.",
    },
    {
      question: "Do I need the Omnyo app open on my iPhone?",
      answer:
        "The iPhone app is coming soon. Once it is out, pushes arrive with the app closed, and they wait while the desktop app sees you active at your computer.",
    },
    {
      question: "Does an AI decide what reaches me?",
      answer:
        "No. The rules are fixed: chat state, your levels and whether you are at your computer. No model filters your notifications.",
    },
    {
      question: "Can I mute a noisy chat?",
      answer:
        "Yes. Pick Muted in the chat's Notifications menu. Muting a parent chat also quiets the sub-chats below it.",
    },
  ],
  relatedFeatures: ["inbox", "mobile-remote-control", "glance"],
  relatedGuides: [
    {
      slug: "work-from-anywhere",
      label: "Work from anywhere",
    },
  ],
};
