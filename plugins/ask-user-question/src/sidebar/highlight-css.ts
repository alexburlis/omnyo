export const OWNED_ROW_PRESENTATION = '[data-sidebar-row-presentation="owned"]';

const ROW = `.omnyo-sidebar-hover-actions-row:not(${OWNED_ROW_PRESENTATION})`;

const A = "a[data-sidebar-thread-id]";

const IND = "[data-sidebar-thread-trailing-indicator]";

const A_ATTN = `${A}:is([data-needs-you="needs-input"], [data-needs-you="unread-failed"], [data-needs-you="unread-success"], [data-needs-you-queued="failed"])`;

const ATTENTION_ROW = `${ROW}:has(${A_ATTN})`;

const NOT_EMPHASIZED =
  ':not(html[data-window-focused="true"] [data-sidebar="content"]:focus-within .omnyo-sidebar-selected-row)';

export const HIGHLIGHT_CSS = `
${ROW}:has(${A}[data-needs-you-queued="failed"]) {
  --needs-you-dot: var(--destructive-text);
}
${ROW}:has(${A}[data-needs-you="unread-success"]) {
  --needs-you-dot: var(--success);
}
${ROW}:has(${A}[data-needs-you="unread-failed"]) {
  --needs-you-dot: var(--destructive-text);
}
${ROW}:has(${A}[data-needs-you="needs-input"]) {
  --needs-you-dot: var(--attention);
}

${ATTENTION_ROW} .omnyo-thread-title {
  font-weight: 600;
}

${ATTENTION_ROW} [data-sidebar-row-lead]::before {
  content: "";
  position: absolute;
  width: 8px;
  height: 8px;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  background: var(--needs-you-dot);
  pointer-events: none;
}

${ATTENTION_ROW} [data-sidebar-thread-unread] {
  visibility: hidden;
}

html[data-needs-you-intensity="bold"] ${ATTENTION_ROW}${NOT_EMPHASIZED} ${IND} > :where([data-icon-root], span[aria-label]) {
  color: var(--needs-you-dot);
}
html[data-needs-you-intensity="bold"] ${ROW}:has(${A}[data-needs-you="unread-success"])${NOT_EMPHASIZED} ${IND} > span[aria-label]:not([data-icon]) {
  background-color: var(--needs-you-dot);
}

@media (forced-colors: active) {
  ${ATTENTION_ROW} {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
  ${ATTENTION_ROW} [data-sidebar-row-lead]::before {
    forced-color-adjust: none;
    background: Highlight;
  }
}
`;
