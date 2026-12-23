import type { PdfToolModule } from "../../types";
import { analyzeQpdfStructure } from "../../qpdf-client.ts";
import { MAX_LAB_BYTES, sha256, type LabOperation, type Observations, type Trial } from "./attack-suite.ts";

const operations: readonly LabOperation[] = ["re-guardado", "render", "rasterizado", "linearización"];
type Status = "conservado" | "perdido" | "unavailable";
type Property = "pixels" | "title";
interface Cell {
  property: Property;
  status: Status;
  evidence: "direct" | "unavailable";
  detail: string;
}
interface Row {
  operation: LabOperation;
  engine: string;
  version: string;
  outputSha256: string | null;
  readings: { before: Observations; after: Observations } | null;
  cells: Cell[];
}
interface Matrix { sha256: string; rows: Row[] }

export function compareTrial(operation: LabOperation, trial: Trial): Row {
  const cells = (["pixels", "title"] as const).map((property): Cell => {
    const source = trial.before[property];
    if (source === null) return { property, status: "unavailable", evidence: "unavailable", detail: "Sin valor inicial comparable." };
    if (property === "pixels" && trial.after.pixels === null)
      return { property, status: "unavailable", evidence: "unavailable", detail: "Sin lectura de píxeles de salida." };
    if (property === "title" && !trial.titleReadable)
      return { property, status: "unavailable", evidence: "unavailable", detail: "El resultado RGB carece de campo Info/Title." };
    const equal = source === trial.after[property];
    return { property, status: equal ? "conservado" : "perdido", evidence: "direct",
      detail: equal ? "Valor idéntico al de entrada." : "El valor original difiere o falta en la salida medida." };
  });
  return { operation, engine: trial.engine, version: trial.version, outputSha256: trial.outputSha256,
    readings: { before: trial.before, after: trial.after }, cells };
}
function unavailable(operation: LabOperation, detail: string): Row {
  return { operation, engine: operation === "re-guardado" || operation === "linearización" ? "qpdf / MuPDF" : "MuPDF",
    version: "unavailable", outputSha256: null, readings: null,
    cells: [{ property: "pixels", status: "unavailable", evidence: "unavailable", detail },
      { property: "title", status: "unavailable", evidence: "unavailable", detail }] };
}
function runWorker(operation: LabOperation, bytes: Uint8Array, signal?: AbortSignal): Promise<Trial> {
  signal?.throwIfAborted();
  const worker = new Worker(new URL("./attack-suite.ts", import.meta.url), { type: "module", name: "freelector-matriz" });
  let timer: ReturnType<typeof setTimeout>;
  let abort: (() => void) | undefined;
  return new Promise<Trial>((resolve, reject) => {
    abort = () => reject(new DOMException("Medición cancelada.", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => reject(new Error("Timeout del Worker (60 s).")), 60_000);
    worker.onerror = event => reject(new Error(event.message || "Falló el Worker."));
    worker.onmessageerror = () => reject(new Error("Respuesta ilegible."));
    worker.onmessage = ({ data }) => data.trial ? resolve(data.trial) : reject(new Error(data.error));
    worker.postMessage({ operation, bytes });
  }).finally(() => {
    worker.terminate();
    clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
  });
}
async function analyze(input: Blob, signal?: AbortSignal): Promise<Matrix> {
  if (input.size > MAX_LAB_BYTES) throw new RangeError("El laboratorio admite hasta 2 MiB.");
  signal?.throwIfAborted();
  const bytes = new Uint8Array(await input.arrayBuffer());
  const digest = await sha256(bytes);
  let snapshot;
  try {
    snapshot = await analyzeQpdfStructure(bytes, signal);
    if (snapshot.pageCount !== 1 || snapshot.encrypted || snapshot.structureWarnings.length)
      throw new Error("Se requiere una sola página sin cifrado ni avisos estructurales.");
  } catch (error) {
    signal?.throwIfAborted();
    return { sha256: digest, rows: operations.map(op => unavailable(op, String(error))) };
  }
  const rows: Row[] = [];
  for (const op of operations) {
    signal?.throwIfAborted();
    if (op === "linearización" && snapshot.orphanObjectRefs.length) {
      rows.push(unavailable(op, "LINEARIZE-ORPHANS"));
    } else if (op === "rasterizado" && (snapshot.features.forms || snapshot.features.signatures)) {
      rows.push(unavailable(op, "RASTERIZE-SIGNATURES"));
    } else {
      try { rows.push(compareTrial(op, await runWorker(op, bytes, signal))); }
      catch (error) {
        signal?.throwIfAborted();
        rows.push(unavailable(op, String(error)));
      }
    }
  }
  return { sha256: digest, rows };
}
export const survivalMatrixModule: PdfToolModule<Matrix, Matrix, never> = {
  id: "pdf.verify.survival-matrix", version: "1.0.0", mode: "read-only", analyze,
  async preview(_input, { analysis }) { return analysis; },
  async apply() { throw new Error("La matriz solo mide copias en memoria."); },
  async report(input, { analysis }) {
    if (input.size > MAX_LAB_BYTES || await sha256(new Uint8Array(await input.arrayBuffer())) !== analysis.sha256)
      throw new Error("La entrada difiere de la analizada.");
    return { schemaVersion: 1, moduleId: this.id, moduleVersion: this.version, operationId: crypto.randomUUID(),
      createdAt: new Date().toISOString(), input: { name: input instanceof File ? input.name : "muestra.pdf",
        byteLength: input.size, sha256: analysis.sha256 },
      engine: { name: "Laboratorio FreeLector", version: this.version, mode: this.mode },
      findings: [], data: analysis,
      limitations: ["Comparación exacta de dimensiones y RGB a 72 ppp y del título Info. El render usa Print.",
        "Hasta 2 MiB, una página y 262144 píxeles. Los motores pueden asignar memoria al abrir streams antes de aplicar el límite."],
      warnings: ["El informe puede contener información sensible."] };
  },
};
