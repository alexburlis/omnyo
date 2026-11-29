const WORD_SEGMENTER_LOCALE = "en";

const WIDE_SCRIPT_PATTERN =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Yi}⺀-〾㈀-㏿︰-﹯！-｠￠-￦]/u;

const EMOJI_PATTERN =
  /^(?:\p{Emoji_Presentation}|\p{Emoji}\uFE0F|[#*0-9]\uFE0F?\u20E3)/u;

let wordSegmenter: Intl.Segmenter | null = null;

let graphemeSegmenter: Intl.Segmenter | null = null;

function words(text: string): Intl.Segments {
  wordSegmenter ??= new Intl.Segmenter(WORD_SEGMENTER_LOCALE, {
    granularity: "word",
  });

  return wordSegmenter.segment(text);
}

function graphemes(text: string): Intl.Segments {
  graphemeSegmenter ??= new Intl.Segmenter(WORD_SEGMENTER_LOCALE, {
    granularity: "grapheme",
  });

  return graphemeSegmenter.segment(text);
}

function graphemeWidth(grapheme: string): number {
  if (grapheme.length === 0) {
    return 0;
  }

  if (EMOJI_PATTERN.test(grapheme)) {
    return 2;
  }

  return WIDE_SCRIPT_PATTERN.test(grapheme) ? 2 : 1;
}

export function countWords(text: string): number {
  let count = 0;

  for (const segment of words(text)) {
    if (segment.isWordLike) {
      count += 1;
    }
  }

  return count;
}

export function displayWidth(text: string): number {
  let width = 0;

  for (const segment of graphemes(text)) {
    width += graphemeWidth(segment.segment);
  }

  return width;
}

export function truncateToWidth(text: string, maxWidth: number): string {
  let width = 0;
  let end = 0;

  for (const segment of graphemes(text)) {
    const next = width + graphemeWidth(segment.segment);

    if (next > maxWidth) {
      break;
    }

    width = next;
    end = segment.index + segment.segment.length;
  }

  return text.slice(0, end);
}

export function truncateToWidthAtWordBoundary(
  text: string,
  maxWidth: number,
): string {
  const graphemeIterator = graphemes(text)[Symbol.iterator]();
  let nextGrapheme = graphemeIterator.next();
  let width = 0;
  let hardCutEnd = 0;
  let exceeded = false;

  const advanceGraphemesTo = (limitIndex: number): void => {
    while (
      !exceeded &&
      !nextGrapheme.done &&
      nextGrapheme.value.index < limitIndex
    ) {
      const current = nextGrapheme.value;
      const nextWidth = width + graphemeWidth(current.segment);

      if (nextWidth > maxWidth) {
        exceeded = true;
        width = nextWidth;

        break;
      }

      width = nextWidth;
      hardCutEnd = current.index + current.segment.length;
      nextGrapheme = graphemeIterator.next();
    }
  };

  let end = 0;

  for (const segment of words(text)) {
    if (!segment.isWordLike) {
      continue;
    }

    const candidateEnd = segment.index + segment.segment.length;
    advanceGraphemesTo(candidateEnd);

    if (exceeded) {
      break;
    }

    end = candidateEnd;
  }

  if (!exceeded) {
    advanceGraphemesTo(text.length);

    if (!exceeded) {
      return text;
    }
  }

  return end > 0 ? text.slice(0, end) : text.slice(0, hardCutEnd);
}
