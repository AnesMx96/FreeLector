import wasmUrl from "@arshad-shah/qpdf-wasm/qpdf.wasm?url";
import { configure, optimize, encrypt, decrypt, check, inspect, run } from "@arshad-shah/qpdf-wasm";
import type { Diagnostics, EncryptOptions, Inspection, OptimizeOptions, PdfResult } from "@arshad-shah/qpdf-wasm";
import { DEFAULT_FORENSICS_LIMITS } from "../types";

export type WriteCommand =
  | { command: "optimize"; options?: OptimizeOptions }
  | { command: "encrypt"; options: EncryptOptions }
  | { command: "decrypt"; password: string }
  | { command: "check" | "inspect"; password?: string }
  | { command: "profiles" | "deep-clean" };

export type CommandResult<C extends WriteCommand> =
  C extends { command: "inspect" } ? Inspection : C extends { command: "check" } ? Diagnostics : PdfResult;

configure({ wasmUrl });

async function stripMetadata(bytes: Uint8Array, attachments: boolean): Promise<PdfResult> {
  const files = { "input.pdf": bytes };
  const args = ["--remove-info", "--remove-metadata"];
  if (attachments) {
    const listing = await run(["--json", "--json-key=attachments", "input.pdf"], files);
    if (listing.exitCode !== 0) throw new Error("Inventario de adjuntos incompleto.");
    const keys = Object.keys(JSON.parse(listing.stdout).attachments);
    if (keys.length > 10000) throw new Error("Demasiados adjuntos.");
    for (const key of keys) {
      if (!key || key.includes("\0")) throw new Error("Clave de adjunto no representable.");
      args.push(`--remove-attachment=${key}`);
    }
  }
  const result = await run([...args, "input.pdf", "output.pdf"], files);
  if (result.exitCode !== 0 || !result.files["output.pdf"]) throw new Error("qpdf no pudo limpiar los metadatos de forma fiable.");
  const output = result.files["output.pdf"];
  if (attachments) return optimize(output, { removeUnreferenced: true, objectStreams: "generate", compressStreams: true, recompressFlate: true });
  return { bytes: output, warnings: [], stdout: "", stderr: "" };
}

async function execute(bytes: Uint8Array, request: WriteCommand) {
  switch (request.command) {
    case "optimize": return optimize(bytes, request.options);
    case "encrypt": return encrypt(bytes, request.options);
    case "decrypt": return decrypt(bytes, request.password);
    case "check": return check(bytes, request.password);
    case "inspect": return inspect(bytes, request.password);
    case "profiles": return stripMetadata(bytes, false);
    case "deep-clean": return stripMetadata(bytes, true);
    default: throw new Error("Comando qpdf no permitido.");
  }
}

self.onmessage = async (event: MessageEvent<{ buffer: ArrayBuffer; request: WriteCommand }>) => {
  const { buffer, request } = event.data;
  try {
    if (!(buffer instanceof ArrayBuffer) || !buffer.byteLength || buffer.byteLength > DEFAULT_FORENSICS_LIMITS.maxInputBytes) throw new Error("Tamaño de PDF no admitido.");
    const result = await execute(new Uint8Array(buffer), request);
    const transfer = "bytes" in result && result.bytes instanceof Uint8Array ? [result.bytes.buffer as ArrayBuffer] : [];
    self.postMessage({ ok: true, result }, { transfer });
  } catch (error) {
    // Los diagnósticos de la CLI pueden contener argumentos con contraseñas.
    const sensitive = request.command === "encrypt" || request.command === "decrypt" || "password" in request || request.command === "optimize" && request.options?.password !== undefined;
    self.postMessage({ ok: false, error: !sensitive && error instanceof Error ? error.message : "La operación qpdf ha fallado." });
  }
};
