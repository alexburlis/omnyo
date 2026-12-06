export const TOOL_DESCRIPTION = `Use this tool only when you are blocked on a decision that is genuinely the user's to make: one you cannot resolve from the request, the code, or sensible defaults.

The owner answers in a Decision view that shows the question, its context and the options, but not the chat. Make every question self-contained:
- Name things in the question and the option labels. Never refer to "option 2", "1 only", "1 + 3", "the mockup above" or anything else that exists only earlier in the chat.
- Put what the owner must see to decide in the question's context: a short Markdown summary, a table, a Markdown image or an HTML fragment. It is shown beside the options. Leave it out when the question and option descriptions already say everything; Omnyo then shows your latest message instead.
- For visual choices, give each option of a single-select question a preview: a Markdown image whose source is an HTTPS URL or an absolute path, such as ![Launchpad layout](/absolute/path/launchpad.png), or a short HTML fragment starting with a tag, such as <h3>Launchpad</h3><ul><li>Open reviews</li></ul>. All previews are shown side by side, each labelled with its option, so the owner can compare them and click one. The panel sanitizes HTML, so use an image for designs that depend on custom CSS. Any other preview is shown as preformatted text that keeps its spacing.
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
