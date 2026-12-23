import type { EncryptOptions, RunResult } from "@arshad-shah/qpdf-wasm";
import { analyzeQpdfStructure } from "../../qpdf-client";
import { auditModule, signatureLimits, unavailableServices } from "../verification/certificate";
import { processRaster } from "./steganography";

export type MarkCommand =
  | { kind: "encrypt"; options: EncryptOptions }
  | { kind: "overlay"; page: number; stamp: ArrayBuffer }
  | { kind: "sample" | "embed"; ref: string; payload?: Uint8Array };

export interface RasterSample {
  ref: string;
  width: number;
  height: number;
  capacity: number;
  samples: number;
  oddFraction: number;
  evidence: "heuristic";
  interpretation: string;
}
export interface MarkReply { blob?: Blob; sample?: RasterSample }

// El integrador puede registrar los módulos del índice o crear instancias con parámetros locales.
export type MarkRunner = (input: Blob, command: MarkCommand, signal?: AbortSignal) => Promise<MarkReply>;
export async function inspectMarkInput(input: Blob, signal?: AbortSignal) {
  const snapshot = await analyzeQpdfStructure(new Uint8Array(await input.arrayBuffer()), signal);
  if (!snapshot.pageCount || snapshot.pageCount > 300) throw new Error("Se requieren entre 1 y 300 páginas.");
  if (snapshot.encrypted) throw new Error("Se necesita una copia descifrada para el marcado.");
  return snapshot;
}
export function guardRewrite(signatures: number) {
  if (signatures) throw new Error("Se han detectado campos o rangos de firma. La reescritura se ha bloqueado.");
}
export const qpdfEngine = { engine: "qpdf-WASM + WebCrypto", engineVersion: "qpdf 12.2.0 / wrapper 0.1.0 / SHA-256" };
export const qpdfLimits = ["100 MiB, 300 páginas y 100.000 objetos/xref. El Worker se termina a los 60 s. El inventario de qpdf se cuenta después de interpretar los objetos."];
export function requireBlob(reply: MarkReply) {
  if (!reply.blob) throw new Error("El motor no devolvió el PDF.");
  return reply.blob;
}

export function createEncryption(runMark: MarkRunner, config?: EncryptOptions) {
  const options = config && structuredClone(config);
  return auditModule({
    id: "pdf.mark.encrypt", ...qpdfEngine,
    async inspect(input, _hash, signal) {
      const pdf = await inspectMarkInput(input, signal);
      return { pages: pdf.pageCount!, signatures: pdf.features.signatures, revision: 6,
        permissions: { ...options?.permissions }, passwordToOpen: Boolean(options?.userPassword), services: { ...signatureLimits } };
    },
    plan(a) {
      guardRewrite(a.signatures);
      if (!options?.ownerPassword.trim()) throw new Error("Se requiere una contraseña de propietario no vacía.");
      for (const password of [options.ownerPassword, options.userPassword]) {
        if (password.includes("\0") || new TextEncoder().encode(password).length > 127)
          throw new Error("Las contraseñas deben ocupar como máximo 127 bytes UTF-8 y carecer de NUL.");
      }
      return { cipher: "AES-256 R6", permissions: a.permissions, passwordToOpen: a.passwordToOpen, services: a.services };
    },
    async write(input) {
      if (!options) throw new Error("Faltan las credenciales de cifrado.");
      return requireBlob(await runMark(input, { kind: "encrypt", options }));
    },
    findings: unavailableServices,
    limitations: [...qpdfLimits, ...Object.values(signatureLimits), "Con contraseña de apertura vacía se puede abrir el PDF sin secreto. El lector decide si respeta los permisos."],
  });
}

export function checked(result: RunResult) {
  if (result.exitCode !== 0) throw new Error("qpdf rechazó la operación o detectó anomalías en el PDF.");
  return result;
}

// Punto de entrada del Worker de marcado. Solo recibe operaciones cerradas sobre MEMFS.
export async function processMark(bytes: Uint8Array, command: MarkCommand): Promise<MarkReply> {
  const qpdf = await import("@arshad-shah/qpdf-wasm");
  let output: Uint8Array;
  if (command.kind === "encrypt") {
    const encrypted = await qpdf.encrypt(bytes, command.options);
    if (encrypted.warnings.length) throw new Error("qpdf emitió avisos durante el cifrado.");
    output = encrypted.bytes;
    const probe = checked(await qpdf.run(["--json", "--json-key=encrypt",
      "--password=" + command.options.ownerPassword, "out.pdf"], { "out.pdf": output }));
    const encryption = JSON.parse(probe.stdout).encrypt;
    if (!encryption.encrypted || encryption.parameters.R !== 6 || encryption.parameters.bits !== 256 ||
        encryption.parameters.streammethod !== "AESv3") throw new Error("No se pudo confirmar AES-256 R6.");
  } else if (command.kind === "overlay") {
    const result = checked(await qpdf.run(["in.pdf", "--overlay", "stamp.pdf", "--to=" + command.page, "--", "out.pdf"],
      { "in.pdf": bytes, "stamp.pdf": new Uint8Array(command.stamp) }));
    output = result.files["out.pdf"];
  } else {
    return processRaster(bytes, command);
  }
  if (!output?.length) throw new Error("qpdf no generó el PDF.");
  return { blob: new Blob([Uint8Array.from(output)], { type: "application/pdf" }) };
}

if (typeof self !== "undefined" && typeof document === "undefined" && self.name === "FreeLector-marking") {
  self.onmessage = async (event: MessageEvent<{ input: Blob; command: MarkCommand }>) => {
    try {
      const qpdf = await import("@arshad-shah/qpdf-wasm");
      const { default: wasmUrl } = await import("@arshad-shah/qpdf-wasm/qpdf.wasm?url");
      qpdf.configure({ wasmUrl });
      const reply = await processMark(new Uint8Array(await event.data.input.arrayBuffer()), event.data.command);
      self.postMessage({ reply });
    } catch (error) {
      // Los diagnósticos del backend pueden contener argumentos con contraseñas.
      self.postMessage({ error: event.data.command.kind === "encrypt" ? "Falló el cifrado o su verificación R6." :
        error instanceof Error ? error.message : "Falló la operación de marcado." });
    }
  };
}

