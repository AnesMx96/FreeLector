import type {
  AuditFinding,
  EvidenceLevel,
  EvidenceReference,
  FindingCategory,
  FindingSeverity,
} from "../types";
import type { GeneralRedactOptions } from "./types";

/** Límite de entrada del módulo (50 MiB). */
export const MAX_INPUT_BYTES = 50 * 1024 * 1024;
/** Límite de entradas de un ZIP (protección básica contra bombas). */
export const MAX_ZIP_ENTRIES = 2_000;
/** Límite de bytes descomprimidos por entrada de un ZIP. */
export const MAX_ZIP_ENTRY_BYTES = 30 * 1024 * 1024;
/** Límite de bytes descomprimidos en total dentro de un ZIP. */
export const MAX_ZIP_TOTAL_BYTES = 300 * 1024 * 1024;
export const MAX_PATTERN_LENGTH = 512;
export const MAX_REPLACEMENTS = 10_000;
export const DEFAULT_REPLACEMENT = "████";

export interface FindingDraft {
  id: string;
  category: FindingCategory;
  severity: FindingSeverity;
  evidence: EvidenceLevel;
  title: string;
  summary: string;
  recommendation?: string;
  references?: EvidenceReference[];
}

/** Convierte borradores en hallazgos y garantiza que los ids sean únicos. */
export function finalizeFindings(drafts: readonly FindingDraft[]): AuditFinding[] {
  const used = new Set<string>();
  return drafts.map((draft) => {
    let id = draft.id;
    let suffix = 2;
    while (used.has(id)) {
      id = `${draft.id}#${suffix}`;
      suffix += 1;
    }
    used.add(id);
    return {
      id,
      category: draft.category,
      severity: draft.severity,
      evidence: draft.evidence,
      title: draft.title,
      summary: draft.summary,
      recommendation: draft.recommendation,
      references: draft.references ?? [],
    };
  });
}

export interface FormatAnalysis {
  findings: AuditFinding[];
  warnings: string[];
  limitations: string[];
}

export interface FormatOperationResult {
  blob: Blob;
  summary: string;
  details: string[];
}

export interface CompiledRedaction {
  regex: RegExp;
  replacement: string;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Operación cancelada.", "AbortError");
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/** Implementación de respaldo de SHA-256 para contextos sin WebCrypto. */
export function sha256Fallback(data: Uint8Array): string {
  const bitLength = data.length * 8;
  const paddedLength = (((data.length + 8) >> 6) + 1) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return toHex(out);
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const subtle = typeof crypto === "undefined" ? undefined : crypto.subtle;
  if (subtle) {
    try {
      const digest = await subtle.digest("SHA-256", Uint8Array.from(bytes));
      return toHex(new Uint8Array(digest));
    } catch {
      // Se usa el respaldo local si WebCrypto no está disponible.
    }
  }
  return sha256Fallback(bytes);
}

export interface DecodedText {
  text: string;
  hadBom: boolean;
}

export function decodeUtf8(bytes: Uint8Array): DecodedText {
  const hadBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const body = hadBom ? bytes.subarray(3) : bytes;
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(body), hadBom };
}

export function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Crea un Blob a partir de bytes copiándolos a un búfer propio (compatible con TS estricto). */
export function blobFromBytes(bytes: Uint8Array, type: string): Blob {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return new Blob([copy], { type });
}

export const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
export const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
export const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
export const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;

export function countMatches(text: string, regex: RegExp): number {
  const global = regex.global ? regex : new RegExp(regex.source, `${regex.flags}g`);
  global.lastIndex = 0;
  let count = 0;
  let match: RegExpExecArray | null = global.exec(text);
  while (match !== null) {
    count += 1;
    if (match[0].length === 0) global.lastIndex += 1;
    match = global.exec(text);
  }
  return count;
}

/** Cuenta secuencias con aspecto de teléfono (9-15 dígitos). */
export function countPhoneLike(text: string): number {
  const candidate = /(?:\+?\d[\s().-]?){7,16}\d/g;
  let count = 0;
  let match: RegExpExecArray | null = candidate.exec(text);
  while (match !== null) {
    const digits = match[0].replace(/\D/g, "");
    if (digits.length >= 9 && digits.length <= 15) count += 1;
    if (match[0].length === 0) candidate.lastIndex += 1;
    match = candidate.exec(text);
  }
  return count;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
}

export function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split(/\r\n|\r|\n/).length;
}

export function truncateLabel(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

export function compileRedaction(options?: GeneralRedactOptions): CompiledRedaction {
  const pattern = options?.pattern ?? "";
  if (pattern.trim().length === 0) throw new Error("Escribe un patrón para censurar.");
  if (pattern.length > MAX_PATTERN_LENGTH) {
    throw new Error(`El patrón es demasiado largo; el máximo es ${MAX_PATTERN_LENGTH} caracteres.`);
  }
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, options?.ignoreCase ? "gi" : "g");
  } catch {
    throw new Error("El patrón no es una expresión regular válida.");
  }
  return { regex, replacement: options?.replacement ?? DEFAULT_REPLACEMENT };
}

export function countRedactions(text: string, compiled: CompiledRedaction): number {
  return countMatches(text, compiled.regex);
}

export function assertRedactionLimit(total: number): void {
  if (total > MAX_REPLACEMENTS) {
    throw new Error(
      `Se han encontrado ${total} coincidencias; el límite es ${MAX_REPLACEMENTS}. Acota el patrón para evitar cambios masivos.`,
    );
  }
}

export function replaceAllLiteral(text: string, compiled: CompiledRedaction): string {
  return text.replace(compiled.regex, () => compiled.replacement);
}

/** Recorre y sustituye únicamente nodos de texto, evitando script/style. */
export function replaceTextNodes(root: Node, compiled: CompiledRedaction): number {
  const doc = root.nodeType === Node.DOCUMENT_NODE ? (root as Document) : root.ownerDocument;
  if (!doc) throw new Error("No se pudo recorrer el documento para censurarlo.");
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node): number {
      const parent = node.parentElement;
      if (parent && /^(script|style|noscript|template)$/i.test(parent.localName)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);

  let total = 0;
  for (const node of nodes) total += countRedactions(node.data, compiled);
  assertRedactionLimit(total);
  if (total === 0) return 0;

  for (const node of nodes) {
    compiled.regex.lastIndex = 0;
    if (!compiled.regex.test(node.data)) continue;
    node.data = replaceAllLiteral(node.data, compiled);
  }
  return total;
}

export function countCommentNodes(root: Node): number {
  const doc = root.nodeType === Node.DOCUMENT_NODE ? (root as Document) : root.ownerDocument;
  if (!doc) return 0;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  let count = 0;
  while (walker.nextNode()) count += 1;
  return count;
}

export function removeCommentNodes(root: Node): number {
  const doc = root.nodeType === Node.DOCUMENT_NODE ? (root as Document) : root.ownerDocument;
  if (!doc) return 0;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  const nodes: Comment[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Comment);
  for (const node of nodes) node.parentNode?.removeChild(node);
  return nodes.length;
}

export function isParserError(doc: Document): boolean {
  if (doc.documentElement?.localName === "parsererror") return true;
  return doc.getElementsByTagName("parsererror").length > 0;
}

export function parseXml(text: string, label: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (isParserError(doc) || !doc.documentElement) {
    throw new Error(`No se pudo leer ${label}; puede estar dañado.`);
  }
  return doc;
}

export function tryParseXml(text: string): Document | null {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  return isParserError(doc) || !doc.documentElement ? null : doc;
}

export function elementsByLocalName(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagNameNS("*", localName));
}

export function firstByLocalName(root: Document | Element, localName: string): Element | null {
  return root.getElementsByTagNameNS("*", localName)[0] ?? null;
}

export function serializeXmlDocument(doc: Document): string {
  const xml = new XMLSerializer().serializeToString(doc);
  return xml.startsWith("<?xml") ? xml : `<?xml version="1.0" encoding="UTF-8"?>\n${xml}`;
}

export function serializeHtmlDocument(doc: Document): string {
  return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
}

export interface ParsedMarkup {
  doc: Document;
  mode: "xml" | "html";
}

/** Intenta XHTML/XML y cae a HTML si el capítulo no es XML válido. */
export function parseMarkupDocument(text: string, label: string): ParsedMarkup {
  const xml = new DOMParser().parseFromString(text, "application/xhtml+xml");
  if (!isParserError(xml) && xml.documentElement) return { doc: xml, mode: "xml" };
  const html = new DOMParser().parseFromString(text, "text/html");
  if (!html.documentElement) throw new Error(`No se pudo leer ${label}.`);
  return { doc: html, mode: "html" };
}

export function serializeParsedMarkup(parsed: ParsedMarkup): string {
  return parsed.mode === "xml" ? serializeXmlDocument(parsed.doc) : serializeHtmlDocument(parsed.doc);
}

export function textContentOf(root: Node | null | undefined): string {
  return root?.textContent ?? "";
}

/** Escritor de bytes que evita copias intermedias grandes. */
export class ByteWriter {
  private readonly parts: Uint8Array[] = [];
  private total = 0;

  pushRange(source: Uint8Array, start: number, end: number): void {
    const safeStart = Math.max(0, start);
    const safeEnd = Math.min(end, source.length);
    if (safeEnd <= safeStart) return;
    const slice = source.subarray(safeStart, safeEnd);
    this.parts.push(slice);
    this.total += slice.length;
  }

  pushValues(values: readonly number[]): void {
    if (values.length === 0) return;
    const chunk = new Uint8Array(values);
    this.parts.push(chunk);
    this.total += chunk.length;
  }

  get size(): number {
    return this.total;
  }

  toUint8Array(): Uint8Array {
    const out = new Uint8Array(this.total);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}
