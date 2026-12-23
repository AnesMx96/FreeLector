import JSZip from "jszip";
import type { CompiledRedaction } from "./helpers";
import {
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_BYTES,
  assertRedactionLimit,
  countMatches,
  countRedactions,
  elementsByLocalName,
  finalizeFindings,
  firstByLocalName,
  parseMarkupDocument,
  parseXml,
  replaceAllLiteral,
  replaceTextNodes,
  serializeParsedMarkup,
  serializeXmlDocument,
  throwIfAborted,
  tryParseXml,
  type FindingDraft,
  type FormatAnalysis,
  type FormatOperationResult,
} from "./helpers";

type ZipArchive = Awaited<ReturnType<typeof JSZip.loadAsync>>;

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const EPUB_MIME = "application/epub+zip";
const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

const CORE_LABELS: Record<string, string> = {
  creator: "autor",
  lastModifiedBy: "última modificación por",
  description: "descripción",
  keywords: "palabras clave",
  title: "título",
  subject: "asunto",
  created: "fecha de creación",
  modified: "fecha de modificación",
  revision: "revisión",
  category: "categoría",
  contentStatus: "estado",
  identifier: "identificador",
  language: "idioma",
  version: "versión",
  lastPrinted: "última impresión",
};

const APP_LABELS: Record<string, string> = {
  Company: "empresa",
  Manager: "responsable",
  Application: "programa",
  AppVersion: "versión del programa",
  Template: "plantilla",
};

const EPUB_METADATA_LABELS: Record<string, string> = {
  creator: "autor",
  contributor: "colaborador",
  publisher: "editorial",
  date: "fecha",
  description: "descripción",
  subject: "materia o palabras clave",
  rights: "derechos",
  source: "origen",
  coverage: "cobertura",
  relation: "relación",
  identifier: "identificador",
  title: "título",
  language: "idioma",
};

const EPUB_REMOVABLE = new Set([
  "creator", "contributor", "publisher", "date", "description", "subject",
  "rights", "source", "coverage", "relation",
]);

interface ZipEntryInternal {
  _data?: { uncompressedSize?: number };
}

function entrySize(entry: unknown): number {
  const data = (entry as ZipEntryInternal)._data;
  return typeof data?.uncompressedSize === "number" ? data.uncompressedSize : 0;
}

async function loadZipArchive(bytes: Uint8Array, label: string): Promise<ZipArchive> {
  let zip: ZipArchive;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error(`No se pudo leer el archivo ${label}; puede estar dañado o protegido.`);
  }
  const names = Object.keys(zip.files);
  if (names.length > MAX_ZIP_ENTRIES) {
    throw new Error(`El archivo ${label} contiene demasiadas entradas (${names.length}); se ha detenido por seguridad.`);
  }
  let total = 0;
  for (const name of names) {
    const entry = zip.files[name];
    if (!entry || entry.dir) continue;
    const size = entrySize(entry);
    if (size > MAX_ZIP_ENTRY_BYTES) {
      throw new Error(`Una entrada interna de ${label} supera el límite de 30 MiB; se ha detenido por seguridad.`);
    }
    total += size;
    if (total > MAX_ZIP_TOTAL_BYTES) {
      throw new Error(`El contenido descomprimido de ${label} supera el límite de seguridad; se ha detenido.`);
    }
  }
  return zip;
}

async function readZipText(zip: ZipArchive, path: string, label: string): Promise<string | null> {
  const entry = zip.file(path);
  if (!entry) return null;
  const size = entrySize(entry);
  if (size > MAX_ZIP_ENTRY_BYTES) {
    throw new Error(`Una entrada interna de ${label} supera el límite de 30 MiB; se ha detenido por seguridad.`);
  }
  return entry.async("string");
}

function collectFields(
  doc: Document,
  labels: Record<string, string>,
): Array<{ key: string; label: string }> {
  const found: Array<{ key: string; label: string }> = [];
  for (const [key, label] of Object.entries(labels)) {
    const elements = elementsByLocalName(doc, key);
    const hasValue = elements.some((element) => (element.textContent ?? "").trim().length > 0);
    if (hasValue) found.push({ key, label });
  }
  return found;
}

/* ---------- DOCX ---------- */

interface DocxInventory {
  zip: ZipArchive;
  core: Document | null;
  app: Document | null;
  custom: Document | null;
  hasCoreXml: boolean;
  documentXml: string;
  hasComments: boolean;
  thumbnailPath: string | null;
  customPath: string | null;
  embeddedObjects: string[];
}

async function inventoryDocx(bytes: Uint8Array, signal?: AbortSignal): Promise<DocxInventory> {
  const zip = await loadZipArchive(bytes, "DOCX");
  throwIfAborted(signal);
  const coreXml = await readZipText(zip, "docProps/core.xml", "DOCX");
  const appXml = await readZipText(zip, "docProps/app.xml", "DOCX");
  const customXml = await readZipText(zip, "docProps/custom.xml", "DOCX");
  const documentXml = await readZipText(zip, "word/document.xml", "DOCX");
  if (documentXml === null) {
    throw new Error("No se pudo leer el archivo DOCX; falta el documento principal (word/document.xml).");
  }
  throwIfAborted(signal);
  const thumbnailPath = Object.keys(zip.files).find(
    (name) => /^docProps\/thumbnail\.(jpeg|jpg|png|wmf|emf)$/i.test(name) && !zip.files[name].dir,
  ) ?? null;
  const customPath = zip.file("docProps/custom.xml") ? "docProps/custom.xml" : null;
  return {
    zip,
    core: coreXml ? tryParseXml(coreXml) : null,
    app: appXml ? tryParseXml(appXml) : null,
    custom: customXml ? tryParseXml(customXml) : null,
    hasCoreXml: coreXml !== null,
    documentXml,
    hasComments: zip.file("word/comments.xml") !== null,
    thumbnailPath,
    customPath,
    embeddedObjects: Object.keys(zip.files).filter(
      (name) => name.startsWith("word/embeddings/") && !zip.files[name].dir,
    ),
  };
}

function docxPlainText(documentXml: string): string {
  const doc = tryParseXml(documentXml);
  if (!doc) return "";
  return elementsByLocalName(doc, "t")
    .map((element) => element.textContent ?? "")
    .join("\n");
}

export async function analyzeDocx(bytes: Uint8Array, signal?: AbortSignal): Promise<FormatAnalysis> {
  const inv = await inventoryDocx(bytes, signal);
  throwIfAborted(signal);
  const drafts: FindingDraft[] = [];
  const warnings: string[] = [];

  if (!inv.core && inv.hasCoreXml) {
    warnings.push("No se pudo interpretar docProps/core.xml; puede estar dañado.");
  }

  if (inv.core) {
    const fields = collectFields(inv.core, CORE_LABELS);
    if (fields.length > 0) {
      const labels = fields.map((field) => field.label);
      const strong = fields.some((field) =>
        ["creator", "lastModifiedBy", "description", "keywords", "title", "subject"].includes(field.key),
      );
      drafts.push({
        id: "general.docx.core",
        category: "privacy",
        severity: strong ? "high" : "medium",
        evidence: "direct",
        title: "Metadatos de autoría en el DOCX",
        summary: `El archivo guarda datos en docProps/core.xml: ${labels.join(", ")}. Pueden identificar a quien lo creó o editó.`,
        recommendation: "La limpieza vacía estos campos manteniendo el archivo válido.",
        references: [{ field: "docProps/core.xml", details: { campos: labels.join(", "), total: labels.length } }],
      });
    }
  }

  if (inv.app) {
    const fields = collectFields(inv.app, APP_LABELS);
    if (fields.length > 0) {
      const labels = fields.map((field) => field.label);
      drafts.push({
        id: "general.docx.app",
        category: "privacy",
        severity: fields.some((field) => field.key === "Company" || field.key === "Manager") ? "medium" : "low",
        evidence: "direct",
        title: "Datos de la aplicación o de la organización",
        summary: `docProps/app.xml incluye: ${labels.join(", ")}. El programa y la versión pueden revelar el entorno de edición; empresa o responsable pueden identificar a personas.`,
        references: [{ field: "docProps/app.xml", details: { campos: labels.join(", "), total: labels.length } }],
      });
    }
  }

  if (inv.custom) {
    const properties = elementsByLocalName(inv.custom, "property")
      .map((element) => element.getAttribute("name") ?? "")
      .filter((name) => name.length > 0);
    drafts.push({
      id: "general.docx.custom",
      category: "privacy",
      severity: "high",
      evidence: "direct",
      title: "Propiedades personalizadas",
      summary: `El DOCX contiene ${properties.length} propiedades personalizadas en docProps/custom.xml. Pueden guardar cualquier dato, incluidos nombres, rutas o identificadores internos.`,
      recommendation: "La limpieza elimina docProps/custom.xml y su relación.",
      references: [{ field: "docProps/custom.xml", details: { propiedades: properties.join(", ") || "sin nombre", total: properties.length } }],
    });
  }

  if (inv.thumbnailPath) {
    drafts.push({
      id: "general.docx.thumbnail",
      category: "privacy",
      severity: "medium",
      evidence: "direct",
      title: "Miniatura incrustada",
      summary: `El archivo incluye una miniatura (${inv.thumbnailPath}) que puede mostrar el aspecto del documento incluso antes de abrirlo.`,
      recommendation: "La limpieza elimina la miniatura y su relación.",
      references: [{ field: inv.thumbnailPath, details: { presente: true } }],
    });
  }

  if (inv.hasComments) {
    drafts.push({
      id: "general.docx.comments",
      category: "privacy",
      severity: "medium",
      evidence: "direct",
      title: "Comentarios de revisión",
      summary: "El DOCX contiene comentarios de revisión (word/comments.xml). Suelen incluir nombres de revisores y notas internas.",
      recommendation: "Esta limpieza no elimina los comentarios; revísalos y bórralos desde el editor si no quieres compartirlos.",
      references: [{ field: "word/comments.xml", details: { presente: true } }],
    });
  }

  const insertions = countMatches(inv.documentXml, /<(?:\w+:)?ins\b/g);
  const deletions = countMatches(inv.documentXml, /<(?:\w+:)?del\b/g);
  if (insertions + deletions > 0) {
    drafts.push({
      id: "general.docx.tracked-changes",
      category: "invisible-content",
      severity: "high",
      evidence: "direct",
      title: "Cambios registrados",
      summary: `El documento conserva cambios registrados (${insertions} inserciones y ${deletions} eliminaciones). El texto eliminado puede seguir dentro del archivo aunque no se vea.`,
      recommendation: "Acepta o rechaza todos los cambios en el editor antes de compartirlo; esta limpieza no los elimina.",
      references: [{ field: "word/document.xml", details: { inserciones: insertions, eliminaciones: deletions } }],
    });
  }

  if (inv.embeddedObjects.length > 0) {
    drafts.push({
      id: "general.docx.embedded",
      category: "privacy",
      severity: "medium",
      evidence: "direct",
      title: "Objetos incrustados",
      summary: `El DOCX incluye ${inv.embeddedObjects.length} objetos incrustados en word/embeddings/. No se han abierto y pueden contener datos propios.`,
      recommendation: "Revisa si necesitas conservarlos antes de compartir el archivo.",
      references: [{ field: "word/embeddings", details: { total: inv.embeddedObjects.length } }],
    });
  }

  const plainText = docxPlainText(inv.documentXml);
  const emails = countMatches(plainText, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi);
  if (emails > 0) {
    drafts.push({
      id: "general.docx.emails",
      category: "privacy",
      severity: "high",
      evidence: "heuristic",
      title: "Posibles correos en el texto",
      summary: `Se han encontrado ${emails} fragmentos con forma de correo en el texto principal. Es un indicio por patrón y puede haber falsos positivos.`,
      recommendation: "Censura las coincidencias que no quieras compartir.",
      references: [{ field: "word/document.xml", details: { coincidencias: emails } }],
    });
  }

  return {
    findings: finalizeFindings(drafts),
    warnings,
    limitations: [
      "El análisis revisa el documento principal y las propiedades; no abre objetos incrustados ni inspecciona los metadatos EXIF de las imágenes internas.",
      "Los correos y teléfonos se detectan por patrón sobre el texto extraído: son indicios, no una verificación.",
      "Los comentarios y los cambios registrados no se eliminan con la limpieza de metadatos.",
    ],
  };
}

function clearFields(doc: Document, labels: Record<string, string>): string[] {
  const cleared: string[] = [];
  for (const [key, label] of Object.entries(labels)) {
    for (const element of elementsByLocalName(doc, key)) {
      if ((element.textContent ?? "").trim().length > 0) {
        element.textContent = "";
        if (!cleared.includes(label)) cleared.push(label);
      }
    }
  }
  return cleared;
}

async function removeRelationships(zip: ZipArchive, relsPath: string, targets: string[]): Promise<string[]> {
  const rels = await readZipText(zip, relsPath, "DOCX");
  if (!rels) return [];
  const doc = tryParseXml(rels);
  if (!doc) return [];
  const removed: string[] = [];
  for (const relationship of elementsByLocalName(doc, "Relationship")) {
    const target = (relationship.getAttribute("Target") ?? "").replace(/^\/+/, "");
    if (targets.some((item) => target === item || target.endsWith(`/${item}`))) {
      relationship.parentNode?.removeChild(relationship);
      removed.push(target);
    }
  }
  if (removed.length > 0) zip.file(relsPath, serializeXmlDocument(doc));
  return removed;
}

export async function cleanDocx(bytes: Uint8Array): Promise<FormatOperationResult> {
  const inv = await inventoryDocx(bytes);
  const details: string[] = [];

  if (inv.core) {
    const cleared = clearFields(inv.core, CORE_LABELS);
    if (cleared.length > 0) {
      inv.zip.file("docProps/core.xml", serializeXmlDocument(inv.core));
      details.push(`Se han vaciado los campos de docProps/core.xml: ${cleared.join(", ")}.`);
    } else {
      details.push("docProps/core.xml no tenía valores de autoría que vaciar.");
    }
  } else {
    details.push("El archivo no incluía docProps/core.xml.");
  }

  if (inv.app) {
    const cleared = clearFields(inv.app, APP_LABELS);
    if (cleared.length > 0) {
      inv.zip.file("docProps/app.xml", serializeXmlDocument(inv.app));
      details.push(`Se han vaciado los campos de docProps/app.xml: ${cleared.join(", ")}.`);
    } else {
      details.push("docProps/app.xml no tenía datos de empresa o programa que vaciar.");
    }
  }

  const relTargets: string[] = [];
  if (inv.customPath) {
    inv.zip.remove(inv.customPath);
    relTargets.push(inv.customPath);
    details.push("Se ha eliminado docProps/custom.xml.");
  }
  if (inv.thumbnailPath) {
    inv.zip.remove(inv.thumbnailPath);
    relTargets.push(inv.thumbnailPath);
    details.push(`Se ha eliminado la miniatura ${inv.thumbnailPath}.`);
  }
  if (relTargets.length > 0) {
    const removed = await removeRelationships(inv.zip, "_rels/.rels", relTargets);
    if (removed.length > 0) details.push("Se han quitado las relaciones correspondientes en _rels/.rels.");
  }

  if (inv.hasComments) details.push("Los comentarios de revisión siguen en el archivo; bórralos desde el editor si no quieres compartirlos.");
  const insertions = countMatches(inv.documentXml, /<(?:\w+:)?ins\b/g);
  const deletions = countMatches(inv.documentXml, /<(?:\w+:)?del\b/g);
  if (insertions + deletions > 0) details.push("Los cambios registrados siguen en el archivo; acéptalos o recházalos antes de compartirlo.");
  details.push("El contenido visible del documento no cambia.");

  const blob = await inv.zip.generateAsync({ type: "blob", mimeType: DOCX_MIME, compression: "DEFLATE" });
  return {
    blob,
    summary: "Copia nueva del DOCX sin autor, empresa, propiedades personalizadas ni miniatura.",
    details,
  };
}

async function docxRedactTargets(zip: ZipArchive): Promise<string[]> {
  return Object.keys(zip.files).filter((name) => {
    if (zip.files[name].dir) return false;
    return (
      name === "word/document.xml" ||
      name === "word/footnotes.xml" ||
      name === "word/endnotes.xml" ||
      /^word\/header\d*\.xml$/i.test(name) ||
      /^word\/footer\d*\.xml$/i.test(name)
    );
  });
}

export async function redactDocx(bytes: Uint8Array, compiled: CompiledRedaction): Promise<FormatOperationResult> {
  const zip = await loadZipArchive(bytes, "DOCX");
  const targets = await docxRedactTargets(zip);
  let total = 0;
  for (const path of targets) {
    const xml = await readZipText(zip, path, "DOCX");
    if (!xml) continue;
    const doc = parseXml(xml, `una parte interna del DOCX (${path})`);
    let changed = false;
    for (const element of elementsByLocalName(doc, "t")) {
      if (element.namespaceURI !== WORD_NS && element.namespaceURI !== null) continue;
      const text = element.textContent ?? "";
      if (text.length === 0) continue;
      const matches = countRedactions(text, compiled);
      if (matches === 0) continue;
      total += matches;
      assertRedactionLimit(total);
      element.textContent = replaceAllLiteral(text, compiled);
      changed = true;
    }
    if (changed) zip.file(path, serializeXmlDocument(doc));
  }

  const blob = await zip.generateAsync({ type: "blob", mimeType: DOCX_MIME, compression: "DEFLATE" });
  return {
    blob,
    summary: total > 0 ? `Copia nueva del DOCX con ${total} coincidencias sustituidas en el texto.` : "Copia nueva del DOCX sin coincidencias que sustituir.",
    details: [
      total > 0 ? `Se han sustituido ${total} coincidencias por «${compiled.replacement}».` : "No se ha encontrado ninguna coincidencia en el texto.",
      "Solo se han modificado nodos de texto (w:t) del documento, encabezados, pies y notas.",
      "Si el texto está partido en varios fragmentos (runs), una coincidencia puede no detectarse completa.",
      "No se tocan comentarios, propiedades ni imágenes.",
    ],
  };
}

/* ---------- EPUB ---------- */

function chapterPaths(zip: ZipArchive): string[] {
  return Object.keys(zip.files).filter(
    (name) => !zip.files[name].dir && /\.(xhtml|html|htm)$/i.test(name),
  );
}

async function findOpfPath(zip: ZipArchive): Promise<string> {
  const container = await readZipText(zip, "META-INF/container.xml", "EPUB");
  if (container) {
    const doc = tryParseXml(container);
    if (doc) {
      for (const rootfile of elementsByLocalName(doc, "rootfile")) {
        const path = rootfile.getAttribute("full-path");
        if (path && zip.file(path)) return path;
      }
    }
  }
  const candidate = Object.keys(zip.files).find(
    (name) => !zip.files[name].dir && name.toLowerCase().endsWith(".opf"),
  );
  if (candidate) return candidate;
  throw new Error("No se pudo leer el archivo EPUB; no se encontró el archivo de contenido (OPF).");
}

interface ChapterScan {
  count: number;
  scripts: number;
  comments: number;
  text: string;
  truncated: boolean;
}

async function scanChapters(zip: ZipArchive, signal?: AbortSignal): Promise<ChapterScan> {
  const paths = chapterPaths(zip);
  const scan: ChapterScan = { count: paths.length, scripts: 0, comments: 0, text: "", truncated: false };
  const maxRead = 300;
  const maxText = 2_000_000;
  for (let index = 0; index < paths.length; index += 1) {
    if (index >= maxRead || scan.text.length >= maxText) {
      scan.truncated = true;
      break;
    }
    throwIfAborted(signal);
    const xml = await readZipText(zip, paths[index], "EPUB");
    if (!xml) continue;
    scan.scripts += countMatches(xml, /<script\b/gi);
    scan.comments += countMatches(xml, /<!--/g);
    const parsed = parseMarkupDocument(xml, "un capítulo del EPUB");
    const bodyText = parsed.doc.body?.textContent ?? parsed.doc.documentElement.textContent ?? "";
    if (scan.text.length < maxText) scan.text += `${bodyText}\n`;
  }
  return scan;
}

export async function analyzeEpub(bytes: Uint8Array, signal?: AbortSignal): Promise<FormatAnalysis> {
  const zip = await loadZipArchive(bytes, "EPUB");
  throwIfAborted(signal);
  const opfPath = await findOpfPath(zip);
  const opfXml = await readZipText(zip, opfPath, "EPUB");
  if (!opfXml) throw new Error("No se pudo leer el archivo EPUB; el OPF está vacío o dañado.");
  const opf = parseXml(opfXml, "el OPF del EPUB");
  throwIfAborted(signal);

  const drafts: FindingDraft[] = [];
  const warnings: string[] = [];
  const metadata = firstByLocalName(opf, "metadata");
  const scope: Document | Element = metadata ?? opf;

  const found: string[] = [];
  for (const element of Array.from(scope.getElementsByTagName("*"))) {
    const name = element.localName.toLowerCase();
    const label = EPUB_METADATA_LABELS[name];
    if (!label) continue;
    if ((element.textContent ?? "").trim().length === 0) continue;
    if (!found.includes(label)) found.push(label);
  }
  if (found.length > 0) {
    drafts.push({
      id: "general.epub.metadata",
      category: "privacy",
      severity: "high",
      evidence: "direct",
      title: "Metadatos bibliográficos y de autoría",
      summary: `El OPF del EPUB declara: ${found.join(", ")}. Algunos campos pueden identificar a quien lo creó, editó o publicó.`,
      recommendation: "La limpieza conserva título, idioma e identificador y elimina el resto.",
      references: [{ field: "OPF/metadata", details: { campos: found.join(", "), total: found.length } }],
    });
  }

  const timestamps: string[] = [];
  for (const meta of elementsByLocalName(scope, "meta")) {
    const property = (meta.getAttribute("property") ?? "").toLowerCase();
    const name = (meta.getAttribute("name") ?? "").toLowerCase();
    if (property.includes("dcterms:modified")) timestamps.push("dcterms:modified");
    if (/calibre:(timestamp|author|creator)/.test(name)) timestamps.push(name);
  }
  if (timestamps.length > 0) {
    drafts.push({
      id: "general.epub.timestamps",
      category: "privacy",
      severity: "medium",
      evidence: "direct",
      title: "Fechas y sellos de edición",
      summary: `El EPUB guarda marcas de tiempo o de herramienta: ${Array.from(new Set(timestamps)).join(", ")}. Pueden revelar cuándo y con qué programa se editó.`,
      recommendation: "La limpieza elimina estas marcas.",
      references: [{ field: "OPF/meta", details: { marcas: Array.from(new Set(timestamps)).join(", ") } }],
    });
  }

  if (zip.file("META-INF/encryption.xml")) {
    drafts.push({
      id: "general.epub.encryption",
      category: "encryption",
      severity: "medium",
      evidence: "direct",
      title: "Contenido cifrado o con DRM",
      summary: "El EPUB declara contenido cifrado en META-INF/encryption.xml. Puede que algunas partes no se puedan leer ni limpiar.",
      references: [{ field: "META-INF/encryption.xml", details: { presente: true } }],
    });
    warnings.push("El EPUB declara cifrado o DRM; el resultado puede no cubrir todo el contenido.");
  }

  const chapters = await scanChapters(zip, signal);
  drafts.push({
    id: "general.epub.chapters",
    category: "structure",
    severity: "info",
    evidence: "direct",
    title: "Documentos de contenido",
    summary: `El EPUB contiene ${chapters.count} documentos XHTML/HTML.`,
    references: [{ field: "capítulos", details: { total: chapters.count } }],
  });

  if (chapters.scripts > 0) {
    drafts.push({
      id: "general.epub.scripts",
      category: "compatibility",
      severity: "high",
      evidence: "direct",
      title: "Scripts en los capítulos",
      summary: `Se han encontrado ${chapters.scripts} etiquetas <script> en el contenido. Algunos lectores pueden ejecutarlas; aquí no se ejecuta nada.`,
      recommendation: "La limpieza de metadatos no elimina los scripts.",
      references: [{ field: "xhtml", details: { total: chapters.scripts } }],
    });
    warnings.push("El EPUB contiene scripts en sus capítulos.");
  }

  if (chapters.comments > 0) {
    drafts.push({
      id: "general.epub.comments",
      category: "invisible-content",
      severity: "low",
      evidence: "direct",
      title: "Comentarios en los capítulos",
      summary: `Hay ${chapters.comments} comentarios en el código de los capítulos. No se ven al leer, pero permanecen en el archivo.`,
      references: [{ field: "xhtml", details: { total: chapters.comments } }],
    });
  }

  const emails = countMatches(chapters.text, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi);
  if (emails > 0) {
    drafts.push({
      id: "general.epub.emails",
      category: "privacy",
      severity: "high",
      evidence: "heuristic",
      title: "Posibles correos en el texto",
      summary: `Se han encontrado ${emails} fragmentos con forma de correo en el texto de los capítulos. Es un indicio por patrón.`,
      recommendation: "Censura las coincidencias que no quieras compartir.",
      references: [{ field: "capítulos", details: { coincidencias: emails } }],
    });
  }

  return {
    findings: finalizeFindings(drafts),
    warnings,
    limitations: [
      "El análisis revisa el OPF y el texto de los capítulos, pero no abre imágenes, fuentes ni objetos incrustados que puedan tener metadatos propios.",
      "Los correos y teléfonos se detectan por patrón: son indicios, no una verificación.",
      chapters.truncated
        ? "Por tamaño, solo se han revisado los primeros capítulos y una parte del texto; puede haber datos en el resto."
        : "Se han revisado todos los capítulos, dentro de los límites de tamaño.",
      "Si el EPUB tiene DRM, parte del contenido puede no haberse podido inspeccionar.",
    ],
  };
}

export async function cleanEpub(bytes: Uint8Array): Promise<FormatOperationResult> {
  const zip = await loadZipArchive(bytes, "EPUB");
  const opfPath = await findOpfPath(zip);
  const opfXml = await readZipText(zip, opfPath, "EPUB");
  if (!opfXml) throw new Error("No se pudo leer el archivo EPUB; el OPF está vacío o dañado.");
  const opf = parseXml(opfXml, "el OPF del EPUB");
  const metadata = firstByLocalName(opf, "metadata");
  const scope: Document | Element = metadata ?? opf;
  const removed: string[] = [];

  for (const element of Array.from(scope.getElementsByTagName("*"))) {
    const name = element.localName.toLowerCase();
    if (EPUB_REMOVABLE.has(name)) {
      element.parentNode?.removeChild(element);
      if (!removed.includes(name)) removed.push(name);
    }
  }

  const removedMeta: string[] = [];
  for (const meta of elementsByLocalName(scope, "meta")) {
    const property = (meta.getAttribute("property") ?? "").toLowerCase();
    const name = (meta.getAttribute("name") ?? "").toLowerCase();
    const isTimestamp = property.includes("dcterms:modified");
    const isCalibre = /calibre:(timestamp|author|creator)/.test(name);
    if (isTimestamp || isCalibre) {
      meta.parentNode?.removeChild(meta);
      removedMeta.push(property || name);
    }
  }

  zip.file(opfPath, serializeXmlDocument(opf));
  const mimetype = await readZipText(zip, "mimetype", "EPUB");
  if (mimetype !== null) zip.file("mimetype", mimetype.trim() || EPUB_MIME, { compression: "STORE" });

  const chapters = await scanChapters(zip);
  const details: string[] = [];
  details.push(
    removed.length > 0
      ? `Se han quitado del OPF: ${removed.join(", ")}.`
      : "El OPF no tenía campos de autoría que quitar.",
  );
  if (removedMeta.length > 0) details.push(`Se han quitado marcas de tiempo: ${Array.from(new Set(removedMeta)).join(", ")}.`);
  details.push("Se conservan el identificador, el título y el idioma del libro.");
  if (chapters.scripts > 0) details.push(`Quedan ${chapters.scripts} etiquetas <script> en los capítulos; esta limpieza no las elimina.`);
  if (chapters.comments > 0) details.push(`Quedan ${chapters.comments} comentarios en los capítulos; esta limpieza no los elimina.`);

  const blob = await zip.generateAsync({ type: "blob", mimeType: EPUB_MIME, compression: "DEFLATE" });
  return {
    blob,
    summary: "Copia nueva del EPUB sin autor, editorial, fechas ni descripción en el OPF.",
    details,
  };
}

export async function redactEpub(bytes: Uint8Array, compiled: CompiledRedaction): Promise<FormatOperationResult> {
  const zip = await loadZipArchive(bytes, "EPUB");
  const paths = chapterPaths(zip);
  let total = 0;
  for (const path of paths) {
    const xml = await readZipText(zip, path, "EPUB");
    if (!xml) continue;
    const parsed = parseMarkupDocument(xml, `un capítulo del EPUB (${path})`);
    const matches = replaceTextNodes(parsed.doc, compiled);
    total += matches;
    assertRedactionLimit(total);
    if (matches > 0) zip.file(path, serializeParsedMarkup(parsed));
  }

  const blob = await zip.generateAsync({ type: "blob", mimeType: EPUB_MIME, compression: "DEFLATE" });
  return {
    blob,
    summary: total > 0 ? `Copia nueva del EPUB con ${total} coincidencias sustituidas en el texto.` : "Copia nueva del EPUB sin coincidencias que sustituir.",
    details: [
      total > 0 ? `Se han sustituido ${total} coincidencias por «${compiled.replacement}».` : "No se ha encontrado ninguna coincidencia en el texto de los capítulos.",
      "Solo se han modificado nodos de texto; no se tocan etiquetas ni atributos.",
      "Si el texto está partido en varios elementos (spans), una coincidencia puede no detectarse completa.",
      "No se tocan las imágenes, las fuentes ni los metadatos del OPF.",
    ],
  };
}
