export type { RectNorm } from "../types";
export type EvidenceLevel = "direct" | "heuristic" | "unavailable";
export type FindingSeverity = "critical" | "high" | "medium" | "low" | "info";
export type FindingCategory =
  | "structure"
  | "invisible-content"
  | "signature"
  | "encryption"
  | "privacy"
  | "compatibility"
  | "limit";

export interface EvidenceReference {
  page?: number;
  objectRef?: string;
  operator?: string;
  field?: string;
  details?: Record<string, string | number | boolean | null>;
}

export interface AuditFinding {
  id: string;
  category: FindingCategory;
  severity: FindingSeverity;
  evidence: EvidenceLevel;
  title: string;
  summary: string;
  recommendation?: string;
  references: EvidenceReference[];
}

export interface AuditReport<TData = unknown> {
  schemaVersion: 1;
  operationId: string;
  moduleId: string;
  moduleVersion: string;
  createdAt: string;
  input: {
    name: string;
    byteLength: number;
    sha256: string;
  };
  engine: {
    name: string;
    version: string;
    mode: "read-only" | "write";
  };
  findings: AuditFinding[];
  data: TData;
  limitations: string[];
  warnings: string[];
}

export interface PreviewContext<TAnalysis> {
  analysis: TAnalysis;
  selectedPage?: number;
}

/**
 * Contrato común de los módulos periciales.
 * El input es un snapshot inmutable de bytes. apply siempre produce un Blob nuevo;
 * los módulos solo analizadores deben rechazar apply de forma explícita.
 */
export interface PdfToolModule<TAnalysis, TPreview, TResult> {
  readonly id: string;
  readonly version: string;
  readonly mode: "read-only" | "write";
  analyze(input: File | Blob, signal?: AbortSignal): Promise<TAnalysis>;
  preview(input: File | Blob, context: PreviewContext<TAnalysis>): Promise<TPreview>;
  apply(input: File | Blob, context: PreviewContext<TAnalysis>): Promise<TResult>;
  report(
    input: File | Blob,
    context: PreviewContext<TAnalysis>,
  ): Promise<AuditReport<TAnalysis>>;
}

export interface CompatibilityRule {
  id: string;
  operation: string;
  condition: string;
  level: "hard-block" | "warning" | "information";
  message: string;
  reason: string;
}

export const COMPATIBILITY_RULES: readonly CompatibilityRule[] = [
  {
    id: "INPUT-HASH-MISMATCH", operation: "*", condition: "input SHA-256 differs from analysis",
    level: "hard-block", message: "El SHA-256 de entrada difiere del analizado.",
    reason: "La vista previa pertenece a otro documento.",
  },
  {
    id: "PDF-A-REDACTION",
    operation: "destructive-redaction",
    condition: "PDF/A identified or suspected",
    level: "hard-block",
    message: "La redacción puede invalidar la conformidad PDF/A.",
    reason: "La conformidad debe volver a validarse con un validador PDF/A especializado tras cualquier cambio.",
  },
  {
    id: "LINEARIZE-ORPHANS",
    operation: "linearize",
    condition: "orphan objects detected",
    level: "hard-block",
    message: "No linearizar mientras haya objetos huérfanos sin resolver.",
    reason: "La reconstrucción puede descartar objetos no alcanzables o alterar evidencia estructural.",
  },
  {
    id: "SIGN-AFTER-EDIT",
    operation: "preserve-signature",
    condition: "signed revision was modified",
    level: "hard-block",
    message: "No se puede declarar preservada una firma si se modificaron bytes cubiertos por esa revisión.",
    reason: "Una firma nueva solo certifica su propia revisión; no restaura la validez criptográfica de una firma anterior invalidada por cambios posteriores."
  },
  {
    id: "REDACT-BEFORE-ENCRYPT",
    operation: "destructive-redaction",
    condition: "document is encrypted or permissions are unclear",
    level: "warning",
    message: "Verifica cifrado y permisos antes de redactar.",
    reason: "Las restricciones declaradas por el PDF no equivalen a una barrera de seguridad, y la escritura puede requerir credenciales.",
  },
  {
    id: "RASTERIZE-SIGNATURES",
    operation: "rasterize",
    condition: "document has digital signatures or forms",
    level: "hard-block",
    message: "El rasterizado elimina firmas verificables y estructura de formularios.",
    reason: "El resultado visual no preserva la semántica ni la evidencia criptográfica original.",
  },
];

export interface ForensicsLimits {
  maxInputBytes: number;
  maxPages: number;
  maxRenderPixelsPerPage: number;
  maxTotalOperatorCount: number;
  renderScale: number;
}

export const DEFAULT_FORENSICS_LIMITS: Readonly<ForensicsLimits> = {
  maxInputBytes: 100 * 1024 * 1024,
  maxPages: 300,
  maxRenderPixelsPerPage: 12_000_000,
  maxTotalOperatorCount: 2_000_000,
  renderScale: 3,
};
