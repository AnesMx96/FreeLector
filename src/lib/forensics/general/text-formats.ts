import type { AuditFinding } from "../types";
import type { CompiledRedaction } from "./helpers";
import {
  CONTROL_RE,
  EMAIL_RE,
  HTML_COMMENT_RE,
  ZERO_WIDTH_RE,
  assertRedactionLimit,
  blobFromBytes,
  countCommentNodes,
  countLines,
  countMatches,
  countPhoneLike,
  countRedactions,
  countWords,
  decodeUtf8,
  elementsByLocalName,
  encodeUtf8,
  finalizeFindings,
  parseXml,
  removeCommentNodes,
  replaceAllLiteral,
  replaceTextNodes,
  serializeHtmlDocument,
  serializeXmlDocument,
  textContentOf,
  throwIfAborted,
  type FindingDraft,
  type FormatAnalysis,
  type FormatOperationResult,
} from "./helpers";

const HTML_META_PRIVACY_RE =
  /^(author|creator|dc\.[a-z0-9.-]+|dcterms\.[a-z0-9.-]+|description|keywords|generator|og:[a-z0-9:._-]+|twitter:[a-z0-9:._-]+|article:(author|publisher)|profile:[a-z0-9:._-]+|application-name|subject|category|copyright|owner|designer|reply-to)$/i;

function isPrivacyMetaName(name: string): boolean {
  return HTML_META_PRIVACY_RE.test(name.trim());
}

function metaNameOf(meta: Element): string {
  return (
    meta.getAttribute("name") ??
    meta.getAttribute("property") ??
    meta.getAttribute("itemprop") ??
    ""
  ).trim();
}

function visibleText(doc: Document): string {
  return doc.body?.textContent ?? doc.documentElement.textContent ?? "";
}

function textVisibilityFindings(text: string): FindingDraft[] {
  const drafts: FindingDraft[] = [];
  const emails = countMatches(text, EMAIL_RE);
  if (emails > 0) {
    drafts.push({
      id: "general.text.emails",
      category: "privacy",
      severity: "high",
      evidence: "heuristic",
      title: "Posibles direcciones de correo en el texto",
      summary: `Se han encontrado ${emails} fragmentos con forma de dirección de correo. Es un indicio por patrón: puede haber falsos positivos y no se ha verificado que sean direcciones reales.`,
      recommendation: "Revisa el texto y censura lo que no quieras compartir.",
      references: [{ field: "texto", details: { coincidencias: emails } }],
    });
  }
  const phones = countPhoneLike(text);
  if (phones > 0) {
    drafts.push({
      id: "general.text.phones",
      category: "privacy",
      severity: "medium",
      evidence: "heuristic",
      title: "Posibles números de teléfono en el texto",
      summary: `Se han encontrado ${phones} secuencias con forma de número de teléfono. El patrón puede confundirse con fechas, importes o identificadores.`,
      recommendation: "Comprueba cada caso antes de censurar para no romper datos necesarios.",
      references: [{ field: "texto", details: { coincidencias: phones } }],
    });
  }
  return drafts;
}

function sharedTextLimitations(): string[] {
  return [
    "Los correos y teléfonos se detectan por patrón: son indicios, no una lista verificada.",
    "El contenido visible puede identificar a una persona aunque no queden metadatos (estilo, nombres, firmas o referencias internas).",
  ];
}

export function analyzeTextDocument(
  bytes: Uint8Array,
  kind: "text" | "markdown",
  signal?: AbortSignal,
): FormatAnalysis {
  throwIfAborted(signal);
  const { text, hadBom } = decodeUtf8(bytes);
  const drafts: FindingDraft[] = [];

  if (hadBom) {
    drafts.push({
      id: "general.text.bom",
      category: "structure",
      severity: "info",
      evidence: "direct",
      title: "Marca BOM al inicio del archivo",
      summary: "El archivo empieza con una marca de orden de bytes UTF-8. No identifica a nadie por sí sola, pero algunas herramientas la añaden al guardar.",
      references: [{ field: "cabecera", details: { bytes: 3 } }],
    });
  }

  if (kind === "markdown") {
    const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
    if (frontmatter) {
      const keys = frontmatter[1]
        .split(/\r?\n/)
        .map((line) => /^\s*([A-Za-z0-9_.-]+)\s*:/.exec(line)?.[1] ?? "")
        .filter((key) => key.length > 0);
      const authorKeys = keys.filter((key) =>
        /^(author|authors|creator|email|date|lastmod|publish|published|publisher|contributor|maintainer|owner|organization|company)$/i.test(key),
      );
      drafts.push({
        id: "general.markdown.frontmatter",
        category: "privacy",
        severity: authorKeys.length > 0 ? "high" : "low",
        evidence: "direct",
        title: "Bloque de metadatos YAML al inicio",
        summary:
          authorKeys.length > 0
            ? `El documento empieza con un bloque YAML que incluye campos de autoría o fechas: ${authorKeys.join(", ")}. Puede identificar a quien lo escribió.`
            : `El documento empieza con un bloque YAML de metadatos (${keys.join(", ") || "sin claves legibles"}). No se han visto campos de autoría claros, pero puede contener datos internos.`,
        recommendation: "La limpieza elimina este bloque completo.",
        references: [{ field: "frontmatter", details: { claves: keys.join(", "), total: keys.length } }],
      });
    }

    const comments = countMatches(text, HTML_COMMENT_RE);
    if (comments > 0) {
      drafts.push({
        id: "general.markdown.comments",
        category: "invisible-content",
        severity: "medium",
        evidence: "direct",
        title: "Comentarios HTML ocultos",
        summary: `Hay ${comments} comentarios HTML que no se ven al leer el documento, pero permanecen en el archivo. A veces contienen notas internas o datos de revisión.`,
        recommendation: "La limpieza los elimina.",
        references: [{ field: "comentarios", details: { total: comments } }],
      });
    }

    const externalLinks = countMatches(text, /!?\[[^\]]*\]\(\s*https?:\/\/[^)\s]+/gi);
    if (externalLinks > 0) {
      drafts.push({
        id: "general.markdown.links",
        category: "privacy",
        severity: "low",
        evidence: "heuristic",
        title: "Enlaces externos en el documento",
        summary: `Se han encontrado ${externalLinks} enlaces o imágenes externas. No se ha abierto ninguno; algunos pueden incluir parámetros de seguimiento.`,
        references: [{ field: "enlaces", details: { total: externalLinks } }],
      });
    }
  }

  const zeroWidth = countMatches(text, ZERO_WIDTH_RE);
  if (zeroWidth > 0) {
    drafts.push({
      id: "general.text.zero-width",
      category: "invisible-content",
      severity: "medium",
      evidence: "direct",
      title: "Caracteres invisibles de ancho cero",
      summary: `Se han encontrado ${zeroWidth} caracteres que no se ven al leer (ancho cero, marca de orden de bytes intermedia…). Pueden usarse para ocultar marcas o dificultar búsquedas.`,
      recommendation: "La limpieza los elimina.",
      references: [{ field: "caracteres", details: { total: zeroWidth } }],
    });
  }

  const controls = countMatches(text, CONTROL_RE);
  if (controls > 0) {
    drafts.push({
      id: "general.text.controls",
      category: "invisible-content",
      severity: "low",
      evidence: "direct",
      title: "Caracteres de control",
      summary: `Hay ${controls} caracteres de control distintos de tabulador y salto de línea. Pueden ser restos de otro formato o intentos de alterar la presentación.`,
      recommendation: "La limpieza los elimina.",
      references: [{ field: "caracteres", details: { total: controls } }],
    });
  }

  const replacementChars = countMatches(text, /\uFFFD/g);
  if (replacementChars > 0) {
    drafts.push({
      id: "general.text.invalid-utf8",
      category: "compatibility",
      severity: "low",
      evidence: "heuristic",
      title: "Texto que no parece UTF-8 válido",
      summary: `Se han encontrado ${replacementChars} caracteres de reemplazo. Puede que el archivo use otra codificación o que esté dañado; parte del texto podría no mostrarse bien.`,
      references: [{ field: "caracteres", details: { total: replacementChars } }],
    });
  }

  drafts.push(...textVisibilityFindings(text));
  drafts.push({
    id: "general.text.stats",
    category: "structure",
    severity: "info",
    evidence: "direct",
    title: "Tamaño del texto",
    summary: `El documento tiene ${countLines(text)} líneas y ${countWords(text)} palabras.`,
    references: [{ field: "texto", details: { lineas: countLines(text), palabras: countWords(text) } }],
  });

  const limitations = [
    ...sharedTextLimitations(),
    kind === "text"
      ? "Un archivo TXT no suele guardar metadatos embebidos más allá de su propio contenido: no hay autor, programa ni fecha interna que quitar."
      : "Markdown no guarda metadatos binarios: la autoría suele estar en el frontmatter o en comentarios, y esta limpieza solo cubre esos casos.",
    "No se detectan marcas basadas en el orden de las palabras, sinónimos ni datos escritos de forma indirecta.",
  ];

  return { findings: finalizeFindings(drafts), warnings: [], limitations };
}

export function analyzeHtmlDocument(bytes: Uint8Array, signal?: AbortSignal): FormatAnalysis {
  throwIfAborted(signal);
  const { text } = decodeUtf8(bytes);
  const doc = new DOMParser().parseFromString(text, "text/html");
  const drafts: FindingDraft[] = [];

  const metaNames = new Set<string>();
  for (const meta of Array.from(doc.querySelectorAll("meta"))) {
    const name = metaNameOf(meta).toLowerCase();
    if (name.length > 0 && isPrivacyMetaName(name)) metaNames.add(name);
  }
  if (metaNames.size > 0) {
    const names = Array.from(metaNames);
    const hasStrong = names.some((name) =>
      /^(author|creator|dc\.|dcterms\.|og:|twitter:|article:author|profile:)/.test(name),
    );
    drafts.push({
      id: "general.html.meta",
      category: "privacy",
      severity: hasStrong ? "high" : "medium",
      evidence: "direct",
      title: "Metadatos declarados en etiquetas <meta>",
      summary: `El HTML incluye etiquetas <meta> de autoría, descripción, palabras clave, generador o redes sociales: ${names.join(", ")}.`,
      recommendation: "La limpieza elimina estas etiquetas y conserva charset y viewport.",
      references: [{ field: "meta", details: { etiquetas: names.join(", "), total: names.length } }],
    });
  }

  const comments = countCommentNodes(doc);
  if (comments > 0) {
    drafts.push({
      id: "general.html.comments",
      category: "invisible-content",
      severity: "medium",
      evidence: "direct",
      title: "Comentarios HTML",
      summary: `Hay ${comments} comentarios que no se ven en el navegador pero siguen en el código. Pueden contener notas de edición o datos internos.`,
      recommendation: "La limpieza los elimina.",
      references: [{ field: "comentarios", details: { total: comments } }],
    });
  }

  const scripts = doc.querySelectorAll("script").length;
  if (scripts > 0) {
    drafts.push({
      id: "general.html.scripts",
      category: "compatibility",
      severity: "medium",
      evidence: "direct",
      title: "Código JavaScript en el documento",
      summary: `El archivo incluye ${scripts} etiquetas <script>. No se ha ejecutado nada durante el análisis. La limpieza de metadatos no elimina el código.`,
      recommendation: "Si no confías en el archivo, ábrelo en un entorno aislado.",
      references: [{ field: "script", details: { total: scripts } }],
    });
  }

  const external = Array.from(
    doc.querySelectorAll("img[src], script[src], link[href], iframe[src], source[src], video[src], audio[src]"),
  ).filter((element) => {
    const url = element.getAttribute("src") ?? element.getAttribute("href") ?? "";
    return /^https?:\/\//i.test(url.trim());
  }).length;
  if (external > 0) {
    drafts.push({
      id: "general.html.remote-resources",
      category: "privacy",
      severity: "low",
      evidence: "heuristic",
      title: "Recursos externos",
      summary: `Se han encontrado ${external} referencias a imágenes, scripts u hojas de estilo externas. No se han descargado; al abrir el archivo podrían avisar al servidor de origen.`,
      references: [{ field: "recursos", details: { total: external } }],
    });
  }

  drafts.push(...textVisibilityFindings(visibleText(doc)));

  return {
    findings: finalizeFindings(drafts),
    warnings: scripts > 0 ? ["El HTML contiene scripts que no se ejecutan ni se eliminan en este módulo."] : [],
    limitations: [
      ...sharedTextLimitations(),
      "El análisis revisa etiquetas y texto visible, pero no ejecuta JavaScript ni sigue enlaces.",
      "Los datos pueden estar en atributos data-* o en el propio texto y no se interpretan como metadatos.",
    ],
  };
}

export function analyzeSvgDocument(bytes: Uint8Array, signal?: AbortSignal): FormatAnalysis {
  throwIfAborted(signal);
  const { text } = decodeUtf8(bytes);
  const doc = parseXml(text, "la imagen SVG");
  const drafts: FindingDraft[] = [];

  const metadata = elementsByLocalName(doc, "metadata");
  if (metadata.length > 0) {
    drafts.push({
      id: "general.svg.metadata",
      category: "privacy",
      severity: "high",
      evidence: "direct",
      title: "Bloque <metadata> incrustado",
      summary: `El SVG incluye ${metadata.length} bloques <metadata>. Pueden contener autor, programa de edición, fechas o datos RDF.`,
      recommendation: "La limpieza los elimina.",
      references: [{ field: "metadata", details: { total: metadata.length } }],
    });
  }

  const titles = elementsByLocalName(doc, "title");
  const descriptions = elementsByLocalName(doc, "desc");
  if (titles.length > 0 || descriptions.length > 0) {
    drafts.push({
      id: "general.svg.title-desc",
      category: "privacy",
      severity: "low",
      evidence: "direct",
      title: "Título o descripción internos",
      summary: `El SVG tiene ${titles.length} elementos <title> y ${descriptions.length} <desc>. No siempre son sensibles, pero pueden revelar nombres de capas, autores o contexto.`,
      references: [{ field: "title/desc", details: { titulos: titles.length, descripciones: descriptions.length } }],
    });
  }

  const comments = countCommentNodes(doc);
  if (comments > 0) {
    drafts.push({
      id: "general.svg.comments",
      category: "invisible-content",
      severity: "medium",
      evidence: "direct",
      title: "Comentarios XML",
      summary: `Hay ${comments} comentarios en el código del SVG. No se ven al mostrar el dibujo, pero permanecen en el archivo.`,
      recommendation: "La limpieza los elimina.",
      references: [{ field: "comentarios", details: { total: comments } }],
    });
  }

  const scripts = elementsByLocalName(doc, "script").length;
  if (scripts > 0) {
    drafts.push({
      id: "general.svg.scripts",
      category: "compatibility",
      severity: "high",
      evidence: "direct",
      title: "Scripts dentro del SVG",
      summary: `El SVG contiene ${scripts} elementos <script>. Un SVG con scripts puede ejecutar código al abrirse en algunos visores. No se ha ejecutado nada aquí.`,
      recommendation: "La limpieza de metadatos no elimina los scripts; considera no abrirlo en visores no confiables.",
      references: [{ field: "script", details: { total: scripts } }],
    });
  }

  let external = 0;
  for (const element of Array.from(doc.getElementsByTagName("*"))) {
    for (const attr of ["href", "xlink:href", "src"]) {
      const value = element.getAttribute(attr)?.trim() ?? "";
      if (/^https?:\/\//i.test(value)) {
        external += 1;
        break;
      }
    }
  }
  if (external > 0) {
    drafts.push({
      id: "general.svg.remote-resources",
      category: "privacy",
      severity: "low",
      evidence: "heuristic",
      title: "Referencias externas en el SVG",
      summary: `Hay ${external} elementos que apuntan a recursos externos. No se han descargado; al abrirlo podrían generar peticiones de red.`,
      references: [{ field: "recursos", details: { total: external } }],
    });
  }

  drafts.push(...textVisibilityFindings(textContentOf(doc.documentElement)));

  return {
    findings: finalizeFindings(drafts),
    warnings: scripts > 0 ? ["El SVG contiene scripts que no se ejecutan ni se eliminan en este módulo."] : [],
    limitations: [
      ...sharedTextLimitations(),
      "El análisis del SVG no interpreta filtros, máscaras ni datos codificados dentro de formas o rutas.",
    ],
  };
}

/* ---------- Limpieza ---------- */

export function cleanTextDocument(
  bytes: Uint8Array,
  kind: "text" | "markdown",
): FormatOperationResult {
  const { text, hadBom } = decodeUtf8(bytes);
  const details: string[] = [];
  let result = text;

  if (kind === "markdown") {
    const frontmatter = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(result);
    if (frontmatter) {
      result = result.slice(frontmatter[0].length);
      details.push("Se ha eliminado el bloque de metadatos YAML inicial.");
    }
    const beforeComments = countMatches(result, HTML_COMMENT_RE);
    if (beforeComments > 0) {
      result = result.replace(HTML_COMMENT_RE, "");
      details.push(`Se han eliminado ${beforeComments} comentarios HTML.`);
    }
  }

  const zeroWidth = countMatches(result, ZERO_WIDTH_RE);
  if (zeroWidth > 0) {
    result = result.replace(ZERO_WIDTH_RE, "");
    details.push(`Se han eliminado ${zeroWidth} caracteres invisibles de ancho cero.`);
  }

  if (kind === "text") {
    const controls = countMatches(result, CONTROL_RE);
    if (controls > 0) {
      result = result.replace(CONTROL_RE, "");
      details.push(`Se han eliminado ${controls} caracteres de control no imprimibles.`);
    }
    const hadCr = /\r/.test(result);
    if (hadCr) {
      result = result.replace(/\r\n?/g, "\n");
      details.push("Se han normalizado los saltos de línea a LF.");
    }
  }

  if (hadBom) details.push("Se ha quitado la marca BOM inicial.");
  if (details.length === 0) details.push("No se han encontrado metadatos ni caracteres invisibles que quitar.");
  details.push("El texto visible no se ha modificado.");

  const mime = kind === "markdown" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8";
  return {
    blob: blobFromBytes(encodeUtf8(result), mime),
    summary:
      kind === "markdown"
        ? "Copia nueva del Markdown sin frontmatter, comentarios HTML ni caracteres invisibles."
        : "Copia nueva del texto sin BOM, caracteres invisibles ni saltos de línea mezclados.",
    details,
  };
}

export function cleanHtmlDocument(bytes: Uint8Array): FormatOperationResult {
  const { text } = decodeUtf8(bytes);
  const doc = new DOMParser().parseFromString(text, "text/html");
  const removed: string[] = [];
  for (const meta of Array.from(doc.querySelectorAll("meta"))) {
    const name = metaNameOf(meta);
    if (name.length > 0 && isPrivacyMetaName(name)) {
      meta.remove();
      removed.push(name);
    }
  }
  const comments = removeCommentNodes(doc);
  const scripts = doc.querySelectorAll("script").length;
  const details: string[] = [];

  if (removed.length > 0) {
    details.push(`Se han eliminado ${removed.length} etiquetas <meta>: ${Array.from(new Set(removed)).join(", ")}.`);
  } else {
    details.push("No había etiquetas <meta> de autoría que eliminar.");
  }
  details.push(`Se han eliminado ${comments} comentarios HTML.`);
  if (scripts > 0) details.push(`Se conservan ${scripts} etiquetas <script>: esta limpieza no ejecuta ni elimina código.`);
  details.push("Se conserva el contenido visible; el código HTML puede reordenarse ligeramente al volver a escribirlo.");

  return {
    blob: new Blob([serializeHtmlDocument(doc)], { type: "text/html;charset=utf-8" }),
    summary: "Copia nueva del HTML sin etiquetas <meta> de autoría ni comentarios; los scripts y el contenido visible se mantienen.",
    details,
  };
}

export function cleanSvgDocument(bytes: Uint8Array): FormatOperationResult {
  const { text } = decodeUtf8(bytes);
  const doc = parseXml(text, "la imagen SVG");
  const metadata = elementsByLocalName(doc, "metadata");
  for (const element of metadata) element.parentNode?.removeChild(element);
  const comments = removeCommentNodes(doc);
  const scripts = elementsByLocalName(doc, "script").length;
  const details: string[] = [];

  details.push(
    metadata.length > 0
      ? `Se han eliminado ${metadata.length} bloques <metadata>.`
      : "No había bloques <metadata> que eliminar.",
  );
  details.push(`Se han eliminado ${comments} comentarios XML.`);
  if (scripts > 0) details.push(`Se conservan ${scripts} elementos <script>: esta limpieza no los elimina.`);
  details.push("El dibujo y sus elementos visuales se mantienen.");

  return {
    blob: new Blob([serializeXmlDocument(doc)], { type: "image/svg+xml;charset=utf-8" }),
    summary: "Copia nueva del SVG sin bloques <metadata> ni comentarios; el dibujo se mantiene.",
    details,
  };
}

/* ---------- Censura por patrón ---------- */

export function redactTextDocument(
  bytes: Uint8Array,
  kind: "text" | "markdown",
  compiled: CompiledRedaction,
): FormatOperationResult {
  const { text, hadBom } = decodeUtf8(bytes);
  const total = countRedactions(text, compiled);
  assertRedactionLimit(total);
  const redacted = total > 0 ? replaceAllLiteral(text, compiled) : text;
  const details: string[] = [];
  if (total > 0) {
    details.push(`Se han sustituido ${total} coincidencias por «${compiled.replacement}».`);
  } else {
    details.push("No se ha encontrado ninguna coincidencia; el texto queda igual.");
  }
  details.push("La sustitución se aplica solo al texto, no a nombres de archivo ni a otros datos externos.");

  const mime = kind === "markdown" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8";
  return {
    blob: blobFromBytes(encodeUtf8(hadBom ? `\uFEFF${redacted}` : redacted), mime),
    summary: total > 0 ? `Copia nueva con ${total} coincidencias sustituidas.` : "Copia nueva sin cambios: no había coincidencias.",
    details,
  };
}

export function redactHtmlDocument(bytes: Uint8Array, compiled: CompiledRedaction): FormatOperationResult {
  const { text } = decodeUtf8(bytes);
  const doc = new DOMParser().parseFromString(text, "text/html");
  const total = replaceTextNodes(doc, compiled);
  const details: string[] = [];
  if (total > 0) {
    details.push(`Se han sustituido ${total} coincidencias en nodos de texto visibles.`);
  } else {
    details.push("No se ha encontrado ninguna coincidencia en el texto visible.");
  }
  details.push("No se tocan atributos, etiquetas ni código de scripts.");
  details.push("El HTML se vuelve a escribir, así que el formato del código puede cambiar aunque el contenido visible se mantenga.");

  return {
    blob: new Blob([serializeHtmlDocument(doc)], { type: "text/html;charset=utf-8" }),
    summary: total > 0 ? `Copia nueva del HTML con ${total} coincidencias sustituidas en el texto.` : "Copia nueva del HTML sin coincidencias que sustituir.",
    details,
  };
}

export function redactSvgDocument(bytes: Uint8Array, compiled: CompiledRedaction): FormatOperationResult {
  const { text } = decodeUtf8(bytes);
  const doc = parseXml(text, "la imagen SVG");
  const total = replaceTextNodes(doc, compiled);
  const details: string[] = [];
  if (total > 0) {
    details.push(`Se han sustituido ${total} coincidencias en nodos de texto del SVG.`);
  } else {
    details.push("No se ha encontrado ninguna coincidencia en el texto del SVG.");
  }
  details.push("No se tocan atributos, rutas ni código de scripts.");
  details.push("El dibujo se conserva, pero el archivo se vuelve a escribir y puede cambiar el formato del código.");

  return {
    blob: new Blob([serializeXmlDocument(doc)], { type: "image/svg+xml;charset=utf-8" }),
    summary: total > 0 ? `Copia nueva del SVG con ${total} coincidencias sustituidas.` : "Copia nueva del SVG sin coincidencias que sustituir.",
    details,
  };
}

export function findingsSummary(findings: readonly AuditFinding[]): string {
  const relevant = findings.filter((finding) => finding.severity !== "info");
  return relevant.length === 0
    ? "No se han encontrado metadatos de autoría conocidos."
    : `Se han encontrado ${relevant.length} indicios o metadatos que conviene revisar.`;
}
