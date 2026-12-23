import { pdfjs } from "../pdfjs";
import type {
  AuditFinding,
  AuditReport,
  RectNorm,
  PdfToolModule,
} from "./types";
import { DEFAULT_FORENSICS_LIMITS } from "./types";
import type { ForensicsLimits } from "./types";
import { analyzeQpdfStructure } from "./qpdf-client";
import type { QpdfStructureSnapshot } from "./workers/qpdf.worker";
import { analyzeWithMuPdf } from "./mupdf-client";
import type { MuPdfAuditSnapshot, MuPdfPageAudit } from "./workers/mupdf.worker";

const MODULE_ID = "pdf.structure-visibility";
const MODULE_VERSION = "0.1.0";
const HASH_ENGINE_VERSION = "WebCrypto SHA-256";
const PDFJS_VERSION = String(pdfjs.version ?? "unknown");
const MAX_TOTAL_RENDER_PIXELS = 120_000_000;
const MAX_ANALYSIS_DURATION_MS = 120_000;
const MAX_TEXT_ITEMS_SAMPLED_PER_PAGE = 500;

export interface StructureNode {
  id: string;
  label: string;
  value: string;
  children?: StructureNode[];
}

export interface PageAuditSummary {
  page: number;
  width: number;
  height: number;
  rotation: number;
  textItemCount: number;
  textCharacterCount: number;
  parserTextHashMatch: boolean | null;
  parserCharacterDelta: number | null;
  mupdfPage: MuPdfPageAudit | null;
  fontNames: string[];
  subPointTextItems: number;
  outsideCropBoxItems: number;
  partialCropBoxItems: number;
  zeroWidthCharacterCount: number;
  bidiControlCharacterCount: number;
  mixedScriptTextItems: number;
  annotationCount: number;
  annotationTypes: string[];
  imagePaintOperators: number;
  formPaintOperators: number;
  operatorCount: number;
  textRenderMode3Operators: number;
  whiteFillTextOperators: number;
  markedContentScopes: number;
  optionalContentScopes: number;
  actualTextMarkers: number;
  renderScale: number | null;
  renderContrastCheckedItems: number;
  renderNoContrastItems: number;
  heatmapRects: RectNorm[];
  renderSkippedReason?: string;
}

export interface StructureVisibilityAnalysis {
  document: {
    pageCount: number;
    fingerprint: string | null;
    title: string | null;
    producer: string | null;
    creator: string | null;
    pdfFormat: string | null;
    attachmentNames: string[];
    fieldNames: string[];
    outlineEntries: number;
    hasXfa: boolean | null;
    hasOptionalContent: boolean;
    optionalContentGroupCount: number;
    hiddenOptionalContentGroupNames: string[];
  };
  pages: PageAuditSummary[];
  qpdfStructure: QpdfStructureSnapshot | null;
  qpdfError: string | null;
  mupdfAudit: MuPdfAuditSnapshot | null;
  mupdfError: string | null;
  tree: StructureNode[];
  coverage: {
    pagesScanned: number;
    pagesRendered: number;
    totalOperators: number;
    renderPixelsUsed: number;
    stoppedAtLimit: string | null;
  };
  unsupportedInspection: string[];
}

export interface StructureVisibilityPreview {
  analysis: StructureVisibilityAnalysis;
  selectedPage: number;
}

export interface StructureVisibilityResult {
  readonly: true;
  explanation: string;
}

export type PdfAnalyzerInput = File | Blob;

export const STRUCTURE_VISIBILITY_LIMITS: Readonly<ForensicsLimits> = {
  ...DEFAULT_FORENSICS_LIMITS,
  maxTotalOperatorCount: 2_000_000,
};

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Análisis cancelado.", "AbortError");
}

function safeString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 500) : null;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("SHA-256 no está disponible en este contexto local seguro.");
  }
  const copy = Uint8Array.from(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function countOutline(items: Array<{ items?: unknown[] }> | null | undefined): number {
  if (!items) return 0;
  return items.reduce((total, item) => {
    const children = Array.isArray(item.items)
      ? (item.items as Array<{ items?: unknown[] }>)
      : [];
    return total + 1 + countOutline(children);
  }, 0);
}

interface AuditTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
}

function isTextItem(item: unknown): item is AuditTextItem {
  return Boolean(
    item &&
      typeof item === "object" &&
      "str" in item &&
      typeof (item as { str?: unknown }).str === "string" &&
      "transform" in item &&
      Array.isArray((item as { transform?: unknown }).transform),
  );
}

function transformPoint(matrix: number[], x: number, y: number): [number, number] {
  return [
    (matrix[0] ?? 1) * x + (matrix[2] ?? 0) * y + (matrix[4] ?? 0),
    (matrix[1] ?? 0) * x + (matrix[3] ?? 1) * y + (matrix[5] ?? 0),
  ];
}

function countUnicodeSignals(text: string): { zeroWidth: number; bidi: number; mixedScript: boolean } {
  const zeroWidthMatches = text.match(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g);
  const bidiMatches = text.match(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g);
  const scripts = new Set<string>();
  if (/\p{Script=Latin}/u.test(text)) scripts.add("Latin");
  if (/\p{Script=Cyrillic}/u.test(text)) scripts.add("Cyrillic");
  if (/\p{Script=Greek}/u.test(text)) scripts.add("Greek");
  return {
    zeroWidth: zeroWidthMatches?.length ?? 0,
    bidi: bidiMatches?.length ?? 0,
    mixedScript: scripts.size > 1,
  };
}

function estimateRenderedTextContrast(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
): number | null {
  const canvas = context.canvas;
  const left = Math.max(0, Math.floor(x));
  const top = Math.max(0, Math.floor(y));
  const right = Math.min(canvas.width, Math.ceil(x + width));
  const bottom = Math.min(canvas.height, Math.ceil(y + height));
  const regionWidth = right - left;
  const regionHeight = bottom - top;
  if (regionWidth < 2 || regionHeight < 2) return null;

  const pixelCount = regionWidth * regionHeight;
  if (pixelCount > 100_000) return null;
  const stride = Math.max(1, Math.floor(Math.sqrt(pixelCount / 900)));
  const inside = context.getImageData(left, top, regionWidth, regionHeight).data;
  const samples: number[] = [];
  for (let py = 0; py < regionHeight; py += stride) {
    for (let px = 0; px < regionWidth; px += stride) {
      const index = (py * regionWidth + px) * 4;
      const luminance = 0.2126 * inside[index] + 0.7152 * inside[index + 1] + 0.0722 * inside[index + 2];
      samples.push(luminance);
    }
  }
  if (samples.length < 2) return null;
  let min = 255;
  let max = 0;
  for (const value of samples) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return max - min;
}

function makeFinding(
  id: string,
  category: AuditFinding["category"],
  severity: AuditFinding["severity"],
  evidence: AuditFinding["evidence"],
  title: string,
  summary: string,
  page?: number,
  recommendation?: string,
  details?: Record<string, string | number | boolean | null>,
): AuditFinding {
  return {
    id,
    category,
    severity,
    evidence,
    title,
    summary,
    recommendation,
    references: [{ page, details }],
  };
}

function createTree(analysis: StructureVisibilityAnalysis): StructureNode[] {
  const doc = analysis.document;
  const qpdf = analysis.qpdfStructure;
  const qpdfNode: StructureNode = qpdf
    ? {
        id: "qpdf-structure",
        label: "Estructura xref / objetos (qpdf-WASM)",
        value: `qpdf ${qpdf.qpdfVersion}; PDF ${qpdf.pdfVersion}; objetos=${qpdf.objectCount}; streams=${qpdf.streamCount}; ObjStm=${qpdf.objectStreamCount}; huérfanos candidatos=${qpdf.orphanObjectRefs.length}; cifrado=${qpdf.encrypted ? `sí R${qpdf.encryptionInfo.revision ?? "?"}/V${qpdf.encryptionInfo.version ?? "?"} ${qpdf.encryptionInfo.keyBits ?? "?"} bits` : "no"}; password de propietario vacía=${!qpdf.encrypted ? "no aplica" : qpdf.encryptionInfo.emptyPasswordIsOwner === null ? "no comprobado" : qpdf.encryptionInfo.emptyPasswordIsOwner ? "aceptada" : "no coincidió"}`, 
        children: [
          {
            id: "qpdf-xref",
            label: "Entradas xref",
            value: `${qpdf.xrefRecords.length} entradas inspeccionadas; ${qpdf.xrefRecords.filter((entry) => entry.kind === "compressed").length} objetos en Object Streams`,
            children: qpdf.xrefRecords.slice(0, 250).map((entry) => ({
              id: `xref-${entry.objectNumber}-${entry.generation}`,
              label: `${entry.objectNumber} ${entry.generation} · ${entry.kind}`,
              value: entry.offset === null ? entry.raw : `offset=${entry.offset}`,
            })),
          },
          {
            id: "qpdf-objects",
            label: "Objetos indirectos",
            value: `Mostrando ${Math.min(250, qpdf.objects.length)} de ${qpdf.objects.length}; el informe contiene el inventario hasta el límite configurado`,
            children: qpdf.objects.slice(0, 250).map((item) => ({
              id: `object-${item.objectNumber}-${item.generation}`,
              label: `${item.ref}${item.type ? ` · /${item.type}` : ""}${item.inObjectStream ? " · ObjStm" : ""}`,
              value: `${item.reachable ? "alcanzable desde trailer" : "no alcanzable desde trailer"}; ${item.isStream ? "stream" : "sin stream"}; claves ${item.dictionaryKeys.join(" ") || "(ninguna)"}`,
            })),
          },
          {
            id: "qpdf-orphans",
            label: "Objetos válidos no alcanzables",
            value: `${qpdf.orphanObjectRefs.length} referencia(s) candidata(s); no implica intencionalidad ni datos recuperables`,
            children: qpdf.orphanObjectRefs.slice(0, 500).map((ref, index) => ({
              id: `orphan-${index}`,
              label: `Objeto ${ref}`,
              value: "Entrada xref presente; no alcanzable desde las referencias del trailer interpretadas por qpdf.",
            })),
          },
          {
            id: "qpdf-features",
            label: "Índice de estructuras sensibles",
            value: `Inventario=${JSON.stringify(qpdf.features)}; contenedor=${JSON.stringify(qpdf.containerSignals)}`, 
          },
        ],
      }
    : {
        id: "qpdf-structure",
        label: "Estructura xref / objetos (qpdf-WASM)",
        value: analysis.qpdfError ?? "No inspeccionado",
      };
  return [
    {
      id: "catalog-summary",
      label: "Catálogo / documento (resumen pdf.js)",
      value: `páginas=${doc.pageCount}; fingerprint=${doc.fingerprint ?? "no disponible"}`,
      children: [
        {
          id: "metadata",
          label: "Info / metadatos expuestos por pdf.js",
          value: `Title=${doc.title ?? "—"}; Producer=${doc.producer ?? "—"}; Creator=${doc.creator ?? "—"}; PDFFormat=${doc.pdfFormat ?? "—"}`,
        },
        {
          id: "attachments",
          label: "Adjuntos",
          value: `${doc.attachmentNames.length} adjunto(s)`,
          children: doc.attachmentNames.map((name, index) => ({
            id: `attachment-${index}`,
            label: `Adjunto ${index + 1}`,
            value: name,
          })),
        },
        {
          id: "forms",
          label: "Campos de formulario",
          value: `${doc.fieldNames.length} campo(s); XFA=${doc.hasXfa === null ? "desconocido" : doc.hasXfa ? "detectado" : "no detectado"}`,
          children: doc.fieldNames.slice(0, 100).map((name, index) => ({
            id: `field-${index}`,
            label: `Campo ${index + 1}`,
            value: name,
          })),
        },
        {
          id: "outline",
          label: "Marcadores / outline",
          value: `${doc.outlineEntries} entrada(s)`,
        },
        {
          id: "optional-content",
          label: "Capas / contenido opcional",
          value: `${doc.optionalContentGroupCount} grupo(s); ${doc.hiddenOptionalContentGroupNames.length} oculto(s) por configuración activa de pdf.js`,
          children: doc.hiddenOptionalContentGroupNames.map((name, index) => ({
            id: `hidden-ocg-${index}`,
            label: `Grupo oculto ${index + 1}`,
            value: name,
          })),
        },
      ],
    },
    qpdfNode,
    {
      id: "pages",
      label: "Páginas y operadores",
      value: `${analysis.pages.length} página(s) inspeccionada(s); ${analysis.coverage.totalOperators} operadores contabilizados`,
      children: analysis.pages.map((page) => ({
        id: `page-${page.page}`,
        label: `Página ${page.page}`,
        value: `${page.width.toFixed(1)} × ${page.height.toFixed(1)} pt; rotación ${page.rotation}°; operadores ${page.operatorCount}`,
        children: [
          {
            id: `page-${page.page}-text`,
            label: "Texto y fuentes",
            value: `${page.textItemCount} elementos pdf.js, ${page.textCharacterCount} caracteres; fuentes: ${page.fontNames.join(", ") || "ninguna reportada"}`,
          },
          {
            id: `page-${page.page}-parser-diff`,
            label: "Comparación pdf.js / MuPDF",
            value: page.mupdfPage
              ? `MuPDF=${page.mupdfPage.textCharacterCount} caracteres; hash normalizado=${page.parserTextHashMatch ? "coincide" : "difiere"}; delta=${page.parserCharacterDelta ?? "?"}; glyph boxes sospechosas=${page.mupdfPage.glyphBoxes.length}`
              : `No verificado: ${analysis.mupdfError ?? "sin datos del segundo parser"}`,
          },
          {
            id: `page-${page.page}-graphics`,
            label: "Gráficos / recursos observables",
            value: `operadores de imagen=${page.imagePaintOperators}; XObject/Form=${page.formPaintOperators}`,
          },
          {
            id: `page-${page.page}-visibility`,
            label: "Señales de contenido invisible",
            value: `Señales: render mode 3=${page.textRenderMode3Operators}; relleno blanco=${page.whiteFillTextOperators}; scopes OCG=${page.optionalContentScopes}; ActualText=${page.actualTextMarkers}; subpunto=${page.subPointTextItems}; fuera CropBox=${page.outsideCropBoxItems}; parcial CropBox=${page.partialCropBoxItems}; zero-width=${page.zeroWidthCharacterCount}; bidi=${page.bidiControlCharacterCount}; mezcla de scripts=${page.mixedScriptTextItems}; no contraste raster=${page.renderNoContrastItems}/${page.renderContrastCheckedItems}`,
          },
          {
            id: `page-${page.page}-annotations`,
            label: "Anotaciones PDF",
            value: `${page.annotationCount}: ${page.annotationTypes.join(", ") || "ninguna"}`,
          },
        ],
      })),
    },
    {
      id: "limitations",
      label: "Límites / no verificado",
      value: `${analysis.unsupportedInspection.length} aspectos fuera de la cobertura actual`, 
      children: analysis.unsupportedInspection.map((item, index) => ({
        id: `limit-${index}`,
        label: `No verificado ${index + 1}`,
        value: item,
      })),
    },
  ];
}

async function analyzePdf(
  input: PdfAnalyzerInput,
  signal?: AbortSignal,
): Promise<StructureVisibilityAnalysis> {
  if (input.size > STRUCTURE_VISIBILITY_LIMITS.maxInputBytes) {
    throw new Error(`El archivo supera el límite local de ${Math.round(STRUCTURE_VISIBILITY_LIMITS.maxInputBytes / 1024 / 1024)} MB.`);
  }
  throwIfAborted(signal);

  const bytes = new Uint8Array(await input.arrayBuffer());
  let qpdfStructure: QpdfStructureSnapshot | null = null;
  let qpdfError: string | null = null;
  try {
    qpdfStructure = await analyzeQpdfStructure(bytes, signal);
  } catch (error) {
    if (signal?.aborted) throw new DOMException("Análisis cancelado.", "AbortError");
    qpdfError = error instanceof Error ? error.message : "qpdf-WASM no pudo inspeccionar la estructura.";
  }
  throwIfAborted(signal);

  let mupdfAudit: MuPdfAuditSnapshot | null = null;
  let mupdfError: string | null = null;
  try {
    mupdfAudit = await analyzeWithMuPdf(bytes, signal);
  } catch (error) {
    if (signal?.aborted) throw new DOMException("Análisis cancelado.", "AbortError");
    mupdfError = error instanceof Error ? error.message : "MuPDF no pudo realizar la comparación independiente.";
  }
  throwIfAborted(signal);

  const task = pdfjs.getDocument({
    data: bytes,
    enableXfa: false,
    stopAtErrors: true,
    maxImageSize: STRUCTURE_VISIBILITY_LIMITS.maxRenderPixelsPerPage,
    disableAutoFetch: true,
    useWorkerFetch: false,
  });
  let timedOut = false;
  const timeoutHandle = window.setTimeout(() => {
    timedOut = true;
    void task.destroy();
  }, MAX_ANALYSIS_DURATION_MS);
  const cancelTask = () => void task.destroy();
  signal?.addEventListener("abort", cancelTask, { once: true });

  try {
    const doc = await task.promise;
    throwIfAborted(signal);
    if (doc.numPages > STRUCTURE_VISIBILITY_LIMITS.maxPages) {
      throw new Error(`El PDF tiene ${doc.numPages} páginas; el límite de este análisis es ${STRUCTURE_VISIBILITY_LIMITS.maxPages}.`);
    }

    const [metadataResult, outlineResult, attachmentsResult, fieldsResult, optionalResult] = await Promise.allSettled([
      doc.getMetadata(),
      doc.getOutline(),
      doc.getAttachments(),
      doc.getFieldObjects(),
      doc.getOptionalContentConfig({ intent: "display" }),
    ]);
    const metadata = metadataResult.status === "fulfilled" ? metadataResult.value : null;
    const info = metadata?.info as Record<string, unknown> | undefined;
    const attachments = attachmentsResult.status === "fulfilled" ? attachmentsResult.value : null;
    const fields = fieldsResult.status === "fulfilled" ? fieldsResult.value : null;
    const optionalConfig = optionalResult.status === "fulfilled" ? optionalResult.value : null;
    const optionalGroups = optionalConfig
      ? (Array.from(optionalConfig) as Array<[string, { name?: string | null } | null]>)
      : [];
    const hiddenOptionalContentGroupNames = optionalGroups
      .filter(([id]) => optionalConfig ? !optionalConfig.isVisible(id) : false)
      .map(([id, group]) => safeString(group?.name) ?? id)
      .slice(0, 200);
    const fieldNames = fields ? Object.keys(fields).slice(0, 1000) : [];

    const analysis: StructureVisibilityAnalysis = {
      document: {
        pageCount: doc.numPages,
        fingerprint: doc.fingerprints?.[0] ?? null,
        title: safeString(info?.Title),
        producer: safeString(info?.Producer),
        creator: safeString(info?.Creator),
        pdfFormat: safeString(info?.PDFFormat),
        attachmentNames: attachments ? Array.from(attachments.values()).map((item) => item.filename).slice(0, 500) : [],
        fieldNames,
        outlineEntries: countOutline(outlineResult.status === "fulfilled" ? outlineResult.value : null),
        hasXfa: qpdfStructure ? qpdfStructure.features.xfa > 0 : null,
        hasOptionalContent: optionalGroups.length > 0 || (qpdfStructure?.features.optionalContentGroups ?? 0) > 0,
        optionalContentGroupCount: Math.max(optionalGroups.length, qpdfStructure?.features.optionalContentGroups ?? 0),
        hiddenOptionalContentGroupNames,
      },
      pages: [],
      qpdfStructure,
      qpdfError,
      mupdfAudit,
      mupdfError,
      tree: [],
      coverage: {
        pagesScanned: 0,
        pagesRendered: 0,
        totalOperators: 0,
        renderPixelsUsed: 0,
        stoppedAtLimit: null,
      },
      unsupportedInspection: [
        "El inventario xref/objetos refleja la interpretación de qpdf de la revisión actual; no es una reconstrucción forense completa de todas las revisiones incrementales ni de bytes fuera de xref válido.",
        "La lista de acciones detecta claves y referencias, pero no deofusca ni ejecuta JavaScript, ni demuestra todos los destinos/efectos de acciones.",
        "El inspector no valida criptográficamente firmas, certificados, revocación, timestamps, ByteRange completo ni políticas DocMDP.",
        "El campo XFA se contabiliza, pero el contenido XFA no se interpreta. Exif/ICC/metadata de imagen, /PieceInfo, /Thumb y perfiles XMP requieren módulos específicos.",
        "La detección de texto blanco, muestreo raster, Unicode mixto y controles bidi no demuestra intención ni impacto para una persona lectora.",
      ],
    };

    const ops = pdfjs.OPS as unknown as Record<string, number>;
    let totalRenderPixels = 0;

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      throwIfAborted(signal);
      if (analysis.coverage.totalOperators >= STRUCTURE_VISIBILITY_LIMITS.maxTotalOperatorCount) {
        analysis.coverage.stoppedAtLimit = "Se alcanzó el límite acumulado de operadores.";
        break;
      }

      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent({ includeMarkedContent: true, disableNormalization: true });
      const operatorList = await page.getOperatorList({ intent: "display" });
      const count = operatorList.fnArray.length;
      if (analysis.coverage.totalOperators + count > STRUCTURE_VISIBILITY_LIMITS.maxTotalOperatorCount) {
        analysis.coverage.stoppedAtLimit = "La página siguiente excede el límite acumulado de operadores; no se han contado operadores parciales.";
        break;
      }

      analysis.coverage.pagesScanned += 1;
      analysis.coverage.totalOperators += count;
      const textItems = textContent.items.filter(isTextItem) as AuditTextItem[];
      const mupdfPage = mupdfAudit?.pages[pageNumber - 1] ?? null;
      const pdfjsNormalizedText = textItems.map((item) => item.str).join("").replace(/\s+/gu, " ").trim();
      const pdfjsTextHash = mupdfPage ? await sha256(new TextEncoder().encode(pdfjsNormalizedText)) : null;
      const parserTextHashMatch = mupdfPage && pdfjsTextHash ? pdfjsTextHash === mupdfPage.normalizedTextSha256 : null;
      const parserCharacterDelta = mupdfPage
        ? Math.abs(Array.from(pdfjsNormalizedText).length - mupdfPage.textCharacterCount)
        : null;
      const fonts = new Set<string>();
      let subPointTextItems = 0;
      let outsideCropBoxItems = 0;
      let partialCropBoxItems = 0;
      let zeroWidthCharacterCount = 0;
      let bidiControlCharacterCount = 0;
      let mixedScriptTextItems = 0;
      for (const item of textItems) {
        if (item.fontName) fonts.add(item.fontName);
        if (Number.isFinite(item.height) && item.height < 1) subPointTextItems += 1;
        const signals = countUnicodeSignals(item.str);
        zeroWidthCharacterCount += signals.zeroWidth;
        bidiControlCharacterCount += signals.bidi;
        if (signals.mixedScript) mixedScriptTextItems += 1;
        const first = transformPoint(viewport.transform, item.transform[4] ?? 0, item.transform[5] ?? 0);
        const second = transformPoint(
          viewport.transform,
          (item.transform[4] ?? 0) + item.width,
          (item.transform[5] ?? 0) + item.height,
        );
        const left = Math.min(first[0], second[0]);
        const top = Math.min(first[1], second[1]);
        const right = Math.max(first[0], second[0]);
        const bottom = Math.max(first[1], second[1]);
        if (right <= 0 || bottom <= 0 || left >= viewport.width || top >= viewport.height) {
          outsideCropBoxItems += 1;
        } else if (left < 0 || top < 0 || right > viewport.width || bottom > viewport.height) {
          partialCropBoxItems += 1;
        }
      }
      const annotations = await page.getAnnotations({ intent: "display" });
      const annotationTypes = Array.from(new Set(annotations.map((item) => String(item.subtype ?? item.fieldType ?? "desconocido"))));
      let textRenderMode3Operators = 0;
      let whiteFillTextOperators = 0;
      let imagePaintOperators = 0;
      let formPaintOperators = 0;
      let markedContentScopes = 0;
      let optionalContentScopes = 0;
      let actualTextMarkers = 0;
      let fillColor: number[] | null = null;
      let fillColorIsWhite = false;
      let textRenderingMode = 0;

      for (let i = 0; i < count; i += 1) {
        const fn = operatorList.fnArray[i];
        const args = operatorList.argsArray[i];
        if (fn === ops.setFillRGBColor && Array.isArray(args)) {
          fillColor = args.map((value: unknown) => Number(value));
          fillColorIsWhite = fillColor.length >= 3 && fillColor.slice(0, 3).every((value) => value >= 0.97);
        } else if (fn === ops.setFillGray && Array.isArray(args)) {
          const gray = Number(args[0]);
          fillColorIsWhite = gray >= 0.97;
        } else if (fn === ops.setTextRenderingMode && Array.isArray(args)) {
          textRenderingMode = Number(args[0]);
        } else if (
          fn === ops.showText ||
          fn === ops.showSpacedText ||
          fn === ops.nextLineShowText ||
          fn === ops.nextLineSetSpacingShowText
        ) {
          if (textRenderingMode === 3) textRenderMode3Operators += 1;
          if (fillColorIsWhite && (textRenderingMode === 0 || textRenderingMode === 2 || textRenderingMode === 4 || textRenderingMode === 6)) {
            whiteFillTextOperators += 1;
          }
        } else if (
          fn === ops.paintImageXObject ||
          fn === ops.paintInlineImageXObject ||
          fn === ops.paintImageMaskXObject ||
          fn === ops.paintImageXObjectRepeat
        ) {
          imagePaintOperators += 1;
        } else if (fn === ops.paintXObject || fn === ops.paintFormXObjectBegin) {
          formPaintOperators += 1;
        } else if (fn === ops.beginMarkedContent || fn === ops.beginMarkedContentProps) {
          markedContentScopes += 1;
          const tag = Array.isArray(args) ? String(args[0] ?? "") : "";
          if (tag === "OC") optionalContentScopes += 1;
          const properties = Array.isArray(args) ? args[1] : null;
          if (
            properties &&
            typeof properties === "object" &&
            ("ActualText" in properties || "actualText" in properties)
          ) {
            actualTextMarkers += 1;
          }
        }
      }

      const summary: PageAuditSummary = {
        page: pageNumber,
        width: viewport.width,
        height: viewport.height,
        rotation: page.rotate,
        textItemCount: textItems.length,
        textCharacterCount: textItems.reduce((sum, item) => sum + item.str.length, 0),
        parserTextHashMatch,
        parserCharacterDelta,
        mupdfPage,
        fontNames: Array.from(fonts).slice(0, 100),
        subPointTextItems,
        outsideCropBoxItems,
        partialCropBoxItems,
        zeroWidthCharacterCount,
        bidiControlCharacterCount,
        mixedScriptTextItems,
        annotationCount: annotations.length,
        annotationTypes,
        imagePaintOperators,
        formPaintOperators,
        operatorCount: count,
        textRenderMode3Operators,
        whiteFillTextOperators,
        markedContentScopes,
        optionalContentScopes,
        actualTextMarkers,
        renderScale: null,
        renderContrastCheckedItems: 0,
        renderNoContrastItems: 0,
        heatmapRects: [],
      };

      const remainingPixels = MAX_TOTAL_RENDER_PIXELS - totalRenderPixels;
      if (remainingPixels < 1_000_000) {
        summary.renderSkippedReason = "Se alcanzó el presupuesto total de renderizado de esta ejecución.";
      } else {
        const allowedPixels = Math.min(
          STRUCTURE_VISIBILITY_LIMITS.maxRenderPixelsPerPage,
          remainingPixels,
        );
        const renderScale = Math.min(
          STRUCTURE_VISIBILITY_LIMITS.renderScale,
          Math.sqrt(allowedPixels / (viewport.width * viewport.height)),
        );
        if (renderScale < 0.5) {
          summary.renderSkippedReason = "La página excede el presupuesto seguro de píxeles.";
        } else {
          const renderViewport = page.getViewport({ scale: renderScale });
          const pixelWidth = Math.max(1, Math.ceil(renderViewport.width));
          const pixelHeight = Math.max(1, Math.ceil(renderViewport.height));
          const pixelCount = pixelWidth * pixelHeight;
          const canvas = document.createElement("canvas");
          canvas.width = pixelWidth;
          canvas.height = pixelHeight;
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (context) {
            context.fillStyle = "#ffffff";
            context.fillRect(0, 0, pixelWidth, pixelHeight);
            const renderTask = page.render({ canvas, viewport: renderViewport });
            try {
              await renderTask.promise;
              summary.renderScale = renderScale;
              analysis.coverage.pagesRendered += 1;
              totalRenderPixels += pixelCount;
              analysis.coverage.renderPixelsUsed += pixelCount;

              for (const item of textItems.slice(0, MAX_TEXT_ITEMS_SAMPLED_PER_PAGE)) {
                if (!item.str.trim()) continue;
                const matrix = renderViewport.transform;
                const first = transformPoint(matrix, item.transform[4] ?? 0, item.transform[5] ?? 0);
                const second = transformPoint(
                  matrix,
                  (item.transform[4] ?? 0) + item.width,
                  (item.transform[5] ?? 0) + item.height,
                );
                const x = Math.min(first[0], second[0]);
                const y = Math.min(first[1], second[1]);
                const w = Math.abs(second[0] - first[0]);
                const h = Math.abs(second[1] - first[1]);
                if (w < 1 || h < 1) continue;
                const contrast = estimateRenderedTextContrast(context, x, y, w, h);
                if (contrast === null) continue;
                summary.renderContrastCheckedItems += 1;
                if (contrast < 12) {
                  summary.renderNoContrastItems += 1;
                  const left = Math.max(0, x);
                  const top = Math.max(0, y);
                  const right = Math.min(renderViewport.width, x + w);
                  const bottom = Math.min(renderViewport.height, y + h);
                  if (right > left && bottom > top && summary.heatmapRects.length < MAX_TEXT_ITEMS_SAMPLED_PER_PAGE) {
                    summary.heatmapRects.push({
                      x: left / renderViewport.width,
                      y: top / renderViewport.height,
                      w: (right - left) / renderViewport.width,
                      h: (bottom - top) / renderViewport.height,
                    });
                  }
                }
              }
            } finally {
              canvas.width = 0;
              canvas.height = 0;
            }
          } else {
            summary.renderSkippedReason = "No se pudo crear el contexto Canvas 2D.";
          }
        }
      }
      analysis.pages.push(summary);
    }

    if (analysis.coverage.pagesScanned < doc.numPages && !analysis.coverage.stoppedAtLimit) {
      analysis.coverage.stoppedAtLimit = "El escaneo quedó incompleto por un límite de seguridad.";
    }
    analysis.tree = createTree(analysis);
    return analysis;
  } catch (error) {
    if (timedOut) throw new Error("El análisis superó el timeout local de 120 segundos; se canceló sin modificar el original.");
    if (signal?.aborted) throw new DOMException("Análisis cancelado.", "AbortError");
    throw error;
  } finally {
    window.clearTimeout(timeoutHandle);
    signal?.removeEventListener("abort", cancelTask);
    await task.destroy().catch(() => undefined);
  }
}

function findingsFromAnalysis(analysis: StructureVisibilityAnalysis): AuditFinding[] {
  const findings: AuditFinding[] = [];
  if (analysis.mupdfError) {
    findings.push(makeFinding(
      "MUPDF-CROSSCHECK-UNAVAILABLE",
      "structure",
      "medium",
      "unavailable",
      "No se pudo completar la comprobación independiente con MuPDF",
      analysis.mupdfError,
      undefined,
      "El cotejo de extracción entre motores queda incompleto; revisar contraseña, compatibilidad del PDF y límites del Worker.",
    ));
  }
  const unscanned = analysis.document.pageCount - analysis.coverage.pagesScanned;
  if (unscanned > 0) {
    findings.push(makeFinding(
      "ANALYSIS-COVERAGE-LIMIT",
      "limit",
      "high",
      "direct",
      "Análisis incompleto por límites de seguridad",
      `${unscanned} de ${analysis.document.pageCount} páginas no se inspeccionaron. No interpretes la ausencia de hallazgos como ausencia de riesgo.`,
      undefined,
      "Reducir tamaño o dividir el documento; no desactivar límites anti-bomba sin revisión especializada.",
      { scannedPages: analysis.coverage.pagesScanned, totalPages: analysis.document.pageCount },
    ));
  }

  if (analysis.qpdfError) {
    findings.push(makeFinding(
      "QPDF-STRUCTURE-UNAVAILABLE",
      "structure",
      "high",
      "unavailable",
      "No se pudo completar el análisis de objetos/xref con qpdf-WASM",
      analysis.qpdfError,
      undefined,
      "El informe no debe considerarse cobertura estructural completa; probar con una copia y revisar el PDF con una herramienta independiente.",
    ));
  }
  if (analysis.qpdfStructure?.orphanObjectRefs.length) {
    findings.push(makeFinding(
      "QPDF-UNREACHABLE-OBJECTS",
      "structure",
      "high",
      "direct",
      "Objetos xref no alcanzables desde las referencias del trailer",
      `${analysis.qpdfStructure.orphanObjectRefs.length} objetos incluidos en xref no se alcanzan desde las referencias recorridas. Son candidatos a objetos huérfanos/sleepers, no prueba de contenido malicioso ni de que sean recuperables.`,
      undefined,
      "Preservar el original y revisar offsets, revisiones incrementales y la interpretación de otro parser antes de limpiar o linearizar.",
      { count: analysis.qpdfStructure.orphanObjectRefs.length },
    ));
  }
  if (analysis.qpdfStructure?.structureWarnings.length) {
    findings.push(makeFinding(
      "QPDF-STRUCTURE-WARNINGS",
      "structure",
      "medium",
      "direct",
      "qpdf informó advertencias de estructura",
      `${analysis.qpdfStructure.structureWarnings.length} advertencias generadas por la comprobación de xref/JSON de qpdf. El informe conserva las líneas originales dentro de los datos del motor.`,
      undefined,
      "No aplicar sanitización automática hasta revisar las advertencias y validar el resultado con otro motor.",
      { warningCount: analysis.qpdfStructure.structureWarnings.length },
    ));
  }
  if (analysis.qpdfStructure?.encrypted) {
    const encryption = analysis.qpdfStructure.encryptionInfo;
    findings.push(makeFinding(
      "QPDF-ENCRYPTION-DICTIONARY",
      "encryption",
      "medium",
      "direct",
      "PDF cifrado según el diccionario de cifrado",
      `qpdf reporta revisión R${encryption.revision ?? "?"}, versión V${encryption.version ?? "?"}, longitud ${encryption.keyBits ?? "?"} bits y método ${encryption.method ?? "desconocido"}. Resultado de probar sin contraseña: ${encryption.emptyPasswordIsOwner === true ? "qpdf marcó coincidencia de propietario" : "qpdf no marcó coincidencia de propietario"}.`,
      undefined,
      "No confundir permisos PDF con controles de acceso fuertes. La comprobación de contraseña de propietario vacía requiere un procedimiento específico con gestión segura de credenciales.",
      { revision: encryption.revision, version: encryption.version, keyBits: encryption.keyBits, permissionBits: encryption.permissionBits },
    ));
    if (encryption.emptyPasswordIsOwner === true) {
      findings.push(makeFinding(
        "QPDF-EMPTY-OWNER-PASSWORD",
        "encryption",
        "high",
        "direct",
        "La contraseña vacía coincide con la contraseña de propietario",
        "qpdf informó ownerpasswordmatched al analizar el PDF sin proporcionar contraseña. Las restricciones del documento no deben considerarse una barrera de privacidad efectiva.",
        undefined,
        "No confiar en los permisos PDF como control de acceso; revisar el documento y los datos sensibles antes de compartirlo.",
      ));
    }
  }
  if (analysis.qpdfStructure && (
    analysis.qpdfStructure.features.openAction > 0 ||
    analysis.qpdfStructure.features.additionalActions > 0 ||
    analysis.qpdfStructure.features.javascript > 0 ||
    analysis.qpdfStructure.features.launchActions > 0 ||
    analysis.qpdfStructure.features.uriActions > 0 ||
    analysis.qpdfStructure.features.submitFormActions > 0
  )) {
    findings.push(makeFinding(
      "QPDF-ACTION-DICTIONARIES",
      "structure",
      "high",
      "direct",
      "Se observaron diccionarios/valores de acciones",
      `Claves candidatas: OpenAction=${analysis.qpdfStructure.features.openAction}, AA=${analysis.qpdfStructure.features.additionalActions}, JavaScript=${analysis.qpdfStructure.features.javascript}, Launch=${analysis.qpdfStructure.features.launchActions}, URI=${analysis.qpdfStructure.features.uriActions}, SubmitForm=${analysis.qpdfStructure.features.submitFormActions}. No se ejecutó código embebido.`,
      undefined,
      "Revisar destinos, acciones y contenido JavaScript como datos; no ejecutar el PDF durante el análisis.",
      analysis.qpdfStructure.features as unknown as Record<string, string | number | boolean | null>,
    ));
  }
  if (analysis.qpdfStructure && (
    analysis.qpdfStructure.features.pieceInfo > 0 ||
    analysis.qpdfStructure.features.thumbnails > 0 ||
    analysis.qpdfStructure.features.metadataStreams > 0 ||
    analysis.qpdfStructure.features.iccColorSpaces > 0 ||
    analysis.qpdfStructure.features.localPathCandidates > 0 ||
    analysis.qpdfStructure.features.guidCandidates > 0
  )) {
    const leaks = analysis.qpdfStructure.features;
    findings.push(makeFinding(
      "QPDF-LEAK-STRUCTURE-CANDIDATES",
      "privacy",
      leaks.localPathCandidates + leaks.guidCandidates > 0 ? "medium" : "low",
      leaks.localPathCandidates + leaks.guidCandidates > 0 ? "heuristic" : "direct",
      "Metadatos y vectores de fuga candidatos",
      `Inventario estructural: PieceInfo=${leaks.pieceInfo}, Thumb=${leaks.thumbnails}, streams Metadata=${leaks.metadataStreams}, ICCBased=${leaks.iccColorSpaces}; cadenas candidatas de ruta=${leaks.localPathCandidates}, GUID=${leaks.guidCandidates}. Los streams de imagen/XMP no se descomprimen para este recuento.`,
      undefined,
      "Revisar el objeto concreto con un extractor dedicado antes de afirmar que contiene datos personales; no se incluyen los valores de ruta/GUID en el informe.",
      { pieceInfo: leaks.pieceInfo, thumbnails: leaks.thumbnails, metadataStreams: leaks.metadataStreams, iccColorSpaces: leaks.iccColorSpaces, localPathCandidates: leaks.localPathCandidates, guidCandidates: leaks.guidCandidates },
    ));
  }
  if (analysis.qpdfStructure) {
    const container = analysis.qpdfStructure.containerSignals;
    if (container.trailingNonWhitespaceBytes > 0 || container.zipSignaturesOutsidePdfTrailer > 0 || (container.pdfHeaderOffset !== null && container.pdfHeaderOffset > 0)) {
      findings.push(makeFinding(
        "POLYGLOT-STRUCTURE-CANDIDATE",
        "structure",
        "medium",
        "heuristic",
        "Firmas de contenedor fuera de la estructura PDF esperada",
        `Header PDF en offset ${container.pdfHeaderOffset ?? "no encontrado"}; bytes no blancos tras EOF=${container.trailingNonWhitespaceBytes}; firmas ZIP fuera del trailer=${container.zipSignaturesOutsidePdfTrailer}. Son indicadores de contenedor combinado o datos anexos, no prueba de ejecución ni de intención.`,
        undefined,
        "Analizar una copia con más de un parser y conservar los bytes originales; este detector no identifica todas las familias polyglot.",
        { pdfHeaderOffset: container.pdfHeaderOffset, trailingBytes: container.trailingNonWhitespaceBytes, zipMarkers: container.zipSignaturesOutsidePdfTrailer },
      ));
    }
    if (container.eofMarkerCount > 1) {
      findings.push(makeFinding(
        "PDF-MULTIPLE-EOF-MARKERS",
        "structure",
        "info",
        "direct",
        "Múltiples marcadores %%EOF",
        `Se encontraron ${container.eofMarkerCount} marcadores EOF. Pueden corresponder a revisiones incrementales legítimas; no se concluye que haya datos residuales.`,
        undefined,
        "Comparar revisiones incrementales y rangos de firma con un analizador específico.",
        { eofMarkers: container.eofMarkerCount },
      ));
    }
    if (container.xobjectRecursionCycles > 0 || container.maximumXobjectDepth > 20) {
      findings.push(makeFinding(
        "XOBJECT-RECURSION-CANDIDATE",
        "limit",
        container.xobjectRecursionCycles > 0 ? "high" : "medium",
        "direct",
        "Recursión o profundidad elevada de Form XObjects",
        `Grafo de Form XObjects: ciclos=${container.xobjectRecursionCycles}, profundidad máxima=${container.maximumXobjectDepth}. Se detecta sobre diccionarios; el contenido gráfico real requiere validación con renderer aislado.`,
        undefined,
        "No renderizar sin límites; revisar el grafo y limitar profundidad/operadores en el motor de validación.",
        { cycles: container.xobjectRecursionCycles, maximumDepth: container.maximumXobjectDepth },
      ));
    }
    if (analysis.qpdfStructure.objectCount > 20_000 || analysis.qpdfStructure.streamCount > 15_000) {
      findings.push(makeFinding(
        "PDF-STRUCTURE-COMPLEXITY",
        "limit",
        "medium",
        "direct",
        "Complejidad estructural elevada",
        `El PDF contiene ${analysis.qpdfStructure.objectCount} objetos y ${analysis.qpdfStructure.streamCount} streams. Los límites superiores impiden un inventario ilimitado, pero esto no mide bytes descomprimidos.`,
        undefined,
        "Mantener el timeout y revisar con un entorno aislado antes de ejecutar conversiones o saneado.",
        { objects: analysis.qpdfStructure.objectCount, streams: analysis.qpdfStructure.streamCount },
      ));
    }
  }
  if (analysis.qpdfStructure && analysis.qpdfStructure.features.embeddedFiles > 0) {
    findings.push(makeFinding(
      "QPDF-EMBEDDED-FILES",
      "privacy",
      "medium",
      "direct",
      "Adjuntos PDF detectados",
      `Se encontraron ${analysis.qpdfStructure.features.embeddedFiles} estructuras /EmbeddedFiles. El recuento no abre ni inspecciona el contenido de cada adjunto.`,
      undefined,
      "Revisar nombres, tipos y hashes de cada adjunto antes de compartir o sanear.",
      { embeddedFiles: analysis.qpdfStructure.features.embeddedFiles },
    ));
  }
  if (analysis.qpdfStructure && analysis.qpdfStructure.features.xfa > 0) {
    findings.push(makeFinding(
      "QPDF-XFA-PRESENCE",
      "structure",
      "medium",
      "direct",
      "Formulario XFA detectado",
      `Se encontraron ${analysis.qpdfStructure.features.xfa} entradas /XFA. El contenido XFA no se interpretó en este slice.`,
      undefined,
      "Validar el formulario con un parser XFA compatible antes de editar o aplanar.",
      { xfaEntries: analysis.qpdfStructure.features.xfa },
    ));
  }
  if (analysis.qpdfStructure && analysis.qpdfStructure.features.optionalContentGroups > 0) {
    findings.push(makeFinding(
      "QPDF-OCG-PRESENCE",
      "invisible-content",
      "info",
      "direct",
      "Grupos OCG en el inventario PDF",
      `Se encontraron ${analysis.qpdfStructure.features.optionalContentGroups} objetos /OCG. No demuestra que todos estén ocultos ni qué contenido dibujado controla cada grupo.`,
      undefined,
      "Comparar las configuraciones OCG y renderizar las combinaciones relevantes.",
      { ocgObjects: analysis.qpdfStructure.features.optionalContentGroups },
    ));
  }
  if (analysis.qpdfStructure && analysis.qpdfStructure.features.signatures > 0) {
    findings.push(makeFinding(
      "QPDF-SIGNATURE-OBJECTS",
      "signature",
      "medium",
      "direct",
      "Se observaron objetos candidatos a firma",
      `${analysis.qpdfStructure.features.signatures} claves /Sig o /ByteRange encontradas. Esto no valida la firma ni acredita el rango cubierto.`,
      undefined,
      "Usar un verificador criptográfico de firmas antes de confiar en el documento o editarlo.",
      { candidateSignatureKeys: analysis.qpdfStructure.features.signatures },
    ));
  }
  if (analysis.document.hiddenOptionalContentGroupNames.length > 0) {
    findings.push(makeFinding(
      "HIDDEN-OPTIONAL-CONTENT-GROUPS",
      "invisible-content",
      "medium",
      "direct",
      "Capas configuradas como ocultas",
      `${analysis.document.hiddenOptionalContentGroupNames.length} grupo(s) de contenido opcional aparecen ocultos en la configuración activa de pdf.js. No se ha relacionado cada grupo con el texto o los gráficos de página que contiene.`,
      undefined,
      "Revisar las capas con una herramienta de estructura y repetir el análisis forzando cada OCG visible.",
      { hiddenGroups: analysis.document.hiddenOptionalContentGroupNames.length },
    ));
  }

  for (const page of analysis.pages) {
    if (page.mupdfPage && page.parserTextHashMatch === false) {
      findings.push(makeFinding(
        `PARSER-TEXT-DIFF-P${page.page}`,
        "invisible-content",
        "low",
        "heuristic",
        "Los extractores independientes no devuelven el mismo texto normalizado",
        `pdf.js informa ${page.textCharacterCount} caracteres y MuPDF ${page.mupdfPage.textCharacterCount}; la diferencia absoluta es ${page.parserCharacterDelta}. Esto puede deberse a orden, ligaduras, espacios, mapas ToUnicode o contenido no visible; no es prueba de ocultación.`,
        page.page,
        "Comparar las cajas de glifos y el render. No incluir texto extraído en informes compartidos.",
        { pdfjsCharacters: page.textCharacterCount, mupdfCharacters: page.mupdfPage.textCharacterCount, absoluteDelta: page.parserCharacterDelta },
      ));
    }
    if (page.textRenderMode3Operators > 0) {
      findings.push(makeFinding(
        `HIDDEN-TEXT-MODE3-P${page.page}`,
        "invisible-content",
        "high",
        "direct",
        "Operadores de texto en modo de no pintado",
        `${page.textRenderMode3Operators} operadores de texto usan rendering mode 3 en la página ${page.page}. Esto es evidencia de texto no dibujado, pero pdf.js no los correlaciona aquí con cadenas concretas.`,
        page.page,
        "Inspeccionar el content stream y el texto extraído antes de compartir o sanear.",
        { operatorCount: page.textRenderMode3Operators, textItems: page.textItemCount },
      ));
    }
    if (page.whiteFillTextOperators > 0) {
      findings.push(makeFinding(
        `WHITE-FILL-TEXT-P${page.page}`,
        "invisible-content",
        "medium",
        "heuristic",
        "Texto con color de relleno blanco",
        `${page.whiteFillTextOperators} operadores de texto usan un color de relleno cercano a blanco. No demuestra que el fondo también sea blanco ni que el texto sea ilegible.`,
        page.page,
        "Comparar con el render y verificar color de fondo, transparencia y grupos de contenido opcional.",
        { operatorCount: page.whiteFillTextOperators },
      ));
    }
    if (page.renderContrastCheckedItems > 0 && page.renderNoContrastItems > 0) {
      findings.push(makeFinding(
        `RASTER-NO-CONTRAST-P${page.page}`,
        "invisible-content",
        page.renderNoContrastItems / page.renderContrastCheckedItems > 0.2 ? "high" : "medium",
        "heuristic",
        "Elementos de texto sin contraste detectable en el render",
        `${page.renderNoContrastItems} de ${page.renderContrastCheckedItems} cajas de texto no mostraron variación tonal suficiente a escala ${page.renderScale?.toFixed(2)}. Puede deberse a blanco sobre blanco, clipping, fuentes no renderizadas u otra causa.`,
        page.page,
        "Revisar el render ampliado y el content stream; este indicio no identifica por sí solo el mecanismo.",
        { checked: page.renderContrastCheckedItems, noContrast: page.renderNoContrastItems, renderScale: page.renderScale },
      ));
    }
    if (page.subPointTextItems > 0) {
      findings.push(makeFinding(
        `SUBPOINT-TEXT-P${page.page}`,
        "invisible-content",
        "medium",
        "heuristic",
        "Texto con tamaño inferior a un punto",
        `${page.subPointTextItems} elementos de texto tienen altura estimada menor de 1 pt en el texto extraído. La altura es una aproximación y puede variar con fuentes transformadas.`,
        page.page,
        "Comparar con el render a escala ampliada y revisar matrices de texto y gráficos de estado.",
        { itemCount: page.subPointTextItems },
      ));
    }
    if (page.outsideCropBoxItems > 0 || page.partialCropBoxItems > 0) {
      findings.push(makeFinding(
        `CROPBOX-TEXT-P${page.page}`,
        "invisible-content",
        page.outsideCropBoxItems > 0 ? "high" : "medium",
        "heuristic",
        "Texto fuera o parcialmente fuera del CropBox",
        `${page.outsideCropBoxItems} elementos aparecen completamente fuera del área renderizada y ${page.partialCropBoxItems} cruzan su límite. Esto señala contenido no visible en el render estándar, no necesariamente ocultación intencional.`,
        page.page,
        "Inspeccionar MediaBox/CropBox y comparar con otros visores antes de concluir.",
        { outside: page.outsideCropBoxItems, partial: page.partialCropBoxItems },
      ));
    }
    if (page.zeroWidthCharacterCount > 0 || page.bidiControlCharacterCount > 0 || page.mixedScriptTextItems > 0) {
      findings.push(makeFinding(
        `UNICODE-STEALTH-P${page.page}`,
        "invisible-content",
        page.zeroWidthCharacterCount > 0 || page.bidiControlCharacterCount > 0 ? "high" : "medium",
        "direct",
        "Controles Unicode invisibles o mezcla de scripts",
        `Texto extraído contiene ${page.zeroWidthCharacterCount} caracteres zero-width/soft-hyphen, ${page.bidiControlCharacterCount} controles bidi y ${page.mixedScriptTextItems} elementos con scripts Latin/Greek/Cyrillic mezclados. No se guarda texto literal en el informe.`,
        page.page,
        "Revisar el texto por código Unicode; la mezcla de scripts puede ser legítima en texto multilingüe.",
        { zeroWidth: page.zeroWidthCharacterCount, bidi: page.bidiControlCharacterCount, mixedScriptItems: page.mixedScriptTextItems },
      ));
    }
    if (page.actualTextMarkers > 0) {
      findings.push(makeFinding(
        `ACTUALTEXT-MARKER-P${page.page}`,
        "invisible-content",
        "info",
        "direct",
        "Marcadores /ActualText presentes",
        `Se observaron ${page.actualTextMarkers} scopes marcados compatibles con /ActualText. Este primer slice no compara su contenido con los glifos dibujados.`,
        page.page,
        "Comparar el texto accesible con los operadores y el render mediante un analizador de content streams dedicado.",
        { markers: page.actualTextMarkers },
      ));
    }
    if (page.optionalContentScopes > 0) {
      findings.push(makeFinding(
        `OCG-SCOPE-P${page.page}`,
        "invisible-content",
        "medium",
        "direct",
        "Contenido marcado como opcional (OCG/OCMD candidato)",
        `Se encontraron ${page.optionalContentScopes} inicios de scope con etiqueta OC. No se pudo demostrar que el contenido esté oculto en la configuración activa.`,
        page.page,
        "Revisar cada grupo de capas y analizar el resultado con configuraciones visibles/ocultas.",
        { scopes: page.optionalContentScopes },
      ));
    }
  }

  findings.push(makeFinding(
    "STRUCTURE-REVISION-LIMITATION",
    "structure",
    "medium",
    "unavailable",
    "El inventario no verifica todas las revisiones ni firma criptográfica",
    "qpdf enumera el xref y objetos de la revisión interpretada; este módulo no reconstruye todo el historial incremental ni valida firmas, certificados o ByteRange.",
    undefined,
    "No usar el resultado como certificado de autenticidad. Añadir un módulo de revisiones y un verificador criptográfico de firmas antes de decisiones periciales.",
  ));
  return findings;
}

export const structureVisibilityModule: PdfToolModule<
  StructureVisibilityAnalysis,
  StructureVisibilityPreview,
  StructureVisibilityResult
> = {
  id: MODULE_ID,
  version: MODULE_VERSION,
  mode: "read-only",
  analyze: analyzePdf,
  async preview(_input, context) {
    const requested = context.selectedPage ?? 1;
    const selectedPage = Math.min(
      Math.max(1, requested),
      Math.max(1, context.analysis.document.pageCount),
    );
    return { analysis: context.analysis, selectedPage };
  },
  async apply() {
    throw new Error("Este módulo es de solo lectura y nunca escribe el PDF.");
  },
  async report(input, context): Promise<AuditReport<StructureVisibilityAnalysis>> {
    if (input.size > STRUCTURE_VISIBILITY_LIMITS.maxInputBytes) {
      throw new Error("El archivo supera el límite local para generar el informe.");
    }
    const bytes = new Uint8Array(await input.arrayBuffer());
    const name = input instanceof File ? input.name : "documento.pdf";
    return {
      schemaVersion: 1,
      operationId: crypto.randomUUID(),
      moduleId: MODULE_ID,
      moduleVersion: MODULE_VERSION,
      createdAt: new Date().toISOString(),
      input: {
        name,
        byteLength: bytes.byteLength,
        sha256: await sha256(bytes),
      },
      engine: {
        name: "pdf.js + WebCrypto",
        version: `pdf.js ${PDFJS_VERSION}; qpdf ${context.analysis.qpdfStructure?.qpdfVersion ?? "no disponible"}; MuPDF ${context.analysis.mupdfAudit?.engineVersion ?? "no disponible"}; ${HASH_ENGINE_VERSION}`,
        mode: "read-only",
      },
      findings: findingsFromAnalysis(context.analysis),
      data: context.analysis,
      limitations: context.analysis.unsupportedInspection,
      warnings: [
        "El hash identifica exactamente los bytes analizados; no acredita origen, autenticidad ni cadena de custodia.",
        "El análisis es local en este dispositivo y no envía el documento a un servidor.",
        "El informe puede incluir nombre de archivo, metadatos de título/autoría, nombres de adjuntos y nombres de campos; revíselo antes de compartirlo.",
        "Un resultado sin hallazgos no demuestra que el PDF esté libre de contenido oculto o vectores de fuga.",
      ],
    };
  },
};
