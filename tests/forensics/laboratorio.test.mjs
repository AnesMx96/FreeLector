import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { inflateSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { attackSuiteModule, executeTrial, fixtureIds, generateFixture, MAX_FIXTURE_BYTES,
  EXPANDED_STREAM_BYTES, MAX_LAB_BYTES, sha256 } from "../../src/lib/forensics/modules/verification/attack-suite.ts";
import { compareTrial, survivalMatrixModule } from "../../src/lib/forensics/modules/verification/survival-matrix.ts";

// Node 24 carga TypeScript. Reproducimos solo las rutas relativas de Vite y su URL de WASM local.
registerHooks({ resolve(specifier, context, next) {
  if (specifier === "@arshad-shah/qpdf-wasm/qpdf.wasm?url") {
    const url = next(specifier.slice(0, -4), context).url;
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent("export default " + JSON.stringify(url)) };
  }
  if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) return next(specifier + ".ts", context);
  return next(specifier, context);
} });
const base = "../../src/lib/forensics/";

test("SHA-256 de referencia y huella del certificado sobre los mismos bytes", async () => {
  const { fingerprint } = await import(base + "modules/verification/certificate.ts");
  const bytes = new TextEncoder().encode("abc");
  const digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(await sha256(bytes), digest);
  assert.deepEqual(await fingerprint(new Blob([bytes])), { byteLength: 3, sha256: digest });
});
test("compatibilidad distingue condiciones presentes, ausentes y operaciones ajenas", async () => {
  const { checkCompatibility } = await import(base + "registry.ts");
  for (const [operation, field, id] of [
    ["linearize", "hasOrphanObjects", "LINEARIZE-ORPHANS"],
    ["rasterize", "hasForms", "RASTERIZE-SIGNATURES"],
    ["rasterize", "hasSignatures", "RASTERIZE-SIGNATURES"],
  ]) {
    assert.ok(checkCompatibility({ operation, [field]: true }).some(r => r.id === id && r.level === "hard-block"));
    assert.ok(!checkCompatibility({ operation, [field]: false }).some(r => r.id === id));
  }
});
test("puntuación explicable, identificadores únicos y suelo de cero", async () => {
  const { calculatePrivacyScore } = await import(base + "modules/verification/privacy-score.ts");
  const critical = { id: "c", severity: "critical", evidence: "direct" };
  const result = calculatePrivacyScore([critical, critical, { id: "h", severity: "medium", evidence: "heuristic" },
    { id: "u", severity: "high", evidence: "unavailable" }]);
  assert.equal(result.score, 54);
  assert.equal(result.breakdown.reduce((sum, item) => sum + item.deduction, 0), 46);
  assert.deepEqual(result.unavailable, ["u"]);
  assert.equal(calculatePrivacyScore([]).score, 100);
  assert.equal(calculatePrivacyScore([1, 2, 3].map(id => ({ ...critical, id: String(id) }))).score, 0);
});
test("corpus determinista, sin parámetros de carga, copias independientes y expansión acotada", async () => {
  for (const id of fixtureIds) {
    const bytes = generateFixture(id);
    assert.ok(bytes.length <= MAX_FIXTURE_BYTES);
    assert.deepEqual(generateFixture(id), bytes);
    const blob = new Blob([bytes]);
    assert.equal((await attackSuiteModule.analyze(blob)).fixture, id);
    bytes[0] ^= 1;
    assert.equal((await attackSuiteModule.analyze(new Blob([bytes]))).fixture, null);
  }
  assert.throws(() => generateFixture("__proto__"), RangeError);
  await assert.rejects(attackSuiteModule.analyze(new Blob([new Uint8Array(MAX_FIXTURE_BYTES + 1)])), RangeError);
  const pdf = Buffer.from(generateFixture("compresion"));
  const start = pdf.indexOf("stream\n") + 7;
  const compressed = pdf.subarray(start, pdf.indexOf("\nendstream", start));
  const expanded = inflateSync(compressed, { maxOutputLength: EXPANDED_STREAM_BYTES });
  assert.deepEqual(expanded, Buffer.alloc(4096, 32));
  assert.ok(expanded.length / compressed.length > 100);
  assert.throws(() => inflateSync(compressed, { maxOutputLength: 4095 }));
});
test("detector qpdf de producción frente a controles positivos y negativos", async () => {
  const previous = globalThis.self;
  globalThis.self = {};
  try {
    await import(base + "workers/qpdf.worker.ts");
    const inspect = id => new Promise(resolve => {
      globalThis.self.postMessage = resolve;
      globalThis.self.onmessage({ data: { id, bytes: generateFixture(id).buffer } });
    });
    const snapshot = async id => {
      const result = await inspect(id);
      assert.equal(result.ok, true, result.error);
      return result.snapshot;
    };
    const clean = await snapshot("control");
    assert.deepEqual(clean.orphanObjectRefs, []);
    assert.equal(clean.features.javascript + clean.features.xfa + clean.containerSignals.zipSignaturesOutsidePdfTrailer, 0);
    assert.ok((await snapshot("xfa")).features.xfa > 0);
    const js = (await snapshot("js-openaction")).features;
    assert.ok(js.openAction && js.javascript);
    assert.equal((await snapshot("owner-vacio")).encryptionInfo.emptyPasswordIsOwner, true);
    assert.ok((await snapshot("pdf-zip")).containerSignals.zipSignaturesOutsidePdfTrailer > 0);
    assert.deepEqual((await snapshot("huerfano")).orphanObjectRefs, ["6 0 R"]);
    assert.equal((await inspect("corrupto")).ok, false);
  } finally { globalThis.self = previous; }
});
test("matriz medida en ambos motores y lectura independiente del PDF rasterizado", async () => {
  const bytes = generateFixture("control");
  const original = bytes.slice();
  const lock = JSON.parse(await readFile(new URL("../../package-lock.json", import.meta.url), "utf8"));
  for (const operation of ["re-guardado", "render", "rasterizado", "linearización"]) {
    const trial = await executeTrial(operation, bytes);
    assert.ok(trial.version.endsWith(lock.packages["node_modules/mupdf"].version));
    const row = compareTrial(operation, trial);
    assert.match(row.outputSha256, /^[0-9a-f]{64}$/);
    assert.equal(row.cells[0].status, "conservado");
    const title = operation === "render" ? "unavailable" : operation === "rasterizado" ? "perdido" : "conservado";
    assert.equal(row.cells[1].status, title);
    assert.equal(compareTrial(operation, { ...trial, after: { ...trial.after, pixels: "distintos" } }).cells[0].status, "perdido");
    assert.deepEqual(bytes, original);
  }
});
test("matriz rechaza entradas fuera de presupuesto y declara unavailable si falta el motor", async () => {
  const large = new Uint8Array(MAX_LAB_BYTES + 1);
  await assert.rejects(survivalMatrixModule.analyze(new Blob([large])), RangeError);
  const input = new Blob([generateFixture("control")]);
  const analysis = await survivalMatrixModule.analyze(input);
  assert.equal(analysis.rows.length, 4);
  assert.ok(analysis.rows.every(row => row.cells.every(cell => cell.status === "unavailable")));
  await assert.rejects(survivalMatrixModule.apply(input, { analysis }));
  await assert.rejects(survivalMatrixModule.report(new Blob(["otro"]), { analysis }));
});
