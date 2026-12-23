import { DEFAULT_FORENSICS_LIMITS } from "../types";
import type { CommandResult, WriteCommand } from "../workers/qpdf-write.worker";

export type { WriteCommand } from "../workers/qpdf-write.worker";

async function digest(buffer: ArrayBuffer) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function hashPdf(input: Blob) {
  return digest(await input.arrayBuffer());
}

export async function runQpdfWrite<C extends WriteCommand>(input: Blob, expectedSha256: string, request: C, signal?: AbortSignal): Promise<CommandResult<C>> {
  signal?.throwIfAborted();
  if (!input.size || input.size > DEFAULT_FORENSICS_LIMITS.maxInputBytes) throw new Error("Tamaño de PDF fuera de los límites locales.");
  const buffer = await input.arrayBuffer();
  if (await digest(buffer) !== expectedSha256) throw new Error("El SHA-256 no coincide con el análisis.");
  signal?.throwIfAborted();
  const worker = new Worker(new URL("../workers/qpdf-write.worker.ts", import.meta.url), { type: "module" });
  let dispose = () => {};
  try {
    return await new Promise<CommandResult<C>>((resolve, reject) => {
      const abort = () => reject(signal?.reason);
      const timer = setTimeout(() => reject(new Error("qpdf superó los 60 segundos.")), 60_000);
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      };
      worker.onmessage = ({ data }) => data.ok ? resolve(data.result) : reject(new Error(data.error));
      worker.onerror = event => reject(new Error(event.message));
      worker.onmessageerror = () => reject(new Error("Respuesta de qpdf ilegible."));
      signal?.addEventListener("abort", abort, { once: true });
      dispose = cleanup;
      worker.postMessage({ buffer, request }, [buffer]);
    });
  } finally {
    dispose();
    worker.terminate();
  }
}
