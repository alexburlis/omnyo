export const TOOL_DESCRIPTION = `Use this tool only when you are blocked on a decision that is genuinely the user's to make: one you cannot resolve from the request, the code, or sensible defaults.

The owner answers in a fullscreen Decision Screen that replaces the chat and its header. Make every question EXHAUSTIVE and self-contained:
- Put ALL information the owner needs to decide inside the question's \`context\`: the situation, key facts, trade-offs/table, recommendation and why, fenced code blocks with language tags, unified \`diff\` blocks for code changes, Markdown images, or HTML fragments. The owner should never need to peek back at the chat to answer.
- Do NOT write a redundant pre-ask prose message in the chat explaining the same context before calling this tool. Omnyo collapses duplicate pre-ask prose in the transcript.
- Name things explicitly in the question and option labels. Never refer to "option 2", "1 only", "1 + 3", "the mockup above", or anything that exists only earlier in the chat.
- For visual or code choices, give each option of a single-select question a preview: a Markdown image whose source is an HTTPS URL or an absolute path, such as ![Launchpad layout](/absolute/path/launchpad.png), a fenced code or \`diff\` block with a language tag, or a short HTML fragment starting with a tag, such as <h3>Launchpad</h3><ul><li>Open reviews</li></ul>. All previews are shown side by side, each labelled with its option, so the owner can compare them and click one. The panel sanitizes HTML, so use an image for designs that depend on custom CSS.
- Labels are short names of one to five words. Descriptions say what happens if that option is chosen.

Usage notes:
- The owner can always add a note or write their own answer, so never add an "Other" option.
- Use multiSelect: true to allow multiple answers. Multi-select questions show no previews.
- If you recommend an option, make it the first option and add "(Recommended)" at the end of its label.

Reserve this for decisions where the user's answer changes what you do next — not for choices with a conventional default or facts you can verify in the codebase yourself. In those cases pick the obvious option, mention it in your response, and proceed.
`;

export const TOO_FEW_OPTIONS_MESSAGE =
  "This call included a question with fewer than 2 options, so it was rejected and the person never saw it. A question with a single option has no decision in it. Do not retry this call and do not invent a filler second option. Instead, state the one path you were going to offer as the approach you are taking, then continue with the task. If this call also contained questions with 2 to 4 options (each with distinct labels), you may re-ask those questions alone in a new call. Ask a question only when the person has at least two genuinely distinct choices.";

export const NOT_UNIQUE_MESSAGE =
  "Question texts must be unique, option labels must be unique within each question";

export function buildTimeoutMessage(elapsedMs: number): string {
  return `No response after ${Math.round(elapsedMs / 1000)}s — the user may be away from keyboard. Proceed using your best judgment based on the context so far; you can re-ask this question later if it's still relevant.`;
}
