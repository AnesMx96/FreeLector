import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from "pdfjs-dist";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Eraser,
  Highlighter,
  LoaderCircle,
  Minus,
  MousePointer2,
  PenLine,
  Plus,
  RotateCcw,
  Rows3,
  Square,
  StickyNote,
  Strikethrough,
  Trash2,
  Underline,
} from "lucide-react";
import { pdfjs } from "../../lib/pdfjs";
import {
  getAnnotations,
  saveAnnotations,
} from "../../lib/library";
import type {
  InkAnnotation,
  NoteAnnotation,
  PdfAnnotation,
  RectNorm,
  TextMarkAnnotation,
  TextMarkType,
} from "../../lib/types";

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.1;
const INK_WIDTH = 0.003;

type PdfTool =
  | "select"
  | "highlight"
  | "underline"
  | "strike"
  | "pen"
  | "note"
  | "eraser";

type ViewMode = "scroll" | "page";

const TOOL_COLORS: Array<{ value: string; name: string }> = [
  { value: "#facc15", name: "Amarillo" },
  { value: "#fb923c", name: "Naranja" },
  { value: "#f43f5e", name: "Rojo" },
  { value: "#4ade80", name: "Verde" },
  { value: "#38bdf8", name: "Azul" },
  { value: "#a78bfa", name: "Violeta" },
];

const TEXT_MARK_TOOLS: PdfTool[] = ["highlight", "underline", "strike"];

function describePdfError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "PasswordException") {
      return "El PDF está protegido con contraseña y todavía no se admite.";
    }
    if (err.name === "InvalidPDFException") {
      return "El archivo no parece un PDF válido o está dañado.";
    }
    if (err.message) return err.message;
  }
  return "No se pudo abrir el PDF.";
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

type NoteModalState =
  | { mode: "new"; page: number; x: number; y: number; color: string }
  | { mode: "edit"; note: NoteAnnotation };

export default function PdfViewer({
  blob,
  bookId,
  active = true,
}: {
  blob: Blob;
  bookId: string;
  active?: boolean;
}) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1);
  const [mode, setMode] = useState<ViewMode>("scroll");
  const [stageWidth, setStageWidth] = useState(0);
  const [tool, setTool] = useState<PdfTool>("select");
  const [color, setColor] = useState("#facc15");
  const [annotations, setAnnotations] = useState<PdfAnnotation[]>([]);
  const [annotationsReady, setAnnotationsReady] = useState(false);
  const [noteModal, setNoteModal] = useState<NoteModalState | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [toolNotice, setToolNotice] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef(new Map<number, HTMLDivElement>());
  const annotationsRef = useRef<PdfAnnotation[]>([]);
  const pendingScrollRef = useRef<{ page: number; ratio: number } | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const prevModeRef = useRef<ViewMode>("scroll");

  const numPages = doc?.numPages ?? 0;
  const pageWidth = Math.max(240, stageWidth - 64) * zoom;

  /* ---------- Cargar PDF ---------- */

  useEffect(() => {
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;
    setDoc(null);
    setError(null);
    setPageNum(1);
    setPageInput("1");
    setZoom(1);
    setMode("scroll");
    setTool("select");
    setNoteModal(null);
    setConfirmClear(false);

    (async () => {
      try {
        const buffer = await blob.arrayBuffer();
        const task = pdfjs.getDocument({ data: new Uint8Array(buffer) });
        loadingTask = task;
        const document = await task.promise;
        if (cancelled) return;
        setDoc(document);
      } catch (err) {
        if (!cancelled) setError(describePdfError(err));
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) void loadingTask.destroy();
    };
  }, [blob]);

  /* ---------- Cargar y guardar anotaciones ---------- */

  useEffect(() => {
    let alive = true;
    setAnnotationsReady(false);
    setAnnotations([]);
    annotationsRef.current = [];
    getAnnotations(bookId)
      .then((items) => {
        if (!alive) return;
        annotationsRef.current = items;
        setAnnotations(items);
        setAnnotationsReady(true);
      })
      .catch((err: unknown) => {
        console.error(err);
        if (!alive) return;
        annotationsRef.current = [];
        setAnnotations([]);
        setAnnotationsReady(true);
      });
    return () => {
      alive = false;
    };
  }, [bookId]);

  const applyAnnotations = useCallback(
    (next: PdfAnnotation[]) => {
      annotationsRef.current = next;
      setAnnotations(next);
      void saveAnnotations(bookId, next).catch((err: unknown) => {
        console.error(err);
        setToolNotice("No se pudieron guardar las anotaciones.");
      });
    },
    [bookId],
  );

  const addAnnotation = useCallback(
    (annotation: PdfAnnotation) => {
      applyAnnotations([...annotationsRef.current, annotation]);
    },
    [applyAnnotations],
  );

  const deleteAnnotation = useCallback(
    (id: string) => {
      applyAnnotations(annotationsRef.current.filter((item) => item.id !== id));
    },
    [applyAnnotations],
  );

  const requestNote = useCallback(
    (page: number, x: number, y: number) => {
      setNoteModal({ mode: "new", page, x, y, color });
    },
    [color],
  );

  const openNote = useCallback((note: NoteAnnotation) => {
    setNoteModal({ mode: "edit", note });
  }, []);

  const saveNote = useCallback(
    (text: string, noteColor: string) => {
      if (!noteModal) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      if (noteModal.mode === "new") {
        const note: NoteAnnotation = {
          id: crypto.randomUUID(),
          type: "note",
          page: noteModal.page,
          x: noteModal.x,
          y: noteModal.y,
          color: noteColor,
          text: trimmed,
        };
        addAnnotation(note);
      } else {
        const updated: NoteAnnotation = {
          ...noteModal.note,
          text: trimmed,
          color: noteColor,
        };
        applyAnnotations(
          annotationsRef.current.map((item) =>
            item.id === updated.id ? updated : item,
          ),
        );
      }
      setNoteModal(null);
    },
    [noteModal, addAnnotation, applyAnnotations],
  );

  /* ---------- Medir escenario ---------- */

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const update = () => setStageWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setPageInput(String(pageNum));
  }, [pageNum]);

  /* ---------- Navegación ---------- */

  const jumpToPageElement = useCallback((page: number, smooth = false) => {
    const stage = stageRef.current;
    const element = pageRefs.current.get(page);
    if (!stage || !element) return;
    const stageRect = stage.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const top = stage.scrollTop + (rect.top - stageRect.top) - 18;
    stage.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
  }, []);

  const goToPage = useCallback(
    (next: number, smooth = false) => {
      const target = Math.min(Math.max(1, next), Math.max(1, numPages));
      setPageNum(target);
      if (mode === "scroll") jumpToPageElement(target, smooth);
    },
    [numPages, mode, jumpToPageElement],
  );

  const handleStageScroll = useCallback(() => {
    if (mode !== "scroll" || scrollFrameRef.current !== null) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      const stage = stageRef.current;
      if (!stage) return;
      const stageRect = stage.getBoundingClientRect();
      const marker = stageRect.top + stageRect.height * 0.32;
      const entries = Array.from(pageRefs.current.entries()).sort(
        (a, b) => a[0] - b[0],
      );
      let current = 1;
      for (const [num, element] of entries) {
        const rect = element.getBoundingClientRect();
        if (rect.top <= marker) current = num;
        else break;
      }
      setPageNum((prev) => (prev === current ? prev : current));
    });
  }, [mode]);

  useEffect(
    () => () => {
      if (scrollFrameRef.current !== null) {
        cancelAnimationFrame(scrollFrameRef.current);
      }
    },
    [],
  );

  // Al volver al modo de desplazamiento, colocarse en la página actual
  useEffect(() => {
    if (prevModeRef.current === mode) return;
    prevModeRef.current = mode;
    if (mode === "scroll") {
      const frame = requestAnimationFrame(() => jumpToPageElement(pageNum));
      return () => cancelAnimationFrame(frame);
    }
  }, [mode, pageNum, jumpToPageElement]);

  // Teclado
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (noteModal || confirmClear) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape") {
        if (tool !== "select") {
          event.preventDefault();
          setTool("select");
        }
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        goToPage(pageNum - 1);
      } else if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        goToPage(pageNum + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, pageNum, goToPage, tool, noteModal, confirmClear]);

  /* ---------- Zoom ---------- */

  const changeZoomValue = useCallback(
    (next: number) => {
      const stage = stageRef.current;
      const element = pageRefs.current.get(pageNum);
      if (stage && mode === "scroll" && element) {
        const stageRect = stage.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        if (rect.height > 0) {
          pendingScrollRef.current = {
            page: pageNum,
            ratio: (stageRect.top - rect.top) / rect.height,
          };
        }
      }
      setZoom(next);
    },
    [mode, pageNum],
  );

  useEffect(() => {
    const pending = pendingScrollRef.current;
    if (!pending) return;
    pendingScrollRef.current = null;
    const frame = requestAnimationFrame(() => {
      const stage = stageRef.current;
      const element = pageRefs.current.get(pending.page);
      if (!stage || !element) return;
      const stageRect = stage.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      const pageTop = stage.scrollTop + (rect.top - stageRect.top);
      stage.scrollTo({
        top: Math.max(0, pageTop + pending.ratio * rect.height),
        behavior: "auto",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [zoom]);

  const changeZoom = (delta: number) => {
    const next = Math.min(
      ZOOM_MAX,
      Math.max(ZOOM_MIN, Math.round((zoom + delta) * 100) / 100),
    );
    if (next !== zoom) changeZoomValue(next);
  };

  const commitPage = (event?: FormEvent) => {
    event?.preventDefault();
    const parsed = Number.parseInt(pageInput, 10);
    if (Number.isFinite(parsed) && numPages > 0) {
      const target = Math.min(Math.max(1, parsed), numPages);
      goToPage(target);
      setPageInput(String(target));
    } else {
      setPageInput(String(pageNum));
    }
  };

  const toggleMode = () => setMode((current) => (current === "scroll" ? "page" : "scroll"));

  /* ---------- Herramientas ---------- */

  const selectTool = (next: PdfTool) => {
    if (next !== "select" && next !== "eraser" && !annotationsReady) return;
    setTool(next);
    if (
      (next === "underline" || next === "strike" || next === "pen") &&
      color === "#facc15"
    ) {
      setColor("#f43f5e");
    }
  };

  const registerPageElement = useCallback(
    (page: number, element: HTMLDivElement | null) => {
      if (element) pageRefs.current.set(page, element);
      else pageRefs.current.delete(page);
    },
    [],
  );

  const showPalette = tool !== "select" && tool !== "eraser";
  const pages = Array.from({ length: numPages }, (_, index) => index + 1);

  const renderPage = (pageNumber: number, lazy: boolean) => (
    <PdfPageView
      key={`${doc ? "doc" : "none"}-${pageNumber}`}
      doc={doc as PDFDocumentProxy}
      pageNumber={pageNumber}
      pageWidth={pageWidth}
      lazy={lazy}
      scrollRootRef={stageRef}
      tool={tool}
      color={color}
      annotations={annotations.filter((item) => item.page === pageNumber)}
      onPageElement={registerPageElement}
      onAddAnnotation={addAnnotation}
      onDeleteAnnotation={deleteAnnotation}
      onRequestNote={requestNote}
      onOpenNote={openNote}
    />
  );

  return (
    <div className="viewer pdf-viewer">
      <div className="viewer-toolbar pdf-toolbar">
        <div className="tool-group">
          <button
            type="button"
            className="tool-btn"
            onClick={toggleMode}
            aria-label={
              mode === "scroll"
                ? "Cambiar a vista de página única"
                : "Cambiar a vista de desplazamiento continuo"
            }
            title={
              mode === "scroll"
                ? "Desplazamiento continuo (cambiar a página única)"
                : "Página única (cambiar a desplazamiento continuo)"
            }
            aria-pressed={mode === "page"}
          >
            {mode === "scroll" ? (
              <Rows3 size={18} aria-hidden />
            ) : (
              <Square size={17} aria-hidden />
            )}
          </button>
          <button
            type="button"
            className="tool-btn"
            onClick={() => goToPage(pageNum - 1)}
            disabled={!doc || pageNum <= 1}
            aria-label="Página anterior"
            title="Página anterior (←)"
          >
            <ChevronLeft size={18} aria-hidden />
          </button>
          <form className="page-form" onSubmit={commitPage}>
            <input
              aria-label="Número de página"
              inputMode="numeric"
              value={pageInput}
              disabled={!doc}
              onChange={(event) => setPageInput(event.target.value.replace(/[^\d]/g, ""))}
              onBlur={() => commitPage()}
            />
            <span>/ {numPages || "…"}</span>
          </form>
          <button
            type="button"
            className="tool-btn"
            onClick={() => goToPage(pageNum + 1)}
            disabled={!doc || pageNum >= numPages}
            aria-label="Página siguiente"
            title="Página siguiente (→)"
          >
            <ChevronRight size={18} aria-hidden />
          </button>
        </div>

        <div className="tool-group">
          <button
            type="button"
            className="tool-btn"
            onClick={() => changeZoom(-ZOOM_STEP)}
            disabled={zoom <= ZOOM_MIN}
            aria-label="Reducir zoom"
            title="Reducir zoom"
          >
            <Minus size={17} aria-hidden />
          </button>
          <span className="zoom-label">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="tool-btn"
            onClick={() => changeZoom(ZOOM_STEP)}
            disabled={zoom >= ZOOM_MAX}
            aria-label="Ampliar zoom"
            title="Ampliar zoom"
          >
            <Plus size={17} aria-hidden />
          </button>
          <button
            type="button"
            className="tool-btn"
            onClick={() => {
              if (zoom !== 1) changeZoomValue(1);
            }}
            disabled={zoom === 1}
            aria-label="Ajustar a ancho"
            title="Ajustar a ancho"
          >
            <RotateCcw size={16} aria-hidden />
          </button>
        </div>

        <div
          className="tool-group pdf-annotation-tools"
          role="toolbar"
          aria-label="Herramientas de anotación"
        >
          <button
            type="button"
            className={`tool-btn${tool === "select" ? " active" : ""}`}
            onClick={() => selectTool("select")}
            disabled={!doc}
            aria-label="Seleccionar texto"
            title="Seleccionar texto"
            aria-pressed={tool === "select"}
          >
            <MousePointer2 size={17} aria-hidden />
          </button>
          <button
            type="button"
            className={`tool-btn${tool === "highlight" ? " active" : ""}`}
            onClick={() => selectTool("highlight")}
            disabled={!doc || !annotationsReady}
            aria-label="Resaltar texto"
            title="Resaltar: selecciona texto y suéltalo"
            aria-pressed={tool === "highlight"}
          >
            <Highlighter size={17} aria-hidden />
          </button>
          <button
            type="button"
            className={`tool-btn${tool === "underline" ? " active" : ""}`}
            onClick={() => selectTool("underline")}
            disabled={!doc || !annotationsReady}
            aria-label="Subrayar texto"
            title="Subrayar: selecciona texto y suéltalo"
            aria-pressed={tool === "underline"}
          >
            <Underline size={17} aria-hidden />
          </button>
          <button
            type="button"
            className={`tool-btn${tool === "strike" ? " active" : ""}`}
            onClick={() => selectTool("strike")}
            disabled={!doc || !annotationsReady}
            aria-label="Tachar texto"
            title="Tachar: selecciona texto y suéltalo"
            aria-pressed={tool === "strike"}
          >
            <Strikethrough size={17} aria-hidden />
          </button>
          <button
            type="button"
            className={`tool-btn${tool === "pen" ? " active" : ""}`}
            onClick={() => selectTool("pen")}
            disabled={!doc || !annotationsReady}
            aria-label="Dibujar a mano"
            title="Dibujar a mano alzada"
            aria-pressed={tool === "pen"}
          >
            <PenLine size={17} aria-hidden />
          </button>
          <button
            type="button"
            className={`tool-btn${tool === "note" ? " active" : ""}`}
            onClick={() => selectTool("note")}
            disabled={!doc || !annotationsReady}
            aria-label="Añadir nota"
            title="Añadir nota: haz clic en la página"
            aria-pressed={tool === "note"}
          >
            <StickyNote size={17} aria-hidden />
          </button>
          <button
            type="button"
            className={`tool-btn${tool === "eraser" ? " active" : ""}`}
            onClick={() => selectTool("eraser")}
            disabled={!doc || !annotationsReady}
            aria-label="Borrar anotación"
            title="Borrar: haz clic sobre una anotación"
            aria-pressed={tool === "eraser"}
          >
            <Eraser size={17} aria-hidden />
          </button>

          {showPalette && (
            <div className="color-palette" role="group" aria-label="Color de la anotación">
              {TOOL_COLORS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className={`color-swatch${color === item.value ? " active" : ""}`}
                  style={{ background: item.value }}
                  onClick={() => setColor(item.value)}
                  aria-label={`Color ${item.name}`}
                  title={item.name}
                  aria-pressed={color === item.value}
                >
                  {color === item.value && <Check size={11} aria-hidden />}
                </button>
              ))}
            </div>
          )}

          <span className="toolbar-divider" aria-hidden />

          <button
            type="button"
            className="tool-btn"
            onClick={() => setConfirmClear(true)}
            disabled={annotations.length === 0}
            aria-label="Borrar todas las anotaciones"
            title="Borrar todas las anotaciones"
          >
            <Trash2 size={17} aria-hidden />
          </button>
        </div>
      </div>

      {toolNotice && (
        <div className="pdf-tool-notice" role="status">
          <span>{toolNotice}</span>
          <button type="button" onClick={() => setToolNotice(null)} aria-label="Cerrar aviso">
            ×
          </button>
        </div>
      )}

      <div
        className={`pdf-stage${mode === "page" ? " pdf-stage-single" : " pdf-stage-scroll"}`}
        ref={stageRef}
        onScroll={handleStageScroll}
      >
        {error ? (
          <div className="viewer-error" role="alert">
            <AlertTriangle size={26} aria-hidden />
            <h3>No se pudo mostrar el PDF</h3>
            <p>{error}</p>
          </div>
        ) : !doc ? (
          <div className="viewer-loading" role="status">
            <LoaderCircle className="spin" size={24} aria-hidden />
            Cargando PDF…
          </div>
        ) : mode === "page" ? (
          <div className="pdf-pages pdf-pages-single">
            {renderPage(pageNum, false)}
          </div>
        ) : (
          <div className="pdf-pages">{pages.map((n) => renderPage(n, true))}</div>
        )}
      </div>

      {noteModal && (
        <NoteDialog
          key={
            noteModal.mode === "edit"
              ? noteModal.note.id
              : `new-${noteModal.page}-${noteModal.x.toFixed(3)}-${noteModal.y.toFixed(3)}`
          }
          isNew={noteModal.mode === "new"}
          initialText={noteModal.mode === "edit" ? noteModal.note.text : ""}
          initialColor={noteModal.mode === "edit" ? noteModal.note.color : noteModal.color}
          onCancel={() => setNoteModal(null)}
          onSave={saveNote}
          onDelete={
            noteModal.mode === "edit"
              ? () => {
                  deleteAnnotation(noteModal.note.id);
                  setNoteModal(null);
                }
              : undefined
          }
        />
      )}

      {confirmClear && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => setConfirmClear(false)}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="clear-annotations-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-icon">
              <Trash2 size={22} aria-hidden />
            </div>
            <h3 id="clear-annotations-title">¿Borrar todas las anotaciones?</h3>
            <p>
              Se eliminarán los resaltados, subrayados, trazos y notas de este documento.
              Esta acción no se puede deshacer.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setConfirmClear(false)}
                autoFocus
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  applyAnnotations([]);
                  setConfirmClear(false);
                }}
              >
                Borrar todo
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ==========================================================================
   Página individual del PDF
   ========================================================================== */

interface PdfPageViewProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  pageWidth: number;
  lazy: boolean;
  scrollRootRef: RefObject<HTMLDivElement | null>;
  tool: PdfTool;
  color: string;
  annotations: PdfAnnotation[];
  onPageElement: (page: number, element: HTMLDivElement | null) => void;
  onAddAnnotation: (annotation: PdfAnnotation) => void;
  onDeleteAnnotation: (id: string) => void;
  onRequestNote: (page: number, x: number, y: number) => void;
  onOpenNote: (note: NoteAnnotation) => void;
}

function PdfPageView({
  doc,
  pageNumber,
  pageWidth,
  lazy,
  scrollRootRef,
  tool,
  color,
  annotations,
  onPageElement,
  onAddAnnotation,
  onDeleteAnnotation,
  onRequestNote,
  onOpenNote,
}: PdfPageViewProps) {
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);
  const [textLayerEl, setTextLayerEl] = useState<HTMLDivElement | null>(null);
  const [pageProxy, setPageProxy] = useState<PDFPageProxy | null>(null);
  const [baseSize, setBaseSize] = useState<{ width: number; height: number } | null>(null);
  const [near, setNear] = useState(!lazy);
  const [rendering, setRendering] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const pointsRef = useRef<Array<{ x: number; y: number }> | null>(null);
  const [draft, setDraft] = useState<Array<{ x: number; y: number }> | null>(null);

  const containerRef = useCallback(
    (element: HTMLDivElement | null) => {
      setContainerEl(element);
      onPageElement(pageNumber, element);
    },
    [pageNumber, onPageElement],
  );
  const canvasRef = useCallback((element: HTMLCanvasElement | null) => {
    setCanvasEl(element);
  }, []);
  const textLayerRef = useCallback((element: HTMLDivElement | null) => {
    setTextLayerEl(element);
  }, []);

  // Visibilidad para renderizado perezoso
  useEffect(() => {
    if (!lazy) {
      setNear(true);
      return;
    }
    if (!containerEl) return;
    const root = scrollRootRef.current;
    if (!root) {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setNear(entry.isIntersecting);
      },
      { root, rootMargin: "700px 0px", threshold: 0 },
    );
    observer.observe(containerEl);
    return () => observer.disconnect();
  }, [lazy, containerEl, scrollRootRef]);

  // Cargar la página
  useEffect(() => {
    if (!near || pageProxy) return;
    let cancelled = false;
    doc
      .getPage(pageNumber)
      .then((proxy) => {
        if (cancelled) return;
        const viewport = proxy.getViewport({ scale: 1 });
        setPageProxy(proxy);
        setBaseSize({ width: viewport.width, height: viewport.height });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setRenderError(
          err instanceof Error ? err.message : "No se pudo cargar la página.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [doc, pageNumber, near, pageProxy]);

  const aspect = baseSize ? baseSize.height / baseSize.width : 1.4142;
  const displayWidth = pageWidth;
  const displayHeight = pageWidth * aspect;
  const wrapWidth = Math.floor(displayWidth);
  const wrapHeight = Math.floor(displayHeight);
  const scale = baseSize ? displayWidth / baseSize.width : 1;

  // Renderizar canvas
  useEffect(() => {
    if (!pageProxy || !canvasEl || !near || !baseSize) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    setRenderError(null);
    setRendering(true);

    const viewport = pageProxy.getViewport({ scale: displayWidth / baseSize.width });
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const cssWidth = Math.floor(viewport.width);
    const cssHeight = Math.floor(viewport.height);
    canvasEl.width = Math.max(1, Math.floor(cssWidth * dpr));
    canvasEl.height = Math.max(1, Math.floor(cssHeight * dpr));

    (async () => {
      try {
        task = pageProxy.render({
          canvas: canvasEl,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await task.promise;
        if (!cancelled) setRendering(false);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof Error && err.name === "RenderingCancelledException") return;
        setRendering(false);
        setRenderError(
          err instanceof Error ? err.message : "Error al renderizar la página.",
        );
      }
    })();

    return () => {
      cancelled = true;
      if (task) {
        try {
          task.cancel();
        } catch {
          /* la tarea ya terminó */
        }
      }
    };
  }, [pageProxy, canvasEl, near, baseSize, displayWidth]);

  // Capa de texto seleccionable
  useEffect(() => {
    if (!pageProxy || !textLayerEl || !near || !baseSize) return;
    let cancelled = false;
    let layer: { cancel(): void } | null = null;
    textLayerEl.replaceChildren();

    const viewport = pageProxy.getViewport({ scale: displayWidth / baseSize.width });
    try {
      const textLayer = new pdfjs.TextLayer({
        textContentSource: pageProxy.streamTextContent({
          includeMarkedContent: true,
          disableNormalization: true,
        }),
        container: textLayerEl,
        viewport,
      });
      layer = textLayer;
      textLayer
        .render()
        .then(() => {
          if (cancelled) return;
          const end = document.createElement("div");
          end.className = "endOfContent";
          textLayerEl.append(end);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          if (err instanceof Error && err.name === "AbortException") return;
          console.warn("No se pudo preparar la capa de texto", err);
        });
    } catch (err) {
      console.warn("No se pudo preparar la capa de texto", err);
    }

    return () => {
      cancelled = true;
      if (layer) {
        try {
          layer.cancel();
        } catch {
          /* ya cancelada */
        }
      }
      textLayerEl.replaceChildren();
    };
  }, [pageProxy, textLayerEl, near, baseSize, displayWidth]);

  // Cancelar trazo en curso si cambia la herramienta
  useEffect(() => {
    if (tool !== "pen") {
      pointsRef.current = null;
      setDraft(null);
    }
  }, [tool]);

  const createTextAnnotation = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!TEXT_MARK_TOOLS.includes(tool) || event.button !== 0) return;
    window.setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
      if (!selection.toString().trim()) return;
      if (!containerEl || !textLayerEl) return;
      const range = selection.getRangeAt(0);
      if (!range.intersectsNode(textLayerEl)) return;
      const pageRect = containerEl.getBoundingClientRect();
      if (pageRect.width <= 0 || pageRect.height <= 0) return;

      const rects: RectNorm[] = [];
      for (const raw of Array.from(range.getClientRects())) {
        if (raw.width < 1 || raw.height < 1) continue;
        const left = Math.max(raw.left, pageRect.left);
        const right = Math.min(raw.right, pageRect.right);
        const top = Math.max(raw.top, pageRect.top);
        const bottom = Math.min(raw.bottom, pageRect.bottom);
        if (right - left < 1 || bottom - top < 1) continue;
        rects.push({
          x: (left - pageRect.left) / pageRect.width,
          y: (top - pageRect.top) / pageRect.height,
          w: (right - left) / pageRect.width,
          h: (bottom - top) / pageRect.height,
        });
      }
      if (rects.length === 0) return;

      const annotation: TextMarkAnnotation = {
        id: crypto.randomUUID(),
        type: tool as TextMarkType,
        page: pageNumber,
        color,
        rects,
      };
      onAddAnnotation(annotation);
      selection.removeAllRanges();
    }, 0);
  };

  const handlePageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (tool !== "note" || !containerEl) return;
    const target = event.target as Element | null;
    if (target?.closest(".pdf-note-marker")) return;
    const rect = containerEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.min(0.98, Math.max(0.02, (event.clientX - rect.left) / rect.width));
    const y = Math.min(0.98, Math.max(0.02, (event.clientY - rect.top) / rect.height));
    onRequestNote(pageNumber, x, y);
  };

  const pointFromEvent = (clientX: number, clientY: number) => {
    const rect = containerEl?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clampUnit((clientX - rect.left) / rect.width),
      y: clampUnit((clientY - rect.top) / rect.height),
    };
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (tool !== "pen" || event.button !== 0) return;
    const point = pointFromEvent(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* puntero no capturable */
    }
    pointsRef.current = [point];
    setDraft([point]);
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (tool !== "pen" || !pointsRef.current) return;
    const point = pointFromEvent(event.clientX, event.clientY);
    if (!point) return;
    const points = pointsRef.current;
    const last = points[points.length - 1];
    if (Math.hypot(point.x - last.x, point.y - last.y) < 0.0012) return;
    const next = [...points, point];
    pointsRef.current = next;
    setDraft(next);
  };

  const finishStroke = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!pointsRef.current) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ya liberado */
    }
    const points = pointsRef.current;
    pointsRef.current = null;
    setDraft(null);
    if (points.length === 0) return;
    if (points.length === 1) {
      points.push({ x: points[0].x + 0.0002, y: points[0].y + 0.0002 });
    }
    const annotation: InkAnnotation = {
      id: crypto.randomUUID(),
      type: "ink",
      page: pageNumber,
      color,
      width: INK_WIDTH,
      points,
    };
    onAddAnnotation(annotation);
  };

  const toolClass =
    tool === "select" ? "" : ` tool-${tool}`;

  const cssVars = {
    "--total-scale-factor": scale,
    "--scale-factor": scale,
    "--scale-round-x": "1px",
    "--scale-round-y": "1px",
  } as CSSProperties;

  const eraserPointer = tool === "eraser";
  const strokeWidth = Math.max(1.5, displayWidth * 0.0028);

  const renderAnnotation = (annotation: PdfAnnotation) => {
    if (annotation.type === "note") {
      return (
        <button
          key={annotation.id}
          type="button"
          className={`pdf-note-marker${eraserPointer ? " erasing" : ""}`}
          style={{
            left: `${annotation.x * 100}%`,
            top: `${annotation.y * 100}%`,
            background: annotation.color,
          }}
          onClick={(event) => {
            event.stopPropagation();
            if (eraserPointer) onDeleteAnnotation(annotation.id);
            else onOpenNote(annotation);
          }}
          onPointerDown={(event) => event.stopPropagation()}
          title={annotation.text}
          aria-label={`Nota: ${annotation.text}`}
        >
          <StickyNote size={14} aria-hidden />
        </button>
      );
    }

    if (annotation.type === "ink") {
      const strokeW = Math.max(1.4, annotation.width * displayWidth);
      const points = annotation.points
        .map((point) => `${point.x * displayWidth},${point.y * displayHeight}`)
        .join(" ");
      return (
        <g key={annotation.id} className="pdf-annotation">
          <polyline
            points={points}
            fill="none"
            stroke={annotation.color}
            strokeWidth={strokeW}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <polyline
            className="pdf-hit"
            points={points}
            fill="none"
            stroke="transparent"
            strokeWidth={Math.max(16, strokeW * 4)}
            strokeLinecap="round"
            strokeLinejoin="round"
            onClick={(event) => {
              if (!eraserPointer) return;
              event.stopPropagation();
              onDeleteAnnotation(annotation.id);
            }}
          />
        </g>
      );
    }

    const handleDelete = (event: ReactMouseEvent<SVGElement>) => {
      if (!eraserPointer) return;
      event.stopPropagation();
      onDeleteAnnotation(annotation.id);
    };

    return (
      <g key={annotation.id} className="pdf-annotation">
        {annotation.rects.map((rect, index) => {
          const x = rect.x * displayWidth;
          const y = rect.y * displayHeight;
          const w = rect.w * displayWidth;
          const h = rect.h * displayHeight;
          if (annotation.type === "highlight") {
            return (
              <rect
                key={index}
                x={x}
                y={y}
                width={w}
                height={h}
                rx={Math.min(4, h * 0.18)}
                fill={annotation.color}
                opacity={0.4}
                onClick={handleDelete}
              />
            );
          }
          const lineY =
            annotation.type === "underline" ? y + h * 0.92 : y + h * 0.52;
          return (
            <g key={index}>
              <line
                x1={x}
                y1={lineY}
                x2={x + w}
                y2={lineY}
                stroke={annotation.color}
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                pointerEvents="none"
              />
              <line
                className="pdf-hit"
                x1={x}
                y1={lineY}
                x2={x + w}
                y2={lineY}
                stroke="transparent"
                strokeWidth={Math.max(16, strokeWidth * 5)}
                strokeLinecap="round"
                onClick={handleDelete}
              />
            </g>
          );
        })}
      </g>
    );
  };

  const noteAnnotations = annotations.filter(
    (annotation): annotation is NoteAnnotation => annotation.type === "note",
  );

  return (
    <div
      className={`pdf-page-wrap${toolClass}`}
      ref={containerRef}
      style={{
        width: `${wrapWidth}px`,
        height: `${wrapHeight}px`,
        ...cssVars,
      }}
      onMouseUp={createTextAnnotation}
      onClick={handlePageClick}
      aria-label={`Página ${pageNumber}`}
    >
      {pageProxy && near ? (
        <canvas ref={canvasRef} aria-label={`Página ${pageNumber}`} />
      ) : null}

      {rendering && near && (
        <div className="pdf-rendering" aria-hidden="true">
          <LoaderCircle className="spin" size={20} />
        </div>
      )}

      {pageProxy && near && baseSize ? (
        <div className="textLayer pdf-text-layer" ref={textLayerRef} />
      ) : null}

      {baseSize ? (
        <>
          <svg
            className={`pdf-annotations${tool === "pen" ? " drawing" : ""}${
              eraserPointer ? " erasing" : ""
            }`}
            viewBox={`0 0 ${displayWidth} ${displayHeight}`}
            preserveAspectRatio="none"
            aria-hidden={!eraserPointer}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
          >
            {annotations
              .filter((annotation) => annotation.type !== "note")
              .map(renderAnnotation)}
            {draft && draft.length > 0 && (
              draft.length === 1 ? (
                <circle
                  cx={draft[0].x * displayWidth}
                  cy={draft[0].y * displayHeight}
                  r={Math.max(1.4, displayWidth * INK_WIDTH * 0.5)}
                  fill={color}
                  opacity={0.85}
                />
              ) : (
                <polyline
                  points={draft
                    .map((point) => `${point.x * displayWidth},${point.y * displayHeight}`)
                    .join(" ")}
                  fill="none"
                  stroke={color}
                  strokeWidth={Math.max(1.4, displayWidth * INK_WIDTH)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={0.85}
                />
              )
            )}
          </svg>
          {noteAnnotations.length > 0 && (
            <div className="pdf-notes-layer">
              {noteAnnotations.map(renderAnnotation)}
            </div>
          )}
        </>
      ) : null}

      {renderError && (
        <div className="pdf-page-error" role="alert">
          <AlertTriangle size={20} aria-hidden />
          <span>{renderError}</span>
        </div>
      )}
    </div>
  );
}

/* ==========================================================================
   Diálogo de nota
   ========================================================================== */

function NoteDialog({
  isNew,
  initialText,
  initialColor,
  onCancel,
  onSave,
  onDelete,
}: {
  isNew: boolean;
  initialText: string;
  initialColor: string;
  onCancel: () => void;
  onSave: (text: string, color: string) => void;
  onDelete?: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [color, setColor] = useState(initialColor);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <div
        className="modal note-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="note-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-icon note">
          <StickyNote size={22} aria-hidden />
        </div>
        <h3 id="note-dialog-title">{isNew ? "Nueva nota" : "Editar nota"}</h3>
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              onCancel();
            } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              onSave(text, color);
            }
          }}
          placeholder="Escribe tu nota…"
          rows={4}
          autoFocus
          aria-label="Texto de la nota"
        />
        <div className="note-color-row">
          <span>Color</span>
          <div className="color-palette">
            {TOOL_COLORS.map((item) => (
              <button
                key={item.value}
                type="button"
                className={`color-swatch${color === item.value ? " active" : ""}`}
                style={{ background: item.value }}
                onClick={() => setColor(item.value)}
                aria-label={`Color ${item.name}`}
                title={item.name}
                aria-pressed={color === item.value}
              >
                {color === item.value && <Check size={11} aria-hidden />}
              </button>
            ))}
          </div>
        </div>
        <div className="modal-actions">
          {!isNew && onDelete && (
            <button type="button" className="btn btn-ghost note-delete" onClick={onDelete}>
              <Trash2 size={15} aria-hidden />
              Eliminar
            </button>
          )}
          <span className="modal-spacer" />
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!text.trim()}
            onClick={() => onSave(text, color)}
          >
            Guardar
          </button>
        </div>
      </div>
    </div>
  );
}
