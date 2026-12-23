import { pdfjs } from "./pdfjs";
import type { BookKind } from "./types";

/* ==========================================================================
   Límites y constantes
   ========================================================================== */

const cache = new Map<string, string | null>();
const inflight = new Map<string, Promise<string | null>>();
const MAX_CACHE_ENTRIES = 120;

const MAX_EDGE = 220;
const MAX_PIXELS = MAX_EDGE * MAX_EDGE * 2;

/** Nunca se leen más de 200 KB de un documento de texto. */
const MAX_TEXT_BYTES = 200 * 1024;
/** mammoth necesita el zip completo: se descartan DOCX desmesurados. */
const MAX_DOCX_BYTES = 25 * 1024 * 1024;
/** Tope de caracteres por entrada de EPUB antes de parsear. */
const MAX_ENTRY_CHARS = 400_000;
/** Tope de bytes para una portada de EPUB. */
const MAX_COVER_BYTES = 6 * 1024 * 1024;
/** Texto útil que se conserva para componer la página. */
const MAX_TEXT_CHARS = 2600;
/** Tiempo máximo para decodificar una imagen (evita cuelgues con SVG). */
const IMAGE_TIMEOUT_MS = 12_000;

const PAGE_WIDTH = 220;
const PAGE_HEIGHT = 300;
const PAGE_SCALE = 2;
const PAGE_MARGIN = 22;
const PAGE_TOP = 18;
const BODY_FONT_SIZE = 12;
const BODY_LINE_HEIGHT = 16;
const MAX_BODY_LINES = 12;
const PAPER = "#fffdf6";
const INK = "#141414";
const BODY_FONT = `${BODY_FONT_SIZE}px Georgia, "Times New Roman", serif`;
const HEADING_FONT = 'bold 14px Georgia, "Times New Roman", serif';

function keyFor(id: string, size: number, kind: BookKind): string {
  return `${id}:${size}:${kind}`;
}

function remember(key: string, value: string | null): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, value);
}

function scaledViewport(width: number, height: number) {
  const scale = Math.min(2, MAX_EDGE / Math.max(width, height, 1));
  const scaledWidth = Math.max(1, Math.round(width * scale));
  const scaledHeight = Math.max(1, Math.round(height * scale));
  if (scaledWidth * scaledHeight > MAX_PIXELS) return null;
  return { scale, width: scaledWidth, height: scaledHeight };
}

/* ==========================================================================
   Utilidades de texto
   ========================================================================== */

function normalizeSpace(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function readBlobText(blob: Blob): Promise<string> {
  const slice = blob.size > MAX_TEXT_BYTES ? blob.slice(0, MAX_TEXT_BYTES) : blob;
  const text = await slice.text();
  return text.replace(/\uFFFD+$/, "");
}

/* ==========================================================================
   Modelo intermedio: cabecera + párrafos para la página tipográfica
   ========================================================================== */

interface PageCopy {
  heading: string | null;
  paragraphs: string[];
}

function buildCopy(heading: string | null, paragraphs: string[]): PageCopy {
  const clean: string[] = [];
  for (const raw of paragraphs) {
    const text = normalizeSpace(raw);
    if (!text) continue;
    if (clean.length > 0 && clean[clean.length - 1] === text) continue;
    clean.push(text);
  }

  let title = heading ? normalizeSpace(heading) : null;
  if (title && title.length > 140) title = title.slice(0, 140);
  if (title) {
    const index = clean.findIndex((paragraph) => paragraph === title);
    if (index >= 0) clean.splice(index, 1);
  } else if (clean.length > 1) {
    const first = clean[0];
    if (first.length <= 80 && !/[.!?…:;]$/.test(first)) {
      title = first;
      clean.shift();
    }
  }

  const budgeted: string[] = [];
  let used = 0;
  for (const paragraph of clean) {
    if (used >= MAX_TEXT_CHARS) break;
    const slice =
      paragraph.length > MAX_TEXT_CHARS - used
        ? paragraph.slice(0, MAX_TEXT_CHARS - used)
        : paragraph;
    budgeted.push(slice);
    used += slice.length;
  }

  return { heading: title, paragraphs: budgeted };
}

function copyFromPlainText(raw: string): PageCopy {
  const text = raw.replace(/\r\n?/g, "\n");
  const paragraphs = text
    .split(/\n\s*\n+/)
    .map((chunk) => normalizeSpace(chunk.replace(/\n/g, " ")))
    .filter(Boolean);
  if (paragraphs.length > 0) return buildCopy(null, paragraphs);
  return buildCopy(
    null,
    text
      .split("\n")
      .map((line) => normalizeSpace(line))
      .filter(Boolean),
  );
}

/* ---------- Markdown ---------- */

function cleanMarkdownInline(input: string): string {
  return input
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/(\*|_)([^*_\s][^*_]*)\1/g, "$2")
    .replace(/^\s{0,3}>\s?/, "")
    .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/, "")
    .replace(/^\s*([-*_])(?:\s*\1){2,}\s*$/, "")
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/, "")
    .replace(/\|/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!>])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function markdownToCopy(raw: string): PageCopy {
  const source = raw.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
  let heading: string | null = null;
  const bodyLines: string[] = [];
  let inFence = false;

  for (const line of source.split("\n")) {
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const headingMatch = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    const text = cleanMarkdownInline(headingMatch ? headingMatch[2] : line);
    if (headingMatch && !heading && text) heading = text;
    bodyLines.push(text);
    if (bodyLines.length > 400) break;
  }

  const paragraphs = bodyLines
    .join("\n")
    .split(/\n\s*\n+/)
    .map((chunk) => normalizeSpace(chunk.replace(/\n/g, " ")))
    .filter(Boolean);
  return buildCopy(heading, paragraphs);
}

/* ---------- HTML / XHTML / DOCX ---------- */

function parseXml(text: string): Document | null {
  try {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.getElementsByTagName("parsererror").length > 0) return null;
    return doc;
  } catch {
    return null;
  }
}

function parseHtml(text: string): Document | null {
  try {
    return new DOMParser().parseFromString(text, "text/html");
  } catch {
    return null;
  }
}

function documentTitle(doc: Document): string {
  const node = doc.getElementsByTagName("title")[0];
  return normalizeSpace(node?.textContent ?? "");
}

function copyFromHtmlDocument(doc: Document): PageCopy {
  const titleText = documentTitle(doc);
  const root: Element | null =
    doc.body ?? doc.getElementsByTagName("body")[0] ?? doc.documentElement ?? null;
  if (!root) return buildCopy(titleText || null, []);

  doc
    .querySelectorAll("script, style, noscript, svg, canvas, iframe, object, head, nav")
    .forEach((node) => node.remove());

  let heading: string | null = null;
  const paragraphs: string[] = [];
  let used = 0;

  const nodes = root.querySelectorAll(
    "h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, dd, figcaption",
  );
  for (const node of Array.from(nodes)) {
    if (used >= MAX_TEXT_CHARS) break;
    const tag = node.tagName.toLowerCase();
    const text = normalizeSpace(node.textContent ?? "");
    if (!text) continue;
    if (!heading && /^h[1-3]$/.test(tag)) {
      heading = text;
      continue;
    }
    paragraphs.push(text);
    used += text.length;
  }

  if (paragraphs.length === 0) {
    const fallback = normalizeSpace(root.textContent ?? "");
    if (fallback) paragraphs.push(fallback);
  }

  return buildCopy(heading ?? (titleText || null), paragraphs);
}

/* ==========================================================================
   Página tipográfica (miniatura de documento)
   ========================================================================== */

interface WrappedText {
  lines: string[];
  truncated: boolean;
}

function wrapText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): WrappedText {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  let wordIndex = 0;
  let rest = "";
  let guard = 0;

  const limit = Math.max(1, maxLines);

  while ((wordIndex < words.length || rest) && guard < 5000) {
    guard += 1;
    if (lines.length >= limit) return { lines, truncated: true };

    const word = rest || words[wordIndex] || "";
    if (!word) break;

    const candidate = current ? `${current} ${word}` : word;
    if (context.measureText(candidate).width <= maxWidth) {
      current = candidate;
      rest = "";
      wordIndex += 1;
      continue;
    }

    if (current) {
      lines.push(current);
      current = "";
      continue;
    }

    // Palabra más ancha que la caja: se corta por caracteres.
    const chars = Array.from(word);
    let piece = "";
    let taken = 0;
    for (const char of chars) {
      if (context.measureText(piece + char).width > maxWidth) break;
      piece += char;
      taken += 1;
    }
    if (taken === 0) {
      piece = chars[0] ?? "";
      taken = 1;
    }
    lines.push(piece);
    rest = chars.slice(taken).join("");
    if (!rest) wordIndex += 1;
  }

  if (current && lines.length < limit) lines.push(current);
  else if (current) return { lines, truncated: true };

  return { lines, truncated: false };
}

function ellipsize(context: CanvasRenderingContext2D, line: string, maxWidth: number): string {
  const ellipsis = "…";
  let text = line.replace(/\s+$/, "");
  if (context.measureText(text + ellipsis).width <= maxWidth) return text + ellipsis;
  while (text.length > 0 && context.measureText(text + ellipsis).width > maxWidth) {
    text = text.slice(0, -1);
  }
  return `${text.replace(/\s+$/, "")}${ellipsis}`;
}

function drawDocumentPage(copy: PageCopy): string | null {
  if (!copy.heading && copy.paragraphs.length === 0) return null;

  const canvas = document.createElement("canvas");
  canvas.width = PAGE_WIDTH * PAGE_SCALE;
  canvas.height = PAGE_HEIGHT * PAGE_SCALE;
  const context = canvas.getContext("2d");
  if (!context) return null;

  context.scale(PAGE_SCALE, PAGE_SCALE);
  context.fillStyle = PAPER;
  context.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);

  const left = PAGE_MARGIN;
  const maxWidth = PAGE_WIDTH - PAGE_MARGIN * 2;

  // Filete superior: identifica la miniatura como página de documento.
  context.fillStyle = INK;
  context.fillRect(left, PAGE_TOP, maxWidth, 2);
  context.fillRect(left, PAGE_TOP, 2, 7);

  context.textAlign = "left";
  context.textBaseline = "alphabetic";
  context.fillStyle = INK;

  let y = PAGE_TOP + 22;

  if (copy.heading) {
    context.font = HEADING_FONT;
    const heading = wrapText(context, copy.heading, maxWidth, 2);
    for (let i = 0; i < heading.lines.length; i += 1) {
      const isLast = i === heading.lines.length - 1;
      const text = isLast && heading.truncated
        ? ellipsize(context, heading.lines[i], maxWidth)
        : heading.lines[i];
      context.fillText(text, left, y);
      y += 18;
    }
    y += 8;
  }

  const bottomLimit = PAGE_HEIGHT - 30;
  const capacity = Math.max(
    2,
    Math.min(MAX_BODY_LINES, Math.floor((bottomLimit - y) / BODY_LINE_HEIGHT) + 1),
  );

  context.font = BODY_FONT;
  const bodyLines: string[] = [];
  let overflow = false;

  for (const paragraph of copy.paragraphs) {
    if (bodyLines.length >= capacity) {
      overflow = true;
      break;
    }
    const wrapped = wrapText(context, paragraph, maxWidth, capacity - bodyLines.length);
    bodyLines.push(...wrapped.lines);
    if (wrapped.truncated) {
      overflow = true;
      break;
    }
  }

  for (let i = 0; i < bodyLines.length; i += 1) {
    const isLast = i === bodyLines.length - 1;
    const text = isLast && overflow ? ellipsize(context, bodyLines[i], maxWidth) : bodyLines[i];
    context.fillText(text, left, y + i * BODY_LINE_HEIGHT);
  }

  // Pie de página discreto.
  context.fillStyle = "rgba(20, 20, 20, 0.28)";
  context.fillRect(left, PAGE_HEIGHT - 18, 36, 1);

  return canvas.toDataURL("image/jpeg", 0.82);
}

/* ==========================================================================
   Imagen
   ========================================================================== */

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    let settled = false;
    let timer = 0;

    const finish = (run: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      run();
    };

    timer = window.setTimeout(() => {
      finish(() => reject(new Error("Tiempo de espera agotado al leer la imagen.")));
    }, IMAGE_TIMEOUT_MS);
    image.onload = () => finish(() => resolve(image));
    image.onerror = () => finish(() => reject(new Error("No se pudo decodificar la imagen.")));
    image.src = url;
  });
}

async function fromImage(blob: Blob): Promise<string | null> {
  if (blob.size === 0) return null;
  const url = URL.createObjectURL(blob);
  let bitmap: ImageBitmap | null = null;
  try {
    // createImageBitmap es rápido, pero no soporta SVG en todos los motores.
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(blob);
      } catch {
        bitmap = null;
      }
    }

    let source: CanvasImageSource | null = bitmap;
    let width = bitmap?.width ?? 0;
    let height = bitmap?.height ?? 0;

    if (!source) {
      const image = await loadImageElement(url);
      width = image.naturalWidth || image.width;
      height = image.naturalHeight || image.height;
      source = image;
    }

    if (!source || width <= 0 || height <= 0) return null;

    const size = scaledViewport(width, height);
    if (!size) return null;

    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = PAPER;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.72);
  } finally {
    bitmap?.close();
    URL.revokeObjectURL(url);
  }
}

/* ==========================================================================
   PDF
   ========================================================================== */

async function fromPdf(blob: Blob): Promise<string | null> {
  const task = pdfjs.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    disableFontFace: true,
  });
  try {
    const pdf = await task.promise;
    if (!pdf.numPages) return null;
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const size = scaledViewport(base.width, base.height);
    if (!size) return null;
    const viewport = page.getViewport({ scale: size.scale });
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    return canvas.toDataURL("image/jpeg", 0.72);
  } finally {
    await task.destroy();
  }
}

/* ==========================================================================
   ZIP (EPUB)
   ========================================================================== */

interface ZipEntryLike {
  async(type: "string"): Promise<string>;
  async(type: "uint8array"): Promise<Uint8Array>;
}

interface ZipLike {
  file(path: string): ZipEntryLike | null;
  files: Record<string, unknown>;
}

interface JSZipStatic {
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
  let entry = zip.file(path);
  if (!entry) {
    const decoded = decodeURIComponent(path);
    if (decoded !== path) entry = zip.file(decoded);
  }
  if (!entry) return null;
  const text = await entry.async("string");
  return text.length > MAX_ENTRY_CHARS ? text.slice(0, MAX_ENTRY_CHARS) : text;
}

function mimeForPath(path: string): string {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "svg") return "image/svg+xml";
  return "image/jpeg";
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

const COVER_RE = /(^|\/)[^/]*(cover|portada|cubierta)[^/]*\.(jpe?g|png|webp|gif|svg)$/i;
const COVER_IMAGE_RE = /\.(jpe?g|png|webp|gif|svg)$/i;

/** Portada declarada en el OPF y, si no hay, entradas con nombre de portada. */
function epubCoverPaths(zip: ZipLike, opfDoc: Document | null, opfPath: string | null): string[] {
  const paths: string[] = [];

  if (opfDoc && opfPath) {
    const dir = zipDir(opfPath);
    const manifest = new Map<string, string>();
    for (const item of Array.from(opfDoc.getElementsByTagName("item"))) {
      const id = item.getAttribute("id");
      const href = item.getAttribute("href");
      if (!href) continue;
      if (id) manifest.set(id, href);
      if (/cover-image/i.test(item.getAttribute("properties") ?? "")) {
        paths.push(resolveZipPath(dir, href));
      }
    }
    for (const meta of Array.from(opfDoc.getElementsByTagName("meta"))) {
      if ((meta.getAttribute("name") ?? "").toLowerCase() !== "cover") continue;
      const id = meta.getAttribute("content");
      const href = id ? manifest.get(id) : null;
      if (href) paths.push(resolveZipPath(dir, href));
    }
  }

  const named = Object.keys(zip.files)
    .filter((name) => COVER_RE.test(name))
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  paths.push(...named);

  return [...new Set(paths)].filter((path) => COVER_IMAGE_RE.test(path)).slice(0, 3);
}

async function epubCoverBlob(zip: ZipLike, paths: string[]): Promise<Blob | null> {
  for (const path of paths) {
    const entry = zip.file(path);
    if (!entry) continue;
    try {
      const bytes = await entry.async("uint8array");
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_COVER_BYTES) continue;
      return new Blob([toArrayBuffer(bytes)], { type: mimeForPath(path) });
    } catch {
      /* entrada ilegible: se prueba la siguiente */
    }
  }
  return null;
}

function epubChapterPaths(zip: ZipLike, opfDoc: Document | null, opfPath: string | null) {
  const paths: string[] = [];
  if (opfDoc && opfPath) {
    const dir = zipDir(opfPath);
    const manifest = new Map<string, string>();
    for (const item of Array.from(opfDoc.getElementsByTagName("item"))) {
      const id = item.getAttribute("id");
      const href = item.getAttribute("href");
      if (id && href) manifest.set(id, href);
    }
    for (const itemref of Array.from(opfDoc.getElementsByTagName("itemref"))) {
      const idref = itemref.getAttribute("idref");
      const href = idref ? manifest.get(idref) : null;
      if (href && /\.x?html?$/i.test(href.split("#")[0])) {
        paths.push(resolveZipPath(dir, href));
      }
    }
    if (paths.length === 0) {
      for (const href of manifest.values()) {
        if (/\.x?html?$/i.test(href.split("#")[0])) paths.push(resolveZipPath(dir, href));
      }
    }
  }

  if (paths.length === 0) {
    const names = Object.keys(zip.files)
      .filter((name) => /\.x?html?$/i.test(name) && !/(nav|toc|cover)/i.test(name))
      .sort();
    paths.push(...names);
  }

  return paths.slice(0, 3);
}

async function fromEpub(blob: Blob): Promise<string | null> {
  if (blob.size === 0) return null;
  const JSZip = await loadJSZip();
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());

  const containerXml = await readZipText(zip, "META-INF/container.xml");
  let opfPath: string | null = null;
  if (containerXml) {
    const containerDoc = parseXml(containerXml);
    const rootfile = containerDoc?.getElementsByTagName("rootfile")[0];
    opfPath = rootfile?.getAttribute("full-path") ?? null;
  }
  if (!opfPath) {
    opfPath = Object.keys(zip.files).find((name) => /\.opf$/i.test(name)) ?? null;
  }

  const opfXml = opfPath ? await readZipText(zip, opfPath) : null;
  const opfDoc = opfXml ? parseXml(opfXml) : null;

  // 1) Portada del libro, si existe y se puede decodificar.
  const cover = await epubCoverBlob(zip, epubCoverPaths(zip, opfDoc, opfPath));
  if (cover) {
    try {
      const rendered = await fromImage(cover);
      if (rendered) return rendered;
    } catch {
      /* portada ilegible: se compone la página tipográfica */
    }
  }

  // 2) Primer capítulo del spine como página de documento.
  for (const path of epubChapterPaths(zip, opfDoc, opfPath)) {
    const content = await readZipText(zip, path);
    if (!content) continue;
    const doc = parseXml(content) ?? parseHtml(content);
    if (!doc) continue;
    const copy = copyFromHtmlDocument(doc);
    if (copy.heading || copy.paragraphs.length > 0) {
      const thumbnail = drawDocumentPage(copy);
      if (thumbnail) return thumbnail;
    }
  }

  return null;
}

/* ==========================================================================
   DOCX
   ========================================================================== */

interface MammothLike {
  convertToHtml(
    input: { arrayBuffer: ArrayBuffer },
    options?: Record<string, unknown>,
  ): Promise<{ value: string }>;
  images?: {
    imgElement(prepare: () => Promise<{ src: string }>): unknown;
  };
}

async function loadMammoth(): Promise<MammothLike> {
  const mod = (await import("mammoth")) as unknown as { default?: MammothLike } & MammothLike;
  return mod.default ?? mod;
}

async function fromDocx(blob: Blob): Promise<string | null> {
  if (blob.size === 0 || blob.size > MAX_DOCX_BYTES) return null;
  const mammoth = await loadMammoth();
  const options: Record<string, unknown> = {};
  if (mammoth.images?.imgElement) {
    // Las imágenes no aportan texto: se evita incrustarlas en base64.
    options.convertImage = mammoth.images.imgElement(async () => ({ src: "" }));
  }
  const result = await mammoth.convertToHtml({ arrayBuffer: await blob.arrayBuffer() }, options);
  const html = result.value ?? "";
  if (!html.trim()) return null;
  const doc = parseHtml(html);
  if (!doc) return null;
  const copy = copyFromHtmlDocument(doc);
  return drawDocumentPage(copy);
}

/* ==========================================================================
   Formatos de texto
   ========================================================================== */

async function fromMarkdown(blob: Blob): Promise<string | null> {
  const text = await readBlobText(blob);
  if (!text.trim()) return null;
  return drawDocumentPage(markdownToCopy(text));
}

async function fromText(blob: Blob): Promise<string | null> {
  const text = await readBlobText(blob);
  if (!text.trim()) return null;
  return drawDocumentPage(copyFromPlainText(text));
}

async function fromHtml(blob: Blob): Promise<string | null> {
  const text = await readBlobText(blob);
  if (!text.trim()) return null;
  const doc = parseHtml(text);
  if (!doc) return null;
  return drawDocumentPage(copyFromHtmlDocument(doc));
}

/* ==========================================================================
   API
   ========================================================================== */

async function buildThumbnail(kind: BookKind, blob: Blob): Promise<string | null> {
  try {
    switch (kind) {
      case "pdf":
        return await fromPdf(blob);
      case "image":
        return await fromImage(blob);
      case "epub":
        return await fromEpub(blob);
      case "docx":
        return await fromDocx(blob);
      case "markdown":
        return await fromMarkdown(blob);
      case "text":
        return await fromText(blob);
      case "html":
        return await fromHtml(blob);
    }
  } catch {
    return null;
  }
}

/**
 * Miniatura local del archivo guardado. Nada sale del dispositivo y el original
 * no se modifica. Devuelve `null` si el formato no se puede representar.
 */
export async function createThumbnail(
  book: {
    id: string;
    size: number;
    kind: BookKind;
  },
  blob: Blob,
): Promise<string | null> {
  const key = keyFor(book.id, book.size, book.kind);
  if (cache.has(key)) return cache.get(key) ?? null;

  const running = inflight.get(key);
  if (running) return running;

  const task = buildThumbnail(book.kind, blob).then((value) => {
    remember(key, value);
    return value;
  });
  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}
