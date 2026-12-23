import { useEffect, useState, type MouseEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, LoaderCircle, Minus, Plus, RotateCcw } from "lucide-react";

const DEFAULT_FONT_SIZE = 17;
const FONT_MIN = 12;
const FONT_MAX = 34;

async function openExternal(href: string): Promise<void> {
  try {
    if ("__TAURI_INTERNALS__" in window) {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(href);
      return;
    }
  } catch {
    /* Si falla el plugin, se intenta con el navegador */
  }
  window.open(href, "_blank", "noopener,noreferrer");
}

function handleLinkClick(
  event: MouseEvent<HTMLAnchorElement>,
  href: string | undefined,
): void {
  if (!href) return;
  if (href.startsWith("#")) return;
  event.preventDefault();
  void openExternal(href);
}

export default function TextViewer({
  blob,
  kind,
}: {
  blob: Blob;
  kind: "text" | "markdown";
}) {
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);

  useEffect(() => {
    let cancelled = false;
    setContent(null);
    setError(null);
    blob
      .text()
      .then((text) => {
        if (!cancelled) setContent(text);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "No se pudo leer el documento.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [blob]);

  const changeFontSize = (delta: number) =>
    setFontSize((current) =>
      Math.min(FONT_MAX, Math.max(FONT_MIN, current + delta)),
    );

  return (
    <div className="viewer text-viewer">
      <div className="viewer-toolbar">
        <div className="tool-group">
          <span className="toolbar-note">
            {kind === "markdown" ? "Documento Markdown" : "Documento de texto"}
          </span>
        </div>
        <div className="tool-group">
          <button
            type="button"
            className="tool-btn"
            onClick={() => changeFontSize(-1)}
            disabled={fontSize <= FONT_MIN}
            aria-label="Reducir tamaño del texto"
            title="Reducir texto"
          >
            <Minus size={17} aria-hidden />
          </button>
          <span className="zoom-label">{fontSize} px</span>
          <button
            type="button"
            className="tool-btn"
            onClick={() => changeFontSize(1)}
            disabled={fontSize >= FONT_MAX}
            aria-label="Aumentar tamaño del texto"
            title="Aumentar texto"
          >
            <Plus size={17} aria-hidden />
          </button>
          <button
            type="button"
            className="tool-btn"
            onClick={() => setFontSize(DEFAULT_FONT_SIZE)}
            disabled={fontSize === DEFAULT_FONT_SIZE}
            aria-label="Restablecer tamaño del texto"
            title="Tamaño original"
          >
            <RotateCcw size={16} aria-hidden />
          </button>
        </div>
      </div>

      <div className="text-stage">
        {error ? (
          <div className="viewer-error" role="alert">
            <AlertTriangle size={26} aria-hidden />
            <h3>No se pudo abrir el documento</h3>
            <p>{error}</p>
          </div>
        ) : content === null ? (
          <div className="viewer-loading" role="status">
            <LoaderCircle className="spin" size={24} aria-hidden />
            Cargando documento…
          </div>
        ) : (
          <article className="text-paper">
            {kind === "markdown" ? (
              <div className="markdown-body" style={{ fontSize: `${fontSize}px` }}>
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    a: ({ href, children, ...props }) => (
                      <a
                        {...props}
                        href={href}
                        onClick={(event) => handleLinkClick(event, href)}
                      >
                        {children}
                      </a>
                    ),
                  }}
                >
                  {content}
                </ReactMarkdown>
              </div>
            ) : (
              <pre className="plain-text" style={{ fontSize: `${fontSize}px` }}>
                {content}
              </pre>
            )}
          </article>
        )}
      </div>
    </div>
  );
}
