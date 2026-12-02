import type { FeaturePageBody } from "../feature-types";

export const page: FeaturePageBody = {
  headline: "See what's left on every account",
  lede: "Omnyo shows how much of each Claude Code and Codex account's usage allowance is left, and when it resets, in one list in the sidebar, so you do not sign in to each account to check. Account Pooler also moves new chats to the next account when one runs low.",
  sections: [
    {
      heading: "Put your accounts in order",
      body: "Add Claude accounts with a claude.ai sign-in or an API key, and Codex accounts with a ChatGPT sign-in. Chats on every machine then use them one at a time, in the order you drag them into.",
      bullets: [
        "New chats move on at 98% by default",
        "Running chats keep their own account",
        "An API key is a metered fallback and never routes first",
      ],
      visual: "usage-tracking-order",
    },
    {
      heading: "Paused chats pick up after the reset",
      body: "When a chat hits a usage limit, a retry card waits above the composer with the time it will send. It goes just after the reset the provider reports, or you press Send now.",
      bullets: [
        "Overloads retry with growing delays, then every 15 minutes",
        "Credit and spend limits are never retried",
      ],
      visual: "usage-tracking-retry",
    },
  ],
  goodToKnow: [
    {
      label: "Credentials",
      value:
        "Stay on your Omnyo server. Each machine gets its own revocable token.",
    },
    {
      label: "Longest wait",
      value: "No limit by default. Cap automatic retries at 6 or 24 hours.",
    },
    {
      label: "Spending",
      value:
        "Omnyo never turns on extra usage, buys credits or changes limits.",
    },
    {
      label: "Bypass",
      value: "Any chat can use its machine's own login instead of the pool.",
    },
    {
      label: "Terms",
      value: "Each provider's own terms apply to every account you add.",
    },
  ],
  faq: [
    {
      question:
        "How can I see how much of my Claude and Codex usage limits I have left across several accounts?",
      answer:
        "Add each Claude and Codex account to Account Pooler, then hover or click the usage rings in the sidebar. The list shows every account with its plan, a weekly bar, the percentage left and the next reset. It covers your Claude and ChatGPT accounts together, and each account stays signed in on your Omnyo server.",
    },
    {
      question: "Are /usage and /status enough on their own?",
      answer:
        "For one account, yes. `/usage` in Claude Code shows plan usage bars on a subscription plan, `/status` in the Codex CLI shows your remaining limits, and both providers have a usage page at [claude.ai/settings/usage](https://claude.ai/settings/usage) and [chatgpt.com/codex/settings/usage](https://chatgpt.com/codex/settings/usage). Each one reports the account you are signed in to, so with a couple of accounts you switch sign-ins to compare them. Omnyo helps then: it lists every account you add in one place and can move new chats to the next account. It shows the allowance left, not what a request costs.",
    },
    {
      question: "How do I check my Claude Code usage in Omnyo?",
      answer:
        "Add your Claude account to Account Pooler, then hover or click the Claude ring in the sidebar. Each account shows its plan, weekly usage, what is left and the next reset.",
    },
    {
      question: "Can I change when chats switch accounts?",
      answer:
        "Yes. The switch point defaults to 98% and can be changed under Advanced on the Account Pooler page.",
    },
    {
      question: "Does Omnyo show what my usage costs?",
      answer:
        "No. Readings show the allowance left, not per-request charges. Credit balances appear only when the provider reports them.",
    },
  ],
  relatedFeatures: ["stats", "claude-code-gui", "codex-gui"],
  relatedGuides: [],
};
