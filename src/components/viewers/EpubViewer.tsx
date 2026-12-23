import { useEffect, useRef, useState } from "react";
import ePub, { type Book, type NavItem, type Rendition } from "epubjs";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  List,
  LoaderCircle,
  Minus,
  Plus,
} from "lucide-react";
import type { Theme } from "../../lib/types";

const FONT_MIN = 70;
const FONT_MAX = 200;
const FONT_STEP = 10;

const PALETTES: Record<Theme, { color: string; background: string; link: string }> = {
  light: { color: "#141414", background: "#fffdf6", link: "#141414" },
  dark: { color: "#ecebe6", background: "#171716", link: "#ecebe6" },
};

function applyTheme(rendition: Rendition, theme: Theme) {
  const palette = PALETTES[theme];
  rendition.themes.override("color", palette.color);
  rendition.themes.override("background", palette.background);
  rendition.themes.select(theme === "dark" ? "freelector-dark" : "freelector-light");
}

function clampProgress(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

export default function EpubViewer({ blob, theme }: { blob: Blob; theme: Theme }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [fontSize, setFontSize] = useState(100);
  const [toc, setToc] = useState<NavItem[]>([]);
  const [showToc, setShowToc] = useState(false);

  const hostRef = useRef<HTMLDivElement>(null);
  const renditionRef = useRef<Rendition | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let cancelled = false;
    let book: Book | null = null;
    let rendition: Rendition | null = null;

    setLoading(true);
    setError(null);
    setProgress(0);
    setToc([]);

    (async () => {
      try {
        const buffer = await blob.arrayBuffer();
        if (cancelled) return;

        const loadedBook = ePub(buffer);
        book = loadedBook;
        await loadedBook.ready;
        if (cancelled) {
          loadedBook.destroy();
          return;
        }

        // Índice (TOC)
        try {
          const navigation = await loadedBook.loaded.navigation;
          if (!cancelled) setToc(navigation?.toc ?? []);
        } catch {
          /* Algunos EPUB no traen índice */
        }

        if (cancelled) return;

        const view = loadedBook.renderTo(host, {
          width: "100%",
          height: "100%",
          spread: "auto",
          flow: "paginated",
          minSpreadWidth: 900,
        });
        rendition = view;
        renditionRef.current = view;

        view.themes.register("freelector-light", {
          a: { color: PALETTES.light.link },
        });
        view.themes.register("freelector-dark", {
          a: { color: PALETTES.dark.link },
        });
        view.themes.fontSize(`${fontSize}%`);
        applyTheme(view, theme);

        view.on("relocated", (location: unknown) => {
          if (cancelled) return;
          const start = (location as { start?: { cfi?: string; percentage?: number } })
            ?.start;
          if (!start) return;
          if (start.cfi && loadedBook.locations.length() > 0) {
            setProgress(clampProgress(loadedBook.locations.percentageFromCfi(start.cfi)));
          } else if (typeof start.percentage === "number") {
            setProgress(clampProgress(start.percentage));
          }
        });

        // Generar localizaciones para poder calcular el porcentaje de lectura
        void loadedBook.locations
          .generate(1200)
          .then(() => {
            if (!cancelled) {
              void view.reportLocation();
            }
          })
          .catch(() => undefined);

        await view.display();
        if (!cancelled) setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : "No se pudo abrir el EPUB.");
      }
    })();

    return () => {
      cancelled = true;
      renditionRef.current = null;
      if (rendition) {
        try {
          rendition.destroy();
        } catch {
          /* ya destruido */
        }
      }
      if (book) {
        try {
          book.destroy();
        } catch {
          /* ya destruido */
        }
      }
    };
    // El documento solo se recarga si cambia el archivo; tema/tamaño se aplican aparte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blob]);

  // Aplicar tema y tamaño de fuente sin recargar el libro
  useEffect(() => {
    const rendition = renditionRef.current;
    if (!rendition) return;
    applyTheme(rendition, theme);
    rendition.themes.fontSize(`${fontSize}%`);
  }, [theme, fontSize]);

  // Navegación con teclado
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowToc(false);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable ||
          target.closest?.(".toc-panel"))
      ) {
        return;
      }
      if (event.key === "ArrowLeft") void renditionRef.current?.prev();
      else if (event.key === "ArrowRight") void renditionRef.current?.next();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const changeFontSize = (delta: number) =>
    setFontSize((current) =>
      Math.min(FONT_MAX, Math.max(FONT_MIN, current + delta)),
    );

  const percent = Math.round(progress * 100);

  return (
    <div className="viewer epub-viewer">
      <div className="viewer-toolbar">
        <div className="tool-group">
          <button
            type="button"
            className="tool-btn"
            onClick={() => setShowToc((current) => !current)}
            aria-label="Índice del libro"
            aria-pressed={showToc}
            title="Índice"
          >
            <List size={18} aria-hidden />
          </button>
          <button
            type="button"
            className="tool-btn"
            onClick={() => void renditionRef.current?.prev()}
            disabled={loading || Boolean(error)}
            aria-label="Página anterior"
            title="Anterior (←)"
          >
            <ChevronLeft size={18} aria-hidden />
          </button>
          <button
            type="button"
            className="tool-btn"
            onClick={() => void renditionRef.current?.next()}
            disabled={loading || Boolean(error)}
            aria-label="Página siguiente"
            title="Siguiente (→)"
          >
            <ChevronRight size={18} aria-hidden />
          </button>
        </div>

        <div className="epub-progress">
          <div className="progress-track" aria-hidden="true">
            <div className="progress-fill" style={{ width: `${percent}%` }} />
          </div>
          <span>{percent}%</span>
        </div>

        <div className="tool-group">
          <button
            type="button"
            className="tool-btn"
            onClick={() => changeFontSize(-FONT_STEP)}
            disabled={fontSize <= FONT_MIN}
            aria-label="Reducir tamaño del texto"
            title="Reducir texto"
          >
            <Minus size={17} aria-hidden />
          </button>
          <span className="zoom-label">{fontSize}%</span>
          <button
            type="button"
            className="tool-btn"
            onClick={() => changeFontSize(FONT_STEP)}
            disabled={fontSize >= FONT_MAX}
            aria-label="Aumentar tamaño del texto"
            title="Aumentar texto"
          >
            <Plus size={17} aria-hidden />
          </button>
        </div>
      </div>

      <div className="epub-body">
        {showToc && (
          <aside className="toc-panel" aria-label="Índice del libro">
            <p className="toc-title">Índice</p>
            {toc.length === 0 ? (
              <p className="toc-empty">Este libro no incluye un índice navegable.</p>
            ) : (
              <TocList
                items={toc}
                depth={0}
                onSelect={(href) => {
                  void renditionRef.current?.display(href);
                  setShowToc(false);
                }}
              />
            )}
          </aside>
        )}

        <div className="epub-area">
          <div className="epub-host" ref={hostRef} />

          {loading && !error && (
            <div className="viewer-loading overlay" role="status">
              <LoaderCircle className="spin" size={24} aria-hidden />
              Cargando EPUB…
            </div>
          )}

          {error && (
            <div className="viewer-error overlay" role="alert">
              <AlertTriangle size={26} aria-hidden />
              <h3>No se pudo mostrar el EPUB</h3>
              <p>{error}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function TocList({
  items,
  depth,
  onSelect,
}: {
  items: NavItem[];
  depth: number;
  onSelect: (href: string) => void;
}) {
  return (
    <>
      {items.map((item, index) => (
        <div key={`${item.href}-${depth}-${index}`}>
          <button
            type="button"
            className="toc-item"
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            onClick={() => {
              if (item.href) onSelect(item.href);
            }}
          >
            {item.label?.trim() || "Sin título"}
          </button>
          {item.subitems && item.subitems.length > 0 && depth < 3 && (
            <TocList items={item.subitems} depth={depth + 1} onSelect={onSelect} />
          )}
        </div>
      ))}
    </>
  );
}
