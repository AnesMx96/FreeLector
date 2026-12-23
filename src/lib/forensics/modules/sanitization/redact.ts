import type { PDFPageProxy, TextItem, TextStyle } from "pdfjs-dist/types/src/display/api";
import { checkCompatibility } from "../../registry";
import { createSanitizer, evidence } from "./deep-clean";
import type { RedactionRegion } from "./deep-clean";
import { rasterLimits, renderCopy, withPdf } from "./rasterize";

// El patrón llega como dato. Un Worker desechable permite interrumpir incluso
// una expresión con retroceso catastrófico sin bloquear la interfaz.
const matchScript = `
onmessage = ({ data }) => {
  try {
    const re = new RegExp(data.pattern, data.ignoreCase ? "giu" : "gu");
    const spans = [];
    for (const match of data.text.matchAll(re)) {
      if (!match[0].length) throw Error("No se admiten coincidencias vacías.");
      if (spans.length >= 10000) throw Error("Demasiadas coincidencias en una página.");
      spans.push([match.index, match.index + match[0].length]);
    }
    postMessage({ spans });
  } catch (error) { postMessage({ error: error.message }); }
};`;

async function matches(text: string, pattern: string, ignoreCase: boolean, signal: AbortSignal): Promise<[number, number][]> {
  signal.throwIfAborted();
  const url = URL.createObjectURL(new Blob([matchScript], { type: "text/javascript" }));
  let worker: Worker | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    worker = new Worker(url);
    const matcher = worker;
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      timeout = setTimeout(() => reject(new Error("La expresión regular superó dos segundos.")), 2000);
      matcher.onerror = () => reject(new Error("Worker de expresiones regulares no disponible."));
      matcher.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.spans);
      matcher.postMessage({ text, pattern, ignoreCase });
    });
  } finally {
    clearTimeout(timeout);
    if (abort) signal.removeEventListener("abort", abort);
    worker?.terminate();
    URL.revokeObjectURL(url);
  }
}

function textBox(page: PDFPageProxy, item: TextItem, style?: TextStyle): RedactionRegion {
  const [a, b, c, d, x, y] = item.transform as number[];
  const em = Math.hypot(c, d);
  const baseline = Math.hypot(a, b);
  if (!style || style.vertical || item.dir === "ttb" || !em || !baseline || !item.width
    || Math.abs(a * c + b * d) > 0.001 * baseline * em || a * d - b * c <= 0) {
    throw new Error("unavailable · Geometría de texto ambigua. Selecciona la región manualmente.");
  }
  const viewport = page.getViewport({ scale: 1 });
  const points = [];
  for (const advance of [-em * 0.5, item.width + em * 0.5]) {
    for (const rise of [Math.min(-0.5, style.descent) - 0.25, Math.max(1, style.ascent) + 0.25]) {
      points.push(viewport.convertToViewportPoint(x + advance * a / baseline + rise * c, y + advance * b / baseline + rise * d));
    }
  }
  const xs = points.map(p => p[0] / viewport.width), ys = points.map(p => p[1] / viewport.height);
  const left = Math.max(0, Math.min(...xs)), top = Math.max(0, Math.min(...ys));
  const width = Math.min(1, Math.max(...xs)) - left, height = Math.min(1, Math.max(...ys)) - top;
  if (!(width > 0 && height > 0)) throw new Error("unavailable · Caja de texto fuera de página o sin métricas fiables.");
  return { page: page.pageNumber, x: left, y: top, width, height };
}

async function locate(page: PDFPageProxy, pattern: string, ignoreCase: boolean, signal: AbortSignal) {
  const { items, styles } = await page.getTextContent();
  const runs = [];
  let text = "";
  for (const item of items) {
    if (!("str" in item)) continue;
    const start = text.length;
    text += item.str;
    runs.push({ item, start, end: text.length });
    if (item.hasEOL) text += "\n";
    if (text.length > 2000000) throw new Error("La página supera el límite local de texto.");
  }
  const spans = await matches(text, pattern, ignoreCase, signal);
  const boxes = [];
  let current = 0;
  for (const run of runs) {
    while (current < spans.length && spans[current][1] <= run.start) current++;
    if (run.end > run.start && current < spans.length && spans[current][0] < run.end) boxes.push(textBox(page, run.item, styles[run.item.fontName]));
    if (boxes.length > 500) throw new Error("Más de 500 cajas de texto en una página.");
  }
  return boxes;
}

export const redactModule = createSanitizer({
  id: "pdf.sanitize.redact", operation: "destructive-redaction", raster: true,
  limitations: [...rasterLimits, "Regex usa el texto extraído por página y cubre cada fragmento coincidente completo. Las cajas tipográficas son heurísticas: comprueba los píxeles de la vista previa. OCR y coincidencias entre páginas: unavailable."],
  async inventory(input, graph, signal) {
    return withPdf(input, signal, async doc => {
      const { metadata } = await doc.getMetadata();
      const raw = String(metadata?.getRaw() ?? "");
      const suspected = /pdfaid:|www\.aiim\.org\/pdfa\/ns\/id/i.test(raw) ||
        graph.objects.some(o => o.dictionaryKeys.includes("/OutputIntents"));
      const rules = checkCompatibility({ operation: "destructive-redaction", hasEncryption: false, pdfa: suspected ? "suspected" : "unknown" });
      return rules.map(rule => ({ ...evidence(rule.id, rule.message, rule.reason, "heuristic", [{ field: "/Metadata" }]), category: "compatibility" as const, severity: "critical" as const }));
    });
  },
  async write(input, analysis, options, signal) {
    const regions = options.regions ?? [], pattern = options.pattern ?? "";
    if (!Array.isArray(regions) || regions.length > 500 * analysis.pageCount || typeof pattern !== "string" || pattern.length > 512 || (!regions.length && !pattern)) throw new Error("Indica regiones o una expresión de hasta 512 caracteres.");
    const byPage = new Map<number, RedactionRegion[]>();
    for (const region of regions) {
      const { page, x, y, width, height } = region;
      if (!Number.isInteger(page) || page < 1 || page > analysis.pageCount || ![x, y, width, height].every(Number.isFinite)
        || x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1 || y + height > 1) throw new Error("Región normalizada fuera de página.");
      const pageRegions = byPage.get(page) ?? [];
      pageRegions.push(region);
      if (pageRegions.length > 500) throw new Error("Más de 500 regiones en una página.");
      byPage.set(page, pageRegions);
    }
    return renderCopy(input, analysis, signal, async (page, active) => {
      const selected = byPage.get(page.pageNumber) ?? [];
      const matched = pattern ? await locate(page, pattern, !!options.ignoreCase, active) : [];
      return [...selected, ...matched];
    });
  },
});
