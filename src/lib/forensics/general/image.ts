import {
  ByteWriter,
  blobFromBytes,
  decodeUtf8,
  finalizeFindings,
  throwIfAborted,
  type FindingDraft,
  type FormatAnalysis,
  type FormatOperationResult,
} from "./helpers";
import { analyzeSvgDocument, cleanSvgDocument } from "./text-formats";

type ImageFormat = "jpeg" | "png" | "gif" | "bmp" | "webp" | "avif" | "unknown";

const JPEG_SOI = 0xffd8;

function asciiAt(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let i = start; i < start + length && i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

function u16be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function u32be(bytes: Uint8Array, offset: number): number {
  const a = bytes[offset] ?? 0;
  const b = bytes[offset + 1] ?? 0;
  const c = bytes[offset + 2] ?? 0;
  const d = bytes[offset + 3] ?? 0;
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

function u16le(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)) >>> 0;
}

function u32le(bytes: Uint8Array, offset: number): number {
  const a = bytes[offset] ?? 0;
  const b = bytes[offset + 1] ?? 0;
  const c = bytes[offset + 2] ?? 0;
  const d = bytes[offset + 3] ?? 0;
  return (a | (b << 8) | (c << 16) | (d << 24)) >>> 0;
}

function writeU32le(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

function containsText(haystack: Uint8Array, needle: string): boolean {
  const target = new TextEncoder().encode(needle);
  if (target.length === 0) return true;
  outer: for (let i = 0; i + target.length <= haystack.length; i += 1) {
    for (let j = 0; j < target.length; j += 1) {
      if (haystack[i + j] !== target[j]) continue outer;
    }
    return true;
  }
  return false;
}

function printableStrings(bytes: Uint8Array, minLength = 4, maxStrings = 40): string[] {
  const out: string[] = [];
  let current = "";
  for (const byte of bytes) {
    if (byte >= 32 && byte < 127) {
      current += String.fromCharCode(byte);
    } else {
      if (current.length >= minLength) out.push(current);
      current = "";
      if (out.length >= maxStrings) break;
    }
  }
  if (current.length >= minLength && out.length < maxStrings) out.push(current);
  return out;
}

const CAMERA_BRANDS = [
  "Canon", "Nikon", "Sony", "FUJIFILM", "Fujifilm", "Apple", "Samsung", "Google", "DJI",
  "OLYMPUS", "Olympus", "Panasonic", "LUMIX", "Leica", "GoPro", "Xiaomi", "HUAWEI",
  "OnePlus", "Motorola", "RICOH", "PENTAX", "Hasselblad", "RED", "Insta360",
];

function detectCameras(strings: readonly string[]): string[] {
  const found = new Set<string>();
  for (const value of strings) {
    for (const brand of CAMERA_BRANDS) {
      if (value.includes(brand)) found.add(brand === "Fujifilm" ? "FUJIFILM" : brand === "Olympus" ? "OLYMPUS" : brand);
    }
  }
  return Array.from(found);
}

function detectImageFormat(bytes: Uint8Array): ImageFormat {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "png";
  if (bytes.length >= 6) {
    const header = asciiAt(bytes, 0, 6);
    if (header === "GIF87a" || header === "GIF89a") return "gif";
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "bmp";
  if (bytes.length >= 12 && asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WEBP") return "webp";
  if (bytes.length >= 12 && asciiAt(bytes, 4, 4) === "ftyp") {
    const brand = asciiAt(bytes, 8, 4);
    if (brand === "avif" || brand === "avis") return "avif";
  }
  return "unknown";
}

export function looksLikeSvg(bytes: Uint8Array, fileName: string): boolean {
  if (/\.svgz?$/i.test(fileName.trim())) return true;
  const head = decodeUtf8(bytes.subarray(0, Math.min(bytes.length, 4096))).text;
  return /^\s*(?:<\?xml[\s\S]*?\?>\s*)?(?:(?:<!--[\s\S]*?-->)\s*)*<svg[\s>]/i.test(head);
}

function dimensionsFinding(width: number, height: number): FindingDraft {
  const valid = width > 0 && height > 0;
  return {
    id: "general.image.dimensions",
    category: "structure",
    severity: "info",
    evidence: "direct",
    title: "Dimensiones de la imagen",
    summary: valid ? `La imagen mide ${width} × ${height} píxeles.` : "No se han podido leer las dimensiones de la imagen.",
    references: [{ field: "cabecera", details: { ancho: width, alto: height } }],
  };
}

/* ---------- JPEG ---------- */

interface JpegScan {
  exif: boolean;
  xmp: boolean;
  iptc: boolean;
  comments: number;
  commentBytes: number;
  otherAppMarkers: number[];
  gps: boolean;
  cameras: string[];
  width: number;
  height: number;
}

function scanJpeg(bytes: Uint8Array): JpegScan {
  const info: JpegScan = {
    exif: false, xmp: false, iptc: false, comments: 0, commentBytes: 0,
    otherAppMarkers: [], gps: false, cameras: [], width: 0, height: 0,
  };
  if (bytes.length < 4 || u16be(bytes, 0) !== JPEG_SOI) {
    throw new Error("El archivo no es un JPEG válido.");
  }
  let i = 2;
  while (i + 1 < bytes.length) {
    if (bytes[i] !== 0xff) break;
    let j = i;
    while (j < bytes.length && bytes[j] === 0xff) j += 1;
    if (j >= bytes.length) break;
    const marker = bytes[j];
    if (marker === 0xd9) break;
    if (marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i = j + 1;
      continue;
    }
    const lengthOffset = j + 1;
    if (lengthOffset + 2 > bytes.length) break;
    const segmentLength = u16be(bytes, lengthOffset);
    if (segmentLength < 2 || lengthOffset + segmentLength > bytes.length) break;
    const payloadStart = lengthOffset + 2;
    const payloadEnd = lengthOffset + segmentLength;
    const payload = bytes.subarray(payloadStart, payloadEnd);

    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (payload.length >= 5) {
        info.height = u16be(payload, 1);
        info.width = u16be(payload, 3);
      }
    } else if (marker === 0xe1) {
      if (asciiAt(payload, 0, 4) === "Exif") info.exif = true;
      if (containsText(payload, "http://ns.adobe.com/xap")) info.xmp = true;
      if (containsText(payload, "GPS")) info.gps = true;
      const strings = printableStrings(payload);
      info.cameras = Array.from(new Set([...info.cameras, ...detectCameras(strings)]));
    } else if (marker === 0xed) {
      if (containsText(payload, "Photoshop") || containsText(payload, "8BIM") || containsText(payload, "IPTC")) {
        info.iptc = true;
      }
    } else if (marker === 0xfe) {
      info.comments += 1;
      info.commentBytes += payload.length;
    } else if (marker >= 0xe3 && marker <= 0xef && marker !== 0xed && marker !== 0xee) {
      if (!info.otherAppMarkers.includes(marker)) info.otherAppMarkers.push(marker);
    }
    i = payloadEnd;
  }
  return info;
}

function analyzeJpeg(bytes: Uint8Array): FormatAnalysis {
  const info = scanJpeg(bytes);
  const drafts: FindingDraft[] = [];

  if (info.exif) {
    const extras: string[] = [];
    if (info.gps) extras.push("una referencia a GPS");
    if (info.cameras.length > 0) extras.push(`marca de cámara: ${info.cameras.join(", ")}`);
    drafts.push({
      id: "general.image.exif",
      category: "privacy",
      severity: "high",
      evidence: "direct",
      title: "Datos EXIF incrustados",
      summary: `La imagen contiene un bloque EXIF. Suele incluir cámara o móvil, fecha, software de edición${extras.length > 0 ? ` y ${extras.join(" y ")}` : ""}.`,
      recommendation: "Quita los metadatos antes de compartir la imagen.",
      references: [{ field: "APP1/Exif", details: { gps: info.gps, camaras: info.cameras.join(", ") || null } }],
    });
  }
  if (info.xmp) {
    drafts.push({
      id: "general.image.xmp",
      category: "privacy",
      severity: "high",
      evidence: "direct",
      title: "Metadatos XMP",
      summary: "La imagen incluye un bloque XMP de Adobe. Puede contener autor, historial de edición, palabras clave o coordenadas.",
      recommendation: "Quita los metadatos antes de compartir la imagen.",
      references: [{ field: "APP1/XMP", details: { gps: info.gps } }],
    });
  }
  if (info.iptc) {
    drafts.push({
      id: "general.image.iptc",
      category: "privacy",
      severity: "medium",
      evidence: "direct",
      title: "Metadatos IPTC/Photoshop",
      summary: "La imagen contiene un bloque IPTC o de Photoshop. Puede guardar autor, título, pie de foto, palabras clave o historial.",
      recommendation: "Quita los metadatos antes de compartirla.",
      references: [{ field: "APP13", details: { presente: true } }],
    });
  }
  if (info.comments > 0) {
    drafts.push({
      id: "general.image.comment",
      category: "privacy",
      severity: "medium",
      evidence: "direct",
      title: "Comentario incrustado en el JPEG",
      summary: `Hay ${info.comments} comentarios internos (${info.commentBytes} bytes). No se muestran al ver la imagen, pero pueden contener texto libre.`,
      references: [{ field: "COM", details: { total: info.comments, bytes: info.commentBytes } }],
    });
  }
  if (info.otherAppMarkers.length > 0) {
    drafts.push({
      id: "general.image.other-app",
      category: "privacy",
      severity: "low",
      evidence: "direct",
      title: "Bloques APP adicionales",
      summary: `El JPEG tiene bloques APP poco habituales (${info.otherAppMarkers.map((marker) => `APP${marker - 0xe0}`).join(", ")}). Pueden pertenecer a programas de edición o a datos propietarios.`,
      references: [{ field: "APPn", details: { marcadores: info.otherAppMarkers.join(", ") } }],
    });
  }
  drafts.push(dimensionsFinding(info.width, info.height));

  return {
    findings: finalizeFindings(drafts),
    warnings: [],
    limitations: [
      "Los metadatos se buscan en los bloques estándar; datos ocultos en píxeles o esteganografía no se detectan.",
      "No se interpretan todos los campos EXIF: solo se comprueba su presencia y algunas marcas legibles.",
    ],
  };
}

function cleanJpeg(bytes: Uint8Array): FormatOperationResult {
  if (bytes.length < 4 || u16be(bytes, 0) !== JPEG_SOI) throw new Error("El archivo no es un JPEG válido.");
  const writer = new ByteWriter();
  writer.pushRange(bytes, 0, 2);
  let i = 2;
  const removed: string[] = [];

  while (i + 1 < bytes.length) {
    if (bytes[i] !== 0xff) {
      writer.pushRange(bytes, i, bytes.length);
      break;
    }
    const markerStart = i;
    let j = i;
    while (j < bytes.length && bytes[j] === 0xff) j += 1;
    if (j >= bytes.length) break;
    const marker = bytes[j];
    if (marker === 0x00) {
      writer.pushRange(bytes, markerStart, j + 1);
      i = j + 1;
      continue;
    }
    if (marker === 0xd9) {
      writer.pushRange(bytes, markerStart, j + 1);
      break;
    }
    if (marker === 0xda) {
      if (j + 3 > bytes.length) throw new Error("El JPEG está dañado: el bloque de imagen está incompleto.");
      const segmentLength = u16be(bytes, j + 1);
      const end = j + 1 + segmentLength;
      if (end > bytes.length) throw new Error("El JPEG está dañado: el bloque de imagen está incompleto.");
      writer.pushRange(bytes, markerStart, end);
      writer.pushRange(bytes, end, bytes.length);
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      writer.pushRange(bytes, markerStart, j + 1);
      i = j + 1;
      continue;
    }
    if (j + 3 > bytes.length) throw new Error("El JPEG está dañado: falta la longitud de un segmento.");
    const segmentLength = u16be(bytes, j + 1);
    if (segmentLength < 2 || j + 1 + segmentLength > bytes.length) {
      throw new Error("El JPEG está dañado: un segmento tiene una longitud no válida.");
    }
    const segmentEnd = j + 1 + segmentLength;
    const drop =
      marker === 0xe1 || marker === 0xed || marker === 0xfe ||
      (marker >= 0xe3 && marker <= 0xec) || marker === 0xef;
    if (drop) {
      removed.push(`APP${marker - 0xe0}`);
    } else {
      writer.pushRange(bytes, markerStart, segmentEnd);
    }
    i = segmentEnd;
  }

  const details: string[] = [];
  details.push(
    removed.length > 0
      ? `Se han quitado los bloques: ${Array.from(new Set(removed)).join(", ")} (EXIF, XMP, IPTC, comentarios u otros APP).`
      : "No había bloques de metadatos que quitar.",
  );
  details.push("Se conservan los datos de imagen, la tabla de color y los bloques ICC necesarios para que el archivo siga siendo válido.");
  if (removed.some((item) => item === "APP1")) {
    details.push("Al quitar el EXIF también se pierde la orientación de la cámara; la imagen puede verse girada en algunos visores.");
  }

  return {
    blob: blobFromBytes(writer.toUint8Array(), "image/jpeg"),
    summary: removed.length > 0 ? "Copia nueva del JPEG sin EXIF, XMP, IPTC ni comentarios." : "Copia idéntica del JPEG: no se han encontrado metadatos que quitar.",
    details,
  };
}

/* ---------- PNG ---------- */

interface PngScan {
  textChunks: string[];
  exif: boolean;
  time: boolean;
  width: number;
  height: number;
}

function scanPng(bytes: Uint8Array): PngScan {
  const info: PngScan = { textChunks: [], exif: false, time: false, width: 0, height: 0 };
  if (
    bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d || bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a
  ) {
    throw new Error("El archivo no es un PNG válido.");
  }
  let i = 8;
  while (i + 8 <= bytes.length) {
    const length = u32be(bytes, i);
    const type = asciiAt(bytes, i + 4, 4);
    const next = i + 12 + length;
    if (next > bytes.length) throw new Error("El PNG está dañado: un bloque se sale del archivo.");
    if (type === "IHDR" && i + 16 <= bytes.length) {
      info.width = u32be(bytes, i + 8);
      info.height = u32be(bytes, i + 12);
    } else if (type === "tEXt" || type === "iTXt" || type === "zTXt") {
      info.textChunks.push(type);
    } else if (type === "eXIf") {
      info.exif = true;
    } else if (type === "tIME") {
      info.time = true;
    }
    i = next;
    if (type === "IEND") break;
  }
  return info;
}

function analyzePng(bytes: Uint8Array): FormatAnalysis {
  const info = scanPng(bytes);
  const drafts: FindingDraft[] = [];
  if (info.textChunks.length > 0) {
    const types = Array.from(new Set(info.textChunks));
    drafts.push({
      id: "general.image.png-text",
      category: "privacy",
      severity: "medium",
      evidence: "direct",
      title: "Texto incrustado en el PNG",
      summary: `El PNG contiene ${info.textChunks.length} bloques de texto (${types.join(", ")}). Pueden guardar autor, programa de edición, descripción o comentarios.`,
      recommendation: "Quita los metadatos antes de compartir la imagen.",
      references: [{ field: "chunks", details: { tipos: types.join(", "), total: info.textChunks.length } }],
    });
  }
  if (info.exif) {
    drafts.push({
      id: "general.image.png-exif",
      category: "privacy",
      severity: "high",
      evidence: "direct",
      title: "Bloque eXIf en el PNG",
      summary: "El PNG incluye un bloque eXIf con datos de cámara, fecha o posible ubicación GPS.",
      recommendation: "Quita los metadatos antes de compartir la imagen.",
      references: [{ field: "eXIf", details: { presente: true } }],
    });
  }
  if (info.time) {
    drafts.push({
      id: "general.image.png-time",
      category: "privacy",
      severity: "low",
      evidence: "direct",
      title: "Fecha de modificación interna",
      summary: "El PNG guarda un bloque tIME con la fecha de la última modificación. No identifica a nadie por sí solo, pero puede correlacionarse.",
      references: [{ field: "tIME", details: { presente: true } }],
    });
  }
  drafts.push(dimensionsFinding(info.width, info.height));

  return {
    findings: finalizeFindings(drafts),
    warnings: [],
    limitations: [
      "El PNG puede contener datos en píxeles o en bloques privados que no se interpretan aquí.",
      "No se inspeccionan los perfiles de color (iCCP) ni textos cifrados.",
    ],
  };
}

function cleanPng(bytes: Uint8Array): FormatOperationResult {
  if (
    bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d || bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a
  ) {
    throw new Error("El archivo no es un PNG válido.");
  }
  const drop = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);
  const writer = new ByteWriter();
  writer.pushRange(bytes, 0, 8);
  const removed = new Set<string>();
  let i = 8;
  let sawEnd = false;
  while (i + 8 <= bytes.length) {
    const length = u32be(bytes, i);
    const type = asciiAt(bytes, i + 4, 4);
    const next = i + 12 + length;
    if (next > bytes.length) throw new Error("El PNG está dañado: un bloque se sale del archivo.");
    if (drop.has(type)) removed.add(type);
    else writer.pushRange(bytes, i, next);
    i = next;
    if (type === "IEND") {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd) throw new Error("El PNG está dañado: falta el bloque final IEND.");

  const details: string[] = [];
  details.push(
    removed.size > 0
      ? `Se han quitado los bloques: ${Array.from(removed).join(", ")}.`
      : "No había bloques de texto, EXIF ni fecha que quitar.",
  );
  details.push("Se conservan los píxeles, la paleta, la transparencia y los perfiles de color.");
  return {
    blob: blobFromBytes(writer.toUint8Array(), "image/png"),
    summary: removed.size > 0 ? "Copia nueva del PNG sin textos, EXIF ni fecha interna." : "Copia idéntica del PNG: no se han encontrado metadatos que quitar.",
    details,
  };
}

/* ---------- WebP ---------- */

interface WebpScan {
  exif: boolean;
  xmp: boolean;
  width: number;
  height: number;
}

function scanWebp(bytes: Uint8Array): WebpScan {
  const info: WebpScan = { exif: false, xmp: false, width: 0, height: 0 };
  if (bytes.length < 12 || asciiAt(bytes, 0, 4) !== "RIFF" || asciiAt(bytes, 8, 4) !== "WEBP") {
    throw new Error("El archivo no es un WebP válido.");
  }
  let i = 12;
  while (i + 8 <= bytes.length) {
    const fourcc = asciiAt(bytes, i, 4);
    const size = u32le(bytes, i + 4);
    const dataStart = i + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) throw new Error("El WebP está dañado: un bloque se sale del archivo.");
    if (fourcc === "EXIF") info.exif = true;
    else if (fourcc === "XMP ") info.xmp = true;
    else if (fourcc === "VP8X" && size >= 10) {
      info.width = 1 + (bytes[dataStart + 4] | (bytes[dataStart + 5] << 8) | (bytes[dataStart + 6] << 16));
      info.height = 1 + (bytes[dataStart + 7] | (bytes[dataStart + 8] << 8) | (bytes[dataStart + 9] << 16));
    } else if (fourcc === "VP8 " && size >= 10 && bytes[dataStart + 3] === 0x9d && bytes[dataStart + 4] === 0x01 && bytes[dataStart + 5] === 0x2a) {
      info.width = u16le(bytes, dataStart + 6) & 0x3fff;
      info.height = u16le(bytes, dataStart + 8) & 0x3fff;
    } else if (fourcc === "VP8L" && size >= 5 && bytes[dataStart] === 0x2f) {
      const bits = u32le(bytes, dataStart + 1);
      info.width = 1 + (bits & 0x3fff);
      info.height = 1 + ((bits >>> 14) & 0x3fff);
    }
    i = dataEnd + (size % 2);
  }
  return info;
}

function analyzeWebp(bytes: Uint8Array): FormatAnalysis {
  const info = scanWebp(bytes);
  const drafts: FindingDraft[] = [];
  if (info.exif) {
    drafts.push({
      id: "general.image.webp-exif",
      category: "privacy",
      severity: "high",
      evidence: "direct",
      title: "Bloque EXIF en el WebP",
      summary: "El WebP incluye un bloque EXIF con posibles datos de cámara, fecha o ubicación.",
      recommendation: "Quita los metadatos antes de compartir la imagen.",
      references: [{ field: "EXIF", details: { presente: true } }],
    });
  }
  if (info.xmp) {
    drafts.push({
      id: "general.image.webp-xmp",
      category: "privacy",
      severity: "high",
      evidence: "direct",
      title: "Bloque XMP en el WebP",
      summary: "El WebP incluye un bloque XMP con posibles datos de autoría o historial de edición.",
      recommendation: "Quita los metadatos antes de compartir la imagen.",
      references: [{ field: "XMP", details: { presente: true } }],
    });
  }
  drafts.push(dimensionsFinding(info.width, info.height));
  return {
    findings: finalizeFindings(drafts),
    warnings: [],
    limitations: [
      "No se inspeccionan datos ocultos en los píxeles ni metadatos propietarios fuera de EXIF/XMP.",
    ],
  };
}

function cleanWebp(bytes: Uint8Array): FormatOperationResult {
  if (bytes.length < 12 || asciiAt(bytes, 0, 4) !== "RIFF" || asciiAt(bytes, 8, 4) !== "WEBP") {
    throw new Error("El archivo no es un WebP válido.");
  }
  const writer = new ByteWriter();
  writer.pushValues([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0]);
  writer.pushRange(bytes, 8, 12);
  const removed: string[] = [];
  let i = 12;
  while (i + 8 <= bytes.length) {
    const fourcc = asciiAt(bytes, i, 4);
    const size = u32le(bytes, i + 4);
    const dataStart = i + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) throw new Error("El WebP está dañado: un bloque se sale del archivo.");
    const paddedEnd = Math.min(dataEnd + (size % 2), bytes.length);
    if (fourcc === "EXIF" || fourcc === "XMP ") {
      removed.push(fourcc.trim());
    } else if (fourcc === "VP8X" && size >= 1) {
      const copy = bytes.slice(i, paddedEnd);
      copy[8] = copy[8] & ~0x08 & ~0x04;
      writer.pushRange(copy, 0, copy.length);
    } else {
      writer.pushRange(bytes, i, paddedEnd);
    }
    i = dataEnd + (size % 2);
  }
  const out = writer.toUint8Array();
  writeU32le(out, 4, out.length - 8);
  const details: string[] = [];
  details.push(
    removed.length > 0
      ? `Se han quitado los bloques: ${Array.from(new Set(removed)).join(", ")}.`
      : "No había bloques EXIF ni XMP que quitar.",
  );
  details.push("Se han limpiado los indicadores de EXIF/XMP del bloque VP8X si existían.");
  return {
    blob: blobFromBytes(out, "image/webp"),
    summary: removed.length > 0 ? "Copia nueva del WebP sin EXIF ni XMP." : "Copia idéntica del WebP: no se han encontrado metadatos que quitar.",
    details,
  };
}

/* ---------- GIF ---------- */

interface GifScan {
  comments: number;
  commentBytes: number;
  width: number;
  height: number;
}

function scanGif(bytes: Uint8Array): GifScan {
  const header = asciiAt(bytes, 0, 6);
  if (bytes.length < 13 || (header !== "GIF87a" && header !== "GIF89a")) {
    throw new Error("El archivo no es un GIF válido.");
  }
  const info: GifScan = {
    comments: 0,
    commentBytes: 0,
    width: u16le(bytes, 6),
    height: u16le(bytes, 8),
  };
  const packed = bytes[10];
  let i = 13;
  if (packed & 0x80) i += 3 * (1 << ((packed & 0x07) + 1));

  const skipSubBlocks = (start: number): number => {
    let cursor = start;
    while (cursor < bytes.length) {
      const size = bytes[cursor];
      cursor += 1;
      if (size === 0) return cursor;
      cursor += size;
      if (cursor > bytes.length) throw new Error("El GIF está dañado: un bloque se sale del archivo.");
    }
    throw new Error("El GIF está dañado: falta el terminador de un bloque.");
  };

  while (i < bytes.length) {
    const block = bytes[i];
    if (block === 0x3b) break;
    if (block === 0x21) {
      if (i + 1 >= bytes.length) throw new Error("El GIF está dañado: extensión incompleta.");
      const label = bytes[i + 1];
      const end = skipSubBlocks(i + 2);
      if (label === 0xfe) {
        info.comments += 1;
        info.commentBytes += Math.max(0, end - (i + 2));
      }
      i = end;
      continue;
    }
    if (block === 0x2c) {
      if (i + 10 > bytes.length) throw new Error("El GIF está dañado: descriptor de imagen incompleto.");
      const descriptorPacked = bytes[i + 9];
      i += 10;
      if (descriptorPacked & 0x80) i += 3 * (1 << ((descriptorPacked & 0x07) + 1));
      if (i >= bytes.length) throw new Error("El GIF está dañado: falta el tamaño de código.");
      i += 1;
      i = skipSubBlocks(i);
      continue;
    }
    throw new Error("El GIF está dañado: bloque desconocido.");
  }
  return info;
}

function analyzeGif(bytes: Uint8Array): FormatAnalysis {
  const info = scanGif(bytes);
  const drafts: FindingDraft[] = [];
  if (info.comments > 0) {
    drafts.push({
      id: "general.image.gif-comment",
      category: "privacy",
      severity: "medium",
      evidence: "direct",
      title: "Comentarios incrustados en el GIF",
      summary: `El GIF contiene ${info.comments} comentarios internos. No se muestran al ver la imagen, pero pueden guardar texto libre.`,
      recommendation: "Quita los comentarios antes de compartir la imagen.",
      references: [{ field: "comment", details: { total: info.comments, bytes: info.commentBytes } }],
    });
  }
  drafts.push(dimensionsFinding(info.width, info.height));
  return {
    findings: finalizeFindings(drafts),
    warnings: [],
    limitations: ["El GIF no guarda EXIF estándar; los datos ocultos en fotogramas o paletas no se detectan."],
  };
}

function cleanGif(bytes: Uint8Array): FormatOperationResult {
  const header = asciiAt(bytes, 0, 6);
  if (bytes.length < 13 || (header !== "GIF87a" && header !== "GIF89a")) {
    throw new Error("El archivo no es un GIF válido.");
  }
  const writer = new ByteWriter();
  writer.pushRange(bytes, 0, 13);
  let i = 13;
  const packed = bytes[10];
  if (packed & 0x80) {
    const tableSize = 3 * (1 << ((packed & 0x07) + 1));
    writer.pushRange(bytes, i, i + tableSize);
    i += tableSize;
  }

  const copySubBlocks = (start: number): number => {
    let cursor = start;
    while (cursor < bytes.length) {
      const size = bytes[cursor];
      cursor += 1;
      if (size === 0) return cursor;
      cursor += size;
      if (cursor > bytes.length) throw new Error("El GIF está dañado: un bloque se sale del archivo.");
    }
    throw new Error("El GIF está dañado: falta el terminador de un bloque.");
  };

  let comments = 0;
  while (i < bytes.length) {
    const block = bytes[i];
    if (block === 0x3b) {
      writer.pushValues([0x3b]);
      break;
    }
    if (block === 0x21) {
      if (i + 1 >= bytes.length) throw new Error("El GIF está dañado: extensión incompleta.");
      const label = bytes[i + 1];
      const end = copySubBlocks(i + 2);
      if (label === 0xfe) {
        comments += 1;
      } else {
        writer.pushRange(bytes, i, end);
      }
      i = end;
      continue;
    }
    if (block === 0x2c) {
      if (i + 10 > bytes.length) throw new Error("El GIF está dañado: descriptor de imagen incompleto.");
      const descriptorPacked = bytes[i + 9];
      writer.pushRange(bytes, i, i + 10);
      i += 10;
      if (descriptorPacked & 0x80) {
        const tableSize = 3 * (1 << ((descriptorPacked & 0x07) + 1));
        writer.pushRange(bytes, i, i + tableSize);
        i += tableSize;
      }
      if (i >= bytes.length) throw new Error("El GIF está dañado: falta el tamaño de código.");
      writer.pushRange(bytes, i, i + 1);
      i += 1;
      const end = copySubBlocks(i);
      writer.pushRange(bytes, i, end);
      i = end;
      continue;
    }
    throw new Error("El GIF está dañado: bloque desconocido.");
  }

  return {
    blob: blobFromBytes(writer.toUint8Array(), "image/gif"),
    summary: comments > 0 ? "Copia nueva del GIF sin comentarios internos." : "Copia idéntica del GIF: no se han encontrado comentarios que quitar.",
    details: [
      comments > 0 ? `Se han eliminado ${comments} extensiones de comentario.` : "No había comentarios que eliminar.",
      "Se conservan todos los fotogramas, la paleta y la animación.",
    ],
  };
}

/* ---------- BMP ---------- */

interface BmpScan {
  width: number;
  height: number;
}

function scanBmp(bytes: Uint8Array): BmpScan {
  if (bytes.length < 26 || asciiAt(bytes, 0, 2) !== "BM") throw new Error("El archivo no es un BMP válido.");
  const headerSize = u32le(bytes, 14);
  if (headerSize < 12) throw new Error("El BMP está dañado: cabecera no válida.");
  if (headerSize === 12) {
    return { width: u16le(bytes, 18), height: u16le(bytes, 20) };
  }
  const width = u32le(bytes, 18) | 0;
  const height = u32le(bytes, 22) | 0;
  return { width: Math.abs(width), height: Math.abs(height) };
}

function analyzeBmp(bytes: Uint8Array): FormatAnalysis {
  const info = scanBmp(bytes);
  return {
    findings: finalizeFindings([dimensionsFinding(info.width, info.height)]),
    warnings: [],
    limitations: [
      "El BMP no suele guardar metadatos de autoría; si los hay, suelen ser datos añadidos al final del archivo que este análisis no interpreta.",
    ],
  };
}

function cleanBmp(bytes: Uint8Array): FormatOperationResult {
  if (bytes.length < 26 || asciiAt(bytes, 0, 2) !== "BM") throw new Error("El archivo no es un BMP válido.");
  return {
    blob: blobFromBytes(bytes, "image/bmp"),
    summary: "Copia idéntica del BMP: este formato no guarda metadatos de autoría habituales.",
    details: [
      "No se ha modificado ningún byte.",
      "El BMP no dispone de un bloque estándar de EXIF/XMP que quitar en esta herramienta.",
    ],
  };
}

/* ---------- API de imágenes ---------- */

export function analyzeImageFile(bytes: Uint8Array, fileName: string, signal?: AbortSignal): FormatAnalysis {
  throwIfAborted(signal);
  if (looksLikeSvg(bytes, fileName)) return analyzeSvgDocument(bytes, signal);
  const format = detectImageFormat(bytes);
  switch (format) {
    case "jpeg":
      return analyzeJpeg(bytes);
    case "png":
      return analyzePng(bytes);
    case "gif":
      return analyzeGif(bytes);
    case "webp":
      return analyzeWebp(bytes);
    case "bmp":
      return analyzeBmp(bytes);
    case "avif":
      return {
        findings: finalizeFindings([
          {
            id: "general.image.avif-unavailable",
            category: "limit",
            severity: "info",
            evidence: "unavailable",
            title: "Metadatos AVIF no inspeccionados",
            summary: "Se ha reconocido un archivo AVIF, pero este módulo todavía no lee ni quita sus metadatos. No se puede confirmar qué contiene.",
            recommendation: "Convierte la imagen a JPG o PNG si necesitas limpiarla aquí.",
            references: [],
          },
        ]),
        warnings: [],
        limitations: ["El análisis de AVIF no está implementado en local."],
      };
    case "unknown":
      return {
        findings: finalizeFindings([
          {
            id: "general.image.unknown",
            category: "limit",
            severity: "info",
            evidence: "unavailable",
            title: "Formato de imagen no reconocido",
            summary: "No se ha podido identificar el formato de la imagen, así que no se han podido revisar sus metadatos.",
            references: [],
          },
        ]),
        warnings: [],
        limitations: ["Solo se analizan JPEG, PNG, GIF, WebP, BMP y SVG."],
      };
  }
}

export function cleanImageFile(bytes: Uint8Array, fileName: string): FormatOperationResult {
  if (looksLikeSvg(bytes, fileName)) return cleanSvgDocument(bytes);
  const format = detectImageFormat(bytes);
  switch (format) {
    case "jpeg":
      return cleanJpeg(bytes);
    case "png":
      return cleanPng(bytes);
    case "gif":
      return cleanGif(bytes);
    case "webp":
      return cleanWebp(bytes);
    case "bmp":
      return cleanBmp(bytes);
    case "avif":
      throw new Error("Quitar metadatos de AVIF aún no está disponible en local; conviértelo a JPG/PNG o usa otra herramienta.");
    case "unknown":
      throw new Error("No se pudo identificar el formato de la imagen; no se puede limpiar.");
  }
}

export function redactImageFile(): FormatOperationResult {
  throw new Error(
    "Tapar texto por patrón no está disponible para imágenes. Puedes quitar sus metadatos o crear una copia desde otro programa.",
  );
}

/** Se exporta para que la UI pueda avisar de formatos no soportados sin analizar. */
export function isSupportedImage(bytes: Uint8Array, fileName: string): boolean {
  if (looksLikeSvg(bytes, fileName)) return true;
  const format = detectImageFormat(bytes);
  return format !== "unknown" && format !== "avif";
}

/** Utilidad interna expuesta para pruebas: detecta el contenedor por firma. */
export function imageFormatName(bytes: Uint8Array): string {
  return detectImageFormat(bytes);
}
