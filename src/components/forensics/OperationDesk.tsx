import { SaveButton } from "./SaveButton";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, Download, LoaderCircle, Undo2 } from "lucide-react";
import { checkCompatibility, getPdfToolModule } from "../../lib/forensics";
import type { AuditReport, PdfToolModule } from "../../lib/forensics/types";
import { EVIDENCE_PLAIN, friendlyFinding, friendlyFindingLabel } from "../../lib/forensics/plain-language";
import { createEncryptModule, createSteganographyModule, createWatermarkModule } from "../../lib/forensics/modules/marking";
import { createCertificateModule, createPrivacyScoreModule } from "../../lib/forensics/modules/verification";
import { fingerprint } from "../../lib/forensics/modules/verification/certificate";
import type { SanitizeOptions, SanitizePreview } from "../../lib/forensics/modules/sanitization";
import type { survivalMatrixModule } from "../../lib/forensics/modules/verification/survival-matrix";
import type { calculatePrivacyScore } from "../../lib/forensics/modules/verification";
import { AuditPagePreview, FindingCard } from "./ForensicsShared";

interface ToolDef {
  id: string;
  label: string;
  summary: string;
  what: string[];
  caveat: string;
  prepareLabel: string;
  applyLabel?: string;
  filenameSuffix: string;
  badge?: string;
}

type PhaseKey = "sanitization" | "marking" | "verification";

const toolsByPhase: Record<PhaseKey, readonly ToolDef[]> = {
  sanitization: [
    {
      id: "pdf.sanitize.profiles",
      label: "Quitar mis datos personales (metadatos)",
      summary: "Borra el nombre del autor, el programa con el que se creó y otra información que el PDF guarda sin que se vea.",
      what: [
        "Elimina autor, creador, productor y metadatos XMP del catálogo del PDF.",
        "Crea una copia nueva y deja intacto el original de tu biblioteca.",
        "No necesitas configurar nada: pulsa «Preparar copia sin metadatos».",
      ],
      caveat: "No garantiza anonimato completo: el texto visible, las imágenes o la fecha de modificación pueden seguir identificando a una persona.",
      prepareLabel: "Preparar copia sin metadatos",
      applyLabel: "Crear copia sin metadatos",
      filenameSuffix: "sin-metadatos",
      badge: "Empieza aquí",
    },
    {
      id: "pdf.sanitize.redact",
      label: "Tapar datos concretos del texto (censurar)",
      summary: "Cubre con negro un correo, un teléfono, un nombre o una zona de la página para que no se pueda leer ni copiar.",
      what: [
        "Busca un texto o un patrón en todas las páginas y lo tapa con negro.",
        "La copia se reconstruye desde los píxeles visibles: el texto tapado desaparece de verdad.",
        "Si el dato está dentro de una imagen escaneada, esta búsqueda no lo reconoce.",
      ],
      caveat: "La búsqueda solo lee texto seleccionable, no imágenes ni documentos escaneados. Revisa siempre la página en la vista previa.",
      prepareLabel: "Preparar vista previa censurada",
      applyLabel: "Crear copia censurada",
      filenameSuffix: "censurado",
    },
    {
      id: "pdf.sanitize.deep-clean",
      label: "Limpieza a fondo del archivo",
      summary: "Reescribe el PDF para descartar restos internos de ediciones anteriores y reorganizar su estructura.",
      what: [
        "Descarta objetos que ya no se usan y vuelve a escribir el archivo con qpdf.",
        "Útil después de quitar metadatos si quieres una copia más limpia y ligera.",
        "No necesitas configurar nada.",
      ],
      caveat: "Puede conservar la fecha de modificación y datos secundarios. No elimina de forma exhaustiva acciones, JavaScript ni adjuntos.",
      prepareLabel: "Preparar copia limpia",
      applyLabel: "Crear copia limpia",
      filenameSuffix: "limpio",
    },
    {
      id: "pdf.sanitize.rasterize",
      label: "Aplanar todo el PDF (quitar texto y capas)",
      summary: "Convierte cada página en una imagen fija. Desaparecen texto seleccionable, capas ocultas, enlaces y formularios.",
      what: [
        "El resultado se ve igual que el original, pero es una imagen.",
        "Elimina capas ocultas y contenido que no se ve en pantalla.",
        "No se puede usar si el PDF tiene firmas digitales o formularios interactivos.",
      ],
      caveat: "Pierdes el texto seleccionable y la búsqueda. Si el PDF tiene firma o formulario, la herramienta se bloquea para no destruirla.",
      prepareLabel: "Preparar copia aplanada",
      applyLabel: "Crear copia aplanada",
      filenameSuffix: "aplanado",
    },
    {
      id: "pdf.sanitize.revisions",
      label: "Eliminar versiones anteriores guardadas",
      summary: "Reconstruye el PDF como una sola versión limpia para descartar cambios antiguos que sigan dentro del archivo.",
      what: [
        "Comprueba si hay cierres de versión anteriores dentro del PDF.",
        "Reescribe el archivo como una única versión optimizada.",
        "Si detecta objetos huérfanos sin resolver, bloquea la operación por seguridad.",
      ],
      caveat: "No recupera versiones históricas borradas ni garantiza que todas las revisiones se puedan reconstruir.",
      prepareLabel: "Preparar versión única",
      applyLabel: "Crear versión única",
      filenameSuffix: "version-unica",
    },
  ],
  marking: [
    {
      id: "pdf.mark.watermark",
      label: "Poner una marca de agua visible",
      summary: "Añade un texto como «Copia de lectura» o «Confidencial» sobre una página de la copia.",
      what: [
        "Escribe el texto y elige en qué página quieres que aparezca.",
        "Se coloca en el centro de la página, en gris.",
        "Opcionalmente puedes añadir una clave local para generar una etiqueta reproducible.",
      ],
      caveat: "La marca se puede tapar o quitar con otro programa. No sirve como prueba de autoría.",
      prepareLabel: "Ver dónde quedará la marca",
      applyLabel: "Crear copia con marca",
      filenameSuffix: "marca",
    },
    {
      id: "pdf.mark.encrypt",
      label: "Proteger con contraseña",
      summary: "Pide una contraseña para abrir el PDF y decide si se puede imprimir, copiar o modificar.",
      what: [
        "Cifra la copia con AES-256.",
        "Escribe una contraseña de apertura y elige qué permisos quieres dejar.",
        "El original de tu biblioteca no se toca.",
      ],
      caveat: "Cifrar no demuestra quién creó el archivo ni equivale a firmarlo. Algunos visores ignoran los permisos.",
      prepareLabel: "Preparar copia protegida",
      applyLabel: "Crear copia protegida",
      filenameSuffix: "protegido",
      badge: "Útil para enviar",
    },
    {
      id: "pdf.mark.steganography",
      label: "Ocultar o detectar un mensaje en una imagen",
      summary: "Analiza una imagen del PDF o guarda un mensaje secreto en sus píxeles.",
      what: [
        "Déjalo vacío para solo analizar si la imagen muestra indicios raros.",
        "Escribe un mensaje corto (máximo 256 bytes) para intentar ocultarlo en una imagen.",
        "Solo funciona con imágenes compatibles pequeñas.",
      ],
      caveat: "El análisis es solo un indicio: puede dar falsos positivos y negativos. No sirve para probar que alguien ocultó algo.",
      prepareLabel: "Preparar análisis de imagen",
      applyLabel: "Crear copia con mensaje",
      filenameSuffix: "lsb",
      badge: "Avanzado",
    },
  ],
  verification: [
    {
      id: "pdf.verify.privacy-score",
      label: "Ver cuánto expone mi PDF",
      summary: "Obtén una nota de 0 a 100 y una lista de lo que conviene limpiar antes de compartirlo.",
      what: [
        "Parte de los hallazgos del análisis de la fase 1.",
        "Resta puntos según lo que el archivo deja ver (metadatos, contenido oculto, etc.).",
        "Es una orientación sencilla, no un dictamen pericial.",
      ],
      caveat: "Una puntuación alta no demuestra anonimato. No se puede ver lo que el análisis no llegó a revisar.",
      prepareLabel: "Calcular mi puntuación",
      filenameSuffix: "puntuacion",
    },
    {
      id: "pdf.verify.certificate",
      label: "Crear un justificante con huellas del archivo",
      summary: "Genera un archivo JSON con la huella SHA-256 del original y, si existe, de la copia en memoria.",
      what: [
        "Guarda la huella digital de los bytes del original y de la copia.",
        "Sirve para comprobar más adelante que un archivo no ha cambiado.",
        "Opcionalmente se puede firmar con una clave local en el apartado avanzado.",
      ],
      caveat: "La huella identifica unos bytes, no a un autor. No es una firma notarial ni un sello de tiempo.",
      prepareLabel: "Preparar justificante",
      applyLabel: "Crear justificante JSON",
      filenameSuffix: "justificante",
    },
    {
      id: "pdf.verify.survival-matrix",
      label: "Comprobar qué datos sobreviven al reenviar o imprimir",
      summary: "Mide si el título interno y el aspecto de la página se conservan al guardar, imprimir, aplanar u optimizar el PDF.",
      what: [
        "Prueba con motores reales, no imagina el resultado.",
        "Compara la imagen y el título interno antes y después de cada cambio.",
        "Si algo no se puede medir, lo indica como «no se pudo comprobar».",
      ],
      caveat: "Es una prueba de laboratorio: solo admite PDFs de una página, de menos de 2 MB, sin cifrado ni avisos de estructura.",
      prepareLabel: "Medir resistencia",
      filenameSuffix: "resistencia",
      badge: "Laboratorio",
    },
  ],
};

const REDACT_PRESETS = [
  { id: "literal", label: "Un texto exacto (nombre, dirección, frase…)" },
  { id: "email", label: "Correos electrónicos", pattern: "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}" },
  { id: "phone", label: "Teléfonos (9 cifras o +34)", pattern: "(?:\\+34[\\s.-]?)?[6789](?:[\\s.-]?\\d{2}){4}" },
  { id: "dni", label: "DNI o NIE", pattern: "\\b(?:\\d{8}[A-Za-z]|[XYZxyz]\\d{7}[A-Za-z])\\b" },
  { id: "iban", label: "Cuentas bancarias (IBAN)", pattern: "\\b[A-Z]{2}\\d{2}(?:[\\s-]?[A-Z0-9]){10,30}\\b" },
  { id: "region", label: "Una zona de la página (recuadro)" },
  { id: "regex", label: "Patrón avanzado (expresión regular)" },
] as const;
type RedactPreset = (typeof REDACT_PRESETS)[number]["id"];

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface Artifact { blob: Blob; report: AuditReport; name: string }
type Tool = PdfToolModule<unknown, unknown, unknown>;
interface Session {
  module: Tool;
  context: { analysis: unknown; selectedPage: number; options: SanitizeOptions; signal: AbortSignal };
  preview: unknown;
}
interface Props {
  phase: PhaseKey; file: File; source: AuditReport; critical: string[];
  onCritical: (titles: string[]) => void; lastPdf: Artifact | null; onLastPdf: (result: Artifact | null) => void;
  initialTool?: string;
}

function Field({ id, label, help, children }: { id: string; label: string; help: string; children: ReactNode }) {
  return <div className="operation-field">
    <label className="field-caption" htmlFor={id}>{label}</label>
    {children}
    <small className="field-help">{help}</small>
  </div>;
}

function CheckField({ id, name, label, help, defaultChecked }: {
  id: string; name: string; label: string; help: string; defaultChecked?: boolean;
}) {
  return <div className="operation-check-wrap">
    <div className="operation-check">
      <input id={id} type="checkbox" name={name} defaultChecked={defaultChecked} />
      <label htmlFor={id}>{label}</label>
    </div>
    <small className="field-help">{help}</small>
  </div>;
}

function criticalTitles(report: AuditReport) {
  return report.findings
    .filter(finding => finding.severity === "critical")
    .map(finding => friendlyFinding(finding).title);
}

function friendlyError(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  const clean = raw.replace(/^Error:\s*/i, "").trim();
  if (/No hay páginas o regiones que aplicar/i.test(clean)) {
    return "No se encontró el texto indicado en ninguna página. Prueba con otro texto, otro patrón o elige una zona manual.";
  }
  if (/Región normalizada fuera de página/i.test(clean)) {
    return "La zona indicada se sale de la página. Revisa que izquierda + ancho y arriba + alto no superen el 100 %.";
  }
  if (/Failed to fetch dynamically imported module|Importing a module script failed/i.test(clean)) {
    return "No se pudo cargar el motor de esta herramienta. Recarga la página e inténtalo de nuevo.";
  }
  return clean || "Ocurrió un problema inesperado. Inténtalo de nuevo.";
}

function copySummary(id: string, copy: SanitizePreview) {
  if (id.endsWith(".redact")) {
    const count = copy.regions.length;
    return `Se taparán ${count} ${count === 1 ? "zona" : "zonas"} de texto en la copia. Las partes tapadas desaparecen del archivo.`;
  }
  if (id.endsWith(".rasterize")) {
    return "Todas las páginas se han convertido en imagen fija en la copia. El original conserva su texto seleccionable.";
  }
  if (id.endsWith(".profiles")) {
    return "La copia de prueba ya no incluye los campos de autoría y metadatos del catálogo. Comprueba la página para ver que el aspecto no cambia.";
  }
  if (id.endsWith(".deep-clean")) {
    return "La copia de prueba está reescrita y sin los objetos internos que ya no se usaban.";
  }
  if (id.endsWith(".revisions")) {
    return "La copia de prueba está reconstruida como una sola versión del PDF.";
  }
  return "Aquí tienes la copia de prueba. Todavía no se ha descargado nada.";
}

export default function OperationDesk({ phase, file, source, critical, onCritical, lastPdf, onLastPdf, initialTool }: Props) {
  const tools = toolsByPhase[phase];
  const initialId = tools.find(tool => tool.id === initialTool)?.id ?? tools[0].id;
  const [id, setId] = useState<string>(initialId);
  // La descarga pertenece solo a esta tarea. El justificante puede consultar el último PDF.
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [report, setReport] = useState<AuditReport | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const [viewPage, setViewPage] = useState(1);
  const [redactPreset, setRedactPreset] = useState<RedactPreset>("literal");
  const [redactLiteral, setRedactLiteral] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const tool = tools.find(item => item.id === id) ?? tools[0];
  const reasons = [...new Set([...critical, ...criticalTitles(source), ...(report ? criticalTitles(report) : [])])];
  function invalidate() {
    active.current?.abort();
    setArtifact(null);
    setSession(null);
    setReport(null);
    setError("");
    setViewPage(1);
  }

  function chooseTool(nextId: string) {
    if (nextId === id) return;
    setId(nextId);
    setPage(1);
    setRedactPreset("literal");
    setRedactLiteral("");
    invalidate();
  }

  async function prepare() {
    if (!form.current || busy) return;
    invalidate();
    const data = new FormData(form.current);
    const field = (name: string) => String(data.get(name) ?? "").trim();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      let module: Tool | undefined = getPdfToolModule(id);
      const options: SanitizeOptions = {};
      if (id.endsWith(".redact")) {
        if (redactPreset === "literal") {
          if (!redactLiteral.trim()) throw new Error("Escribe el texto exacto que quieres ocultar.");
          options.pattern = escapeRegex(redactLiteral.trim());
          options.ignoreCase = true;
        } else if (redactPreset === "region") {
          const x = Number(field("x")) / 100;
          const y = Number(field("y")) / 100;
          const width = Number(field("width")) / 100;
          const height = Number(field("height")) / 100;
          if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
            throw new Error("Rellena el ancho y el alto de la zona con un valor mayor que 0.");
          }
          options.pattern = "";
          options.regions = [{ page, x, y, width, height }];
        } else if (redactPreset === "regex") {
          const pattern = field("regex");
          if (!pattern) throw new Error("Escribe el patrón que quieres buscar.");
          options.pattern = pattern;
          options.ignoreCase = data.has("ignoreCase");
        } else {
          const preset = REDACT_PRESETS.find(item => item.id === redactPreset);
          options.pattern = preset && "pattern" in preset ? preset.pattern : "";
          options.ignoreCase = true;
        }
      } else if (id.endsWith(".watermark")) {
        const text = field("text") || "Copia de lectura";
        const key = field("key") ? await crypto.subtle.importKey("raw", new TextEncoder().encode(field("key")),
          { name: "HMAC", hash: "SHA-256" }, false, ["sign"]) : undefined;
        module = createWatermarkModule({ text, key });
      } else if (id.endsWith(".encrypt")) {
        const userPassword = String(data.get("user") ?? "");
        const ownerInput = String(data.get("owner") ?? "");
        if (!userPassword && !ownerInput) throw new Error("Escribe una contraseña para abrir la copia protegida.");
        module = createEncryptModule({ ownerPassword: ownerInput || userPassword, userPassword,
          permissions: { print: data.has("print") ? "full" : "none", extract: data.has("extract"), modify: data.has("modify") ? "all" : "none" } });
      } else if (id.endsWith(".steganography")) {
        module = createSteganographyModule({ objectRef: field("ref") || undefined, message: String(data.get("message") ?? "") });
      } else if (id.endsWith(".privacy-score")) module = createPrivacyScoreModule(source);
      else if (id.endsWith(".certificate")) {
        const pk = data.get("signingKey");
        let signingKey: CryptoKey | undefined;
        if (pk instanceof File && pk.size) {
          try {
            signingKey = await crypto.subtle.importKey("jwk", JSON.parse(await pk.text()),
              { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
          } catch {
            throw new Error("La clave local no es un archivo JWK válido de tipo ECDSA P-256. Puedes dejar el campo vacío para crear el justificante sin firma.");
          }
        }
        module = createCertificateModule({ signingKey, result: lastPdf?.blob, reports: lastPdf ? [source, lastPdf.report] : [source] });
      }
      if (!module) throw new Error("Falta el motor registrado para esta herramienta.");
      const analysis = await module.analyze(file, controller.signal);
      const context = { analysis, selectedPage: page, options, signal: controller.signal };
      const audit = await module.report(file, context);
      controller.signal.throwIfAborted();
      onCritical(criticalTitles(audit));
      setReport(audit);
      const preview = await module.preview(file, context);
      controller.signal.throwIfAborted();
      setSession({ module, context, preview });
      setViewPage(page);
    } catch (e) {
      if (!controller.signal.aborted) setError(friendlyError(e));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  async function apply() {
    if (!session || busy || reasons.length) return;
    const controller = new AbortController();
    active.current = controller;
    setError("");
    setBusy(true);
    try {
      const { module } = session;
      const context = { ...session.context, signal: controller.signal };
      const rules = checkCompatibility({ operation: "apply", inputSha256: (await fingerprint(file)).sha256, analyzedSha256: source.input.sha256 });
      if (rules.length) throw new Error(rules[0].message);
      controller.signal.throwIfAborted();
      const blob = await module.apply(file, context);
      controller.signal.throwIfAborted();
      if (!(blob instanceof Blob) || !blob.size) throw new Error("El motor no devolvió un archivo.");
      const audit = await module.report(file, context);
      context.signal.throwIfAborted();
      setReport(audit);
      setSession(null);
      onCritical(criticalTitles(audit));
      if (!criticalTitles(audit).length) {
        const isJson = blob.type.includes("json");
        const base = file.name.replace(/\.pdf$/i, "");
        const result = {
          blob, report: audit,
          name: `${base}-${tool.filenameSuffix}-${audit.operationId.slice(0, 6)}${isJson ? ".json" : ".pdf"}`,
        };
        setArtifact(result);
        if (!isJson) onLastPdf(result);
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(friendlyError(e));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  const copy = session?.module.id.startsWith("pdf.sanitize.") ? session.preview as SanitizePreview : undefined;
  const pageCount = (session?.context.analysis as { pageCount?: number } | undefined)?.pageCount ?? 1;
  const isServerJson = artifact?.blob.type.includes("json");
  const stegoNoPayload = id.endsWith(".steganography") && (session?.preview as { payloadBytes?: number } | undefined)?.payloadBytes === 0;
  const canApply = Boolean(session && session.module.mode === "write" && !stegoNoPayload);

  return <section className="operation-desk">
    <header className="operation-intro">
      <p className="operation-kicker">Mesa de operaciones</p>
      <h3>¿Qué quieres hacer con tu PDF?</h3>
      <p>Elige una tarea en lenguaje sencillo. No hace falta saber nada técnico: cada opción explica qué hace, qué no garantiza y te deja revisar una vista previa antes de descargar. El original de tu biblioteca nunca se modifica.</p>
    </header>

    {reasons.length > 0 && <div className="operation-block" role="alert">
      <strong>La descarga de la copia está bloqueada</strong>
      <p>El análisis detectó un problema crítico que conviene resolver antes de compartir el archivo:</p>
      <ul>{reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
      <p>Puedes revisar la vista previa. La creación y la descarga de la copia están bloqueadas.</p>
    </div>}

    <div className="operation-step-head"><span className="operation-step">1</span><h4>Elige qué quieres conseguir</h4></div>
    <div className="operation-tool-picker" role="radiogroup" aria-label="Tareas disponibles">
      {tools.map((item, index) => <label key={item.id} className={`operation-tool-option${item.id === id ? " active" : ""}`}>
        <input type="radio" name="operation-tool" value={item.id} checked={item.id === id} onChange={() => chooseTool(item.id)} />
        <span className="operation-tool-index" aria-hidden>{String(index + 1).padStart(2, "0")}</span>
        <span className="operation-tool-copy">
          <strong>{item.label}{item.badge && <span className="operation-badge">{item.badge}</span>}</strong>
          <span>{item.summary}</span>
        </span>
      </label>)}
    </div>

    <div className="operation-guide">
      <div className="operation-guide-head">
        <h4>{tool.label}</h4>
        {tool.badge && <span className="operation-badge">{tool.badge}</span>}
      </div>
      <p>{tool.summary}</p>
      <div className="operation-facts">
        <div>
          <strong>Qué hace exactamente</strong>
          <ul>{tool.what.map(line => <li key={line}>{line}</li>)}</ul>
        </div>
        <div className="operation-caveat">
          <strong>Ten en cuenta</strong>
          <p>{tool.caveat}</p>
        </div>
      </div>
    </div>

    <form key={id} ref={form} className="operation-form" onChange={invalidate} onSubmit={event => { event.preventDefault(); void prepare(); }}>
      <fieldset disabled={busy}>
        <legend><span className="operation-step">2</span> Configura y prepara la vista previa</legend>

        {id.endsWith(".redact") && <>
          <Field id="op-redact-kind" label="¿Qué quieres ocultar?" help="La búsqueda se hace en el texto seleccionable de todas las páginas. No lee el texto que está dentro de una imagen o escaneo.">
            <select id="op-redact-kind" value={redactPreset} onChange={event => { setRedactPreset(event.target.value as RedactPreset); invalidate(); }}>
              {REDACT_PRESETS.map(preset => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
            </select>
          </Field>
          {redactPreset === "literal" && <Field id="op-literal" label="Texto exacto que quieres ocultar" help="Escríbelo tal como aparece en el PDF. No importan las mayúsculas ni las tildes mal puestas: se busca el texto literal.">
            <input id="op-literal" value={redactLiteral} onChange={event => setRedactLiteral(event.target.value)} maxLength={200} placeholder="Ej.: Ana García López" />
          </Field>}
          {redactPreset === "regex" && <>
            <Field id="op-regex" label="Patrón (expresión regular)" help="Para usuarios avanzados. Ejemplo: correo|teléfono. Se aplica al texto extraíble de cada página.">
              <input id="op-regex" name="regex" maxLength={512} placeholder="correo|teléfono|NIF" />
            </Field>
            <CheckField id="op-ignore-case" name="ignoreCase" label="Ignorar mayúsculas y minúsculas" help="Si lo marcas, «ANA» y «ana» se consideran el mismo texto." defaultChecked />
          </>}
          {redactPreset === "region" && <>
            <Field id="op-page" label="Página de la zona" help="Empieza a contar desde 1. Puedes repetir la operación con otra página si lo necesitas.">
              <input id="op-page" type="number" min="1" value={page} required onChange={event => setPage(Number(event.target.value))} />
            </Field>
            {(["x", "y", "width", "height"] as const).map((key, index) => <Field key={key} id={`op-${key}`}
              label={["Desde el borde izquierdo (%)", "Desde el borde superior (%)", "Ancho de la zona (%)", "Alto de la zona (%)"][index]}
              help={index < 2 ? "Distancia desde esa esquina, en porcentaje del ancho o alto de la página." : "Tamaño de la zona en porcentaje de la página."}>
              <input id={`op-${key}`} name={key} type="number" min="0" max="100" step="1" defaultValue={index < 2 ? 0 : 10} />
            </Field>)}
            <p className="operation-inline-note">Los porcentajes se miden desde la esquina superior izquierda. Ejemplo: izquierda 10, arriba 20, ancho 40 y alto 10 tapa una franja horizontal. Revisa el resultado en la vista previa antes de descargar.</p>
          </>}
          {(redactPreset === "email" || redactPreset === "phone" || redactPreset === "dni" || redactPreset === "iban") &&
            <p className="operation-inline-note">Se buscará este tipo de dato en el texto de todas las páginas. Después podrás ver la copia censurada antes de descargarla.</p>}
        </>}

        {id.endsWith(".watermark") && <>
          <Field id="op-page" label="Página donde poner la marca" help="Empieza a contar desde 1. La marca se coloca en el centro de esa página.">
            <input id="op-page" type="number" min="1" value={page} required onChange={event => setPage(Number(event.target.value))} />
          </Field>
          <Field id="op-wm-text" label="Texto visible de la marca" help="Aparecerá en gris sobre la página, por ejemplo «Copia de lectura», «Confidencial» o tu nombre.">
            <input id="op-wm-text" name="text" defaultValue="Copia de lectura" maxLength={60} required />
          </Field>
          <details className="operation-advanced">
            <summary>Opciones avanzadas (normalmente no hace falta cambiar nada)</summary>
            <Field id="op-wm-key" label="Clave secreta local para una etiqueta (opcional)" help="Si escribes una frase secreta, la marca incluirá un código HMAC reproducible. No se envía a ningún servidor. Si la dejas vacía, solo se pone el texto visible.">
              <input id="op-wm-key" name="key" type="password" autoComplete="off" />
            </Field>
          </details>
        </>}

        {id.endsWith(".steganography") && <>
          <Field id="op-message" label="Mensaje que quieres ocultar (opcional)" help="Máximo 256 bytes (unos 250 caracteres). Si lo dejas vacío, la herramienta solo analiza la imagen para ver si muestra indicios raros.">
            <input id="op-message" name="message" placeholder="Déjalo vacío para solo analizar" />
          </Field>
          <details className="operation-advanced">
            <summary>Opciones avanzadas (normalmente no hace falta cambiar nada)</summary>
            <Field id="op-ref" label="Imagen concreta del PDF (opcional)" help="Referencia interna de la imagen, por ejemplo «6 0 R». Déjalo vacío para que la herramienta elija automáticamente la primera imagen compatible.">
              <input id="op-ref" name="ref" placeholder="6 0 R" />
            </Field>
          </details>
        </>}

        {id.endsWith(".encrypt") && <>
          <Field id="op-user" label="Contraseña para abrir el documento" help="Quien reciba el PDF necesitará esta contraseña para abrirlo. Cuanto más larga y variada, mejor.">
            <input id="op-user" name="user" type="password" required autoComplete="new-password" />
          </Field>
          <CheckField id="op-print" name="print" label="Permitir imprimir" help="Si lo desmarcas, la copia pedirá que no se imprima. Algunos visores pueden ignorar esta restricción." defaultChecked />
          <CheckField id="op-extract" name="extract" label="Permitir copiar texto e imágenes" help="Si lo desmarcas, se pedirá bloquear la selección y copia de contenido." defaultChecked />
          <CheckField id="op-modify" name="modify" label="Permitir modificar el documento" help="Si lo desmarcas, se pedirá bloquear la edición del PDF." />
          <details className="operation-advanced">
            <summary>Opciones avanzadas (normalmente no hace falta cambiar nada)</summary>
            <Field id="op-owner" label="Contraseña de propietario distinta (opcional)" help="Controla los permisos y permite cambiarlos después. Si la dejas vacía, se usará la misma contraseña de apertura.">
              <input id="op-owner" name="owner" type="password" autoComplete="new-password" />
            </Field>
          </details>
        </>}

        {id.endsWith(".certificate") && <>
          <p className="operation-no-config">Se incluirá la huella del original{lastPdf && <> y la de la última copia creada, <code>{lastPdf.name}</code></>}.</p>
          <details className="operation-advanced">
            <summary>Opciones avanzadas: firmar el justificante con una clave local</summary>
            <Field id="op-signing-key" label="Archivo de clave privada JWK P-256 (opcional)" help="Archivo JSON con una clave privada guardada en tu equipo. Si lo aportas, el justificante incluirá una firma ECDSA. Si no, se entregará sin firma y así se indicará.">
              <input id="op-signing-key" type="file" name="signingKey" accept=".json,.jwk" />
            </Field>
          </details>
        </>}

        {!id.endsWith(".redact") && !id.endsWith(".watermark") && !id.endsWith(".steganography") && !id.endsWith(".encrypt") && !id.endsWith(".certificate") &&
          <p className="operation-no-config">No necesitas configurar nada: esta herramienta funciona con valores recomendados y seguros.</p>}

      </fieldset>
      <div className="operation-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy && !session ? <><LoaderCircle className="spin" size={16} aria-hidden />Preparando vista previa…</> : tool.prepareLabel}
        </button>
        {busy && <button type="button" className="btn btn-ghost" onClick={() => active.current?.abort()}>Cancelar</button>}
      </div>
    </form>

    {error && <div className="operation-error" role="alert">
      <strong>No se pudo completar la operación</strong>
      <p>{error}</p>
    </div>}

    {session && <section className="operation-card operation-preview-card">
      <div className="operation-step-head"><span className="operation-step">3</span><h4>Revisa la vista previa</h4></div>
      <p>Todavía no se ha descargado nada ni se ha modificado el original. Comprueba que el resultado es el que quieres.</p>
      {copy ? <>
        {pageCount > 1 && <Field id="op-view-page" label="Página de la copia que quieres ver" help="Cambia de página para revisar cómo queda la copia antes de descargarla.">
          <input id="op-view-page" type="number" value={viewPage} min="1" max={pageCount}
            onChange={event => setViewPage(Number(event.target.value))} />
        </Field>}
        <p className="operation-preview-summary">{copySummary(id, copy)}</p>
        <AuditPagePreview blob={copy.blob} pageNumber={Math.min(Math.max(1, viewPage), pageCount)} glyphBoxes={[]} heatmapRects={[]} />
        <details className="operation-technical">
          <summary>Datos técnicos de esta vista previa</summary>
          <p>Huella SHA-256 de la copia de prueba:</p>
          <code>{copy.sha256}</code>
        </details>
      </> : <PreviewData id={id} value={session.preview} />}
      {canApply && !reasons.length && <p className="operation-fineprint">
        {id.endsWith(".certificate") ? "Crea el justificante para poder descargarlo." : "Pulsa «" + tool.applyLabel + "» para habilitar la descarga."}
      </p>}
      {canApply && <div className="operation-actions">
        <button type="button" className="btn btn-primary" disabled={busy || reasons.length > 0} onClick={() => void apply()}>
          {busy ? <><LoaderCircle className="spin" size={16} aria-hidden />Creando copia…</> : tool.applyLabel ?? "Crear copia nueva"}
        </button>
      </div>}
      {session.module.mode === "read-only" && <p className="operation-fineprint">Esta herramienta solo analiza el archivo: no modifica nada ni descarga ninguna copia.</p>}
      {id.endsWith(".steganography") && stegoNoPayload && <p className="operation-fineprint">Modo análisis: no has escrito un mensaje, así que no hay ninguna copia que crear. Escribe un mensaje si quieres ocultarlo en una imagen.</p>}
    </section>}

    {artifact && <section className="operation-card operation-success-card" aria-live="polite">
      <div className="operation-success-head">
        <CheckCircle2 size={22} aria-hidden />
        <div>
          <h4>{isServerJson ? "Justificante listo" : "¡Copia lista!"}</h4>
          <p>{isServerJson ? "El justificante se ha creado en memoria. El original de tu biblioteca sigue intacto." : "La copia nueva está lista en memoria. El archivo original de tu biblioteca sigue intacto."}</p>
        </div>
      </div>
      <p className="operation-file-name"><code>{artifact.name}</code></p>
      <div className="operation-actions">
        <SaveButton autoFocus key={artifact.name} className="btn btn-primary" disabled={busy || !!reasons.length} name={artifact.name} payload={artifact.blob}>
          <Download size={16} aria-hidden />{isServerJson ? "Descargar justificante" : "Descargar copia"}
        </SaveButton>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { if (!isServerJson) onLastPdf(null); invalidate(); }}>
          <Undo2 size={16} aria-hidden />Deshacer y volver al original
        </button>
      </div>
      <p className="operation-fineprint">Elige dónde guardar la copia en tu equipo. No se envía a ningún servidor.</p>
    </section>}

    {report && <details className="operation-technical operation-report">
      <summary>Informe técnico de la operación (para especialistas)</summary>
      <p>Registro de lo que el motor observó y de lo que no pudo verificar. Motor: {report.engine.name} · {report.engine.version}.</p>
      {report.findings.map(finding => <FindingCard key={finding.id} finding={finding} />)}
      {[...report.limitations, ...report.warnings].map((line, index) => <p key={index}>{line}</p>)}
      <SaveButton key={report.operationId} className="btn btn-ghost" name={"informe-" + report.operationId + ".json"}
        payload={() => new Blob([JSON.stringify({ ...report,
        exportBlockReasons: reasons, sourceOperation: source.operationId,
        evidenceLegend: { direct: "Comprobado en el archivo", heuristic: "Indicio, no concluyente", unavailable: "No se pudo comprobar" } }, null, 2)],
        { type: "application/json" })}>
        Exportar informe JSON
      </SaveButton>
    </details>}
  </section>;
}

const OPERATION_NAMES: Record<string, string> = {
  "re-guardado": "Se vuelve a guardar con otro programa",
  "render": "Se imprime o se convierte en imagen",
  "rasterizado": "Se aplana a imagen fija",
  "linearización": "Se optimiza para abrir rápido en la web",
};

const CELL_STATUS: Record<string, string> = {
  conservado: "Se mantiene",
  perdido: "Se pierde",
  unavailable: "No se pudo comprobar",
};

function PreviewData({ id, value }: { id: string; value: unknown }) {
  if (id.endsWith(".survival-matrix")) {
    const matrix = value as Awaited<ReturnType<typeof survivalMatrixModule.analyze>>;
    const allUnavailable = matrix.rows.every(row => row.cells.every(cell => cell.status === "unavailable"));
    return <div className="preview-data">
      {allUnavailable && <div className="operation-note-box" role="status">
        <strong>No se pudo medir este PDF</strong>
        <p>Esta prueba de laboratorio necesita un PDF de una sola página, de menos de 2 MB, sin cifrado ni avisos de estructura. El motivo concreto aparece en cada fila.</p>
      </div>}
      <table className="operation-result-table">
        <caption>¿Qué sobrevive a cada cambio?</caption>
        <thead><tr><th>Si el PDF…</th><th>Aspecto de la página</th><th>Título interno</th></tr></thead>
        <tbody>{matrix.rows.map(row => <tr key={row.operation}>
          <th scope="row">{OPERATION_NAMES[row.operation] ?? row.operation}<small>Medido con {row.engine} {row.version}</small></th>
          {row.cells.map(cell => <td key={cell.property}>
            <span className={`preview-cell status-${cell.status}`}>{CELL_STATUS[cell.status] ?? cell.status}</span>
            <small>{EVIDENCE_PLAIN[cell.evidence]} · {cell.detail}</small>
          </td>)}
        </tr>)}</tbody>
      </table>
      <details className="operation-technical">
        <summary>Datos técnicos de la medición</summary>
        <pre>{JSON.stringify(matrix, null, 2)}</pre>
      </details>
    </div>;
  }
  if (id.endsWith(".privacy-score")) {
    const result = value as ReturnType<typeof calculatePrivacyScore>;
    const visibleBreakdown = result.breakdown.filter(row => row.deduction > 0);
    const level = result.score >= 80 ? "Pocas señales de exposición" : result.score >= 50 ? "Hay señales que conviene revisar" : "El PDF expone bastante información";
    return <div className="preview-data">
      <div className="privacy-score-hero">
        <strong>{result.score}<small>/100</small></strong>
        <div><h5>{level}</h5><p>Cuanto más alta es la nota, menos señales de privacidad ha encontrado el análisis. Una nota alta no demuestra anonimato: solo resume lo que se ha podido revisar.</p></div>
      </div>
      {visibleBreakdown.length > 0 ? <table className="operation-result-table">
        <caption>Qué resta puntos</caption>
        <thead><tr><th>Qué se ha encontrado</th><th>Cómo se comprobó</th><th>Puntos que resta</th></tr></thead>
        <tbody>{visibleBreakdown.map(row => <tr key={row.id}>
          <th scope="row">{friendlyFindingLabel(row.id)}</th>
          <td>{EVIDENCE_PLAIN[row.evidence]}</td>
          <td>{row.deduction}</td>
        </tr>)}</tbody>
      </table> : <p>No se han encontrado señales que resten puntos en el informe analizado.</p>}
      {result.unavailable.length > 0 && <p className="operation-inline-note">Hay {result.unavailable.length} comprobación(es) que esta herramienta no puede verificar aquí; no suman ni restan puntos y aparecen en el informe técnico.</p>}
      <details className="operation-technical">
        <summary>Ver cálculo y datos técnicos</summary>
        <pre>{JSON.stringify(result, null, 2)}</pre>
      </details>
    </div>;
  }
  if (id.endsWith(".steganography")) {
    const preview = value as {
      sample?: { ref: string; width: number; height: number; capacity: number; samples: number; oddFraction: number; evidence: string; interpretation: string };
      unavailable?: string;
      payloadBytes: number;
    };
    return <div className="preview-data">
      <div className="operation-note-box">
        <strong>{preview.payloadBytes ? `Se intentará ocultar un mensaje de ${preview.payloadBytes} bytes` : "Modo análisis: no se modificará el archivo"}</strong>
        <p>{preview.payloadBytes
          ? "Si la imagen compatible tiene capacidad suficiente, el mensaje se guardará en los bits menos visibles de sus píxeles. Revisa la imagen en la copia antes de compartirla."
          : "La herramienta solo revisará una imagen del PDF y te dirá si encuentra indicios. El resultado nunca es una prueba definitiva."}</p>
      </div>
      {preview.sample ? <table className="operation-result-table">
        <caption>Imagen analizada</caption>
        <tbody>
          <tr><th>Imagen interna</th><td><code>{preview.sample.ref}</code></td></tr>
          <tr><th>Tamaño</th><td>{preview.sample.width} × {preview.sample.height} píxeles</td></tr>
          <tr><th>Capacidad para mensaje</th><td>{preview.sample.capacity} bytes</td></tr>
          <tr><th>Indicio encontrado</th><td>{preview.sample.interpretation} ({EVIDENCE_PLAIN.heuristic.toLowerCase()})</td></tr>
        </tbody>
      </table> : <div className="operation-note-box" role="status">
        <strong>No hay una imagen compatible para analizar</strong>
        <p>{preview.unavailable ?? "Esta herramienta solo admite imágenes RGB o en escala de grises de 8 bits, de hasta 1 MiB."}</p>
      </div>}
      <details className="operation-technical">
        <summary>Datos técnicos del análisis</summary>
        <pre>{JSON.stringify(preview, null, 2)}</pre>
      </details>
    </div>;
  }
  if (id.endsWith(".certificate")) {
    const manifest = (value as { manifest: Record<string, unknown> }).manifest;
    const original = manifest.original as { sha256: string; byteLength: number } | undefined;
    const result = manifest.result as { sha256: string; byteLength: number } | null | undefined;
    const signatureAvailability = String(manifest.signatureAvailability ?? "unavailable: falta la clave privada local.");
    return <div className="preview-data">
      <div className="operation-note-box">
        <strong>{result ? "El justificante incluirá dos huellas" : "El justificante incluirá solo la huella del original"}</strong>
        <p>Una huella SHA-256 sirve para comprobar más tarde que un archivo no ha cambiado, pero no dice quién lo creó ni es una firma notarial. {!result && "Crea antes una copia en memoria si quieres incluir también la huella del resultado."}</p>
      </div>
      <table className="operation-result-table">
        <caption>Contenido del justificante</caption>
        <tbody>
          {original && <tr><th>Huella del original</th><td><code>{original.sha256}</code></td></tr>}
          {result && <tr><th>Huella de la copia en memoria</th><td><code>{result.sha256}</code></td></tr>}
          <tr><th>Firma local</th><td>{signatureAvailability.startsWith("unavailable")
            ? "No se firmará: no has aportado una clave privada local."
            : "Se firmará con la clave local aportada."}</td></tr>
        </tbody>
      </table>
      <details className="operation-technical">
        <summary>Ver manifiesto técnico</summary>
        <pre>{JSON.stringify(manifest, null, 2)}</pre>
      </details>
    </div>;
  }
  return <div className="preview-data">
    <p>Datos devueltos por el motor:</p>
    <details className="operation-technical" open>
      <summary>Ver datos</summary>
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </details>
  </div>;
}
