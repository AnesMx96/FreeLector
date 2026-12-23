import { useEffect, useState } from "react";
import { AlertTriangle, LoaderCircle } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { pdfjs } from "../../lib/pdfjs";
import type { AuditFinding, FindingSeverity, RectNorm } from "../../lib/forensics/types";
import { EVIDENCE_PLAIN, SEVERITY_PLAIN, friendlyFinding } from "../../lib/forensics/plain-language";
import type { MuPdfPageAudit } from "../../lib/forensics/workers/mupdf.worker";

const SEVERITY_LABEL: Record<FindingSeverity, string> = {
  critical: "Crítico",
  high: "Alto",
  medium: "Medio",
  low: "Bajo",
  info: "Info",
};

const EVIDENCE_RAW: Record<AuditFinding["evidence"], string> = {
  direct: "direct",
  heuristic: "heuristic",
  unavailable: "unavailable",
};

export function FindingCard({ finding }: { finding: AuditFinding }) {
  const plain = friendlyFinding(finding);
  const changed = plain.title !== finding.title || plain.summary !== finding.summary;
  return (
    <article className={`finding-card severity-${finding.severity}`}>
      <div className="finding-card-head">
        <span className={`finding-severity severity-${finding.severity}`} title={`Gravedad técnica: ${SEVERITY_LABEL[finding.severity]}`}>
          {SEVERITY_PLAIN[finding.severity]}
        </span>
        <span className={`finding-evidence evidence-${finding.evidence}`} title={`Valor técnico: ${EVIDENCE_RAW[finding.evidence]}`}>
          {EVIDENCE_PLAIN[finding.evidence]} ({EVIDENCE_RAW[finding.evidence]})
        </span>
        {finding.references[0]?.page && <span>Pág. {finding.references[0].page}</span>}
      </div>
      <strong>{plain.title}</strong>
      <p>{plain.summary}</p>
      {plain.recommendation && <small>{plain.recommendation}</small>}
      {changed && (
        <details className="finding-technical">
          <summary>Ver detalle técnico original</summary>
          <strong>{finding.title}</strong>
          <p>{finding.summary}</p>
          <code>{finding.id}</code>
        </details>
      )}
    </article>
  );
}

export function AuditPagePreview({
  blob,
  pageNumber,
  glyphBoxes,
  heatmapRects,
}: {
  blob: Blob;
  pageNumber: number;
  glyphBoxes: MuPdfPageAudit["glyphBoxes"];
  heatmapRects: RectNorm[];
}) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [width, setWidth] = useState(0);
  const [previewSize, setPreviewSize] = useState<{ width: number; height: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!container) return;
    const observer = new ResizeObserver(() => setWidth(container.clientWidth));
    observer.observe(container);
    setWidth(container.clientWidth);
    return () => observer.disconnect();
  }, [container]);

  useEffect(() => {
    if (!canvas || width <= 0) return;
    let cancelled = false;
    let task: PDFDocumentLoadingTask | null = null;
    let render: RenderTask | null = null;
    setLoading(true);
    setError(null);
    // Pdf.js takes ownership of typed arrays; give it a private copy of the input.
    void blob.arrayBuffer().then(async (buffer) => {
      if (cancelled) return;
      task = pdfjs.getDocument({
        data: new Uint8Array(buffer),
        enableXfa: false,
        stopAtErrors: true,
        maxImageSize: 12_000_000,
      });
      const doc = await task.promise;
      const page: PDFPageProxy = await doc.getPage(pageNumber);
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(1.5, (width - 32) / base.width);
      const viewport = page.getViewport({ scale: Math.max(0.25, scale) });
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.ceil(viewport.width * dpr);
      canvas.height = Math.ceil(viewport.height * dpr);
      canvas.style.width = `${Math.ceil(viewport.width)}px`;
      canvas.style.height = `${Math.ceil(viewport.height)}px`;
      setPreviewSize({ width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) });
      render = page.render({
        canvas,
        viewport,
        transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
      });
      await render.promise;
      if (!cancelled) setLoading(false);
    }).catch((reason: unknown) => {
      if (cancelled) return;
      setError(reason instanceof Error ? reason.message : "No se pudo renderizar esta página.");
      setLoading(false);
    });

    return () => {
      cancelled = true;
      render?.cancel();
      if (task) void task.destroy();
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [blob, pageNumber, canvas, width]);

  return (
    <div className="audit-page-frame" ref={setContainer}>
      <div
        className="audit-page-canvas-wrap"
        style={previewSize ? { width: `${previewSize.width}px`, height: `${previewSize.height}px` } : undefined}
      >
        <canvas ref={setCanvas} aria-label={`Render de página ${pageNumber}`} />
        {(glyphBoxes.length > 0 || heatmapRects.length > 0) && (
          <svg className="audit-heatmap" viewBox="0 0 1 1" preserveAspectRatio="none" aria-label="Mapa de calor de señales de texto">
            {heatmapRects.map((box, index) => (
              <rect key={`contrast-${index}`} x={box.x} y={box.y} width={box.w} height={box.h} fill="#4a4a48" fillOpacity={0.22} stroke="#4a4a48" strokeWidth="0.0007"><title>Variación tonal baja dentro de la caja de texto</title></rect>
            ))}
            {glyphBoxes.map((box, index) => {
              const color = box.flags & (4 | 8) ? "#862d28" : box.flags & 2 ? "#8a6f2f" : "#141414";
              const label = [
                box.flags & 1 ? "subpunto" : "",
                box.flags & 2 ? "relleno blanco" : "",
                box.flags & 4 ? "zero-width" : "",
                box.flags & 8 ? "bidi" : "",
              ].filter(Boolean).join(", ");
              return <rect key={`glyph-${index}`} x={box.x} y={box.y} width={box.w} height={box.h} fill={color} fillOpacity={0.32} stroke={color} strokeWidth="0.0007"><title>{label}</title></rect>;
            })}
          </svg>
        )}
      </div>
      {(glyphBoxes.length > 0 || heatmapRects.length > 0) && <span className="audit-heatmap-legend">Mapa indicativo · gris baja variación tonal · tinta subpunto · ámbar relleno blanco · rojo Unicode invisible/bidi</span>}
      {loading && <div className="audit-page-overlay"><LoaderCircle className="spin" size={20} />Renderizando…</div>}
      {error && <div className="audit-page-overlay audit-page-error" role="alert"><AlertTriangle size={20} />{error}</div>}
    </div>
  );
}
