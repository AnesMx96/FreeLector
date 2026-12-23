/// <reference types="vite/client" />
import wasmUrl from "@arshad-shah/qpdf-wasm/qpdf.wasm?url";
import { configure, run, type RunResult } from "@arshad-shah/qpdf-wasm";

configure({ wasmUrl });

interface WorkerRequest {
  id: string;
  bytes: ArrayBuffer;
}

interface XrefRecord {
  objectNumber: number;
  generation: number;
  kind: "uncompressed" | "compressed" | "free" | "unknown";
  offset: number | null;
  objectStream: number | null;
  objectStreamIndex: number | null;
  raw: string;
}

interface ObjectRecord {
  ref: string;
  objectNumber: number;
  generation: number;
  type: string | null;
  dictionaryKeys: string[];
  isStream: boolean;
  inObjectStream: boolean;
  reachable: boolean;
}

export interface QpdfStructureSnapshot {
  qpdfVersion: string;
  pdfVersion: string;
  encrypted: boolean;
  needsPassword: boolean;
  encryptionInfo: {
    revision: number | null;
    version: number | null;
    keyBits: number | null;
    method: string | null;
    permissionBits: number | null;
    userPasswordMatched: boolean;
    ownerPasswordMatched: boolean;
    emptyPasswordIsOwner: boolean | null;
  };
  pageCount: number | null;
  objectCount: number;
  streamCount: number;
  objectStreamCount: number;
  xrefRecords: XrefRecord[];
  objects: ObjectRecord[];
  orphanObjectRefs: string[];
  structureWarnings: string[];
  containerSignals: {
    pdfHeaderOffset: number | null;
    eofMarkerCount: number;
    trailingNonWhitespaceBytes: number;
    zipSignaturesOutsidePdfTrailer: number;
    xobjectRecursionCycles: number;
    maximumXobjectDepth: number;
  };
  features: {
    openAction: number;
    additionalActions: number;
    javascript: number;
    launchActions: number;
    uriActions: number;
    submitFormActions: number;
    embeddedFiles: number;
    xfa: number;
    signatures: number;
    optionalContentGroups: number;
    fonts: number;
    images: number;
    forms: number;
    pieceInfo: number;
    thumbnails: number;
    metadataStreams: number;
    iccColorSpaces: number;
    localPathCandidates: number;
    guidCandidates: number;
  };
}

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

const MAX_XREF_ENTRIES = 100_000;

function runFailure(result: RunResult, label: string): void {
  if (result.exitCode !== 0 && result.exitCode !== 3) {
    throw new Error(`${label}: ${result.stderr || `qpdf terminó con código ${result.exitCode}`}`);
  }
}

function parseXref(stdout: string): XrefRecord[] {
  const records: XrefRecord[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^(\d+)\/(\d+):\s*(.+)$/);
    if (!match) continue;
    const objectNumber = Number(match[1]);
    const generation = Number(match[2]);
    const description = match[3];
    const isCompressed = /\bcompressed\b/i.test(description);
    const isUncompressed = /uncompressed/i.test(description);
    const isFree = /free/i.test(description);
    const offsetMatch = description.match(/offset\s*=\s*(\d+)/i);
    const streamMatch = description.match(/(?:object\s+stream|stream)\s*=\s*(\d+)/i);
    const indexMatch = description.match(/(?:index|object\s+index)\s*=\s*(\d+)/i);
    records.push({
      objectNumber,
      generation,
      kind: isCompressed ? "compressed" : isUncompressed ? "uncompressed" : isFree ? "free" : "unknown",
      offset: offsetMatch ? Number(offsetMatch[1]) : null,
      objectStream: streamMatch ? Number(streamMatch[1]) : null,
      objectStreamIndex: indexMatch ? Number(indexMatch[1]) : null,
      raw: line.slice(0, 300),
    });
  }
  if (records.length > MAX_XREF_ENTRIES) {
    throw new Error(`El xref supera el límite local de ${MAX_XREF_ENTRIES.toLocaleString()} entradas.`);
  }
  return records;
}

function objectRefFromKey(key: string): string | null {
  const match = key.match(/^obj:(\d+)\s+(\d+)\s+R$/);
  return match ? `${match[1]} ${match[2]} R` : null;
}

function refsInValue(value: unknown, found: Set<string>): void {
  if (typeof value === "string") {
    const match = value.match(/^(\d+)\s+(\d+)\s+R$/);
    if (match) found.add(`${match[1]} ${match[2]} R`);
    return;
  }
  if (Array.isArray(value)) {
    for (const child of value) refsInValue(child, found);
    return;
  }
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) refsInValue(child, found);
  }
}

function countKeys(value: unknown, keyToCount: Set<string>): Record<string, number> {
  const counts: Record<string, number> = Object.create(null) as Record<string, number>;
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [key, child] of Object.entries(node)) {
      if (keyToCount.has(key)) counts[key] = (counts[key] ?? 0) + 1;
      if (typeof child === "string" && keyToCount.has(child)) counts[child] = (counts[child] ?? 0) + 1;
      visit(child);
    }
  };
  visit(value);
  return counts;
}

function countLeakPatterns(value: unknown): { localPaths: number; guids: number } {
  let localPaths = 0;
  let guids = 0;
  const pathPattern = /(?:\b[A-Z]:[\\/][^\s\u0000]+|\\\\[^\\\s]+\\[^\\\s]+|\/(?:Users|home|private|var|tmp)\/[^\s\u0000]+)/g;
  const guidPattern = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi;
  const visit = (node: unknown) => {
    if (typeof node === "string") {
      localPaths += node.match(pathPattern)?.length ?? 0;
      guids += node.match(guidPattern)?.length ?? 0;
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (node && typeof node === "object") {
      for (const [key, child] of Object.entries(node)) {
        localPaths += key.match(pathPattern)?.length ?? 0;
        guids += key.match(guidPattern)?.length ?? 0;
        visit(child);
      }
    }
  };
  visit(value);
  return { localPaths, guids };
}

function objectDictionary(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.value && typeof record.value === "object") return record.value as Record<string, unknown>;
  if (record.stream && typeof record.stream === "object") {
    return (record.stream as Record<string, unknown>).dict as Record<string, unknown> | undefined;
  }
  return undefined;
}

function objectType(value: unknown): string | null {
  const type = objectDictionary(value)?.["/Type"];
  return typeof type === "string" ? type.replace(/^\//, "") : null;
}

function objectSubtype(value: unknown): string | null {
  const subtype = objectDictionary(value)?.["/Subtype"];
  return typeof subtype === "string" ? subtype.replace(/^\//, "") : null;
}

function objectKeys(value: unknown): string[] {
  const body = objectDictionary(value);
  return body ? Object.keys(body).filter((key) => key.startsWith("/")).slice(0, 500) : [];
}

function xobjectGraphMetrics(entries: Array<{ ref: string; value: unknown }>): {
  cycles: number;
  maximumDepth: number;
} {
  const forms = new Set(
    entries
      .filter(({ value }) => objectType(value) === "XObject" && objectSubtype(value) === "Form")
      .map(({ ref }) => ref),
  );
  const edges = new Map<string, string[]>();
  for (const { ref, value } of entries) {
    if (!forms.has(ref)) continue;
    const refs = new Set<string>();
    refsInValue(value, refs);
    edges.set(ref, [...refs].filter((target) => forms.has(target)));
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const depthCache = new Map<string, number>();
  let cycles = 0;
  const visit = (ref: string): number => {
    if (visiting.has(ref)) {
      cycles += 1;
      return 0;
    }
    if (visited.has(ref)) return depthCache.get(ref) ?? 0;
    visiting.add(ref);
    let depth = 1;
    for (const child of edges.get(ref) ?? []) depth = Math.max(depth, 1 + visit(child));
    visiting.delete(ref);
    visited.add(ref);
    depthCache.set(ref, depth);
    return depth;
  };
  let maximumDepth = 0;
  for (const ref of forms) maximumDepth = Math.max(maximumDepth, visit(ref));
  return { cycles, maximumDepth };
}

function byteOffsets(bytes: Uint8Array, needle: number[], startAt = 0): number[] {
  const offsets: number[] = [];
  for (let i = Math.max(0, startAt); i <= bytes.length - needle.length; i += 1) {
    let match = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (bytes[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) offsets.push(i);
  }
  return offsets;
}

function scanContainerSignals(bytes: Uint8Array): Omit<QpdfStructureSnapshot["containerSignals"], "xobjectRecursionCycles" | "maximumXobjectDepth"> {
  const header = byteOffsets(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]).find((offset) => offset < 1024) ?? null;
  const eofMarkers = byteOffsets(bytes, [0x25, 0x25, 0x45, 0x4f, 0x46]);
  const lastEofEnd = eofMarkers.length > 0 ? eofMarkers[eofMarkers.length - 1] + 5 : bytes.length;
  let trailingNonWhitespaceBytes = 0;
  for (let i = lastEofEnd; i < bytes.length; i += 1) {
    const byte = bytes[i];
    if (byte !== 0x00 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d && byte !== 0x20) trailingNonWhitespaceBytes += 1;
  }
  const zipLocal = byteOffsets(bytes, [0x50, 0x4b, 0x03, 0x04]);
  const zipEocd = byteOffsets(bytes, [0x50, 0x4b, 0x05, 0x06]);
  const outsideTrailer = [...zipLocal, ...zipEocd].filter((offset) =>
    (header !== null && offset < header) || (eofMarkers.length > 0 && offset >= lastEofEnd),
  );
  return {
    pdfHeaderOffset: header,
    eofMarkerCount: eofMarkers.length,
    trailingNonWhitespaceBytes,
    zipSignaturesOutsidePdfTrailer: outsideTrailer.length,
  };
}

function analyzeGraph(
  json: Record<string, unknown>,
  xrefRecords: XrefRecord[],
  warnings: string[],
  qpdfVersion: string,
  containerSignals: Omit<QpdfStructureSnapshot["containerSignals"], "xobjectRecursionCycles" | "maximumXobjectDepth">,
): QpdfStructureSnapshot {
  const qpdfValue = json.qpdf;
  if (!Array.isArray(qpdfValue) || !qpdfValue[1] || typeof qpdfValue[1] !== "object") throw new Error("La salida JSON de qpdf no contiene el mapa de objetos esperado.");
  const objectMap = qpdfValue[1] as Record<string, unknown>;
  const objectEntries = Object.entries(objectMap)
    .map(([key, value]) => ({ ref: objectRefFromKey(key), value }))
    .filter((entry): entry is { ref: string; value: unknown } => entry.ref !== null);
  if (objectEntries.length > MAX_XREF_ENTRIES) throw new Error(`El PDF supera el límite local de ${MAX_XREF_ENTRIES.toLocaleString()} objetos.`);

  const objectsByRef = new Map(objectEntries.map((entry) => [entry.ref, entry.value]));
  const roots = new Set<string>();
  refsInValue(objectMap.trailer, roots);
  const reachable = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const ref = queue.pop()!;
    if (reachable.has(ref)) continue;
    reachable.add(ref);
    const value = objectsByRef.get(ref);
    if (value === undefined) continue;
    const refs = new Set<string>();
    refsInValue(value, refs);
    for (const next of refs) if (!reachable.has(next)) queue.push(next);
  }

  const orphanObjectRefs = objectEntries.map(({ ref }) => ref).filter((ref) => !reachable.has(ref));
  const xobjectMetrics = xobjectGraphMetrics(objectEntries);
  const objectStreamCount = xrefRecords
    .filter((record) => record.kind === "compressed")
    .reduce((set, record) => set.add(record.objectStream ?? record.objectNumber), new Set<number>())
    .size;
  const streamCount = objectEntries.filter(({ value }) => Boolean(value && typeof value === "object" && "stream" in value)).length;
  const types = objectEntries.map(({ value }) => objectType(value));
  const qpdfInfo = qpdfValue[0] as Record<string, unknown>;
  const featureKeySet = new Set([
    "/OpenAction", "/AA", "/JS", "/JavaScript", "/Launch", "/URI", "/SubmitForm",
    "/EmbeddedFiles", "/XFA", "/ByteRange", "/Sig", "/OCProperties", "/Font",
    "/Image", "/AcroForm", "/XObject", "/PieceInfo", "/Thumb", "/Metadata", "/ICCBased",
  ]);
  const keyCounts = countKeys(objectMap, featureKeySet);
  const leakPatterns = countLeakPatterns(objectMap);
  const pages = Array.isArray(json.pages) ? json.pages : [];
  const encrypt = json.encrypt && typeof json.encrypt === "object" ? json.encrypt as Record<string, unknown> : {};
  const encryptionParameters = encrypt.parameters && typeof encrypt.parameters === "object"
    ? encrypt.parameters as Record<string, unknown>
    : {};
  const integerOrNull = (value: unknown) => Number.isInteger(value) ? Number(value) : null;
  const objects: ObjectRecord[] = objectEntries.map(({ ref, value }) => {
    const [objectNumber, generation] = ref.split(" ").map(Number);
    const xref = xrefRecords.find((record) => record.objectNumber === objectNumber && record.generation === generation);
    return {
      ref,
      objectNumber,
      generation,
      type: objectType(value),
      dictionaryKeys: objectKeys(value),
      isStream: Boolean(value && typeof value === "object" && "stream" in value),
      inObjectStream: xref?.kind === "compressed",
      reachable: reachable.has(ref),
    };
  });

  return {
    qpdfVersion,
    pdfVersion: String(qpdfInfo.pdfversion ?? "unknown"),
    encrypted: Boolean(encrypt.encrypted),
    needsPassword: Boolean(encrypt.encrypted && !encrypt.userpasswordmatched && !encrypt.ownerpasswordmatched),
    encryptionInfo: {
      revision: integerOrNull(encryptionParameters.R),
      version: integerOrNull(encryptionParameters.V),
      keyBits: integerOrNull(encryptionParameters.bits),
      method: typeof encryptionParameters.method === "string" ? encryptionParameters.method : null,
      permissionBits: integerOrNull(encryptionParameters.P),
      userPasswordMatched: Boolean(encrypt.userpasswordmatched),
      ownerPasswordMatched: Boolean(encrypt.ownerpasswordmatched),
      emptyPasswordIsOwner: Boolean(encrypt.encrypted && encrypt.ownerpasswordmatched),
    },
    pageCount: pages.length || null,
    objectCount: objects.length,
    streamCount,
    objectStreamCount,
    xrefRecords,
    objects,
    orphanObjectRefs,
    structureWarnings: warnings,
    containerSignals: {
      ...containerSignals,
      xobjectRecursionCycles: xobjectMetrics.cycles,
      maximumXobjectDepth: xobjectMetrics.maximumDepth,
    },
    features: {
      openAction: keyCounts["/OpenAction"] ?? 0,
      additionalActions: keyCounts["/AA"] ?? 0,
      javascript: (keyCounts["/JS"] ?? 0) + (keyCounts["/JavaScript"] ?? 0),
      launchActions: keyCounts["/Launch"] ?? 0,
      uriActions: keyCounts["/URI"] ?? 0,
      submitFormActions: keyCounts["/SubmitForm"] ?? 0,
      embeddedFiles: keyCounts["/EmbeddedFiles"] ?? 0,
      xfa: keyCounts["/XFA"] ?? 0,
      signatures: Math.max(keyCounts["/ByteRange"] ?? 0, keyCounts["/Sig"] ?? 0),
      optionalContentGroups: types.filter((type) => type === "OCG").length,
      fonts: types.filter((type) => type === "Font").length,
      images: objectEntries.filter(({ value }) => objectType(value) === "XObject" && objectSubtype(value) === "Image").length,
      forms: (keyCounts["/AcroForm"] ?? 0) + objectEntries.filter(({ value }) => objectType(value) === "XObject" && objectSubtype(value) === "Form").length,
      pieceInfo: keyCounts["/PieceInfo"] ?? 0,
      thumbnails: keyCounts["/Thumb"] ?? 0,
      metadataStreams: keyCounts["/Metadata"] ?? 0,
      iccColorSpaces: keyCounts["/ICCBased"] ?? 0,
      localPathCandidates: leakPatterns.localPaths,
      guidCandidates: leakPatterns.guids,
    },
  };
}

async function handle(request: WorkerRequest): Promise<QpdfStructureSnapshot> {
  const bytes = new Uint8Array(request.bytes);
  const versionResult = await run(["--version"], {});
  runFailure(versionResult, "No se pudo consultar la versión de qpdf");
  const qpdfVersion = (versionResult.stdout.trim().split(/\r?\n/)[0] ?? "qpdf desconocido").replace(/^qpdf\s+version\s+/i, "");
  const file = { "input.pdf": bytes };
  const [xrefResult, jsonResult, checkResult] = await Promise.all([
    run(["--show-xref", "input.pdf"], file),
    run(["--json", "--json-stream-data=none", "input.pdf"], file),
    run(["--check", "input.pdf"], file),
  ]);
  runFailure(xrefResult, "qpdf no pudo leer la tabla xref");
  runFailure(jsonResult, "qpdf no pudo serializar la estructura");
  const xrefRecords = parseXref(xrefResult.stdout);
  if (xrefRecords.length >= MAX_XREF_ENTRIES) throw new Error("Se alcanzó el límite de entradas xref; la inspección no se considera completa.");
  const json = JSON.parse(jsonResult.stdout) as Record<string, unknown>;
  const checkStatus = checkResult.exitCode === 0 ? [] : [`qpdf --check terminó con código ${checkResult.exitCode}. ${checkResult.stderr.trim()}`];
  const warningLines = [xrefResult.stderr, jsonResult.stderr, checkResult.stderr, ...checkStatus]
    .flatMap((text) => text.split(/\r?\n/)).map((line) => line.trim()).filter(Boolean);
  return analyzeGraph(json, xrefRecords, warningLines, qpdfVersion, scanContainerSignals(bytes));
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  void handle(request)
    .then((snapshot) => self.postMessage({ id: request.id, ok: true, snapshot } satisfies WorkerSuccess))
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Error desconocido en qpdf-WASM.";
      self.postMessage({ id: request.id, ok: false, error: message } satisfies WorkerFailure);
    });
};
