import type { MuPdfAuditSnapshot } from "./workers/mupdf.worker";

const MAX_WORKER_RUNTIME_MS = 60_000;

interface WorkerResponse {
  id: string;
  ok: boolean;
  snapshot?: MuPdfAuditSnapshot;
  error?: string;
}

export async function analyzeWithMuPdf(
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<MuPdfAuditSnapshot> {
  if (signal?.aborted) throw new DOMException("Análisis cancelado.", "AbortError");
  const worker = new Worker(new URL("./workers/mupdf.worker.ts", import.meta.url), {
    type: "module",
    name: "FreeLector · MuPDF comprobación",
  });
  const id = crypto.randomUUID();
  const transferable = Uint8Array.from(bytes);
  const buffer = transferable.buffer;

  return new Promise<MuPdfAuditSnapshot>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
      worker.terminate();
    };
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const onAbort = () => finish(() => reject(new DOMException("Análisis cancelado.", "AbortError")));
    const timeout = window.setTimeout(
      () => finish(() => reject(new Error("MuPDF superó el timeout local de 60 segundos; no se modificó el PDF."))),
      MAX_WORKER_RUNTIME_MS,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;
      if (!message || message.id !== id) return;
      if (message.ok && message.snapshot) finish(() => resolve(message.snapshot!));
      else finish(() => reject(new Error(message.error || "MuPDF no devolvió un resultado.")));
    };
    worker.onerror = (event) => {
      event.preventDefault();
      finish(() => reject(new Error(event.message || "Falló el Worker de MuPDF.")));
    };
    worker.onmessageerror = () => finish(() => reject(new Error("No se pudo recibir la respuesta del Worker de MuPDF.")));
    worker.postMessage({ id, bytes: buffer }, [buffer]);
  });
}
