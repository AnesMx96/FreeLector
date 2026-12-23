import { analyzeQpdfStructure } from "../../qpdf-client";
import { hashPdf, runQpdfWrite } from "../../engines/qpdf-write-client";
import { checkCompatibility } from "../../registry";
import type { CompatibilityContext } from "../../registry";
import { DEFAULT_FORENSICS_LIMITS } from "../../types";
import type { AuditFinding, AuditReport, PdfToolModule, PreviewContext } from "../../types";
import type { QpdfStructureSnapshot } from "../../workers/qpdf.worker";

export interface RedactionRegion {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SanitizeOptions {
  regions?: RedactionRegion[];
  pattern?: string;
  ignoreCase?: boolean;
}

export interface SanitizeAnalysis {
  moduleId: string;
  input: AuditReport["input"];
  pageCount: number;
  engineVersion: string;
  findings: AuditFinding[];
  limitations: string[];
  warnings: string[];
  blocked: string[];
  output?: { sha256: string; byteLength: number; regions: RedactionRegion[] };
}

export interface SanitizePreview {
  blob: Blob;
  regions: RedactionRegion[];
  sha256: string;
}

export interface SanitizeContext extends PreviewContext<SanitizeAnalysis> {
  options?: SanitizeOptions;
  signal?: AbortSignal;
}

interface Plan {
  id: string;
  operation: CompatibilityContext["operation"];
  raster?: boolean;
  limitations: string[];
  inventory?(input: Blob, graph: QpdfStructureSnapshot, signal?: AbortSignal): Promise<AuditFinding[]> | AuditFinding[];
  write(input: Blob, analysis: SanitizeAnalysis, options: SanitizeOptions, signal?: AbortSignal): Promise<{ blob: Blob; regions?: RedactionRegion[]; warnings?: string[] }>;
}

export function evidence(id: string, title: string, summary: string, level: AuditFinding["evidence"], references: AuditFinding["references"] = []): AuditFinding {
  return { id, title, summary, category: "privacy", severity: "info", evidence: level, references };
}

async function orphanRefs(input: Blob, graph: QpdfStructureSnapshot) {
  // El grafo de diccionarios no contiene las aristas físicas del xref.
  const tail = await input.slice(-4096).text();
  const last = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail);
  const currentXref = last ? Number(last[1]) : -1;
  const containers = new Set(graph.xrefRecords.filter(r => r.kind === "compressed").map(r => r.objectStream));
  const atXref = graph.xrefRecords.find(r => r.offset === currentXref);
  const physical = new Set(graph.objects.filter(o =>
    (o.type === "ObjStm" && o.generation === 0 && containers.has(o.objectNumber)) ||
    (o.type === "XRef" && o.objectNumber === atXref?.objectNumber && o.generation === atXref.generation)
  ).map(o => o.ref));
  return graph.orphanObjectRefs.filter(ref => !physical.has(ref));
}

export function createSanitizer(plan: Plan) {
  interface Session {
    analysis: SanitizeAnalysis;
    operationId: string;
    generation: number;
    approved?: { key: string; blob: Blob; sha256: string; regions: RedactionRegion[] };
  }
  const sessions = new WeakMap<SanitizeAnalysis, Session>();
  function remember(analysis: SanitizeAnalysis) {
    sessions.set(analysis, { analysis: structuredClone(analysis), operationId: crypto.randomUUID(), generation: 0 });
    return analysis;
  }
  async function sessionFor(input: Blob, context: SanitizeContext) {
    const session = sessions.get(context.analysis);
    if (!session) throw new Error("Se requiere un análisis de este módulo.");
    if (input.size !== session.analysis.input.byteLength || await hashPdf(input) !== session.analysis.input.sha256) throw new Error("El PDF difiere del snapshot analizado.");
    context.signal?.throwIfAborted();
    return session;
  }
  const module = {
    id: plan.id, version: "1.0.0", mode: "write" as const,
    async analyze(input: Blob, signal?: AbortSignal) {
      if (!input.size || input.size > DEFAULT_FORENSICS_LIMITS.maxInputBytes) throw new Error("El PDF está vacío o supera los 100 MiB.");
      signal?.throwIfAborted();
      const snapshot = { name: input instanceof File ? input.name : "documento.pdf", byteLength: input.size, sha256: await hashPdf(input) };
      let graph: QpdfStructureSnapshot;
      try {
        graph = await analyzeQpdfStructure(new Uint8Array(await input.arrayBuffer()), signal);
      } catch (error) {
        signal?.throwIfAborted();
        const probe = await runQpdfWrite(input, snapshot.sha256, { command: "inspect" }, signal);
        if (!probe.needsPassword) throw error;
        const reason = "unavailable · Se requiere una copia descifrada autorizada para inventariar el contenido.";
        return remember({ input: snapshot, moduleId: plan.id, pageCount: 0, engineVersion: "qpdf 12.2.0",
          findings: [evidence("password", "Documento protegido", reason, "unavailable", [{ field: "/Encrypt" }])],
          blocked: [reason], warnings: [], limitations: [reason] });
      }
      graph.orphanObjectRefs = await orphanRefs(input, graph);
      const features = graph.features;
      const flags = {
        hasSignatures: features.signatures > 0,
        // El contador compartido incluye Form XObjects normales. Solo los
        // formularios interactivos y sus campos impiden rasterizar.
        hasForms: features.xfa > 0 || graph.objects.some(o => o.dictionaryKeys.includes("/AcroForm") || o.dictionaryKeys.includes("/FT")) ||
          graph.objects.some(o => o.type === "Catalog" && o.dictionaryKeys.length >= 500 && features.forms > 0),
        hasOrphanObjects: graph.orphanObjectRefs.length > 0, hasEncryption: graph.encrypted,
      };
      const rules = checkCompatibility({ operation: plan.operation, ...flags });
      if (plan.raster && plan.operation !== "rasterize") rules.push(...checkCompatibility({ operation: "rasterize", ...flags }));
      const blocked = rules.filter(rule => rule.level === "hard-block").map(rule => rule.id + " · " + rule.message);
      if (!graph.pageCount || graph.pageCount > DEFAULT_FORENSICS_LIMITS.maxPages) blocked.push("Límite de 1 a 300 páginas.");
      if (graph.encrypted) blocked.push("El saneado requiere una copia descifrada autorizada.");
      if (graph.structureWarnings.length) blocked.push("qpdf comunicó incidencias estructurales. Revisa el original.");
      const analysis: SanitizeAnalysis = {
        input: snapshot,
        moduleId: plan.id, pageCount: graph.pageCount ?? 0,
        engineVersion: "qpdf " + graph.qpdfVersion + (plan.raster ? "; pdf.js 6.5.438; jsPDF 4.2.1" : ""),
        findings: await plan.inventory?.(input, graph, signal) ?? [],
        limitations: [...plan.limitations, "Límites locales: 100 MiB, 300 páginas, 100.000 objetos/xref y 60 s por Worker qpdf. El motor interpreta estructuras antes de que se puedan contar."],
        warnings: [...graph.structureWarnings, ...rules.filter(rule => rule.level !== "hard-block").map(rule => rule.message)],
        blocked,
      };
      for (const finding of analysis.findings) {
        if (finding.category === "compatibility" && finding.severity === "critical") blocked.push(finding.id + " · " + finding.title);
      }
      if (flags.hasSignatures) analysis.warnings.push("La reescritura invalida las firmas originales.");
      for (const reason of blocked) analysis.findings.push({ ...evidence("compatibility-" + analysis.findings.length, "Escritura bloqueada", reason, "direct"), category: "compatibility", severity: "high" });
      signal?.throwIfAborted();
      return remember(analysis);
    },
    async preview(input: Blob, context: SanitizeContext): Promise<SanitizePreview> {
      const options = structuredClone(context.options ?? {});
      const session = await sessionFor(input, context);
      const generation = ++session.generation;
      delete session.approved;
      delete session.analysis.output;
      delete context.analysis.output;
      if (session.analysis.blocked.length) throw new Error(session.analysis.blocked.join("\n"));
      const result = await plan.write(input, session.analysis, options, context.signal);
      if (result.blob.size > DEFAULT_FORENSICS_LIMITS.maxInputBytes) throw new Error("La copia supera los 100 MiB.");
      const sha256 = await hashPdf(result.blob);
      const diagnostics = await runQpdfWrite(result.blob, sha256, { command: "check" }, context.signal);
      if (diagnostics.warnings.length || result.warnings?.length) throw new Error("qpdf emitió avisos al escribir o verificar la copia.");
      if (generation !== session.generation) throw new Error("Esta vista previa ha sido sustituida.");
      session.approved = { key: JSON.stringify(options), blob: result.blob, sha256, regions: structuredClone(result.regions ?? []) };
      return { blob: result.blob, sha256, regions: result.regions ?? [] };
    },
    async apply(input: Blob, context: SanitizeContext) {
      const session = await sessionFor(input, context);
      const approved = session.approved;
      if (!approved || approved.key !== JSON.stringify(context.options ?? {})) throw new Error("Se requiere una vista previa con los mismos parámetros.");
      session.analysis.output = { sha256: approved.sha256, byteLength: approved.blob.size, regions: approved.regions };
      context.analysis.output = structuredClone(session.analysis.output);
      return new Blob([approved.blob], { type: "application/pdf" });
    },
    async report(input: Blob, context: SanitizeContext): Promise<AuditReport<SanitizeAnalysis>> {
      const session = await sessionFor(input, context);
      const data = structuredClone(session.analysis);
      return {
        schemaVersion: 1, operationId: session.operationId, moduleId: plan.id, moduleVersion: module.version,
        createdAt: new Date().toISOString(), input: data.input, data, findings: data.findings,
        engine: { name: plan.raster ? "qpdf + pdf.js + jsPDF" : "qpdf-WASM", version: data.engineVersion, mode: "write" },
        limitations: data.limitations, warnings: [...data.warnings, "El informe puede contener información sensible. SHA-256 identifica bytes y no acredita autoría."],
      };
    },
  } satisfies PdfToolModule<SanitizeAnalysis, SanitizePreview, Blob>;
  return module;
}

export async function qpdfCopy(input: Blob, analysis: SanitizeAnalysis, command: "profiles" | "deep-clean" | "optimize", signal?: AbortSignal) {
  const result = command === "optimize"
    ? await runQpdfWrite(input, analysis.input.sha256, { command, options: { linearize: true, removeUnreferenced: true } }, signal)
    : await runQpdfWrite(input, analysis.input.sha256, { command }, signal);
  return { blob: new Blob([Uint8Array.from(result.bytes)], { type: "application/pdf" }), warnings: result.warnings };
}

export const deepCleanModule = createSanitizer({
  id: "pdf.sanitize.deep-clean", operation: "optimize",
  limitations: ["unavailable · Eliminación exhaustiva de acciones, adjuntos fuera del árbol EmbeddedFiles, XMP secundario y /ModDate."],
  inventory: (_input, graph) => [
    evidence("unreferenced", "Objetos no alcanzables", String(graph.orphanObjectRefs.length), "direct", graph.orphanObjectRefs.map(objectRef => ({ objectRef }))),
    evidence("attachments", "Árboles de adjuntos detectados", String(graph.features.embeddedFiles), "direct", [{ field: "/EmbeddedFiles" }]),
    evidence("actions", "Eliminación de acciones no disponible", "OpenAction, AA y JavaScript pueden sobrevivir a esta operación.", "unavailable", [{ field: "/OpenAction, /AA, /JS" }]),
  ],
  write: (input, analysis, _options, signal) => qpdfCopy(input, analysis, "deep-clean", signal),
});
