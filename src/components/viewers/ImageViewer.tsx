import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 6;
const ZOOM_STEP = 0.25;
const STAGE_PADDING = 56;

export default function ImageViewer({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [fit, setFit] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    setZoom(1);
    setNatural(null);
    setFit(0);
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const update = () =>
      setStage({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!natural || stage.width === 0 || stage.height === 0) return;
    const availableWidth = Math.max(80, stage.width - STAGE_PADDING);
    const availableHeight = Math.max(80, stage.height - STAGE_PADDING);
    const nextFit = Math.min(
      1,
      availableWidth / natural.width,
      availableHeight / natural.height,
    );
    setFit(nextFit > 0 ? nextFit : 1);
  }, [natural, stage]);

  const handleLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget;
    setNatural({ width: image.naturalWidth, height: image.naturalHeight });
  };

  const changeZoom = (delta: number) =>
    setZoom((current) =>
      Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round((current + delta) * 100) / 100)),
    );

  const displayScale = (fit > 0 ? fit : 1) * zoom;
  const ready = Boolean(natural && fit > 0);

  return (
    <div className="viewer image-viewer">
      <div className="viewer-toolbar">
        <div className="tool-group">
          <span className="toolbar-note">Imagen</span>
        </div>
        <div className="tool-group">
          <button
            type="button"
            className="tool-btn"
            onClick={() => changeZoom(-ZOOM_STEP)}
            disabled={zoom <= ZOOM_MIN}
            aria-label="Reducir imagen"
            title="Reducir"
          >
            <Minus size={17} aria-hidden />
          </button>
          <span className="zoom-label">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="tool-btn"
            onClick={() => changeZoom(ZOOM_STEP)}
            disabled={zoom >= ZOOM_MAX}
            aria-label="Ampliar imagen"
            title="Ampliar"
          >
            <Plus size={17} aria-hidden />
          </button>
          <button
            type="button"
            className="tool-btn"
            onClick={() => setZoom(1)}
            disabled={zoom === 1}
            aria-label="Ajustar imagen"
            title="Ajustar a la ventana"
          >
            <RotateCcw size={16} aria-hidden />
          </button>
        </div>
      </div>

      <div className="image-stage" ref={stageRef}>
        {url && (
          <div className="image-wrap">
            <img
              src={url}
              alt="Imagen del documento"
              draggable={false}
              onLoad={handleLoad}
              style={
                ready && natural
                  ? {
                      width: `${natural.width * displayScale}px`,
                      height: `${natural.height * displayScale}px`,
                    }
                  : { visibility: "hidden" }
              }
            />
          </div>
        )}
      </div>
    </div>
  );
}
