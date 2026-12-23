import { auditModule } from "../verification/certificate";
import { checked, guardRewrite, inspectMarkInput, qpdfEngine, qpdfLimits, requireBlob,
  type MarkCommand, type MarkRunner, type MarkReply, type RasterSample } from "./encrypt";

const MAX_RASTER_BYTES = 1024 * 1024;
const MAX_PAYLOAD = 256;
const MAX_SAMPLES = 8192;

// Se mide el equilibrio par/impar de una muestra reproducible del portador.
export function detectLsb(bytes: Uint8Array) {
  const samples = Math.min(bytes.length, MAX_SAMPLES);
  let odd = 0;
  for (let i = 0; i < samples; i++) odd += bytes[Math.floor(i * bytes.length / samples)] & 1;
  const oddFraction = samples ? odd / samples : 0;
  return { samples, oddFraction, evidence: "heuristic" as const,
    interpretation: samples < 128 ? "Muestra insuficiente." :
      Math.abs(oddFraction - 0.5) < 0.05 ? "Paridad equilibrada, también frecuente en imágenes naturales." :
      "Paridad sesgada; sigue siendo posible que existan datos insertados." };
}

async function inflateBounded(bytes: Uint8Array, size: number) {
  const reader = new Blob([Uint8Array.from(bytes)]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const output = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw new Error("La imagen descomprimida supera el tamaño declarado.");
      output.set(value, offset);
      offset += value.length;
    }
  } finally { await reader.cancel(); }
  if (offset !== size) throw new Error("Longitud raster incoherente.");
  return output;
}

export async function processRaster(input: Uint8Array, cmd: Extract<MarkCommand, { ref: string }>): Promise<MarkReply> {
  const { run } = await import("@arshad-shah/qpdf-wasm");
  if (!/^\d+ \d+ R$/.test(cmd.ref)) throw new Error("Referencia PDF inválida.");
  const ref = cmd.ref.split(" ").slice(0, 2).join(",");
  const files = { "in.pdf": input };
  const filter = ["--json-output", "--json-object=" + ref, "--decode-level=none"];
  const key = "obj:" + cmd.ref;
  const meta = checked(await run([...filter, "--json-stream-data=none", "in.pdf"], files));
  const dictionary = JSON.parse(meta.stdout).qpdf[1][key]?.stream?.dict;
  const w = dictionary?.["/Width"], h = dictionary?.["/Height"];
  const channels = dictionary?.["/ColorSpace"] === "/DeviceRGB" ? 3 : dictionary?.["/ColorSpace"] === "/DeviceGray" ? 1 : 0;
  const size = w * h * channels;
  if (dictionary?.["/Subtype"] !== "/Image" || !channels || dictionary["/BitsPerComponent"] !== 8 ||
      !Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 || size > MAX_RASTER_BYTES ||
      dictionary["/DecodeParms"] || dictionary["/ImageMask"] || dictionary["/F"] ||
      (dictionary["/Filter"] && dictionary["/Filter"] !== "/FlateDecode"))
    throw new Error("Portador incompatible: se admite RGB/gris de 8 bits, hasta 1 MiB, sin filtro o con Flate sin predictor.");
  const extracted = checked(await run([...filter, "--json-stream-data=file", "--json-stream-prefix=raster", "in.pdf"], files));
  const stream = JSON.parse(extracted.stdout).qpdf[1][key].stream;
  const raw = extracted.files[stream.datafile];
  if (!raw || raw.length > MAX_RASTER_BYTES + 1024) throw new Error("Flujo raster fuera de límites.");
  const pixels = dictionary["/Filter"] ? await inflateBounded(raw, size) : raw;
  if (pixels.length !== size) throw new Error("Longitud de imagen incoherente.");
  const sample: RasterSample = { ref: cmd.ref, width: w, height: h,
    capacity: Math.min(MAX_PAYLOAD, Math.floor(size / 8)), ...detectLsb(pixels) };
  if (cmd.kind === "sample") return { sample };
  if (!cmd.payload?.length || cmd.payload.length > sample.capacity) throw new Error("El mensaje supera la capacidad del portador.");
  for (let i = 0; i < cmd.payload.length * 8; i++) {
    const bit = (cmd.payload[i >> 3] >> (7 - (i % 8))) & 1;
    pixels[i] = (pixels[i] & 0xfe) | bit;
  }
  delete dictionary["/Filter"];
  delete dictionary["/Length"];
  const patch = { qpdf: [{ jsonversion: 2 }, { [key]: { stream: { dict: dictionary, datafile: "pixels.bin" } } }] };
  const result = checked(await run(["in.pdf", "--update-from-json=update.json", "out.pdf"],
    { ...files, "pixels.bin": pixels, "update.json": new TextEncoder().encode(JSON.stringify(patch)) }));
  return { blob: new Blob([Uint8Array.from(result.files["out.pdf"])], { type: "application/pdf" }) };
}

export interface SteganographyOptions { objectRef?: string; message?: string }
export function createSteganography(runMark: MarkRunner, { objectRef, message = "" }: SteganographyOptions = {}) {
  const payload = new TextEncoder().encode(message);
  return auditModule({
    id: "pdf.mark.steganography", ...qpdfEngine,
    async inspect(input, _hash, signal) {
      const pdf = await inspectMarkInput(input, signal);
      const ref = objectRef ?? pdf.objects.find(o => o.reachable && o.isStream &&
        o.dictionaryKeys.includes("/Width") && o.dictionaryKeys.includes("/ColorSpace"))?.ref;
      let sample: RasterSample | undefined;
      let unavailable: string | undefined;
      if (ref && pdf.objects.some(o => o.reachable && o.ref === ref)) {
        try { sample = (await runMark(input, { kind: "sample", ref }, signal)).sample; }
        catch (error) { unavailable = error instanceof Error ? error.message : "No se pudo leer el portador."; }
      } else unavailable = "Sin objeto raster alcanzable para esta selección.";
      return { sample, unavailable, signatures: pdf.features.signatures, payloadBytes: payload.length };
    },
    plan(a) {
      if (payload.length) {
        guardRewrite(a.signatures);
        if (!a.sample || payload.length > a.sample.capacity) throw new Error(a.unavailable ?? "Capacidad insuficiente.");
      }
      return { sample: a.sample, unavailable: a.unavailable, payloadBytes: payload.length };
    },
    async write(input, plan) {
      if (!plan.sample || !payload.length) throw new Error("La detección es de solo lectura. Selecciona un portador y un mensaje.");
      return requireBlob(await runMark(input, { kind: "embed", ref: plan.sample.ref, payload }));
    },
    findings: a => [{ id: "LSB-PARITY", category: "privacy", severity: "info",
      evidence: a.sample ? "heuristic" : "unavailable", title: "Distribución del bit menos significativo",
      summary: a.sample?.interpretation ?? a.unavailable ?? "Sin muestra.", references: a.sample ? [{ objectRef: a.sample.ref }] : [] }],
    limitations: [...qpdfLimits, "Una imagen por análisis, hasta 1 MiB, 8192 muestras y 256 bytes UTF-8. Solo XObjects RGB/gris de 8 bits sin predictor. La medida admite falsos positivos y negativos. El objeto puede estar reutilizado en varias páginas."],
  });
}

