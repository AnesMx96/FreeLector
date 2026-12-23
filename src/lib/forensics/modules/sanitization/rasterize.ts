import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { pdfjs } from "../../../pdfjs";
import { DEFAULT_FORENSICS_LIMITS as limits } from "../../types";
import { createSanitizer } from "./deep-clean";
import type { RedactionRegion, SanitizeAnalysis } from "./deep-clean";

export async function withPdf<T>(input: Blob, signal: AbortSignal | undefined, action: (doc: PDFDocumentProxy, active: AbortSignal) => Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  const data = await input.arrayBuffer();
  signal?.throwIfAborted();
  const task = pdfjs.getDocument({ data, stopAtErrors: true, useWorkerFetch: false, enableXfa: false });
  const control = new AbortController();
  const timeout = setTimeout(() => control.abort(new Error("pdf.js superó los 120 segundos.")), 120000);
  const cancel = () => control.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  task.onPassword = () => control.abort(new Error("Se requiere una copia descifrada."));
  try {
    const interrupted = new Promise<never>((_, reject) => control.signal.addEventListener("abort", () => reject(control.signal.reason), { once: true }));
    return await Promise.race([interrupted, task.promise.then(doc => action(doc, control.signal))]);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
    await task.destroy();
  }
}

export const rasterLimits = [
  "Límites de render: 12 MP por página, 120 MP totales, 2 millones de operadores, 500 cajas por página y 120 s para pdf.js. Los operadores se cuentan después de decodificarlos.",
  "Pérdida de búsqueda, accesibilidad, enlaces, capas y vectores. La copia contiene únicamente la apariencia renderizada.",
  "unavailable · Fidelidad de tipografías sustituidas, perfiles de color y contenido que pdf.js no pueda representar.",
];

export async function renderCopy(input: Blob, analysis: SanitizeAnalysis, signal?: AbortSignal,
  locate?: (page: PDFPageProxy, signal: AbortSignal) => Promise<RedactionRegion[]>) {
  const { jsPDF } = await import("jspdf");
  return withPdf(input, signal, async (doc, active) => {
    if (doc.numPages !== analysis.pageCount || doc.numPages > limits.maxPages) throw new Error("Discrepancia en el número de páginas.");
    let output: InstanceType<typeof jsPDF> | undefined;
    let totalPixels = 0;
    let operators = 0;
    let imageBytes = 0;
    const regions: RedactionRegion[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      active.throwIfAborted();
      const page = await doc.getPage(n);
      const canvas = document.createElement("canvas");
      try {
        const original = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 2 });
        const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height);
        totalPixels += width * height;
        if (!(width > 0 && height > 0 && width * height <= limits.maxRenderPixelsPerPage && totalPixels <= 120000000)
          || Math.max(original.width, original.height) > 14400) throw new Error("La geometría de página supera los límites.");
        operators += (await page.getOperatorList()).fnArray.length;
        if (operators > limits.maxTotalOperatorCount) throw new Error("Más de dos millones de operadores.");
        const masks = await locate?.(page, active) ?? [];
        if (masks.length > 500) throw new Error("Más de 500 regiones en una página.");
        regions.push(...masks);
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) throw new Error("Canvas 2D no disponible.");
        await page.render({ canvas, canvasContext: ctx, viewport, background: "white" }).promise;
        active.throwIfAborted();
        ctx.fillStyle = "black";
        for (const mask of masks) {
          const left = Math.floor(mask.x * viewport.width), top = Math.floor(mask.y * viewport.height);
          ctx.fillRect(left, top, Math.ceil((mask.x + mask.width) * viewport.width) - left, Math.ceil((mask.y + mask.height) * viewport.height) - top);
        }
        // Solo los píxeles ya redactados llegan al codificador del PDF nuevo.
        const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("No se pudo codificar la página.")), "image/png"));
        imageBytes += png.size;
        if (imageBytes > limits.maxInputBytes) throw new Error("La copia rasterizada excede 100 MiB.");
        const format = [original.width, original.height];
        const orientation = original.width > original.height ? "landscape" : "portrait";
        if (!output) output = new jsPDF({ unit: "pt", format, orientation, compress: true });
        else output.addPage(format, orientation);
        output.addImage(new Uint8Array(await png.arrayBuffer()), "PNG", 0, 0, original.width, original.height, "page-" + n);
      } finally {
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    }
    active.throwIfAborted();
    if (!output || (locate && !regions.length)) throw new Error("No hay páginas o regiones que aplicar.");
    return { blob: output.output("blob"), regions };
  });
}

export const rasterizeModule = createSanitizer({
  id: "pdf.sanitize.rasterize", operation: "rasterize", raster: true, limitations: rasterLimits,
  write: (input, analysis, _options, signal) => renderCopy(input, analysis, signal),
});
