import { DEFAULT_FORENSICS_LIMITS, type AuditFinding, type AuditReport, type PdfToolModule } from "../../types";

export async function fingerprint(blob: Blob) {
  if (blob.size > DEFAULT_FORENSICS_LIMITS.maxInputBytes) throw new Error("Se supera el límite local de 100 MiB.");
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return { byteLength: blob.size, sha256: hex(digest) };
}

export function hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
}

type Fingerprint = Awaited<ReturnType<typeof fingerprint>>;
type Analysis<T> = T & { input: Fingerprint; output?: Fingerprint };
interface ModuleSpec<T, P> {
  id: string;
  engine: string;
  engineVersion: string;
  inspect(input: Blob, hash: Fingerprint, signal?: AbortSignal): Promise<T>;
  plan(analysis: Analysis<T>, page?: number): P;
  write?(input: Blob, plan: P, analysis: Analysis<T>): Promise<Blob>;
  limitations: string[];
  findings?(analysis: Analysis<T>): AuditFinding[];
}

// La identidad del análisis enlaza el plan privado, el hash y el resultado de esta operación.
export function auditModule<T extends object, P>(spec: ModuleSpec<T, P>): PdfToolModule<Analysis<T>, P, Blob> {
  const sessions = new WeakMap<Analysis<T>, {
    snapshot: Analysis<T>; operationId: string; plan?: { page?: number; value: P }; busy?: boolean; output?: Fingerprint;
  }>();
  async function validate(input: Blob, analysis: Analysis<T>) {
    const session = sessions.get(analysis);
    if (!session || (await fingerprint(input)).sha256 !== session.snapshot.input.sha256) throw new Error("El PDF difiere del análisis o el análisis pertenece a otra operación.");
    return session;
  }
  return {
    id: spec.id, version: "1.0.0", mode: spec.write ? "write" : "read-only",
    async analyze(input, signal) {
      signal?.throwIfAborted();
      const hash = await fingerprint(input);
      const data = await spec.inspect(input, hash, signal);
      signal?.throwIfAborted();
      const analysis = Object.freeze({ ...data, input: Object.freeze(hash) });
      sessions.set(analysis, { snapshot: structuredClone(analysis), operationId: crypto.randomUUID() });
      return analysis;
    },
    async preview(input, { analysis, selectedPage }) {
      const session = await validate(input, analysis);
      if (session.busy) throw new Error("Hay una escritura en curso.");
      session.plan = undefined;
      const value = spec.plan(session.snapshot, selectedPage);
      session.plan = { page: selectedPage, value };
      return structuredClone(value);
    },
    async apply(input, { analysis, selectedPage }) {
      if (!spec.write) throw new Error("La puntuación es de solo lectura.");
      const session = await validate(input, analysis);
      if (!session.plan || session.plan.page !== selectedPage || session.busy) throw new Error("Se requiere una vista previa para esta selección.");
      session.busy = true;
      try {
        const blob = await spec.write(input, session.plan.value, session.snapshot);
        session.output = await fingerprint(blob);
        session.plan = undefined;
        return blob;
      } finally { session.busy = false; }
    },
    async report(input, { analysis }) {
      const session = await validate(input, analysis);
      const data = structuredClone({ ...session.snapshot, ...(session.output && { output: session.output }) });
      return {
        schemaVersion: 1, operationId: session.operationId, moduleId: this.id, moduleVersion: this.version,
        createdAt: new Date().toISOString(),
        input: { ...session.snapshot.input, name: input instanceof File ? input.name : "documento.pdf" },
        engine: { name: spec.engine, version: spec.engineVersion, mode: this.mode },
        data, findings: spec.findings?.(data) ?? [], limitations: [...spec.limitations],
        warnings: ["El informe puede contener datos sensibles. SHA-256 identifica bytes y no acredita autoría ni cadena de custodia."],
      };
    },
  };
}

export const signatureLimits = {
  docMDP: "unavailable: falta un firmante PDF/CMS local con política DocMDP.",
  ca: "unavailable: no se valida ninguna cadena X.509 frente a una CA local.",
  tsa: "unavailable: no se dispone de una autoridad de sellado de tiempo local.",
} as const;

export function unavailableServices(): AuditFinding[] {
  return Object.entries(signatureLimits).map(([field, summary]) => ({
    id: "SIGNATURE-" + field, category: "signature", severity: "info", evidence: "unavailable",
    title: { docMDP: "Firma PDF DocMDP", ca: "Certificado con CA", tsa: "Sello de tiempo TSA" }[field] ?? field,
    summary, references: [{ field: "services." + field }],
  }));
}

// El manifiesto solo contiene JSON con cadenas, enteros, listas y objetos planos.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return "{" + entries.map(([key, child]) => JSON.stringify(key) + ":" + canonical(child)).join(",") + "}";
  }
  return JSON.stringify(value);
}

export interface CertificateOptions {
  result?: Blob;
  signingKey?: CryptoKey;
  // Informes de las operaciones que produjeron o analizaron estos bytes.
  reports?: readonly AuditReport[];
}

export function createCertificateModule(options: CertificateOptions = {}) {
  const { result, signingKey } = options;
  const reports = (options.reports ?? []).map(report => ({
    inputHash: report.input.sha256, moduleId: report.moduleId, version: report.moduleVersion,
    engine: { ...report.engine }, limitations: [...report.limitations],
  }));
  return auditModule({
    id: "pdf.verify.certificate", engine: "WebCrypto", engineVersion: "SHA-256 / ECDSA P-256",
    async inspect(_input, original) {
      const artifact = result ? await fingerprint(result) : null;
      if (signingKey && (signingKey.type !== "private" || !signingKey.usages.includes("sign") ||
          signingKey.algorithm.name !== "ECDSA" || (signingKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256")) {
        throw new Error("Se necesita una clave privada local ECDSA P-256 con uso sign.");
      }
      return {
        schemaVersion: 1, original, result: artifact, createdAt: new Date().toISOString(),
        engines: [{ name: "WebCrypto", version: "SHA-256" }],
        reports: reports.filter(item => item.inputHash === original.sha256 || item.inputHash === artifact?.sha256),
        limits: { maxInputBytes: DEFAULT_FORENSICS_LIMITS.maxInputBytes }, services: { ...signatureLimits },
        signatureAvailability: signingKey ? "Clave ECDSA P-256 local disponible." : "unavailable: falta la clave privada local.",
      };
    },
    plan(analysis) {
      const { input: _input, output: _output, ...manifest } = analysis;
      return { manifest };
    },
    async write(_input, { manifest }) {
      const signature = signingKey ? {
        evidence: "direct", algorithm: "ECDSA-P256-SHA256", encoding: "hex/P1363",
        value: hex(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey,
          new TextEncoder().encode(canonical(manifest)))),
      } : { evidence: "unavailable", reason: "Falta la clave privada local." };
      return new Blob([canonical({ manifest, signature })], { type: "application/json" });
    },
    findings: a => [...unavailableServices(), {
      id: "MANIFEST-SIGNATURE", category: "signature", severity: "info",
      evidence: signingKey && a.output ? "direct" : "unavailable", title: "Firma local del manifiesto",
      summary: signingKey && a.output ? "Manifiesto firmado con la clave ECDSA P-256 aportada." :
        signingKey ? "El manifiesto todavía no se ha firmado." : "Falta la clave privada local.",
      references: [{ field: "signature" }],
    }],
    limitations: [...Object.values(signatureLimits), "Hora del dispositivo. La firma local cubre el manifiesto JSON canónico en UTF-8. La verificación requiere la clave pública correspondiente."],
  });
}

export const certificateModule = createCertificateModule();

