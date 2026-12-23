import type { EncryptOptions } from "@arshad-shah/qpdf-wasm";
import { createEncryption, type MarkRunner, type MarkReply } from "./encrypt";
import { createSteganography, type SteganographyOptions } from "./steganography";
import { createWatermark, type WatermarkOptions } from "./watermark";

const runMark: MarkRunner = async (input, command, signal) => {
  signal?.throwIfAborted();
  const worker = new Worker(new URL("./encrypt.ts", import.meta.url), { type: "module", name: "FreeLector-marking" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<MarkReply>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Se superó el límite de 60 s del Worker de marcado.")), 60_000);
      abort = () => reject(new DOMException("Marcado cancelado.", "AbortError"));
      signal?.addEventListener("abort", abort, { once: true });
      worker.onmessage = (event: MessageEvent<{ reply?: MarkReply; error?: string }>) =>
        event.data.reply ? resolve(event.data.reply) : reject(new Error(event.data.error ?? "Respuesta incompleta."));
      worker.onerror = () => reject(new Error("Falló el Worker de marcado."));
      worker.onmessageerror = () => reject(new Error("Respuesta ilegible del Worker de marcado."));
      worker.postMessage({ input, command });
    });
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
    worker.terminate();
  }
};

export const createWatermarkModule = (options?: WatermarkOptions) => createWatermark(runMark, options);
export const createSteganographyModule = (options?: SteganographyOptions) => createSteganography(runMark, options);
export const createEncryptModule = (options?: EncryptOptions) => createEncryption(runMark, options);
export const watermarkModule = createWatermarkModule();
export const steganographyModule = createSteganographyModule();
export const encryptModule = createEncryptModule();
export const markingModules = [watermarkModule, steganographyModule, encryptModule] as const;

