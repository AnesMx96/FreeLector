import type { BookKind, BookMeta } from "./types";

/* ==========================================================================
   Modelo intermedio: bloques de documento
   ========================================================================== */

export type BlockType = "heading" | "paragraph" | "listItem" | "quote" | "code";

export interface DocBlock {
  type: BlockType;
  level?: number;
  text: string;
  pageBreakBefore?: boolean;
}

export type TargetExt = "pdf" | "docx" | "md" | "txt" | "html" | "epub";

export interface ConversionTarget {
  ext: TargetExt;
  kind: BookKind;
  label: string;
  description: string;
}

export const CONVERSION_TARGETS: ConversionTarget[] = [
  {
    ext: "pdf",
    kind: "pdf",
    label: "PDF",
    description: "Documento con paginación fija, listo para imprimir o compartir.",
  },
  {
    ext: "docx",
    kind: "docx",
    label: "Word (DOCX)",
    description: "Editable en Microsoft Word, LibreOffice o Google Docs.",
  },
  {
    ext: "md",
    kind: "markdown",
    label: "Markdown",
    description: "Texto con formato ligero, encabezados y listas.",
  },
  {
    ext: "txt",
    kind: "text",
    label: "Texto plano",
    description: "Solo el texto, sin formatos ni estilos.",
  },
  {
    ext: "html",
    kind: "html",
    label: "HTML",
    description: "Página web ligera con estilos incrustados.",
  },
  {
    ext: "epub",
    kind: "epub",
    label: "EPUB",
    description: "Libro electrónico reflowable para lectores compatibles.",
  },
];

export function conversionTargetsFor(kind: BookKind): ConversionTarget[] {
  if (kind === "image") {
    return CONVERSION_TARGETS.filter((target) => target.ext === "pdf");
  }
  return CONVERSION_TARGETS.filter((target) => target.kind !== kind);
}

export interface ConversionResult {
  blob: Blob;
  kind: BookKind;
  ext: string;
}

export async function convertDocument(
  blob: Blob,
  meta: Pick<BookMeta, "kind" | "title">,
  targetExt: TargetExt,
): Promise<ConversionResult> {
  const target = CONVERSION_TARGETS.find((item) => item.ext === targetExt);
  if (!target || target.kind === meta.kind) {
    throw new Error("Ese formato de destino no es válido para este documento.");
  }

  if (meta.kind === "image") {
    if (targetExt !== "pdf") {
      throw new Error("Las imágenes solo se pueden convertir a PDF.");
    }
    return { blob: await imageToPdf(blob), kind: "pdf", ext: "pdf" };
  }

  const blocks = await extractBlocks(blob, meta.kind);
  if (blocks.length === 0) {
    throw new Error(
      meta.kind === "pdf"
        ? "Este PDF no contiene texto seleccionable (puede ser un documento escaneado), así que no se puede convertir."
        : "No se ha encontrado texto convertible en este documento.",
    );
  }

  switch (targetExt) {
    case "pdf":
      return { blob: await blocksToPdf(blocks, meta.title), kind: "pdf", ext: "pdf" };
    case "docx":
      return { blob: await blocksToDocx(blocks, meta.title), kind: "docx", ext: "docx" };
    case "md":
      return {
        blob: new Blob([blocksToMarkdown(blocks)], { type: "text/markdown;charset=utf-8" }),
        kind: "markdown",
        ext: "md",
      };
    case "txt":
      return {
        blob: new Blob([blocksToText(blocks)], { type: "text/plain;charset=utf-8" }),
        kind: "text",
        ext: "txt",
      };
    case "html":
      return {
        blob: new Blob([blocksToHtml(blocks, meta.title)], {
          type: "text/html;charset=utf-8",
        }),
        kind: "html",
        ext: "html",
      };
    case "epub":
      return { blob: await blocksToEpub(blocks, meta.title), kind: "epub", ext: "epub" };
  }
}

/* ==========================================================================
   Extracción: documento -> bloques
   ========================================================================== */

async function extractBlocks(blob: Blob, kind: BookKind): Promise<DocBlock[]> {
  switch (kind) {
    case "pdf":
      return extractPdfBlocks(blob);
    case "docx":
      return extractDocxBlocks(blob);
    case "epub":
      return extractEpubBlocks(blob);
    case "markdown":
      return extractMarkdownBlocks(blob);
    case "html":
      return extractHtmlBlocks(blob);
    case "text":
      return textToBlocks(await blob.text());
    case "image":
      return [];
  }
}

function cleanInline(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function hasBlockChild(element: Element): boolean {
  const selector =
    "p,div,section,article,main,header,footer,aside,h1,h2,h3,h4,h5,h6,ul,ol,li,blockquote,pre,table,hr,figure,figcaption,dl,dt,dd";
  return Array.from(element.children).some((child) => child.matches(selector));
}

function htmlToBlocks(html: string): DocBlock[] {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  return elementToBlocks(parsed.body);
}

function elementToBlocks(root: Element): DocBlock[] {
  const blocks: DocBlock[] = [];

  const push = (block: DocBlock) => {
    if (block.type === "code") {
      const text = block.text.replace(/\s+$/, "");
      if (text.trim()) blocks.push({ ...block, text });
    } else {
      const text = cleanInline(block.text);
      if (text) blocks.push({ ...block, text });
    }
  };

  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = cleanInline(node.textContent ?? "");
      if (text) blocks.push({ type: "paragraph", text });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();

    if (["script", "style", "noscript", "svg", "canvas", "iframe", "object", "head"].includes(tag)) {
      return;
    }
    if (/^h[1-6]$/.test(tag)) {
      push({ type: "heading", level: Number(tag[1]), text: element.textContent ?? "" });
      return;
    }
    if (tag === "p") {
      push({ type: "paragraph", text: element.textContent ?? "" });
      return;
    }
    if (tag === "ul" || tag === "ol") {
      for (const child of Array.from(element.children)) {
        if (child.tagName.toLowerCase() === "li") {
          push({ type: "listItem", text: child.textContent ?? "" });
        } else {
          visit(child);
        }
      }
      return;
    }
    if (tag === "li") {
      push({ type: "listItem", text: element.textContent ?? "" });
      return;
    }
    if (tag === "blockquote") {
      const paragraphs = Array.from(element.querySelectorAll("p"));
      if (paragraphs.length > 0) {
        for (const paragraph of paragraphs) {
          push({ type: "quote", text: paragraph.textContent ?? "" });
        }
      } else {
        push({ type: "quote", text: element.textContent ?? "" });
      }
      return;
    }
    if (tag === "pre") {
      push({ type: "code", text: element.textContent ?? "" });
      return;
    }
    if (tag === "table") {
      for (const row of Array.from(element.querySelectorAll("tr"))) {
        const cells = Array.from(row.children)
          .map((cell) => cleanInline(cell.textContent ?? ""))
          .filter(Boolean);
        if (cells.length > 0) {
          push({ type: "paragraph", text: cells.join("  |  ") });
        }
      }
      return;
    }
    if (tag === "hr" || tag === "br" || tag === "img") return;

    if (
      [
        "div",
        "section",
        "article",
        "main",
        "header",
        "footer",
        "aside",
        "figure",
        "figcaption",
        "dl",
        "dt",
        "dd",
        "center",
        "body",
      ].includes(tag)
    ) {
      if (hasBlockChild(element)) {
        element.childNodes.forEach(visit);
      } else {
        push({ type: "paragraph", text: element.textContent ?? "" });
      }
      return;
    }

    if (hasBlockChild(element)) {
      element.childNodes.forEach(visit);
    } else {
      const text = cleanInline(element.textContent ?? "");
      if (text) push({ type: "paragraph", text });
    }
  };

  visit(root);
  return blocks;
}

function textToBlocks(text: string): DocBlock[] {
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  const chunks = normalized.split(/\n\s*\n+/);
  const blocks: DocBlock[] = [];
  for (const chunk of chunks) {
    const lines = chunk
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    const joined = lines.join(" ").replace(/[ \t]+/g, " ").trim();
    if (joined) blocks.push({ type: "paragraph", text: joined });
  }
  return blocks;
}

async function extractMarkdownBlocks(blob: Blob): Promise<DocBlock[]> {
  const text = await blob.text();
  const { marked } = await import("marked");
  const html = await marked.parse(text, { gfm: true, breaks: false });
  return htmlToBlocks(typeof html === "string" ? html : String(html));
}

async function extractHtmlBlocks(blob: Blob): Promise<DocBlock[]> {
  const text = await blob.text();
  const parsed = new DOMParser().parseFromString(text, "text/html");
  parsed
    .querySelectorAll("script, style, noscript, iframe, object")
    .forEach((node) => node.remove());
  return elementToBlocks(parsed.body);
}

/* ---------- DOCX ---------- */

interface MammothLike {
  convertToHtml(
    input: { arrayBuffer: ArrayBuffer },
    options?: Record<string, unknown>,
  ): Promise<{ value: string; messages?: unknown[] }>;
  images?: {
    imgElement(prepare: () => Promise<{ src: string }>): unknown;
  };
}

async function loadMammoth(): Promise<MammothLike> {
  const mod = (await import("mammoth")) as unknown as { default?: MammothLike } & MammothLike;
  return mod.default ?? mod;
}

async function extractDocxBlocks(blob: Blob): Promise<DocBlock[]> {
  const mammoth = await loadMammoth();
  const options: Record<string, unknown> = {};
  if (mammoth.images?.imgElement) {
    options.convertImage = mammoth.images.imgElement(async () => ({ src: "" }));
  }
  const result = await mammoth.convertToHtml({ arrayBuffer: await blob.arrayBuffer() }, options);
  return htmlToBlocks(result.value ?? "");
}

/* ---------- EPUB ---------- */

interface ZipEntryLike {
  async(type: "string"): Promise<string>;
}

interface ZipLike {
  file(path: string): ZipEntryLike | null;
  files: Record<string, unknown>;
}

interface ZipInstance {
  file(
    path: string,
    data: string,
    options?: { compression?: "STORE" | "DEFLATE" },
  ): unknown;
  generateAsync(options: { type: "blob"; mimeType?: string }): Promise<Blob>;
}

interface JSZipStatic {
  new (): ZipInstance;
  loadAsync(data: ArrayBuffer): Promise<ZipLike>;
}

async function loadJSZip(): Promise<JSZipStatic> {
  const mod = (await import("jszip")) as unknown as { default?: JSZipStatic } & JSZipStatic;
  return mod.default ?? mod;
}

function zipDir(path: string): string {
  const index = path.lastIndexOf("/");
  return index >= 0 ? path.slice(0, index + 1) : "";
}

function resolveZipPath(baseDir: string, href: string): string {
  const clean = decodeURIComponent(href.split("#")[0].split("?")[0]);
  const raw = clean.startsWith("/") ? clean.slice(1) : baseDir + clean;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

async function readZipText(zip: ZipLike, path: string): Promise<string | null> {
  const direct = zip.file(path);
  if (direct) return direct.async("string");
  const decoded = decodeURIComponent(path);
  if (decoded !== path) {
    const entry = zip.file(decoded);
    if (entry) return entry.async("string");
  }
  return null;
}

async function extractEpubBlocks(blob: Blob): Promise<DocBlock[]> {
  const JSZip = await loadJSZip();
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const parser = new DOMParser();

  const containerXml = await readZipText(zip, "META-INF/container.xml");
  if (!containerXml) throw new Error("El EPUB no tiene un contenedor válido.");
  const containerDoc = parser.parseFromString(containerXml, "application/xml");
  const rootfile = containerDoc.getElementsByTagName("rootfile")[0];
  const opfPath = rootfile?.getAttribute("full-path");
  if (!opfPath) throw new Error("No se encontró el archivo de contenido del EPUB.");

  const opfXml = await readZipText(zip, opfPath);
  if (!opfXml) throw new Error("No se pudo leer el contenido del EPUB.");
  const opfDoc = parser.parseFromString(opfXml, "application/xml");
  const opfDir = zipDir(opfPath);

  const manifest = new Map<string, string>();
  for (const item of Array.from(opfDoc.getElementsByTagName("item"))) {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    if (id && href) manifest.set(id, href);
  }

  const blocks: DocBlock[] = [];
  const spine = Array.from(opfDoc.getElementsByTagName("itemref"));
  const orderedHrefs: string[] = [];
  for (const itemref of spine) {
    const idref = itemref.getAttribute("idref");
    if (!idref) continue;
    const href = manifest.get(idref);
    if (href) orderedHrefs.push(href);
  }
  if (orderedHrefs.length === 0) {
    for (const [id, href] of manifest) {
      if (/\.x?html?$/i.test(href) && !/nav|toc/i.test(id)) orderedHrefs.push(href);
    }
  }

  for (const href of orderedHrefs) {
    const path = resolveZipPath(opfDir, href);
    const content = await readZipText(zip, path);
    if (!content) continue;
    const doc = parser.parseFromString(content, "text/html");
    doc.querySelectorAll("script, style, nav").forEach((node) => node.remove());
    blocks.push(...elementToBlocks(doc.body));
  }
  return blocks;
}

/* ---------- PDF ---------- */

interface PdfLine {
  y: number;
  height: number;
  x: number;
  endX: number;
  text: string;
}

async function extractPdfBlocks(blob: Blob): Promise<DocBlock[]> {
  const { pdfjs } = await import("./pdfjs");
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
  try {
    const doc = await loadingTask.promise;
    const pages: Array<{ width: number; lines: PdfLine[] }> = [];

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items = content.items
        .map((item) => {
          if (!("str" in item) || typeof item.str !== "string") return null;
          if (!item.str.trim()) return null;
          const transform = item.transform as number[];
          const height =
            Math.abs(item.height ?? 0) ||
            Math.hypot(transform[2] ?? 0, transform[3] ?? 0) ||
            10;
          return {
            str: item.str,
            x: transform[4] ?? 0,
            y: transform[5] ?? 0,
            width: item.width ?? 0,
            height,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);

      if (items.length === 0) continue;
      items.sort((a, b) => (Math.abs(a.y - b.y) > 1 ? b.y - a.y : a.x - b.x));

      const grouped: Array<{ y: number; height: number; items: typeof items }> = [];
      for (const item of items) {
        const tolerance = Math.max(2, item.height * 0.4);
        let bucket: (typeof grouped)[number] | undefined;
        for (let i = grouped.length - 1; i >= 0 && i >= grouped.length - 6; i -= 1) {
          if (Math.abs(grouped[i].y - item.y) <= tolerance) {
            bucket = grouped[i];
            break;
          }
        }
        if (bucket) {
          bucket.items.push(item);
          bucket.y = (bucket.y * (bucket.items.length - 1) + item.y) / bucket.items.length;
          bucket.height = Math.max(bucket.height, item.height);
        } else {
          grouped.push({ y: item.y, height: item.height, items: [item] });
        }
      }

      const lines: PdfLine[] = [];
      for (const group of grouped) {
        const sorted = group.items.sort((a, b) => a.x - b.x);
        let text = "";
        let prevEnd = Number.NEGATIVE_INFINITY;
        let minX = Number.POSITIVE_INFINITY;
        let maxEnd = Number.NEGATIVE_INFINITY;
        for (const item of sorted) {
          const piece = item.str.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
          if (!piece.trim()) {
            prevEnd = Math.max(prevEnd, item.x + item.width);
            continue;
          }
          const gap = item.x - prevEnd;
          if (
            text &&
            !text.endsWith(" ") &&
            !piece.startsWith(" ") &&
            gap > Math.max(1, item.height * 0.15)
          ) {
            text += " ";
          }
          text += piece;
          minX = Math.min(minX, item.x);
          prevEnd = item.x + item.width;
          maxEnd = Math.max(maxEnd, prevEnd);
        }
        const cleanText = text.replace(/\s+/g, " ").trim();
        if (!cleanText) continue;
        lines.push({
          y: group.y,
          height: group.height,
          x: minX,
          endX: maxEnd,
          text: cleanText,
        });
      }

      if (lines.length > 0) {
        lines.sort((a, b) => b.y - a.y);
        pages.push({ width: viewport.width, lines });
      }
    }

    const heights = pages
      .flatMap((page) => page.lines.map((line) => line.height))
      .sort((a, b) => a - b);
    const median = heights[Math.floor(heights.length / 2)] || 12;

    const blocks: DocBlock[] = [];
    for (const page of pages) {
      let pageHasBlock = false;
      let prev: PdfLine | null = null;
      let current: DocBlock | null = null;
      const pageRight = page.width * 0.82;

      const flush = () => {
        if (current) {
          blocks.push(current);
          current = null;
        }
      };

      for (const line of page.lines) {
        // Ignorar números de página sueltos
        if (/^[-–—]?\s*\d{1,3}\s*[-–—]?$/.test(line.text) && page.lines.length > 4) {
          continue;
        }

        const isHeading = line.height >= median * 1.35 && line.text.length <= 180;
        if (isHeading) {
          flush();
          const level = line.height >= median * 2.1 ? 1 : line.height >= median * 1.7 ? 2 : 3;
          blocks.push({
            type: "heading",
            level,
            text: line.text,
            pageBreakBefore: !pageHasBlock && blocks.length > 0,
          });
          pageHasBlock = true;
          prev = line;
          continue;
        }

        const listMatch = line.text.match(/^(?:[•●○◦▪▫■□▶►–-]\s+|\d{1,3}[.)]\s+)/);
        if (listMatch) {
          flush();
          blocks.push({
            type: "listItem",
            text: line.text.slice(listMatch[0].length).trim(),
            pageBreakBefore: !pageHasBlock && blocks.length > 0,
          });
          pageHasBlock = true;
          prev = line;
          continue;
        }

        const gap = prev ? prev.y - line.y : 0;
        const prevEndsSentence = prev ? /[.!?:;»”"']$/.test(prev.text) : false;
        const prevShort = prev ? prev.endX < pageRight && prev.text.length > 20 : false;
        const newParagraph =
          !current ||
          gap > line.height * 1.75 ||
          (prevEndsSentence && prevShort);
        if (newParagraph) {
          flush();
          current = {
            type: "paragraph",
            text: line.text,
            pageBreakBefore: !pageHasBlock && blocks.length > 0,
          };
          pageHasBlock = true;
        } else {
          // current siempre está definido aquí porque newParagraph es false solo si !current es falso
          if (current) {
            const joined = current.text;
            if (/[-–—]$/.test(joined)) {
              current.text = joined.replace(/[-–—]$/, "") + line.text;
            } else {
              current.text = `${joined} ${line.text}`;
            }
          }
        }
        prev = line;
      }
      flush();
    }

    return blocks;
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      /* tarea ya destruida */
    }
  }
}

/* ==========================================================================
   Escritura: bloques -> formato de destino
   ========================================================================== */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function blocksToText(blocks: DocBlock[]): string {
  const parts = blocks.map((block) => {
    if (block.type === "listItem") return `- ${block.text}`;
    if (block.type === "quote") return `> ${block.text}`;
    return block.text;
  });
  return `${parts.join("\n\n")}\n`;
}

function blocksToMarkdown(blocks: DocBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === "heading") {
      parts.push(`${"#".repeat(Math.min(6, Math.max(1, block.level ?? 1)))} ${block.text}`);
    } else if (block.type === "listItem") {
      parts.push(`- ${block.text}`);
    } else if (block.type === "quote") {
      parts.push(`> ${block.text}`);
    } else if (block.type === "code") {
      parts.push(`\`\`\`\n${block.text}\n\`\`\``);
    } else {
      parts.push(block.text);
    }
  }
  return `${parts.join("\n\n")}\n`;
}

function blocksToBodyHtml(blocks: DocBlock[]): string {
  const parts: string[] = [];
  let inList = false;
  for (const block of blocks) {
    if (block.type === "listItem") {
      if (!inList) {
        parts.push("<ul>");
        inList = true;
      }
      parts.push(`  <li>${escapeHtml(block.text)}</li>`);
      continue;
    }
    if (inList) {
      parts.push("</ul>");
      inList = false;
    }
    if (block.type === "heading") {
      const level = Math.min(6, Math.max(1, block.level ?? 1));
      parts.push(`<h${level}>${escapeHtml(block.text)}</h${level}>`);
    } else if (block.type === "quote") {
      parts.push(`<blockquote>${escapeHtml(block.text)}</blockquote>`);
    } else if (block.type === "code") {
      parts.push(`<pre><code>${escapeHtml(block.text)}</code></pre>`);
    } else {
      parts.push(`<p>${escapeHtml(block.text)}</p>`);
    }
  }
  if (inList) parts.push("</ul>");
  return parts.join("\n");
}

function blocksToHtml(blocks: DocBlock[], title: string): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { margin: 0; background: #f5f2ea; color: #1c1917; font-family: Georgia, "Times New Roman", serif; line-height: 1.7; }
  main { max-width: 760px; margin: 40px auto; padding: 48px 56px; background: #fff; border-radius: 16px; box-shadow: 0 8px 28px rgba(28,25,23,.08); }
  h1,h2,h3,h4,h5,h6 { font-family: system-ui, "Segoe UI", Arial, sans-serif; line-height: 1.25; letter-spacing: -0.02em; margin: 1.5em 0 .6em; }
  h1:first-child, h2:first-child, h3:first-child, p:first-child { margin-top: 0; }
  p { margin: 0 0 1em; }
  ul { margin: 0 0 1em; padding-left: 1.4em; }
  li { margin: .35em 0; }
  blockquote { margin: 1.2em 0; padding: .4em 1.1em; border-left: 3px solid #141414; background: rgba(20,20,20,.05); color: #4a4a48; }
  pre { padding: 16px 18px; overflow-x: auto; background: #efebe1; border: 1px solid #e6e0d4; border-radius: 10px; line-height: 1.5; }
  code { font-family: Consolas, "JetBrains Mono", monospace; font-size: .9em; }
  @media (max-width: 640px) { main { margin: 0; padding: 28px 20px; border-radius: 0; } }
</style>
</head>
<body>
<main>
${blocksToBodyHtml(blocks)}
</main>
</body>
</html>
`;
}

/* ---------- PDF (jsPDF) ---------- */

function pdfSafe(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\u2022/g, "-")
    .replace(/\u00A0/g, " ")
    .replace(
      /[^\u0000-\u00FF\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178\n]/g,
      "?",
    );
}

async function blocksToPdf(blocks: DocBlock[], title: string): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  pdf.setProperties({ title, creator: "FreeLector" });

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 56;
  const maxWidth = pageWidth - margin * 2;
  let y = margin;

  const ensureSpace = (height: number) => {
    if (y + height > pageHeight - margin) {
      pdf.addPage();
      y = margin;
    }
  };

  const drawLines = (
    text: string,
    options: {
      size: number;
      lineHeight: number;
      fontStyle: "normal" | "bold" | "italic";
      fontFamily: "helvetica" | "times" | "courier";
      color: [number, number, number];
      indent?: number;
      bullet?: string;
      spaceAfter: number;
    },
  ) => {
    pdf.setFont(options.fontFamily, options.fontStyle);
    pdf.setFontSize(options.size);
    pdf.setTextColor(...options.color);
    const indent = options.indent ?? 0;
    const lines = pdf.splitTextToSize(pdfSafe(text), maxWidth - indent) as string[];
    lines.forEach((line, index) => {
      ensureSpace(options.lineHeight);
      if (options.bullet && index === 0) {
        pdf.text(options.bullet, margin, y + options.size * 0.85);
      }
      pdf.text(line, margin + indent, y + options.size * 0.85);
      y += options.lineHeight;
    });
    y += options.spaceAfter;
  };

  blocks.forEach((block, index) => {
    if (index > 0 && block.pageBreakBefore) {
      if (y > margin + 1) {
        pdf.addPage();
        y = margin;
      }
    }
    if (block.type === "heading") {
      const level = Math.min(4, Math.max(1, block.level ?? 1));
      const size = [20, 16, 13.5, 12][level - 1];
      if (index > 0) y += 8;
      drawLines(block.text, {
        size,
        lineHeight: size * 1.35,
        fontStyle: "bold",
        fontFamily: "helvetica",
        color: [28, 25, 23],
        spaceAfter: 10,
      });
    } else if (block.type === "listItem") {
      drawLines(block.text, {
        size: 11,
        lineHeight: 15.5,
        fontStyle: "normal",
        fontFamily: "times",
        color: [28, 25, 23],
        indent: 16,
        bullet: "\u2022",
        spaceAfter: 3,
      });
    } else if (block.type === "quote") {
      drawLines(block.text, {
        size: 11,
        lineHeight: 15.5,
        fontStyle: "italic",
        fontFamily: "times",
        color: [87, 83, 78],
        indent: 18,
        spaceAfter: 8,
      });
    } else if (block.type === "code") {
      drawLines(block.text, {
        size: 9,
        lineHeight: 12.5,
        fontStyle: "normal",
        fontFamily: "courier",
        color: [55, 65, 60],
        indent: 10,
        spaceAfter: 8,
      });
    } else {
      drawLines(block.text, {
        size: 11,
        lineHeight: 15.5,
        fontStyle: "normal",
        fontFamily: "times",
        color: [28, 25, 23],
        spaceAfter: 7,
      });
    }
  });

  return pdf.output("blob");
}

/* ---------- DOCX (docx) ---------- */

async function blocksToDocx(blocks: DocBlock[], title: string): Promise<Blob> {
  const {
    AlignmentType,
    Document,
    HeadingLevel,
    Packer,
    Paragraph,
    TextRun,
  } = await import("docx");

  const headingLevels = [
    HeadingLevel.HEADING_1,
    HeadingLevel.HEADING_2,
    HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4,
    HeadingLevel.HEADING_5,
    HeadingLevel.HEADING_6,
  ];

  const children = blocks.map((block, index) => {
    const pageBreakBefore = Boolean(block.pageBreakBefore && index > 0);
    if (block.type === "heading") {
      const level = headingLevels[Math.min(5, Math.max(0, (block.level ?? 1) - 1))];
      return new Paragraph({
        heading: level,
        pageBreakBefore,
        spacing: { before: 240, after: 120 },
        children: [new TextRun({ text: block.text })],
      });
    }
    if (block.type === "listItem") {
      return new Paragraph({
        bullet: { level: 0 },
        pageBreakBefore,
        spacing: { after: 60 },
        children: [new TextRun({ text: block.text })],
      });
    }
    if (block.type === "quote") {
      return new Paragraph({
        pageBreakBefore,
        indent: { left: 720 },
        spacing: { after: 160 },
        children: [new TextRun({ text: block.text, italics: true, color: "57605C" })],
      });
    }
    if (block.type === "code") {
      return new Paragraph({
        pageBreakBefore,
        spacing: { after: 160, line: 260 },
        children: [
          new TextRun({ text: block.text, font: "Consolas", size: 18, color: "37413C" }),
        ],
      });
    }
    return new Paragraph({
      pageBreakBefore,
      alignment: AlignmentType.JUSTIFIED,
      spacing: { after: 160, line: 300 },
      children: [new TextRun({ text: block.text })],
    });
  });

  const doc = new Document({
    creator: "FreeLector",
    title,
    description: `Documento convertido con FreeLector`,
    sections: [{ properties: {}, children }],
  });

  return Packer.toBlob(doc);
}

/* ---------- EPUB (JSZip) ---------- */

async function blocksToEpub(blocks: DocBlock[], title: string): Promise<Blob> {
  const JSZip = await loadJSZip();
  const zip = new JSZip();
  const safeTitle = escapeHtml(title);
  const modified = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const bodyHtml = blocksToBodyHtml(blocks);

  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  );

  zip.file(
    "OEBPS/style.css",
    `body { margin: 1.2em; font-family: Georgia, "Times New Roman", serif; line-height: 1.65; color: #1c1917; }
h1, h2, h3, h4, h5, h6 { font-family: system-ui, "Segoe UI", Arial, sans-serif; line-height: 1.25; margin: 1.4em 0 .6em; }
p { margin: 0 0 1em; text-align: justify; }
ul { margin: 0 0 1em; padding-left: 1.4em; }
li { margin: .35em 0; }
blockquote { margin: 1.2em 0; padding: .3em 1em; border-left: 3px solid #141414; color: #4a4a48; }
pre { padding: 12px; background: #efebe1; border-radius: 8px; white-space: pre-wrap; }
code { font-family: Consolas, "JetBrains Mono", monospace; font-size: .9em; }`,
  );

  zip.file(
    "OEBPS/text.xhtml",
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="es" lang="es">
<head>
  <meta charset="utf-8"/>
  <title>${safeTitle}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
${bodyHtml}
</body>
</html>`,
  );

  zip.file(
    "OEBPS/nav.xhtml",
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="es" lang="es">
<head>
  <meta charset="utf-8"/>
  <title>Índice</title>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Índice</h1>
    <ol>
      <li><a href="text.xhtml">${safeTitle}</a></li>
    </ol>
  </nav>
</body>
</html>`,
  );

  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="es">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:uuid:${crypto.randomUUID()}</dc:identifier>
    <dc:title>${safeTitle}</dc:title>
    <dc:language>es</dc:language>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="text" href="text.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="text"/>
  </spine>
</package>`,
  );

  return zip.generateAsync({ type: "blob", mimeType: "application/epub+zip" });
}

/* ---------- Imagen -> PDF ---------- */

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("No se pudo leer la imagen."));
    image.src = url;
  });
}

async function imageToPdf(blob: Blob): Promise<Blob> {
  const url = URL.createObjectURL(blob);
  try {
    const image = await loadImage(url);
    const naturalWidth = image.naturalWidth || image.width || 1;
    const naturalHeight = image.naturalHeight || image.height || 1;
    const maxDimension = 2200;
    const scale = Math.min(1, maxDimension / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No se pudo procesar la imagen.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.92);

    const { jsPDF } = await import("jspdf");
    const landscape = width > height;
    const pdf = new jsPDF({
      unit: "pt",
      format: "a4",
      orientation: landscape ? "landscape" : "portrait",
    });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 24;
    const ratio = Math.min((pageWidth - margin * 2) / width, (pageHeight - margin * 2) / height);
    const drawWidth = width * ratio;
    const drawHeight = height * ratio;
    pdf.addImage(
      dataUrl,
      "JPEG",
      (pageWidth - drawWidth) / 2,
      (pageHeight - drawHeight) / 2,
      drawWidth,
      drawHeight,
    );
    return pdf.output("blob");
  } finally {
    URL.revokeObjectURL(url);
  }
}
