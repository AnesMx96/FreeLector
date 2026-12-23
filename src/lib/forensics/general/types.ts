import type { BookKind } from "../../types";
import type { AuditFinding, AuditReport } from "../types";

export interface GeneralAnalysis {
  kind: BookKind;
  fileName: string;
  sha256: string;
  byteLength: number;
  findings: AuditFinding[];
  warnings: string[];
  limitations: string[];
}

export type GeneralOperation = "clean" | "redact";

export interface GeneralRedactOptions {
  /** Patrón de expresión regular en sintaxis JavaScript (sin barras ni flags). */
  pattern: string;
  ignoreCase?: boolean;
  /** Texto de sustitución; por defecto "████". */
  replacement?: string;
}

export interface GeneralPreview {
  blob: Blob;
  summary: string;
  details: string[];
  outputSha256: string;
}

export interface GeneralApplyData {
  kind: BookKind;
  operation: GeneralOperation;
  summary: string;
  details: string[];
  outputSha256: string;
}

export interface GeneralApplyResult {
  blob: Blob;
  suggestedName: string;
  report: AuditReport<GeneralApplyData>;
}
