export function selectSearchMatch(
  line: HTMLElement,
  match: { column: number; length: number },
) {
  const doc = line.ownerDocument;
  const tree = doc.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();

  const start = match.column - 1,
    end = start + match.length;

  let offset = 0;

  for (let text = tree.nextNode(); text; text = tree.nextNode()) {
    const next = offset + (text.textContent?.length ?? 0);

    if (offset <= start && start < next) range.setStart(text, start - offset);

    if (end <= next) {
      range.setEnd(text, end - offset);

      if (range.toString().length !== match.length) return;
      const selection = doc.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);

      if (range.getBoundingClientRect) {
        const rect = range.getBoundingClientRect();
        let parent = line.parentElement;

        while (parent && parent.scrollWidth <= parent.clientWidth)
          parent = parent.parentElement;

        if (parent) {
          const viewport = parent.getBoundingClientRect();

          if (rect.left < viewport.left || rect.right > viewport.right)
            parent.scrollLeft += rect.left - viewport.left - viewport.width / 2;
        }
      }

      return;
    }

    offset = next;
  }
}
