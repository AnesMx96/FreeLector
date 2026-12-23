import type { AuditFinding, FindingSeverity } from "./types";

export interface PlainFinding {
  title: string;
  summary: string;
  recommendation?: string;
}

export const SEVERITY_PLAIN: Record<FindingSeverity, string> = {
  critical: "Bloqueante",
  high: "Importante",
  medium: "A revisar",
  low: "Menor",
  info: "Informativo",
};

export const EVIDENCE_PLAIN: Record<AuditFinding["evidence"], string> = {
  direct: "Comprobado en el archivo",
  heuristic: "Indicio, no concluyente",
  unavailable: "No se pudo comprobar",
};

interface PlainRule {
  match: string | RegExp;
  title: string;
  summary: string;
  recommendation?: string;
}

// Traducciones para el usuario final. El título y el resumen técnicos originales
// siguen disponibles en el desplegable de detalle de cada hallazgo.
const RULES: readonly PlainRule[] = [
  {
    match: "MUPDF-CROSSCHECK-UNAVAILABLE",
    title: "No se pudo hacer la comprobación cruzada",
    summary: "Una segunda herramienta no pudo revisar el texto del PDF. El resto del análisis sí se completó, pero esta comprobación quedó incompleta.",
  },
  {
    match: "ANALYSIS-COVERAGE-LIMIT",
    title: "El análisis no llegó a revisar todas las páginas",
    summary: "Por tamaño o complejidad, algunas páginas quedaron fuera. Que no aparezca un problema en ellas no significa que no exista.",
    recommendation: "Prueba con una copia más pequeña o divide el documento antes de compartirlo.",
  },
  {
    match: "QPDF-STRUCTURE-UNAVAILABLE",
    title: "No se pudo inspeccionar toda la estructura interna",
    summary: "El lector de estructura no pudo leer una parte del archivo. Los resultados pueden estar incompletos.",
    recommendation: "Revisa el PDF con otra herramienta o una copia antes de darlo por bueno.",
  },
  {
    match: "QPDF-UNREACHABLE-OBJECTS",
    title: "El PDF guarda restos internos que ya no usa",
    summary: "Hay fragmentos internos que no enlazan con ninguna página visible. Pueden ser restos de ediciones anteriores; no prueba que contengan datos personales.",
    recommendation: "Limpia el archivo con «Limpieza a fondo» antes de compartirlo.",
  },
  {
    match: "QPDF-STRUCTURE-WARNINGS",
    title: "El PDF tiene pequeñas irregularidades internas",
    summary: "El analizador avisó de detalles en la estructura del archivo. No significa que sea peligroso, pero conviene crear una copia nueva antes de compartirlo.",
  },
  {
    match: "QPDF-ENCRYPTION-DICTIONARY",
    title: "El PDF está protegido con contraseña o permisos",
    summary: "El archivo declara cifrado o restricciones de uso. Los permisos de un PDF no son una barrera de seguridad fuerte; para editarlo necesitarás una copia desbloqueada autorizada.",
  },
  {
    match: "QPDF-EMPTY-OWNER-PASSWORD",
    title: "La protección actual del PDF es débil",
    summary: "El archivo se abre sin contraseña y sus permisos no impiden realmente copiar o modificar. No confíes en esos permisos como protección.",
    recommendation: "Si necesitas protegerlo de verdad, crea una copia cifrada con contraseña de apertura.",
  },
  {
    match: "QPDF-ACTION-DICTIONARIES",
    title: "El PDF incluye acciones automáticas o enlaces",
    summary: "Contiene elementos que pueden abrir enlaces, enviar formularios o ejecutar acciones al abrirlo. No se ha ejecutado nada durante el análisis.",
    recommendation: "Si no confías en quien envió el archivo, revísalo con cuidado antes de abrirlo en otros programas.",
  },
  {
    match: "QPDF-LEAK-STRUCTURE-CANDIDATES",
    title: "Puede haber datos sobre quién o con qué se creó",
    summary: "El archivo conserva estructuras donde suelen guardarse metadatos, miniaturas, identificadores o rutas del ordenador. Es lo primero que conviene quitar antes de compartirlo.",
    recommendation: "Usa «Quitar mis datos personales (metadatos)» y revisa después la copia.",
  },
  {
    match: "POLYGLOT-STRUCTURE-CANDIDATE",
    title: "El archivo tiene datos añadidos fuera de lo que se ve",
    summary: "Hay bytes o firmas que no forman parte de las páginas visibles. Puede ser un archivo combinado o información pegada al final.",
    recommendation: "Analiza una copia y evita abrirlo en programas poco fiables.",
  },
  {
    match: "PDF-MULTIPLE-EOF-MARKERS",
    title: "El PDF conserva más de un cierre interno",
    summary: "Puede indicar versiones anteriores guardadas dentro del mismo archivo. No prueba que haya datos ocultos, pero conviene dejar una sola versión limpia antes de compartirlo.",
    recommendation: "Reconstruye el PDF como una sola versión para descartar cambios antiguos.",
  },
  {
    match: "XOBJECT-RECURSION-CANDIDATE",
    title: "El PDF es muy complejo internamente",
    summary: "Tiene estructuras repetidas o muy anidadas que pueden hacer que algunos programas se bloqueen o consuman mucha memoria.",
    recommendation: "Evita abrirlo en visores poco fiables y aplánalo a imagen si no necesitas el texto.",
  },
  {
    match: "PDF-STRUCTURE-COMPLEXITY",
    title: "El PDF es muy grande o complejo por dentro",
    summary: "Tiene muchos objetos internos. El análisis terminó, pero conviene revisarlo con calma antes de convertirlo o compartirlo.",
  },
  {
    match: "QPDF-EMBEDDED-FILES",
    title: "El PDF lleva archivos adjuntos dentro",
    summary: "Hay archivos incrustados además de las páginas. No se ha abierto ninguno.",
    recommendation: "Revisa qué adjuntos son antes de compartirlo; puede que no quieras enviarlos.",
  },
  {
    match: "QPDF-XFA-PRESENCE",
    title: "Tiene un formulario interactivo complejo",
    summary: "El formulario usa una tecnología antigua (XFA). Algunos visores lo muestran de forma distinta y al editarlo puede romperse.",
    recommendation: "Si no necesitas rellenarlo, aplánalo a imagen para conservar solo su aspecto.",
  },
  {
    match: "QPDF-OCG-PRESENCE",
    title: "Tiene capas de contenido",
    summary: "El archivo incluye capas que se pueden mostrar u ocultar. No significa que estén ocultas ahora mismo.",
  },
  {
    match: "QPDF-SIGNATURE-OBJECTS",
    title: "Incluye una firma digital (sin verificar aquí)",
    summary: "Se han visto restos de firma, pero esta herramienta no comprueba si la firma es válida ni quién la hizo.",
    recommendation: "Si modificas el PDF, la firma original dejará de ser válida. Verifícala con una herramienta específica antes de confiar en ella.",
  },
  {
    match: "HIDDEN-OPTIONAL-CONTENT-GROUPS",
    title: "Hay capas configuradas como ocultas",
    summary: "Algunas capas de contenido no se muestran ahora mismo. Podrían contener texto o gráficos que no ves.",
    recommendation: "Aplanar el PDF las elimina y deja solo lo que se ve en pantalla.",
  },
  {
    match: /^PARSER-TEXT-DIFF/,
    title: "Dos lectores interpretan el texto de forma algo distinta",
    summary: "Puede deberse a espacios, ligaduras u orden de lectura. No es prueba de contenido oculto.",
  },
  {
    match: /^HIDDEN-TEXT-MODE3/,
    title: "Hay texto invisible en la página",
    summary: "El archivo pide dibujar texto sin pintarlo: se puede copiar o buscar aunque no se vea.",
    recommendation: "Aplana o censura la página para eliminarlo de la copia.",
  },
  {
    match: /^WHITE-FILL-TEXT/,
    title: "Hay texto pintado de blanco",
    summary: "Puede ser texto invisible sobre fondo blanco o simplemente parte del diseño. Compruébalo en la vista previa de la página.",
    recommendation: "Si no debe verse, aplana el PDF para convertirlo en una imagen fija.",
  },
  {
    match: /^RASTER-NO-CONTRAST/,
    title: "Hay texto que casi no se distingue en la página",
    summary: "Algunos fragmentos apenas contrastan con el fondo. Puede ser texto oculto o un efecto de diseño.",
    recommendation: "Aplana la copia si ese texto no debería estar ahí.",
  },
  {
    match: /^SUBPOINT-TEXT/,
    title: "Hay texto diminuto (menos de 1 punto)",
    summary: "Algunos fragmentos son tan pequeños que probablemente no se lean a simple vista.",
    recommendation: "Revisa la página ampliada antes de compartirla.",
  },
  {
    match: /^CROPBOX-TEXT/,
    title: "Hay texto fuera del área visible de la página",
    summary: "El PDF contiene texto colocado fuera de lo que muestran los visores. Puede quedar oculto ahí.",
    recommendation: "Aplanar la copia elimina lo que no se ve.",
  },
  {
    match: /^UNICODE-STEALTH/,
    title: "Hay caracteres invisibles o mezcla de alfabetos",
    summary: "El texto extraíble contiene caracteres que no se ven (ancho cero, controles de dirección…) o letras de alfabetos distintos. Puede ser normal en otros idiomas.",
    recommendation: "Si no esperas texto en otros idiomas, revisa la página y prueba a aplanarla.",
  },
  {
    match: /^ACTUALTEXT-MARKER/,
    title: "Hay texto alternativo para accesibilidad",
    summary: "El PDF guarda una capa de texto pensada para lectores de pantalla. Es habitual en documentos accesibles; no se ha comparado con el texto visible.",
  },
  {
    match: /^OCG-SCOPE/,
    title: "Hay contenido marcado por capas",
    summary: "Parte del contenido depende de capas que se pueden activar o desactivar. No se ha podido comprobar si está oculto ahora mismo.",
  },
  {
    match: "STRUCTURE-REVISION-LIMITATION",
    title: "No se pueden verificar firmas ni todo el historial",
    summary: "Esta inspección no certifica si una firma es auténtica ni recupera todas las versiones anteriores del archivo.",
  },
  {
    match: /^profile-/,
    title: "El PDF declara datos de autoría",
    summary: "El archivo guarda campos de identificación como autor, creador, productor o metadatos XMP. La copia limpia los quita del catálogo.",
  },
  {
    match: "unreferenced",
    title: "Objetos internos que ya no se usan",
    summary: "Quedan fragmentos internos de ediciones anteriores. La limpieza a fondo los descarta al reescribir el archivo.",
  },
  {
    match: "attachments",
    title: "Adjuntos detectados",
    summary: "El PDF tiene archivos incrustados además de las páginas. Revisa si quieres conservarlos.",
  },
  {
    match: "actions",
    title: "Acciones o JavaScript",
    summary: "Existen acciones automáticas que este saneado no elimina de forma exhaustiva. Revisa la copia antes de compartirla.",
  },
  {
    match: "revision-inventory",
    title: "Posibles versiones anteriores",
    summary: "Se han encontrado cierres de versión en el archivo. Pueden corresponder a revisiones guardadas dentro del mismo PDF.",
  },
  {
    match: "revision-orphans",
    title: "Restos de versiones anteriores",
    summary: "Hay objetos internos que ya no enlazan con las páginas actuales. La reconstrucción como versión única los descarta.",
  },
  {
    match: "PDF-A-REDACTION",
    title: "El PDF podría ser PDF/A y dejar de cumplirlo",
    summary: "Censurar o modificar un PDF/A puede invalidar su conformidad. Si necesitas conservarla, vuelve a validarlo con una herramienta especializada.",
  },
  {
    match: "LINEARIZE-ORPHANS",
    title: "Hay restos sin resolver y no conviene reconstruir aún",
    summary: "Antes de eliminar versiones antiguas hay que limpiar los objetos huérfanos. Prueba primero con «Limpieza a fondo».",
  },
  {
    match: "RASTERIZE-SIGNATURES",
    title: "No se puede aplanar: el PDF tiene firmas o formularios",
    summary: "Aplanar a imagen eliminaría la firma verificable o la estructura del formulario. Si solo quieres una imagen, exporta una copia desde otro programa o elimina antes la firma con autorización.",
  },
];

export function friendlyFinding(finding: AuditFinding): PlainFinding {
  const rule = RULES.find(item =>
    typeof item.match === "string" ? item.match === finding.id : item.match.test(finding.id));
  if (!rule) return { title: finding.title, summary: finding.summary, recommendation: finding.recommendation };
  return {
    title: rule.title,
    summary: rule.summary,
    recommendation: rule.recommendation ?? finding.recommendation,
  };
}

/** Etiqueta legible para identificadores de hallazgo usados en tablas y desgloses. */
export function friendlyFindingLabel(id: string): string {
  const found = friendlyFinding({
    id, category: "privacy", severity: "info", evidence: "direct",
    title: id, summary: "", references: [],
  });
  return found.title === id ? id : found.title;
}
