/// <reference types="vite/client" />
import mupdfWasmUrl from "../../../../node_modules/mupdf/dist/mupdf-wasm.wasm?url";

interface WorkerRequest {
  id: string;
  bytes: ArrayBuffer;
}

export interface MuPdfPageAudit {
  page: number;
  textCharacterCount: number;
  normalizedTextSha256: string;
  subPointCharacterCount: number;
  whiteCharacterCount: number;
  zeroWidthCharacterCount: number;
  bidiControlCharacterCount: number;
  mixedScriptText: boolean;
  fontNames: string[];
  glyphBoxes: Array<{ x: number; y: number; w: number; h: number; flags: number }>;
  glyphBoxesTruncated: boolean;
}

export interface MuPdfAuditSnapshot {
  engineVersion: string;
  pageCount: number;
  documentTitle: string | null;
  documentAuthor: string | null;
  layers: Array<{ name: string; visible: boolean }>;
  pages: MuPdfPageAudit[];
  limits: {
    maxPages: number;
    maxCharacters: number;
    maxBoxesPerPage: number;
  };
}

interface WorkerResponse {
  id: string;
  ok: boolean;
  snapshot?: MuPdfAuditSnapshot;
  error?: string;
}

const MAX_PAGES = 300;
const MAX_CHARACTERS_TOTAL = 1_000_000;
const MAX_GLYPH_BOXES_PER_PAGE = 500;
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
const BIDI_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

function normalizeText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function mixedScripts(text: string): boolean {
  let count = 0;
  if (/\p{Script=Latin}/u.test(text)) count += 1;
  if (/\p{Script=Cyrillic}/u.test(text)) count += 1;
  if (/\p{Script=Greek}/u.test(text)) count += 1;
  return count > 1;
}

async function textSha256(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function rectFromQuad(quad: number[], pageBounds: number[]): { x: number; y: number; w: number; h: number } | null {
  const xs = [quad[0], quad[2], quad[4], quad[6]].filter(Number.isFinite);
  const ys = [quad[1], quad[3], quad[5], quad[7]].filter(Number.isFinite);
  if (xs.length < 4 || ys.length < 4) return null;
  const pageWidth = pageBounds[2] - pageBounds[0];
  const pageHeight = pageBounds[3] - pageBounds[1];
  if (pageWidth <= 0 || pageHeight <= 0) return null;
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  return {
    x: (left - pageBounds[0]) / pageWidth,
    y: (top - pageBounds[1]) / pageHeight,
    w: (right - left) / pageWidth,
    h: (bottom - top) / pageHeight,
  };
}

async function audit(bytes: Uint8Array): Promise<MuPdfAuditSnapshot> {
  (globalThis as typeof globalThis & { $libmupdf_wasm_Module?: Record<string, unknown> }).$libmupdf_wasm_Module = {
    locateFile: (name: string) => name.endsWith(".wasm") ? mupdfWasmUrl : name,
  };
  const mupdf = await import("mupdf");
  const document = mupdf.Document.openDocument(bytes, "application/pdf");
  try {
    if (document.needsPassword()) throw new Error("El PDF requiere contraseña para la extracción independiente de texto.");
    const pdf = document.asPDF();
    if (!pdf) throw new Error("MuPDF no reconoce este documento como PDF.");
    pdf.disableJS();
    const pageCount = pdf.countPages();
    if (pageCount > MAX_PAGES) throw new Error(`MuPDF detectó ${pageCount} páginas; el límite es ${MAX_PAGES}.`);

    const pages: MuPdfPageAudit[] = [];
    let totalCharacters = 0;
    for (let index = 0; index < pageCount; index += 1) {
      const page = pdf.loadPage(index);
      let structured: InstanceType<typeof mupdf.StructuredText> | null = null;
      try {
        const bounds = page.getBounds("CropBox");
        structured = page.toStructuredText({});
        const textParts: string[] = [];
        const fonts = new Set<string>();
        let textCharacterCount = 0;
        let subPointCharacterCount = 0;
        let whiteCharacterCount = 0;
        let zeroWidthCharacterCount = 0;
        let bidiControlCharacterCount = 0;
        const glyphBoxes: MuPdfPageAudit["glyphBoxes"] = [];
        let glyphBoxesTruncated = false;

        structured.walk({
          onChar(char, _origin, font, size, quad, color, _bidi) {
            if (!char) return;
            textParts.push(char);
            textCharacterCount += Array.from(char).length;
            if (font?.getName()) fonts.add(font.getName());
            let flags = 0;
            const codePointLength = Array.from(char).length;
            if (Number.isFinite(size) && size < 1) {
              subPointCharacterCount += codePointLength;
              flags |= 1;
            }
            if (color.length >= 3 && color.slice(0, 3).every((component) => component >= 0.97)) {
              whiteCharacterCount += codePointLength;
              flags |= 2;
            }
            const zeroWidthCount = char.match(ZERO_WIDTH)?.length ?? 0;
            const bidiCount = char.match(BIDI_CONTROLS)?.length ?? 0;
            zeroWidthCharacterCount += zeroWidthCount;
            bidiControlCharacterCount += bidiCount;
            if (zeroWidthCount > 0) flags |= 4;
            if (bidiCount > 0) flags |= 8;
            if (flags > 0) {
              if (glyphBoxes.length < MAX_GLYPH_BOXES_PER_PAGE) {
                const rect = rectFromQuad(quad, bounds);
                if (rect) glyphBoxes.push({ ...rect, flags });
              } else {
                glyphBoxesTruncated = true;
              }
            }
          },
        });

        totalCharacters += textCharacterCount;
        if (totalCharacters > MAX_CHARACTERS_TOTAL) {
          throw new Error(`La extracción superó el límite local de ${MAX_CHARACTERS_TOTAL.toLocaleString()} caracteres.`);
        }
        const text = normalizeText(textParts.join(""));
        pages.push({
          page: index + 1,
          textCharacterCount,
          normalizedTextSha256: await textSha256(text),
          subPointCharacterCount,
          whiteCharacterCount,
          zeroWidthCharacterCount,
          bidiControlCharacterCount,
          mixedScriptText: mixedScripts(text),
          fontNames: [...fonts].slice(0, 100),
          glyphBoxes,
          glyphBoxesTruncated,
        });
      } finally {
        structured?.destroy();
        page.destroy();
      }
    }

    const layers: MuPdfAuditSnapshot["layers"] = [];
    for (let index = 0; index < pdf.countLayers(); index += 1) {
      layers.push({ name: pdf.getLayerName(index), visible: pdf.isLayerVisible(index) });
    }

    return {
      engineVersion: "MuPDF.js 1.28.6",
      pageCount,
      documentTitle: document.getMetaData(mupdf.Document.META_INFO_TITLE) || null,
      documentAuthor: document.getMetaData(mupdf.Document.META_INFO_AUTHOR) || null,
      layers,
      pages,
      limits: {
        maxPages: MAX_PAGES,
        maxCharacters: MAX_CHARACTERS_TOTAL,
        maxBoxesPerPage: MAX_GLYPH_BOXES_PER_PAGE,
      },
    };
  } finally {
    document.destroy();
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const { id, bytes } = event.data;
  void audit(new Uint8Array(bytes))
    .then((snapshot) => self.postMessage({ id, ok: true, snapshot } satisfies WorkerResponse))
    .catch((error: unknown) => {
      self.postMessage({
        id,
        ok: false,
        error: error instanceof Error ? error.message : "Error desconocido en MuPDF.",
      } satisfies WorkerResponse);
    });
};
