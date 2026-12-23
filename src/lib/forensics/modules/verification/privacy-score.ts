import type { AuditFinding, AuditReport, FindingSeverity } from "../../types";
import { auditModule } from "./certificate";

export const PRIVACY_WEIGHTS: Readonly<Record<FindingSeverity, number>> =
  Object.freeze({ critical: 40, high: 25, medium: 12, low: 4, info: 0 });

export function calculatePrivacyScore(findings: readonly AuditFinding[]) {
  // Cada identificador cuenta una vez. Si se repite, se conserva la penalización mayor.
  const rows = new Map<string, { id: string; severity: FindingSeverity; evidence: AuditFinding["evidence"]; weight: number; factor: number; deduction: number }>();
  for (const finding of findings) {
    const weight = PRIVACY_WEIGHTS[finding.severity];
    const factor = { direct: 1, heuristic: 0.5, unavailable: 0 }[finding.evidence];
    const deduction = weight * factor;
    const previous = rows.get(finding.id);
    if (!previous || previous.deduction < deduction)
      rows.set(finding.id, { id: finding.id, severity: finding.severity, evidence: finding.evidence, weight, factor, deduction });
  }
  const breakdown = [...rows.values()];
  const total = breakdown.reduce((sum, row) => sum + row.deduction, 0);
  return { score: Math.max(0, 100 - total), totalDeduction: total, weights: { ...PRIVACY_WEIGHTS }, breakdown,
    unavailable: findings.filter(f => f.evidence === "unavailable").map(f => f.id) };
}

export function createPrivacyScoreModule(source?: AuditReport) {
  const prior = source && structuredClone(source);
  return auditModule({
    id: "pdf.verify.privacy-score", engine: "FreeLector / WebCrypto", engineVersion: "rúbrica 1 / SHA-256",
    async inspect(input, hash, signal) {
      let report = prior;
      if (!report) {
        const { structureVisibilityModule } = await import("../../structure-visibility");
        const analysis = await structureVisibilityModule.analyze(input, signal);
        report = await structureVisibilityModule.report(input, { analysis });
      }
      if (report.input.sha256 !== hash.sha256 || report.input.byteLength !== hash.byteLength)
        throw new Error("Los hallazgos corresponden a otros bytes.");
      return { ...calculatePrivacyScore(report.findings), source: report.moduleId, sourceOperation: report.operationId,
        sourceEngine: report.engine, coverageLimits: report.limitations, findings: report.findings };
    },
    plan: a => ({ score: a.score, breakdown: a.breakdown, unavailable: a.unavailable, coverageLimits: a.coverageLimits }),
    findings: a => structuredClone(a.findings),
    limitations: ["Puntuación heurística del informe de origen. Se parte de 100 y se restan pesos por identificador hasta un mínimo de 0. Evidencia directa ×1, heurística ×0,5 e indisponible ×0. La cobertura desconocida se detalla aparte. Una puntuación alta no demuestra anonimato."],
  });
}

export const privacyScoreModule = createPrivacyScoreModule();

