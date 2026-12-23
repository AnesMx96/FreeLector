import type { PdfToolModule } from "../../types";
import type { QpdfStructureSnapshot } from "../../workers/qpdf.worker";
import mupdfPackage from "../../../../../node_modules/mupdf/package.json" with { type: "json" };

// Recetas cerradas del laboratorio. Todos los cuerpos PDF son cadenas de octetos.
const bytesOf = (value: string) => Uint8Array.from(value, char => char.charCodeAt(0));
function stream(content: string, attributes = "") {
  return `<< /Length ${content.length} ${attributes} >>\nstream\n${content}\nendstream`;
}

function pagePdf(catalog = "", extra: string[] = [], content = stream("8 8 16 16 re f")) {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 32 32] /Resources << >> /Contents 4 0 R >>",
    content, "<< /Title (Control FreeLector) >>", ...extra,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return bytesOf(pdf);
}

function fromHex(hex: string) {
  return String.fromCharCode(...hex.match(/../g)!.map(pair => parseInt(pair, 16)));
}

export const MAX_FIXTURE_BYTES = 4096;
export const EXPANDED_STREAM_BYTES = 4096;
const compressedSpaces = "789cedc1010d000000c2a02aef9fd21e0e28000000e0dd00001e001f";

function emptyZipControl() {
  const pdf = pagePdf();
  // Archivo ZIP sin entradas. El directorio central vacío comienza después del PDF.
  const result = new Uint8Array(pdf.length + 22);
  result.set(pdf);
  result.set([0x50, 0x4b, 5, 6], pdf.length);
  new DataView(result.buffer).setUint32(pdf.length + 16, pdf.length, true);
  return result;
}

const recipes = {
  control: () => pagePdf(),
  xfa: () => pagePdf("/AcroForm 6 0 R", ["<< /Fields [] /XFA 7 0 R >>",
    stream('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"/>')]),
  "js-openaction": () => pagePdf("/OpenAction 6 0 R", ["<< /S /JavaScript /JS (/* control inerte */) >>"]),
  "owner-vacio": () => bytesOf(atob(OWNER_SAMPLE)),
  "pdf-zip": emptyZipControl,
  huerfano: () => pagePdf("", ["<< /Subject (control sin referencia) >>"]),
  compresion: () => pagePdf("", [], stream(fromHex(compressedSpaces), "/Filter /FlateDecode")),
  corrupto: () => bytesOf("%PDF-1.7\n1 0 obj\n<< /Type /Catalog"),
};
export type FixtureId = keyof typeof recipes;
export const fixtureIds = Object.freeze(Object.keys(recipes) as FixtureId[]);
export function generateFixture(id: FixtureId) {
  if (!Object.hasOwnProperty.call(recipes, id)) throw new RangeError("Control desconocido.");
  const bytes = recipes[id]();
  if (bytes.length > MAX_FIXTURE_BYTES) throw new RangeError("Control demasiado grande.");
  return bytes;
}

export async function sha256(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes));
  return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
}

async function identify(input: Blob) {
  if (input.size > MAX_FIXTURE_BYTES) throw new RangeError("Solo se admiten muestras de hasta 4096 bytes.");
  const digest = await sha256(new Uint8Array(await input.arrayBuffer()));
  for (const id of fixtureIds) {
    if (digest === await sha256(generateFixture(id))) return { fixture: id, sha256: digest };
  }
  return { fixture: null, sha256: digest };
}
function observed(id: FixtureId, result: QpdfStructureSnapshot): boolean | null {
  switch (id) {
    case "control": return !result.features.javascript && !result.features.xfa && !result.orphanObjectRefs.length;
    case "xfa": return result.features.xfa > 0;
    case "js-openaction": return result.features.javascript > 0 && result.features.openAction > 0;
    case "owner-vacio": return result.encryptionInfo.emptyPasswordIsOwner;
    case "pdf-zip": return result.containerSignals.zipSignaturesOutsidePdfTrailer > 0;
    case "huerfano": return result.orphanObjectRefs.includes("6 0 R");
    case "corrupto": return false;
    case "compresion": return null; // La relación de expansión se verifica en Node con maxOutputLength.
  }
}
async function inspectFixture(input: Blob, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const identity = await identify(input);
  const id = identity.fixture;
  if (!id) return { ...identity, observed: null, engine: "unavailable", detail: "Muestra ajena al catálogo." };
  try {
    const { analyzeQpdfStructure } = await import("../../qpdf-client.ts");
    const snapshot = await analyzeQpdfStructure(generateFixture(id), signal);
    return { ...identity, observed: observed(id, snapshot), engine: `qpdf ${snapshot.qpdfVersion}`,
      detail: id === "compresion" ? "La expansión se mide en la prueba Node." : "Lectura estructural de una copia." };
  } catch (error) {
    signal?.throwIfAborted();
    return { ...identity, observed: null, engine: "unavailable", detail: String(error) };
  }
}
type Identification = Awaited<ReturnType<typeof inspectFixture>>;
export const attackSuiteModule: PdfToolModule<Identification, Identification, never> = {
  id: "pdf.verify.attack-suite", version: "1.0.0", mode: "read-only",
  analyze: inspectFixture,
  async preview(_input, { analysis }) { return analysis; },
  async apply() { throw new Error("Laboratorio de solo lectura."); },
  async report(input, { analysis }) {
    if ((await identify(input)).sha256 !== analysis.sha256) throw new Error("La muestra ha cambiado.");
    return {
      schemaVersion: 1, operationId: crypto.randomUUID(), moduleId: this.id, moduleVersion: this.version,
      createdAt: new Date().toISOString(),
      input: { name: input instanceof File ? input.name : "muestra.pdf", byteLength: input.size, sha256: analysis.sha256 },
      engine: { name: "Catálogo FreeLector / SHA-256", version: this.version, mode: this.mode },
      data: analysis, findings: [], limitations: ["La coincidencia exacta solo identifica controles del corpus."],
      warnings: ["El informe puede contener información sensible."],
    };
  },
};

// Instant?nea AES-256 R6 generada una vez con qpdf 12.2.0.
const OWNER_SAMPLE = "JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5zaW9uTGV2ZWwgOCA+PiA+PiAvUGFnZXMgMyAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1RpdGxlIDw5Njk3ZDQ2NjQxY2E3N2YxYTU5NzEzNjE5Nzg1MWU1YmU5ZWZlYzhkY2E5YzcxMzc2NmNjOWEzYmU5NTc3NjFmNGI3YmU4ODBiNWY4YzBhZWYxNDcwNGEyNjA2MmJhZDE+ID4+CmVuZG9iagozIDAgb2JqCjw8IC9Db3VudCAxIC9LaWRzIFsgNCAwIFIgXSAvVHlwZSAvUGFnZXMgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0NvbnRlbnRzIDUgMCBSIC9NZWRpYUJveCBbIDAgMCAzMiAzMiBdIC9QYXJlbnQgMyAwIFIgL1Jlc291cmNlcyA8PCA+PiAvVHlwZSAvUGFnZSA+PgplbmRvYmoKNSAwIG9iago8PCAvTGVuZ3RoIDQ4IC9GaWx0ZXIgL0ZsYXRlRGVjb2RlID4+CnN0cmVhbQr9kWdLfv9psHG+tUqqXqDr6QU81efRiOIgA59cgBy+liUnsbdZ27rlR+sYTGmTHuplbmRzdHJlYW0KZW5kb2JqCjYgMCBvYmoKPDwgL0NGIDw8IC9TdGRDRiA8PCAvQXV0aEV2ZW50IC9Eb2NPcGVuIC9DRk0gL0FFU1YzIC9MZW5ndGggMzIgPj4gPj4gL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAyNTYgL08gPGRiNmFhYTBkNTljYzEzYzJhNjkyYWYzNzliMWM0MWRjOWI4ZTNjYjRhOWJkMDk4YzYzOGU2YTkyNGUyY2NiYjU4NmNmNTM3MGQ5NWViOGVlMGI4NTRiNGUzMWQyYjg4YT4gL09FIDxmOTNlMmY2ZWFkNTQ3Zjg5YjM1ODRkY2RhNDUxNDBjOTlmZDk1ZGU4OTI0NjgxMzZlZGVjZWYzOWE5ZmE1YTNlPiAvUCAtNCAvUGVybXMgPGJhMmExZjYyMWFkNGY3ODJjYWU0ODlkMjRiZjE5MDA5PiAvUiA2IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPGZiYzM0MTc5MmMzNzkyY2EyNDhmNmFlNmQyM2IxZDQyOWQ5ZjQwMDI3ZTI4Y2Q1YzNkYTIzYmI2NTJiYjNjYzk3YjNjNzVkYTM0MTA4OGI1MTljMDRmMmU1YTkwZDYyZD4gL1VFIDxhNzdjZWU0MTkyMWE5M2FiYjM5ODZhODU3NzFiYjMyMjAxMDBlNzVhNTNmZWI4NTcyMmRhMDgxM2VjMWYwMmZhPiAvViA1ID4+CmVuZG9iagp4cmVmCjAgNwowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDEzMCAwMDAwMCBuIAowMDAwMDAwMjU3IDAwMDAwIG4gCjAwMDAwMDAzMTYgMDAwMDAgbiAKMDAwMDAwMDQyMCAwMDAwMCBuIAowMDAwMDAwNTM4IDAwMDAwIG4gCnRyYWlsZXIgPDwgL0luZm8gMiAwIFIgL1Jvb3QgMSAwIFIgL1NpemUgNyAvSUQgWzw1ZGY2NzIzYmFiNjI0NzdhNzRkODYxNGYxYjBkMWM2Nj48NWRmNjcyM2JhYjYyNDc3YTc0ZDg2MTRmMWIwZDFjNjY+XSAvRW5jcnlwdCA2IDAgUiA+PgpzdGFydHhyZWYKMTA4NQolJUVPRgo=";

export type LabOperation = "re-guardado" | "linearización" | "render" | "rasterizado";
export interface Observations {
  pixels: string | null;
  title: string | null;
}
export interface Trial {
  engine: string;
  version: string;
  outputSha256: string;
  before: Observations;
  after: Observations;
  titleReadable: boolean;
}

// El Worker de laboratorio comparte esta entrada con Node, que usa los WASM locales.
type Mu = typeof import("mupdf");
const mupdfVersion = mupdfPackage.version;
export const MAX_LAB_BYTES = 2 * 1024 * 1024;
function readPage(mu: Mu, bytes: Uint8Array, rasterize: boolean, print: boolean) {
  const doc = new mu.PDFDocument(bytes);
  try {
    doc.disableJS();
    if (doc.needsPassword() || doc.wasRepaired() || doc.countPages() !== 1)
      throw new Error("Se requiere una sola página legible sin reparación.");
    const page = doc.loadPage(0);
    try {
      const [x0, y0, x1, y1] = page.getBounds();
      const width = Math.ceil(x1) - Math.floor(x0);
      const height = Math.ceil(y1) - Math.floor(y0);
      if (!(width > 0 && height > 0 && width * height <= 262144 && Math.max(width,height) <= 2048))
        throw new RangeError("Límite de render de laboratorio (262144 píxeles).");
      const pixmap = page.toPixmap(mu.Matrix.identity, mu.ColorSpace.DeviceRGB, false, true, print ? "Print" : "View");
      try {
        const pixels = Uint8Array.from(pixmap.getPixels());
        const title = doc.getMetaData(mu.Document.META_INFO_TITLE) || null;
        const output = rasterize ? writeRaster(mu, pixmap) : null;
        return { width: pixmap.getWidth(), height: pixmap.getHeight(), pixels, title, output };
      } finally { pixmap.destroy(); }
    } finally { page.destroy(); }
  } finally { doc.destroy(); }
}
function writeRaster(mu: Mu, pixmap: InstanceType<Mu["Pixmap"]>) {
  const out = new mu.PDFDocument();
  const image = new mu.Image(pixmap);
  try {
    const w = pixmap.getWidth(), h = pixmap.getHeight();
    const ref = out.addImage(image);
    try {
      const page = out.addPage([0, 0, w, h], 0, { XObject: { Im: ref } }, `q ${w} 0 0 ${h} 0 0 cm /Im Do Q`);
      try { out.insertPage(-1, page); } finally { page.destroy(); }
    } finally { ref.destroy(); }
    const buffer = out.saveToBuffer("compress");
    try { return Uint8Array.from(buffer.asUint8Array()); } finally { buffer.destroy(); }
  } finally { image.destroy(); out.destroy(); }
}
async function observe(page: ReturnType<typeof readPage>): Promise<Observations> {
  const digest = await sha256(page.pixels);
  const title = page.title === null ? null : await sha256(new TextEncoder().encode(page.title));
  return { pixels: `${page.width}x${page.height}:${digest}`, title };
}
export async function executeTrial(operation: LabOperation, bytes: Uint8Array, browserWorker = false): Promise<Trial> {
  if (bytes.length > MAX_LAB_BYTES) throw new RangeError("El laboratorio admite hasta 2 MiB.");
  if (browserWorker) {
    const { default: wasm } = await import("../../../../../node_modules/mupdf/dist/mupdf-wasm.wasm?url");
    Object.assign(globalThis, { $libmupdf_wasm_Module: { locateFile: () => wasm } });
  }
  const mu = await import("mupdf");
  const source = readPage(mu, bytes, operation === "rasterizado", false);
  const before = await observe(source);
  let engine = "MuPDF", version = mupdfVersion;
  if (operation === "render") {
    const printed = readPage(mu, bytes, false, true);
    return { before, after: { ...await observe(printed), title: null }, titleReadable: false,
      engine, version, outputSha256: await sha256(printed.pixels) };
  }
  let output: Uint8Array | null = source.output;
  if (operation === "re-guardado" || operation === "linearización") {
    const { run } = await import("@arshad-shah/qpdf-wasm");
    const options = browserWorker ? { wasmUrl: (await import("@arshad-shah/qpdf-wasm/qpdf.wasm?url")).default } : undefined;
    const info = await run(["--version"], {}, options);
    const match = /^qpdf version ([\d.]+)/m.exec(info.stdout);
    if (info.exitCode || !match) throw new Error("Versión de qpdf sin confirmar.");
    engine = "qpdf / MuPDF";
    version = `${match[1]} / ${mupdfVersion}`;
    const args = operation === "linearización" ? ["--linearize"] : [];
    const result = await run([...args, "in.pdf", "out.pdf"], { "in.pdf": bytes }, options);
    if (result.exitCode !== 0) throw new Error("qpdf no completó la transformación sin avisos.");
    output = result.files["out.pdf"];
  }
  if (!output?.length || output.length > MAX_LAB_BYTES) throw new Error("Salida fuera del presupuesto.");
  const after = await observe(readPage(mu, output, false, false));
  return { before, after, engine, version, outputSha256: await sha256(output), titleReadable: true };
}

if (globalThis.constructor.name === "DedicatedWorkerGlobalScope" && self.name === "freelector-matriz") {
  self.onmessage = async (event: MessageEvent<{ operation: LabOperation; bytes: Uint8Array }>) => {
    try {
      self.postMessage({ trial: await executeTrial(event.data.operation, event.data.bytes, true) });
    } catch (error) {
      self.postMessage({ error: error instanceof Error ? error.message : "Falló el motor del laboratorio." });
    }
  };
}
