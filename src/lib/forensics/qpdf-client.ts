import type { QpdfStructureSnapshot } from "./workers/qpdf.worker";

const MAX_WORKER_RUNTIME_MS = 60_000;

interface WorkerSuccess {
  id: string;
  ok: true;
  snapshot: QpdfStructureSnapshot;
}

interface WorkerFailure {
  id: string;
  ok: false;
  error: string;
}

type WorkerResponse = WorkerSuccess | WorkerFailure;

function abortError(): DOMException {
  return new DOMException("Análisis estructural cancelado.", "AbortError");
}

export async function analyzeQpdfStructure(
  source: Uint8Array,
  signal?: AbortSignal,
): Promise<QpdfStructureSnapshot> {
  if (signal?.aborted) throw abortError();
  const worker = new Worker(new URL("./workers/qpdf.worker.ts", import.meta.url), {
    type: "module",
    name: "FreeLector · qpdf auditoría",
  });
  const requestId = crypto.randomUUID();
  const transferable = Uint8Array.from(source);
  const buffer = transferable.buffer;

  return new Promise<QpdfStructureSnapshot>((resolve, reject) => {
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
    const onAbort = () => finish(() => reject(abortError()));
    const timeout = window.setTimeout(
      () => finish(() => reject(new Error("qpdf-WASM superó el timeout local de 60 segundos; no se modificó el PDF."))),
      MAX_WORKER_RUNTIME_MS,
    );

    signal?.addEventListener("abort", onAbort, { once: true });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;
      if (!message || message.id !== requestId) return;
      if (message.ok) finish(() => resolve(message.snapshot));
      else finish(() => reject(new Error(message.error)));
    };
    worker.onerror = (event) => {
      event.preventDefault();
      finish(() => reject(new Error(event.message || "Falló el Worker de qpdf-WASM.")));
    };
    worker.onmessageerror = () => finish(() => reject(new Error("No se pudo recibir la respuesta del Worker de qpdf-WASM.")));
    worker.postMessage({ id: requestId, bytes: buffer }, [buffer]);
  });
}
