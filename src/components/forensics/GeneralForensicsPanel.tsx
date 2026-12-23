import { SaveButton } from "./SaveButton";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  FileSearch,
  LoaderCircle,
  ShieldCheck,
  Undo2,
} from "lucide-react";
import type { BookKind } from "../../lib/types";
import { KIND_LABEL } from "../../lib/types";
import type { AuditReport } from "../../lib/forensics/types";
import {
  analyzeGeneralDocument,
  applyGeneralOperation,
  previewGeneralOperation,
  suggestedGeneralFileName,
  type GeneralAnalysis,
  type GeneralApplyData,
  type GeneralOperation,
  type GeneralPreview,
  type GeneralRedactOptions,
} from "../../lib/forensics/general";
import { FindingCard } from "./ForensicsShared";

type GeneralKind = Exclude<BookKind, "pdf">;

interface KindIntro {
  title: string;
  intro: string;
  analyzeLabel: string;
  limits: string[];
}

const KIND_INTRO: Record<GeneralKind, KindIntro> = {
  docx: {
    title: "¿Qué guarda tu documento de Word sin que se vea?",
    intro:
      "Revisaremos quién lo creó, la empresa, el programa, los comentarios y cambios registrados, y si quedan correos o teléfonos visibles en el texto.",
    analyzeLabel: "Analizar documento",
    limits: ["Máximo 50 MB", "Se revisa el paquete interno del DOCX sin abrirlo en Word", "Procesado en tu equipo · sin internet"],
  },
  epub: {
    title: "¿Qué guarda tu libro EPUB sin que se vea?",
    intro:
      "Revisaremos autoría, editorial, fechas, descripción y si los capítulos incluyen scripts o caracteres ocultos.",
    analyzeLabel: "Analizar EPUB",
    limits: ["Máximo 50 MB", "Se revisan los capítulos y el catálogo interno (OPF)", "Procesado en tu equipo · sin internet"],
  },
  markdown: {
    title: "¿Qué guarda tu archivo Markdown sin que se vea?",
    intro:
      "Revisaremos la cabecera inicial (autor, fecha…), comentarios ocultos, caracteres invisibles y posibles correos o teléfonos visibles.",
    analyzeLabel: "Analizar Markdown",
    limits: ["Máximo 50 MB", "Cabecera YAML, comentarios HTML y caracteres invisibles", "Procesado en tu equipo · sin internet"],
  },
  text: {
    title: "¿Qué esconde tu archivo de texto?",
    intro:
      "Los archivos TXT casi nunca guardan metadatos internos. Revisaremos caracteres invisibles, marcas de codificación y posibles correos o teléfonos visibles.",
    analyzeLabel: "Analizar texto",
    limits: ["Máximo 50 MB", "Caracteres de control, ancho cero y marcas BOM", "Procesado en tu equipo · sin internet"],
  },
  html: {
    title: "¿Qué guarda tu página HTML sin que se vea?",
    intro:
      "Revisaremos etiquetas meta (autor, descripción, palabras clave, redes sociales), comentarios, scripts y recursos externos.",
    analyzeLabel: "Analizar HTML",
    limits: ["Máximo 50 MB", "Se lee el código sin ejecutar scripts", "Procesado en tu equipo · sin internet"],
  },
  image: {
    title: "¿Qué guarda tu imagen sin que se vea?",
    intro:
      "Revisaremos los metadatos incrustados: cámara, fecha, GPS, programa de edición, autor o comentarios ocultos en el archivo.",
    analyzeLabel: "Analizar imagen",
    limits: ["Máximo 50 MB", "JPG, PNG, WebP, GIF, BMP y SVG", "La imagen no se sube a internet"],
  },
};

interface GeneralToolDef {
  id: GeneralOperation;
  label: string;
  summary: string;
  what: string[];
  caveat: string;
  prepareLabel: string;
  applyLabel: string;
  badge?: string;
}

function cleanTool(kind: GeneralKind): GeneralToolDef {
  const base = {
    id: "clean" as const,
    label: "Quitar mis datos personales (metadatos)",
    prepareLabel: "Preparar copia sin metadatos",
    applyLabel: "Crear copia sin metadatos",
    badge: "Empieza aquí",
  };
  switch (kind) {
    case "docx":
      return {
        ...base,
        summary: "Borra autor, empresa, plantilla, propiedades personalizadas y la miniatura incrustada de la copia.",
        what: [
          "Limpia las propiedades del documento: autor, última modificación, empresa, programa y versión.",
          "Elimina propiedades personalizadas y la miniatura guardada dentro del archivo.",
          "Crea una copia nueva; el original de tu biblioteca no se toca.",
        ],
        caveat: "No elimina comentarios ni cambios registrados. El texto visible sigue igual y puede identificar a una persona.",
      };
    case "epub":
      return {
        ...base,
        summary: "Borra autoría, editorial, fechas, descripción, materias y derechos de la copia del libro.",
        what: [
          "Limpia los datos de autoría, editorial, fecha, descripción, materias y derechos del catálogo interno.",
          "Conserva el título, el idioma y el identificador, que son imprescindibles para que el libro siga funcionando.",
          "Crea una copia nueva; el original de tu biblioteca no se toca.",
        ],
        caveat: "No elimina scripts ni comentarios dentro de los capítulos. El texto del libro sigue igual.",
      };
    case "markdown":
      return {
        ...base,
        summary: "Quita la cabecera de autoría, los comentarios ocultos y los caracteres invisibles de la copia.",
        what: [
          "Elimina la cabecera YAML inicial (autor, fecha, correo y otras claves).",
          "Quita los comentarios HTML y los caracteres de ancho cero.",
          "Crea una copia nueva; el original de tu biblioteca no se toca.",
        ],
        caveat: "El texto visible sigue igual. Si contiene nombres o datos personales, habrá que taparlos aparte.",
      };
    case "text":
      return {
        ...base,
        summary: "Limpia marcas de codificación, caracteres invisibles y controles raros de la copia.",
        what: [
          "Quita la marca BOM y normaliza los saltos de línea.",
          "Elimina caracteres de ancho cero y controles que no se ven.",
          "Crea una copia nueva; el original de tu biblioteca no se toca.",
        ],
        caveat: "Un TXT casi nunca guarda metadatos internos. El texto visible no se cambia y puede identificar a una persona.",
      };
    case "html":
      return {
        ...base,
        summary: "Borra las etiquetas meta de autoría, descripción y redes sociales, y los comentarios ocultos.",
        what: [
          "Quita las etiquetas meta de autor, descripción, palabras clave, generador y redes sociales.",
          "Elimina los comentarios del código y los caracteres invisibles.",
          "Conserva el resto de la página y crea una copia nueva.",
        ],
        caveat: "No elimina scripts ni recursos externos: si existen, la copia te lo avisará en los cambios.",
      };
    case "image":
      return {
        ...base,
        summary: "Borra los metadatos incrustados (cámara, GPS, fecha, software, autor, comentarios) sin cambiar el aspecto.",
        what: [
          "Elimina EXIF, GPS, XMP, IPTC y comentarios del archivo de imagen.",
          "Conserva los píxeles y el formato: la imagen se sigue viendo igual.",
          "Crea una copia nueva; el original de tu biblioteca no se toca.",
        ],
        caveat: "Solo se quitan los metadatos conocidos. Lo que se ve en la propia imagen no se modifica.",
      };
  }
}

function redactTool(kind: GeneralKind, svgImage: boolean): GeneralToolDef {
  const base = {
    id: "redact" as const,
    label: "Tapar datos concretos del texto (censurar)",
    prepareLabel: "Preparar vista previa censurada",
    applyLabel: "Crear copia censurada",
  };
  switch (kind) {
    case "docx":
      return {
        ...base,
        summary: "Sustituye en la copia los correos, teléfonos o nombres que indiques dentro del texto del documento.",
        what: [
          "Busca el texto o el tipo de dato en párrafos, encabezados, pies y notas.",
          "Lo sustituye por bloques negros «████» en la copia.",
          "Crea una copia nueva; el original de tu biblioteca no se toca.",
        ],
        caveat: "Si una palabra está partida en varios fragmentos con formato distinto, puede no detectarse entera. No busca dentro de imágenes.",
      };
    case "epub":
      return {
        ...base,
        summary: "Sustituye en la copia los correos, teléfonos o nombres que indiques dentro de los capítulos.",
        what: [
          "Busca el texto o el tipo de dato en todos los capítulos XHTML del libro.",
          "Lo sustituye por bloques negros «████» en la copia.",
          "Crea una copia nueva; el original de tu biblioteca no se toca.",
        ],
        caveat: "Si una palabra está partida en varios fragmentos con formato distinto, puede no detectarse entera. No busca dentro de imágenes.",
      };
    case "markdown":
      return {
        ...base,
        summary: "Sustituye en la copia el texto que indiques por un bloque negro «████».",
        what: [
          "Busca el texto o el tipo de dato en todo el archivo.",
          "Lo sustituye por bloques negros «████» en la copia.",
          "Crea una copia nueva; el original de tu biblioteca no se toca.",
        ],
        caveat: "Solo cambia el texto. Si el dato está dentro de una imagen enlazada, no lo detecta.",
      };
    case "text":
      return {
        ...base,
        summary: "Sustituye en la copia el texto que indiques por un bloque negro «████».",
        what: [
          "Busca el texto o el tipo de dato en todo el archivo.",
          "Lo sustituye por bloques negros «████» en la copia.",
          "Crea una copia nueva; el original de tu biblioteca no se toca.",
        ],
        caveat: "Solo cambia el texto visible; el archivo original queda intacto en la biblioteca.",
      };
    case "html":
      return {
        ...base,
        summary: "Sustituye en la copia el texto visible que indiques; no toca enlaces ni atributos.",
        what: [
          "Busca el texto o el tipo de dato únicamente en el texto visible de la página.",
          "Lo sustituye por bloques negros «████» en la copia.",
          "Crea una copia nueva; el original de tu biblioteca no se toca.",
        ],
        caveat: "No cambia atributos ni enlaces, y no busca dentro de imágenes.",
      };
    case "image":
      if (svgImage) {
        return {
          ...base,
          summary: "Sustituye en la copia el texto visible que indiques dentro del dibujo SVG.",
          what: [
            "Busca el texto o el tipo de dato en el texto visible del dibujo.",
            "Lo sustituye por bloques negros «████» en la copia.",
            "No cambia formas, colores ni imágenes incrustadas.",
          ],
          caveat: "No modifica atributos ni texto partido en fragmentos; revisa la vista previa antes de descargar.",
        };
      }
      return {
        ...base,
        summary: "No disponible para imágenes.",
        what: [],
        caveat: "Para tapar algo en una imagen tendrías que editarla con un programa de imagen o volver a crearla.",
      };
  }
}

const REDACT_TOOLTIP =
  "Se buscará este tipo de dato en todo el texto seleccionable. Después podrás revisar la copia antes de descargarla.";

const REDACT_PRESETS = [
  { id: "literal", label: "Un texto exacto (nombre, dirección, frase…)" },
  { id: "email", label: "Correos electrónicos", pattern: "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}" },
  { id: "phone", label: "Teléfonos (9 cifras o +34)", pattern: "(?:\\+34[\\s.-]?)?[6789](?:[\\s.-]?\\d{2}){4}" },
  { id: "dni", label: "DNI o NIE", pattern: "\\b(?:\\d{8}[A-Za-z]|[XYZxyz]\\d{7}[A-Za-z])\\b" },
  { id: "iban", label: "Cuentas bancarias (IBAN)", pattern: "\\b[A-Z]{2}\\d{2}(?:[\\s-]?[A-Z0-9]){10,30}\\b" },
  { id: "regex", label: "Patrón avanzado (expresión regular)" },
] as const;
type RedactPreset = (typeof REDACT_PRESETS)[number]["id"];

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function friendlyError(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  const clean = raw.replace(/^Error:\s*/i, "").trim();
  if (/ha cambiado desde el an[aá]lisis/i.test(clean)) {
    return "El documento ha cambiado desde el análisis. Vuelve a analizarlo antes de continuar.";
  }
  if (/no es una expresi[oó]n regular v[aá]lida/i.test(clean)) {
    return "El patrón avanzado no es una expresión regular válida. Revisa los símbolos o elige un tipo de dato de la lista.";
  }
  if (/Tapar texto por patr[oó]n no est[aá] disponible para im[aá]genes/i.test(clean)) {
    return "No se puede tapar texto por patrón en una imagen. Puedes quitar sus metadatos o editarla con otro programa.";
  }
  if (/AVIF/i.test(clean)) {
    return "Quitar metadatos de AVIF aún no está disponible en local. Convierte la imagen a JPG o PNG e inténtalo de nuevo.";
  }
  if (/Failed to fetch dynamically imported module|Importing a module script failed/i.test(clean)) {
    return "No se pudo cargar el módulo necesario. Recarga la página e inténtalo de nuevo.";
  }
  return clean || "Ocurrió un problema inesperado. Inténtalo de nuevo.";
}

function Field({ id, label, help, children }: { id: string; label: string; help: string; children: ReactNode }) {
  return (
    <div className="operation-field">
      <label className="field-caption" htmlFor={id}>{label}</label>
      {children}
      <small className="field-help">{help}</small>
    </div>
  );
}

function CheckField({ id, name, label, help, defaultChecked }: {
  id: string; name: string; label: string; help: string; defaultChecked?: boolean;
}) {
  return (
    <div className="operation-check-wrap">
      <div className="operation-check">
        <input id={id} type="checkbox" name={name} defaultChecked={defaultChecked} />
        <label htmlFor={id}>{label}</label>
      </div>
      <small className="field-help">{help}</small>
    </div>
  );
}

interface GeneralArtifact {
  blob: Blob;
  report: AuditReport<GeneralApplyData>;
  name: string;
}

interface GeneralForensicsPanelProps {
  blob: Blob;
  fileName: string;
  kind: GeneralKind;
  onClose: () => void;
}

export default function GeneralForensicsPanel({ blob, fileName, kind, onClose }: GeneralForensicsPanelProps) {
  const intro = KIND_INTRO[kind];
  const [analysis, setAnalysis] = useState<GeneralAnalysis | null>(null);
  const [artifact, setArtifact] = useState<GeneralArtifact | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setAnalysis(null);
    setArtifact(null);
    setError("");
  }, [blob, kind, fileName]);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function runAnalysis() {
    if (busy) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError("");
    setAnalysis(null);
    setArtifact(null);
    try {
      const result = await analyzeGeneralDocument(blob, kind, fileName, controller.signal);
      controller.signal.throwIfAborted();
      setAnalysis(result);
    } catch (reason) {
      if (!controller.signal.aborted) setError(friendlyError(reason));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  }

  const kindLabel = KIND_LABEL[kind];

  return (
    <section className="forensics-shell" aria-label="Peritaje y Privacidad">
      <header className="forensics-header">
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Volver al lector">
          <ArrowLeft size={19} aria-hidden />
        </button>
        <div className="forensics-brand-icon"><ShieldCheck size={19} aria-hidden /></div>
        <div className="forensics-heading">
          <h2>Peritaje y Privacidad</h2>
          <span title={fileName}>{fileName} · {kindLabel}</span>
        </div>
      </header>

      <main className="forensics-workspace">
        {!analysis && (
          <div className="forensics-start">
            <div className="forensics-start-icon"><FileSearch size={30} aria-hidden /></div>
            <h3>{intro.title}</h3>
            <p>{intro.intro}</p>
            <details className="forensics-limits">
              <summary>Límites técnicos del análisis</summary>
              <div className="forensics-limit-row">
                {intro.limits.map((limit) => <span key={limit}>{limit}</span>)}
              </div>
            </details>
            {error && <div className="forensics-error" role="alert"><AlertTriangle size={17} />{error}</div>}
            <button type="button" className="btn btn-primary" onClick={() => void runAnalysis()} disabled={busy}>
              {busy
                ? <><LoaderCircle className="spin" size={17} aria-hidden />Analizando en tu equipo…</>
                : <><ShieldCheck size={17} aria-hidden />{intro.analyzeLabel}</>}
            </button>
            {busy && <button type="button" className="btn btn-ghost" onClick={() => abortRef.current?.abort()}>Cancelar</button>}
            <p className="forensics-start-note">Solo lectura · no se sube nada a internet · el original no se modifica</p>
          </div>
        )}

        {analysis && (
          <div className="general-body operation-desk">
            <div className="forensics-report-meta">
              <div>
                <strong>Huella del original (SHA-256)</strong>
                <code>{analysis.sha256}</code>
              </div>
              <div className="forensics-meta-tags">
                <span>{analysis.byteLength.toLocaleString("es-ES")} bytes</span>
                <span>{analysis.findings.length} hallazgos</span>
              </div>
            </div>

            {analysis.warnings.length > 0 && (
              <div className="forensics-warning" role="status">
                <AlertTriangle size={16} aria-hidden />
                <div>
                  {analysis.warnings.map((line, index) => <p key={index}>{line}</p>)}
                </div>
              </div>
            )}

            <section className="general-findings-card" aria-label="Hallazgos del análisis">
              <div className="operation-step-head">
                <span className="operation-step">1</span>
                <h4>Qué hemos encontrado</h4>
              </div>
              <p className="general-evidence-legend">
                Comprobado (direct) = visto en el archivo · Indicio (heuristic) = puede ser falso
                positivo · No se pudo comprobar (unavailable) = no significa que no exista. Y no ver un
                problema tampoco prueba que no exista.
              </p>
              <div className="general-findings">
                {analysis.findings.length === 0 && (
                  <p className="general-empty">
                    No hemos visto metadatos ni señales evidentes en este archivo. Eso no prueba que no
                    contenga datos: el análisis tiene límites y puede no alcanzar a verlo todo.
                  </p>
                )}
                {analysis.findings.map((finding) => (
                  <FindingCard key={finding.id} finding={finding} />
                ))}
              </div>
              <details className="operation-advanced general-limits">
                <summary>Límites de este análisis (conviene leerlos)</summary>
                <ul>
                  {analysis.limitations.map((line, index) => <li key={index}>{line}</li>)}
                </ul>
              </details>
            </section>

            {artifact ? (
              <section className="operation-card operation-success-card">
                <div className="operation-success-head">
                  <CheckCircle2 size={22} aria-hidden />
                  <div>
                    <h4>¡Copia lista!</h4>
                    <p>
                      La copia nueva está en memoria y el original de tu biblioteca sigue intacto.
                      Todavía no se ha enviado a ningún sitio.
                    </p>
                  </div>
                </div>
                <p className="operation-file-name"><code>{artifact.name}</code></p>
                <div className="operation-actions">
                  <SaveButton autoFocus key={artifact.name} className="btn btn-primary" name={artifact.name} payload={artifact.blob}>
                    <Download size={16} aria-hidden />Descargar copia
                  </SaveButton>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => { setArtifact(null); setError(""); }}
                  >
                    <Undo2 size={16} aria-hidden />Deshacer y volver al original
                  </button>
                </div>
                <p className="operation-fineprint">
                  Elige dónde guardar la copia en tu equipo. El original nunca se sobrescribe.
                </p>
                <details className="operation-technical operation-report">
                  <summary>Informe técnico de la operación (para especialistas)</summary>
                  <p>Motor: {artifact.report.engine.name} · {artifact.report.engine.version}. Estado de la evidencia siempre visible.</p>
                  {artifact.report.findings.map((finding) => <FindingCard key={finding.id} finding={finding} />)}
                  <ul className="general-limits-list">
                    {[...artifact.report.limitations, ...artifact.report.warnings].map((line, index) => <li key={index}>{line}</li>)}
                  </ul>
                  <SaveButton className="btn btn-ghost" name={`informe-${artifact.report.operationId.slice(0, 8)}.json`}
                    payload={() => new Blob([JSON.stringify({
                        ...artifact.report,
                        sourceSha256: analysis.sha256,
                        evidenceLegend: {
                          direct: "Comprobado en el archivo",
                          heuristic: "Indicio, no concluyente",
                          unavailable: "No se pudo comprobar",
                        },
                      }, null, 2)], { type: "application/json" })}>
                    Exportar informe JSON
                  </SaveButton>
                </details>
              </section>
            ) : (
              <GeneralOperationDesk
                key={kind}
                blob={blob}
                fileName={fileName}
                kind={kind}
                analysis={analysis}
                onArtifact={setArtifact}
                onResetAnalysis={() => { setAnalysis(null); setError(""); }}
              />
            )}
          </div>
        )}
      </main>
    </section>
  );
}

interface GeneralOperationDeskProps {
  blob: Blob;
  fileName: string;
  kind: GeneralKind;
  analysis: GeneralAnalysis;
  onArtifact: (artifact: GeneralArtifact) => void;
  onResetAnalysis: () => void;
}

interface PreviewSession {
  preview: GeneralPreview;
  options?: GeneralRedactOptions;
}

function GeneralOperationDesk({ blob, fileName, kind, analysis, onArtifact, onResetAnalysis }: GeneralOperationDeskProps) {
  const svgImage = kind === "image" && (blob.type.toLowerCase().includes("svg") || /\.svg$/i.test(fileName));
  const tools = useMemo(
    () => (kind === "image" && !svgImage ? [cleanTool(kind)] : [cleanTool(kind), redactTool(kind, svgImage)]),
    [kind, svgImage],
  );
  const [id, setId] = useState<GeneralOperation>(tools[0].id);
  const [session, setSession] = useState<PreviewSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [redactPreset, setRedactPreset] = useState<RedactPreset>("literal");
  const [redactLiteral, setRedactLiteral] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  const tool = tools.find((item) => item.id === id) ?? tools[0];

  function invalidate() {
    setSession(null);
    setError("");
  }

  function chooseTool(nextId: GeneralOperation) {
    if (nextId === id) return;
    active.current?.abort();
    setId(nextId);
    setRedactPreset("literal");
    setRedactLiteral("");
    invalidate();
  }

  function buildOptions(): GeneralRedactOptions | undefined {
    if (id !== "redact" || !form.current) return undefined;
    const data = new FormData(form.current);
    const field = (name: string) => String(data.get(name) ?? "").trim();
    if (redactPreset === "literal") {
      const literal = redactLiteral.trim();
      if (!literal) throw new Error("Escribe el texto exacto que quieres tapar.");
      return { pattern: escapeRegex(literal), ignoreCase: true };
    }
    if (redactPreset === "regex") {
      const pattern = field("regex");
      if (!pattern) throw new Error("Escribe el patrón que quieres buscar.");
      return { pattern, ignoreCase: data.has("ignoreCase") };
    }
    const preset = REDACT_PRESETS.find((item) => item.id === redactPreset);
    return { pattern: preset && "pattern" in preset ? preset.pattern : "", ignoreCase: true };
  }

  async function prepare() {
    if (!form.current || busy) return;
    invalidate();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const options = buildOptions();
      const preview = await previewGeneralOperation(blob, kind, id, analysis, options, controller.signal);
      controller.signal.throwIfAborted();
      setSession({ preview, options });
    } catch (reason) {
      if (!controller.signal.aborted) setError(friendlyError(reason));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  async function apply() {
    if (!session || busy) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const result = await applyGeneralOperation(blob, kind, id, analysis, session.options, controller.signal);
      controller.signal.throwIfAborted();
      if (!result.blob.size) throw new Error("La copia está vacía.");
      onArtifact({ blob: result.blob, report: result.report, name: result.suggestedName });
      setSession(null);
    } catch (reason) {
      if (!controller.signal.aborted) setError(friendlyError(reason));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <>
      <header className="operation-intro">
        <p className="operation-kicker">Tarea de privacidad</p>
        <h3>¿Qué quieres hacer con tu {KIND_LABEL[kind]}?</h3>
        <p>
          Elige una tarea en lenguaje sencillo. Cada opción explica qué hace y qué no garantiza, y te deja
          revisar una vista previa antes de descargar. El original de tu biblioteca nunca se modifica.
        </p>
      </header>

      <div className="operation-step-head"><span className="operation-step">2</span><h4>Elige qué quieres conseguir</h4></div>
      <div className="operation-tool-picker" role="radiogroup" aria-label="Tareas disponibles">
        {tools.map((item, index) => (
          <label key={item.id} className={`operation-tool-option${item.id === id ? " active" : ""}`}>
            <input
              type="radio"
              name="general-operation-tool"
              value={item.id}
              checked={item.id === id}
              onChange={() => chooseTool(item.id)}
            />
            <span className="operation-tool-index" aria-hidden>{String(index + 1).padStart(2, "0")}</span>
            <span className="operation-tool-copy">
              <strong>{item.label}{item.badge && <span className="operation-badge">{item.badge}</span>}</strong>
              <span>{item.summary}</span>
            </span>
          </label>
        ))}
      </div>
      {kind === "image" && !svgImage && (
        <p className="operation-inline-note">
          En una imagen no se puede censurar texto por patrón. Aquí puedes quitar sus metadatos; si
          quieres tapar algo visible, edítala con un programa de imagen.
        </p>
      )}

      <div className="operation-guide">
        <div className="operation-guide-head">
          <h4>{tool.label}</h4>
          {tool.badge && <span className="operation-badge">{tool.badge}</span>}
        </div>
        <p>{tool.summary}</p>
        <div className="operation-facts">
          <div>
            <strong>Qué hace exactamente</strong>
            <ul>{tool.what.map((line) => <li key={line}>{line}</li>)}</ul>
          </div>
          <div className="operation-caveat">
            <strong>Ten en cuenta</strong>
            <p>{tool.caveat}</p>
          </div>
        </div>
      </div>

      <form
        key={id}
        ref={form}
        className="operation-form"
        onChange={invalidate}
        onSubmit={(event) => { event.preventDefault(); void prepare(); }}
      >
        <fieldset disabled={busy}>
          <legend><span className="operation-step">3</span> Configura y prepara la vista previa</legend>

          {id === "redact" && (
            <>
              <Field
                id="gop-redact-kind"
                label="¿Qué quieres tapar?"
                help={REDACT_TOOLTIP}
              >
                <select
                  id="gop-redact-kind"
                  value={redactPreset}
                  onChange={(event) => { setRedactPreset(event.target.value as RedactPreset); invalidate(); }}
                >
                  {REDACT_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
                </select>
              </Field>
              {redactPreset === "literal" && (
                <Field
                  id="gop-literal"
                  label="Texto exacto que quieres tapar"
                  help="Escríbelo tal como aparece. Se sustituirá por bloques negros «████» allí donde coincida."
                >
                  <input
                    id="gop-literal"
                    value={redactLiteral}
                    onChange={(event) => setRedactLiteral(event.target.value)}
                    maxLength={200}
                    placeholder="Ej.: Ana García López"
                  />
                </Field>
              )}
              {redactPreset === "regex" && (
                <>
                  <Field
                    id="gop-regex"
                    label="Patrón (expresión regular)"
                    help="Para usuarios avanzados. Ejemplo: correo|teléfono. Se aplica al texto de la copia."
                  >
                    <input id="gop-regex" name="regex" maxLength={512} placeholder="correo|teléfono|NIF" />
                  </Field>
                  <CheckField
                    id="gop-ignore-case"
                    name="ignoreCase"
                    label="Ignorar mayúsculas y minúsculas"
                    help="Si lo marcas, «ANA» y «ana» se consideran el mismo texto."
                    defaultChecked
                  />
                </>
              )}
              {(redactPreset === "email" || redactPreset === "phone" || redactPreset === "dni" || redactPreset === "iban") && (
                <p className="operation-inline-note">
                  {REDACT_TOOLTIP}
                </p>
              )}
            </>
          )}

          {id === "clean" && (
            <p className="operation-no-config">
              No necesitas configurar nada: esta tarea usa valores recomendados y seguros. Pulsa el botón
              para ver exactamente qué cambiará en la copia antes de descargarla.
            </p>
          )}

        </fieldset>
        <div className="operation-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy && !session
              ? <><LoaderCircle className="spin" size={16} aria-hidden />Preparando vista previa…</>
              : tool.prepareLabel}
          </button>
          {busy && <button type="button" className="btn btn-ghost" onClick={() => active.current?.abort()}>Cancelar</button>}
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onResetAnalysis}>
            Volver a analizar
          </button>
        </div>
      </form>

      {error && (
        <div className="operation-error" role="alert">
          <strong>No se pudo completar la operación</strong>
          <p>{error}</p>
        </div>
      )}

      {session && (
        <section className="operation-card operation-preview-card">
          <div className="operation-step-head"><span className="operation-step">4</span><h4>Revisa la vista previa</h4></div>
          <p>
            Todavía no se ha descargado nada ni se ha modificado el original. Comprueba que el resultado
            es el que quieres; si no, cambia las opciones y vuelve a prepararlo.
          </p>
          <p className="operation-preview-summary"><strong>{session.preview.summary}</strong></p>
          {session.preview.details.length > 0 && (
            <ul className="operation-details-list">
              {session.preview.details.map((line, index) => <li key={index}>{line}</li>)}
            </ul>
          )}
          <GeneralResultPreview kind={kind} operation={id} blob={session.preview.blob} />
          <p className="operation-fineprint">
            Pulsa «{tool.applyLabel}» para habilitar la descarga de <code>{suggestedGeneralFileName(fileName, id)}</code>.
          </p>
          <details className="operation-technical">
            <summary>Datos técnicos de esta vista previa</summary>
            <p>Huella SHA-256 de la copia de prueba:</p>
            <code>{session.preview.outputSha256}</code>
          </details>
          <div className="operation-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void apply()}>
              {busy
                ? <><LoaderCircle className="spin" size={16} aria-hidden />Creando copia…</>
                : tool.applyLabel}
            </button>
          </div>
        </section>
      )}
    </>
  );
}

function GeneralResultPreview({ kind, operation, blob }: {
  kind: GeneralKind;
  operation: GeneralOperation;
  blob: Blob;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setUrl(null);
    setText(null);
    setTruncated(false);

    if (kind === "image") {
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    } else if (kind === "text" || kind === "markdown" || kind === "html") {
      const limit = kind === "html" ? 150_000 : 4_000;
      void blob.slice(0, limit).text().then((content) => {
        if (cancelled) return;
        setTruncated(blob.size > limit);
        setText(content);
      }).catch(() => {
        if (!cancelled) setText("");
      });
    }

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [blob, kind]);

  if (kind === "image") {
    return (
      <div className="general-result-preview">
        {url && <img className="general-image-preview" src={url} alt="Vista previa de la imagen resultante" />}
        <p className="operation-fineprint">
          La imagen se ve igual que el original; solo cambian los datos ocultos del archivo.
        </p>
      </div>
    );
  }

  if (kind === "docx" || kind === "epub") {
    return (
      <div className="operation-note-box">
        <strong>El aspecto del documento no cambia</strong>
        <p>
          Esta tarea solo reescribe el paquete interno para {operation === "clean" ? "quitar los datos de autoría" : "tapar el texto indicado"}.
          El resumen de arriba detalla exactamente qué ha cambiado en la copia de prueba.
        </p>
      </div>
    );
  }

  if (text === null) {
    return <div className="general-result-preview"><p>Cargando vista previa…</p></div>;
  }

  if (kind === "html") {
    return (
      <div className="general-result-preview">
        <iframe
          className="general-html-preview"
          title="Vista previa aislada de la copia HTML"
          sandbox=""
          srcDoc={text}
        />
        <p className="operation-fineprint">
          Vista previa aislada: los scripts no se ejecutan y los recursos externos no cargan.
          {truncated && " Se muestra solo el principio de la página por su tamaño."}
        </p>
      </div>
    );
  }

  return (
    <div className="general-result-preview">
      <pre className="general-text-preview">{text || "(El archivo está vacío)"}</pre>
      <p className="operation-fineprint">
        {truncated ? "Se muestran los primeros caracteres de la copia." : "Contenido completo de la copia."}
      </p>
    </div>
  );
}
