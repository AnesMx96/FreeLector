import { SaveButton } from "./SaveButton";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Download,
  FileSearch,
  Info,
  LoaderCircle,
  ShieldCheck,
} from "lucide-react";
import { structureVisibilityModule } from "../../lib/forensics/structure-visibility";
import type { AuditReport } from "../../lib/forensics/types";
import type {
  StructureNode,
  StructureVisibilityAnalysis,
  StructureVisibilityPreview,
} from "../../lib/forensics/structure-visibility";
import "./ForensicsPanel.css";

import OperationDesk from "./OperationDesk";
import type { Artifact } from "./OperationDesk";
import { AuditPagePreview, FindingCard } from "./ForensicsShared";

export { AuditPagePreview, FindingCard };

const PHASES = [
  { id: "analysis", label: "1 · Ver qué contiene", hint: "Metadatos, capas, texto invisible y estructura del PDF." },
  { id: "sanitization", label: "2 · Limpiar y tapar", hint: "Copia nueva sin metadatos, censurada o aplanada." },
  { id: "marking", label: "3 · Marcar y proteger", hint: "Marca de agua, contraseña o mensaje oculto." },
  { id: "verification", label: "4 · Comprobar y certificar", hint: "Puntuación, resistencia y justificante con huella." },
] as const;

interface ForensicsPanelProps {
  blob: Blob;
  fileName: string;
  onClose: () => void;
}

export default function ForensicsPanel({ blob, fileName, onClose }: ForensicsPanelProps) {
  const [phase, setPhase] = useState<(typeof PHASES)[number]["id"]>("analysis");
  const [critical, setCritical] = useState<string[]>([]);
  const [lastPdf, setLastPdf] = useState<Artifact | null>(null);
  const [analysis, setAnalysis] = useState<StructureVisibilityAnalysis | null>(null);
  const [preview, setPreview] = useState<StructureVisibilityPreview | null>(null);
  const [report, setReport] = useState<AuditReport<StructureVisibilityAnalysis> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedPage, setSelectedPage] = useState(1);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(["catalog-summary", "qpdf-structure", "qpdf-orphans", "pages", "limitations"]),
  );
  const abortRef = useRef<AbortController | null>(null);

  const file = useMemo(
    () => new File([blob], fileName, { type: "application/pdf", lastModified: 0 }),
    [blob, fileName],
  );

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const runAnalysis = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setAnalysis(null);
    setPreview(null);
    setReport(null);
    setLastPdf(null);
    try {
      const result = await structureVisibilityModule.analyze(file, controller.signal);
      const firstPage = 1;
      const previewResult = await structureVisibilityModule.preview(file, {
        analysis: result,
        selectedPage: firstPage,
      });
      const reportResult = await structureVisibilityModule.report(file, {
        analysis: result,
        selectedPage: previewResult.selectedPage,
      });
      controller.signal.throwIfAborted();
      setAnalysis(result);
      setPreview(previewResult);
      setReport(reportResult);
      setSelectedPage(firstPage);
      setExpanded((current) => new Set([...current, "catalog-summary", "qpdf-structure", "qpdf-orphans", "pages", "limitations", "page-1"]));
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "No se pudo analizar el PDF.");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  const selectPage = async (page: number) => {
    setSelectedPage(page);
    if (!analysis) return;
    const nextPreview = await structureVisibilityModule.preview(file, {
      analysis,
      selectedPage: page,
    });
    setPreview(nextPreview);
  };

  const toggleNode = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <section className="forensics-shell" aria-label="Peritaje y Privacidad">
      <header className="forensics-header">
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Volver al lector">
          <ArrowLeft size={19} aria-hidden />
        </button>
        <div className="forensics-brand-icon"><ShieldCheck size={19} aria-hidden /></div>
        <div className="forensics-heading">
          <h2>Peritaje y Privacidad</h2>
          <span title={fileName}>{fileName}</span>
        </div>
        {report && phase === "analysis" && (
          <SaveButton key={report.operationId} className="btn btn-ghost forensics-export"
            name={`${fileName.replace(/\.pdf$/i, "")}-peritaje-${report.operationId.slice(0, 8)}.json`}
            payload={() => new Blob([JSON.stringify(report, null, 2)], { type: "application/json" })}>
            <Download size={16} aria-hidden />
            Exportar informe
          </SaveButton>
        )}
      </header>

      <div className="forensics-layout">
        <nav className="forensics-phases" aria-label="Fases del módulo">
          <p className="forensics-nav-caption">FASES</p>
          {PHASES.map((item) => (
            <button type="button" key={item.id} className={`forensics-phase${phase === item.id ? " active" : ""}`}
              aria-current={phase === item.id ? "step" : undefined} onClick={() => setPhase(item.id)}>
              <span>{item.label}</span>
              <span className="forensics-phase-hint">{item.hint}</span>
            </button>
          ))}
          <div className="forensics-phase-note">
            <Info size={15} aria-hidden />
            <span>El original permanece intacto en la biblioteca. Cada operación trabaja sobre una copia local.</span>
          </div>
        </nav>

        <main className="forensics-workspace">
          {phase !== "analysis" && (report ? <OperationDesk key={phase} phase={phase} file={file} source={report}
            critical={critical} onCritical={titles => setCritical(current => [...new Set([...current, ...titles])])}
            lastPdf={lastPdf} onLastPdf={setLastPdf} /> : (
            <div className="forensics-start">
              <div className="forensics-start-icon"><FileSearch size={26} aria-hidden /></div>
              <h3>Primero conviene mirar qué contiene el PDF</h3>
              <p>
                Antes de limpiar, marcar o certificar necesitamos la huella del original y la lista de lo que
                expone. El análisis es solo lectura: no cambia el archivo y tarda unos segundos.
              </p>
              <button type="button" className="btn btn-primary" onClick={() => setPhase("analysis")}>
                <ShieldCheck size={17} aria-hidden />Ir al análisis (fase 1)
              </button>
            </div>
          ))}
          {phase === "analysis" && !analysis && (
            <div className="forensics-start">
              <div className="forensics-start-icon"><FileSearch size={30} aria-hidden /></div>
              <h3>¿Qué guarda tu PDF sin que se vea?</h3>
              <p>
                Analiza en tu equipo si el PDF deja ver quién lo creó, si tiene capas o texto oculto y si
                conserva restos de versiones anteriores. No modifica nada: te lo explica en lenguaje sencillo.
              </p>
              <details className="forensics-limits">
                <summary>Límites técnicos del análisis</summary>
                <div className="forensics-limit-row">
                  <span>Máximo 100 MB</span>
                  <span>300 páginas</span>
                  <span>60 s por qpdf/MuPDF + 120 s pdf.js</span>
                  <span>Canvas 3× con límite de píxeles</span>
                </div>
              </details>
              {error && <div className="forensics-error" role="alert"><AlertTriangle size={17} />{error}</div>}
              <button type="button" className="btn btn-primary" onClick={() => void runAnalysis()} disabled={busy}>
                {busy ? <><LoaderCircle className="spin" size={17} />Analizando localmente…</> : <><ShieldCheck size={17} />Analizar PDF</>}
              </button>
              {busy && <button type="button" className="btn btn-ghost" onClick={() => abortRef.current?.abort()}>Cancelar</button>}
              <p className="forensics-start-note">Solo lectura · se procesa en tu equipo · sin telemetría</p>
            </div>
          )}

          {phase === "analysis" && analysis && preview && report && (
            <>
              <div className="forensics-report-meta">
                <div>
                  <strong>Huella del original (SHA-256)</strong>
                  <code>{report.input.sha256}</code>
                </div>
                <div className="forensics-meta-tags">
                  <span>{analysis.coverage.pagesScanned}/{analysis.document.pageCount} páginas revisadas</span>
                  <span>{report.findings.length} hallazgos</span>
                </div>
              </div>
              {analysis.coverage.stoppedAtLimit && (
                <div className="forensics-warning" role="status">
                  <AlertTriangle size={16} aria-hidden />
                  <span>{analysis.coverage.stoppedAtLimit} El informe se considera incompleto.</span>
                </div>
              )}
              <div className="forensics-split">
                <section className="forensics-preview-area" aria-label="Render PDF y hallazgos">
                  <div className="forensics-preview-toolbar">
                    <strong>Página del PDF</strong>
                    <div className="page-stepper">
                      <button type="button" className="tool-btn" onClick={() => void selectPage(selectedPage - 1)} disabled={selectedPage <= 1} aria-label="Página anterior">‹</button>
                      <span>{selectedPage} / {analysis.document.pageCount}</span>
                      <button type="button" className="tool-btn" onClick={() => void selectPage(selectedPage + 1)} disabled={selectedPage >= analysis.document.pageCount} aria-label="Página siguiente">›</button>
                    </div>
                  </div>
                  <AuditPagePreview
                    blob={blob}
                    pageNumber={preview.selectedPage}
                    glyphBoxes={analysis.mupdfAudit?.pages[preview.selectedPage - 1]?.glyphBoxes ?? []}
                    heatmapRects={analysis.pages.find((page) => page.page === preview.selectedPage)?.heatmapRects ?? []}
                  />
                  <div className="forensics-findings-heading">
                    <strong>Qué hemos encontrado</strong>
                    <span>Comprobado = visto en el archivo · Indicio = puede ser falso positivo · No se pudo comprobar = no significa que no exista.</span>
                  </div>
                  <div className="forensics-findings">
                    {report.findings.length === 0 && (
                      <p className="forensics-empty">
                        No hemos visto metadatos ni señales evidentes. Eso no prueba que el PDF no contenga
                        datos: el análisis tiene límites y puede no alcanzar a verlo todo.
                      </p>
                    )}
                    {report.findings.map((finding) => (
                      <FindingCard key={finding.id} finding={finding} />
                    ))}
                  </div>
                </section>
                <aside className="forensics-structure" aria-label="Árbol de estructura">
                  <div className="forensics-structure-title">
                    <div><strong>Estructura interna del PDF</strong><span>Inventario técnico de qpdf + señales de render pdf.js. Para especialistas.</span></div>
                  </div>
                  <div className="forensics-tree">
                    {analysis.tree.map((node) => (
                      <TreeNode
                        key={node.id}
                        node={node}
                        depth={0}
                        expanded={expanded}
                        onToggle={toggleNode}
                        onSelectPage={(page) => void selectPage(page)}
                      />
                    ))}
                  </div>
                </aside>
              </div>
              <footer className="forensics-footer">
                <span>Motor: {report.engine.version}</span>
                <span>Solo lectura · SHA-256 WebCrypto · sin telemetría</span>
                <button type="button" className="btn btn-ghost" onClick={() => void runAnalysis()} disabled={busy}>
                  Volver a analizar
                </button>
              </footer>
            </>
          )}
        </main>
      </div>
    </section>
  );
}

function TreeNode({
  node,
  depth,
  expanded,
  onToggle,
  onSelectPage,
}: {
  node: StructureNode;
  depth: number;
  expanded: Set<string>;
  onToggle: (id: string) => void;
  onSelectPage: (page: number) => void;
}) {
  const hasChildren = Boolean(node.children?.length);
  const open = expanded.has(node.id);
  const pageNumber = node.id.match(/^page-(\d+)$/)?.[1];
  return (
    <div className="tree-node-wrap">
      <div className="tree-node" style={{ paddingLeft: `${depth * 12 + 6}px` }}>
        {hasChildren ? (
          <button type="button" className="tree-toggle" onClick={() => onToggle(node.id)} aria-label={open ? "Contraer nodo" : "Expandir nodo"}>
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        ) : <span className="tree-toggle-placeholder" />}
        {pageNumber ? (
          <button type="button" className="tree-label tree-page-link" onClick={() => onSelectPage(Number(pageNumber))}>{node.label}</button>
        ) : <span className="tree-label">{node.label}</span>}
      </div>
      {(!hasChildren || open) && node.value && <div className="tree-value" style={{ paddingLeft: `${depth * 12 + 29}px` }}>{node.value}</div>}
      {open && node.children?.map((child) => (
        <TreeNode key={child.id} node={child} depth={depth + 1} expanded={expanded} onToggle={onToggle} onSelectPage={onSelectPage} />
      ))}
    </div>
  );
}
