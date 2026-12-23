import type { BookKind } from "../../types";
import type { AuditReport } from "../types";
import {
  MAX_INPUT_BYTES,
  compileRedaction,
  sha256,
  throwIfAborted,
  type FormatAnalysis,
  type FormatOperationResult,
} from "./helpers";
import { analyzeImageFile, cleanImageFile, looksLikeSvg, redactImageFile } from "./image";
import {
  analyzeDocx,
  analyzeEpub,
  cleanDocx,
  cleanEpub,
  redactDocx,
  redactEpub,
} from "./office";
import {
  analyzeHtmlDocument,
  analyzeSvgDocument,
  analyzeTextDocument,
  cleanHtmlDocument,
  cleanTextDocument,
  redactHtmlDocument,
  redactSvgDocument,
  redactTextDocument,
} from "./text-formats";
import type {
  GeneralAnalysis,
  GeneralApplyData,
  GeneralApplyResult,
  GeneralOperation,
  GeneralPreview,
  GeneralRedactOptions,
} from "./types";

export type {
  GeneralAnalysis,
  GeneralApplyData,
  GeneralApplyResult,
  GeneralOperation,
  GeneralPreview,
  GeneralRedactOptions,
} from "./types";
export { compileRedaction, sha256 } from "./helpers";

const BASE_WARNINGS: readonly string[] = [
  "El análisis y la limpieza se ejecutan en local; no se envía nada a internet.",
  "Quitar metadatos reduce datos incrustados, pero no garantiza anonimato: el contenido visible o el estilo de redacción pueden seguir identificando a una persona.",
];

const BASE_LIMITATIONS: readonly string[] = [
  "El análisis solo detecta lo que el formato guarda de forma estándar; datos ocultos en píxeles, esteganografía o estructuras propietarias pueden pasar desapercibidos.",
  "Los hallazgos heurísticos son indicios y pueden tener falsos positivos o falsos negativos.",
];

const STANDARD_REPORT_WARNING =
  "SHA-256 identifica bytes y no acredita autoría. El informe puede contener datos sensibles.";

const CHANGE_HASH_ERROR = "El documento ha cambiado desde el análisis.";

async function readBytes(blob: Blob): Promise<Uint8Array> {
  if (blob.size > MAX_INPUT_BYTES) {
    throw new Error("El archivo supera el límite de 50 MiB de este módulo.");
  }
  return new Uint8Array(await blob.arrayBuffer());
}

async function hashBytes(bytes: Uint8Array): Promise<string> {
  return sha256(bytes);
}

async function hashBlob(blob: Blob): Promise<string> {
  return hashBytes(new Uint8Array(await blob.arrayBuffer()));
}

async function analyzeByKind(
  bytes: Uint8Array,
  kind: BookKind,
  fileName: string,
  signal?: AbortSignal,
): Promise<FormatAnalysis> {
  throwIfAborted(signal);
  switch (kind) {
    case "text":
    case "markdown":
      return analyzeTextDocument(bytes, kind, signal);
    case "html":
      return analyzeHtmlDocument(bytes, signal);
    case "docx":
      return analyzeDocx(bytes, signal);
    case "epub":
      return analyzeEpub(bytes, signal);
    case "image":
      return analyzeImageFile(bytes, fileName, signal);
    case "pdf":
      throw new Error("Este módulo solo analiza documentos que no son PDF. Para PDF usa el módulo PDF.");
  }
}

export async function analyzeGeneralDocument(
  blob: Blob,
  kind: BookKind,
  fileName: string,
  signal?: AbortSignal,
): Promise<GeneralAnalysis> {
  throwIfAborted(signal);
  const bytes = await readBytes(blob);
  throwIfAborted(signal);
  const digest = await hashBytes(bytes);
  const result = await analyzeByKind(bytes, kind, fileName, signal);
  throwIfAborted(signal);
  return {
    kind,
    fileName,
    sha256: digest,
    byteLength: bytes.length,
    findings: result.findings,
    warnings: [...BASE_WARNINGS, ...result.warnings],
    limitations: [...BASE_LIMITATIONS, ...result.limitations],
  };
}

async function operate(
  bytes: Uint8Array,
  kind: BookKind,
  operation: GeneralOperation,
  fileName: string,
  options?: GeneralRedactOptions,
  signal?: AbortSignal,
): Promise<FormatOperationResult> {
  throwIfAborted(signal);

  if (kind === "pdf") {
    throw new Error("Este módulo solo admite documentos que no son PDF. Para PDF usa el módulo PDF.");
  }

  if (operation === "redact") {
    if (kind === "image") {
      if (!looksLikeSvg(bytes, fileName)) return redactImageFile();
      throwIfAborted(signal);
      const compiled = compileRedaction(options);
      return redactSvgDocument(bytes, compiled);
    }
    const compiled = compileRedaction(options);
    throwIfAborted(signal);
    switch (kind) {
      case "text":
      case "markdown":
        return redactTextDocument(bytes, kind, compiled);
      case "html":
        return redactHtmlDocument(bytes, compiled);
      case "docx":
        return redactDocx(bytes, compiled);
      case "epub":
        return redactEpub(bytes, compiled);
    }
  }

  throwIfAborted(signal);
  switch (kind) {
    case "text":
    case "markdown":
      return cleanTextDocument(bytes, kind);
    case "html":
      return cleanHtmlDocument(bytes);
    case "docx":
      return cleanDocx(bytes);
    case "epub":
      return cleanEpub(bytes);
    case "image":
      return cleanImageFile(bytes, fileName);
  }
}

export async function previewGeneralOperation(
  blob: Blob,
  kind: BookKind,
  operation: GeneralOperation,
  analysis: GeneralAnalysis,
  options?: GeneralRedactOptions,
  signal?: AbortSignal,
): Promise<GeneralPreview> {
  throwIfAborted(signal);
  const bytes = await readBytes(blob);
  const current = await hashBytes(bytes);
  if (current !== analysis.sha256) throw new Error(CHANGE_HASH_ERROR);
  throwIfAborted(signal);
  const result = await operate(bytes, kind, operation, analysis.fileName, options, signal);
  throwIfAborted(signal);
  const outputSha256 = await hashBlob(result.blob);
  return {
    blob: result.blob,
    summary: result.summary,
    details: result.details,
    outputSha256,
  };
}

function newOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function suggestedGeneralFileName(fileName: string, operation: GeneralOperation): string {
  const raw = fileName.trim() || "documento";
  const slash = Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\"));
  const baseName = slash >= 0 ? raw.slice(slash + 1) : raw;
  const dot = baseName.lastIndexOf(".");
  const hasExtension = dot > 0;
  const stem = hasExtension ? baseName.slice(0, dot) : baseName;
  const extension = hasExtension ? baseName.slice(dot) : "";
  const suffix = operation === "clean" ? "-sin-metadatos" : "-censurado";
  return `${stem || "documento"}${suffix}${extension}`;
}

export async function applyGeneralOperation(
  blob: Blob,
  kind: BookKind,
  operation: GeneralOperation,
  analysis: GeneralAnalysis,
  options?: GeneralRedactOptions,
  signal?: AbortSignal,
): Promise<GeneralApplyResult> {
  throwIfAborted(signal);
  if (kind === "pdf") {
    throw new Error("Este módulo solo admite documentos que no son PDF. Para PDF usa el módulo PDF.");
  }
  if (analysis.kind !== kind) {
    throw new Error("El tipo de documento no coincide con el análisis.");
  }
  const bytes = await readBytes(blob);
  const current = await hashBytes(bytes);
  if (current !== analysis.sha256) throw new Error(CHANGE_HASH_ERROR);

  const preview = await previewGeneralOperation(blob, kind, operation, analysis, options, signal);

  const data: GeneralApplyData = {
    kind,
    operation,
    summary: preview.summary,
    details: preview.details,
    outputSha256: preview.outputSha256,
  };
  const report: AuditReport<GeneralApplyData> = {
    schemaVersion: 1,
    operationId: newOperationId(),
    moduleId: `general.privacy.${operation}`,
    moduleVersion: "1.0.0",
    createdAt: new Date().toISOString(),
    input: {
      name: analysis.fileName.trim() || "documento",
      byteLength: blob.size,
      sha256: analysis.sha256,
    },
    engine: {
      name: "FreeLector / WebCrypto",
      version: "1.0.0",
      mode: "write",
    },
    findings: analysis.findings,
    data,
    limitations: analysis.limitations,
    warnings: Array.from(new Set([...analysis.warnings, STANDARD_REPORT_WARNING])),
  };

  return {
    blob: preview.blob,
    suggestedName: suggestedGeneralFileName(analysis.fileName, operation),
    report,
  };
}

/** Utilidad de solo lectura para la UI: comprueba si un SVG textual se analiza como XML. */
export function isSvgGeneralImage(bytes: Uint8Array, fileName: string): boolean {
  return looksLikeSvg(bytes, fileName);
}

/** Reexporta el analizador SVG textual para pruebas del módulo. */
export const svgAnalyzer = analyzeSvgDocument;
