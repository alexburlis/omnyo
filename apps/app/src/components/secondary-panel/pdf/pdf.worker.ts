import { init, type WrappedPdfiumModule } from "@embedpdf/pdfium";
import pdfiumUrl from "@embedpdf/pdfium/pdfium.wasm?url";
import type {
  PdfResponse,
  PdfRequest,
  Glyph,
  Match,
  Tile,
} from "./pdf-protocol";
import { isImageStream, pdfReader, releaseBuffer } from "./pdf-source";

function send(message: PdfResponse, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer });
}

function fail(error: unknown) {
  send({
    type: "error",
    message: error instanceof Error ? error.message : "Couldn’t open this PDF.",
  });
}

const MAX_MATCHES = 10000;

const MAX_GLYPHS = 100000;

const UNIT = 1000000;

function open(
  pdf: WrappedPdfiumModule,
  request: Extract<PdfRequest, { type: "open" }>,
) {
  pdf.PDFiumExt_Init();
  const { pdfium: mod } = pdf;
  const { malloc, free } = mod.wasmExports;
  const read = pdfReader(request.source);

  function documentSession(textOnly: boolean) {
    let volume = 0;
    let doc = 0;
    let skipPixels = false;
    let lastPage = 0;

    const block = mod.addFunction(
      (_: number, offset: number, ptr: number, size: number) => {
        const start = offset >>> 0;
        const dest = mod.HEAPU8.subarray(ptr, ptr + size);
        volume += size;

        // INVARIANT: Only the isolated search handle may skip raw pixels. Rendering always reads the original.

        if (
          skipPixels &&
          size >= 65536 &&
          request.source.bytes.length < request.source.sizeBytes
        ) {
          const prefix = new Uint8Array(Math.min(start, 1024));
          read(start - prefix.length, prefix);

          if (isImageStream(prefix, size)) {
            dest.fill(0);

            return 1;
          }
        }

        read(start, dest);

        return 1;
      },
      "iiiii",
    );

    const access = malloc(12);
    mod.HEAPU32.set([request.source.sizeBytes, block, 0], access / 4);

    function close() {
      if (doc) pdf.FPDF_CloseDocument(doc);
      skipPixels = false;
      doc = 0;
      volume = 0;
    }

    function get(page = 0) {
      // INVARIANT: Release PDFium's retained streams between pages and keep the bounded range cache.

      if (page !== lastPage && volume >= 8 * 1024 * 1024) close();
      lastPage = page;
      doc ||= pdf.FPDF_LoadCustomDocument(access, "");

      if (!doc)
        throw new Error(
          pdf.FPDF_GetLastError() === 4
            ? "This PDF requires a password. Download it to unlock it."
            : "Couldn’t read this PDF.",
        );

      skipPixels = textOnly && pdf.FPDF_GetSecurityHandlerRevision(doc) === -1;

      return doc;
    }

    return { get, close };
  }

  const view = documentSession(false);
  const scan = documentSession(true);
  const pages = pdf.FPDF_GetPageCount(view.get());

  if (pages < 1) throw new Error("This PDF has no pages.");
  send({ type: "ready", pages });

  function load(page: number, session = view) {
    const handle = pdf.FPDF_LoadPage(session.get(page), page - 1);

    if (!handle) throw new Error("Couldn’t read page " + page + ".");

    return handle;
  }

  function describe(page: number, rotation: number) {
    const handle = load(page);
    const text = pdf.FPDFText_LoadPage(handle);
    const coords = malloc(40);

    try {
      const w = pdf.FPDF_GetPageWidth(handle);
      const h = pdf.FPDF_GetPageHeight(handle);

      if (!(w > 0 && h > 0 && w < 1e6 && h < 1e6))
        throw new Error("Invalid PDF page size.");
      const glyphs: Glyph[] = [];

      const point = (x: number, y: number) => {
        if (
          !pdf.FPDF_PageToDevice(
            handle,
            0,
            0,
            UNIT,
            UNIT,
            rotation,
            x,
            y,
            coords + 32,
            coords + 36,
          )
        )
          throw new Error("Invalid text coordinates.");

        return [
          mod.HEAP32[(coords + 32) / 4]! / UNIT,
          mod.HEAP32[(coords + 36) / 4]! / UNIT,
        ] as const;
      };

      const count = text ? pdf.FPDFText_CountChars(text) : 0;

      for (let i = 0; i < Math.min(count, MAX_GLYPHS); i++) {
        const unicode = pdf.FPDFText_GetUnicode(text, i);

        const value =
          unicode > 0 && unicode <= 0x10ffff
            ? String.fromCodePoint(unicode)
            : "";

        if (
          !pdf.FPDFText_GetCharBox(
            text,
            i,
            coords,
            coords + 8,
            coords + 16,
            coords + 24,
          )
        ) {
          glyphs.push({ text: value, x: 0, y: 0, right: 0, bottom: 0 });
          continue;
        }

        const pos = coords / 8;
        const [x, y] = point(mod.HEAPF64[pos]!, mod.HEAPF64[pos + 2]!);
        const [r, b] = point(mod.HEAPF64[pos + 1]!, mod.HEAPF64[pos + 3]!);
        glyphs.push({
          text: value,
          x: Math.min(x, r),
          y: Math.min(y, b),
          right: Math.max(x, r),
          bottom: Math.max(y, b),
        });
      }

      send({
        type: "page",
        info: {
          page,
          rotation,
          width: rotation % 2 ? h : w,
          height: rotation % 2 ? w : h,
          glyphs,
        },
      });
    } finally {
      free(coords);

      if (text) pdf.FPDFText_ClosePage(text);
      pdf.FPDF_ClosePage(handle);
    }
  }

  function render(tile: Tile, id: number) {
    const { w, h, width, height, x, y, rotation } = tile;

    if (w <= 0 || h <= 0 || w * h > 3000000)
      throw new Error("Invalid PDF tile.");
    const handle = load(tile.page);
    const bitmap = pdf.FPDFBitmap_Create(w, h, 1);

    try {
      if (!bitmap) throw new Error("Unable to allocate the page image.");
      pdf.FPDFBitmap_FillRect(bitmap, 0, 0, w, h, 0xffffffff);
      // INVARIANT: FPDF_REVERSE_BYTE_ORDER gives ImageData RGBA without a second conversion.
      pdf.FPDF_RenderPageBitmap(
        bitmap,
        handle,
        -x,
        -y,
        width,
        height,
        rotation,
        0x10 | 1,
      );
      const ptr = pdf.FPDFBitmap_GetBuffer(bitmap);
      const pixels = mod.HEAPU8.slice(ptr, ptr + w * h * 4).buffer;
      send({ type: "render", id, tile, pixels }, [pixels]);
    } finally {
      if (bitmap) pdf.FPDFBitmap_Destroy(bitmap);
      pdf.FPDF_ClosePage(handle);
    }
  }

  let searchId = 0;

  async function search(query: string, id: number) {
    searchId = id;

    if (!query) {
      scan.close();

      return;
    }

    const length = (query.length + 1) * 2;
    const term = malloc(length);
    mod.stringToUTF16(query, term, length);
    let total = 0;
    let lastYield = performance.now();
    let lastReport = -Infinity;
    let matches: Match[] = [];

    try {
      for (let page = 1; page <= pages && searchId === id; page++) {
        const handle = load(page, scan);
        const text = pdf.FPDFText_LoadPage(handle);
        const find = text ? pdf.FPDFText_FindStart(text, term, 0, 0) : 0;

        try {
          while (find && total < MAX_MATCHES && pdf.FPDFText_FindNext(find)) {
            const start = pdf.FPDFText_GetSchResultIndex(find);
            const end = start + pdf.FPDFText_GetSchCount(find);

            if (start < 0 || end <= start || end > MAX_GLYPHS) break;
            matches.push({ page, start, end });
            total++;
          }
        } finally {
          if (find) pdf.FPDFText_FindClose(find);

          if (text) pdf.FPDFText_ClosePage(text);
          pdf.FPDF_ClosePage(handle);
        }

        const limited = total === MAX_MATCHES;
        const done = limited || page === pages;

        const now = performance.now();

        if (done || (matches.length && now - lastReport >= 50)) {
          send({ type: "matches", id, matches, done, limited });
          matches = [];
          lastReport = now;
        }

        if (done) break;

        if (now - lastYield >= 8) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      }
    } finally {
      if (searchId === id) scan.close();
      free(term);
    }
  }

  return (action: PdfRequest) => {
    if (action.type === "page") describe(action.page, action.rotation);

    if (action.type === "render") render(action.tile, action.id);

    if (action.type === "search")
      void search(action.query, action.id).catch(fail);
  };
}

/** Load only the bundled engine here. PDF bytes still go through the bounded range reader. */
async function loadPdfium() {
  if (!("transfer" in ArrayBuffer.prototype)) return init({});

  const response = await fetch(pdfiumUrl);

  if (!response.ok) throw new Error("Couldn’t load the PDF viewer.");
  const wasmBinary = await response.arrayBuffer();

  try {
    return await init({ wasmBinary });
  } finally {
    releaseBuffer(wasmBinary);
  }
}

let dispatch: ReturnType<typeof open> | undefined;

addEventListener("message", async ({ data }: MessageEvent<PdfRequest>) => {
  try {
    if (data.type === "open") {
      const pdf = await loadPdfium();
      dispatch = open(pdf, data);
    } else dispatch?.(data);
  } catch (error) {
    fail(error);
  }
});
