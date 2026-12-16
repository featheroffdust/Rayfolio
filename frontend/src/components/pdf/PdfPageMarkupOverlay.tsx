import { MessageSquareText } from "lucide-react";
import { useRef, useState } from "react";
import type {
  AnnotationItem,
  NormalizedRect,
  PdfMarkupTool,
  StrokePayload,
} from "@/types/workbench";
import { cn } from "@/lib/utils";

interface PdfPageMarkupOverlayProps {
  pageNumber: number;
  annotations: AnnotationItem[];
  activeTool: PdfMarkupTool;
  activeColor: string;
  strokeSizeIndex: 0 | 1 | 2;
  eraserSizeIndex: 0 | 1 | 2;
  showMarkups: boolean;
  nightTone: boolean;
  onCreateFreehandStroke: (
    page: number,
    kind: "ink" | "free_highlight",
    stroke: StrokePayload
  ) => void;
  onOpenSticky: (rect: NormalizedRect, note?: AnnotationItem) => void;
  onEraseAnnotation: (id: string) => void;
}

const PEN_WIDTH_RATIOS: Record<0 | 1 | 2, number> = {
  0: 0.0022,
  1: 0.0038,
  2: 0.0062,
};

const FREE_HIGHLIGHT_WIDTH_RATIOS: Record<0 | 1 | 2, number> = {
  0: 0.016,
  1: 0.024,
  2: 0.035,
};

const ERASER_RADIUS_RATIOS: Record<0 | 1 | 2, number> = {
  0: 0.006,
  1: 0.018,
  2: 0.042,
};

const UNDERLINE_HEIGHT_PX: Record<0 | 1 | 2, string> = {
  0: "1.5px",
  1: "2.3px",
  2: "3.4px",
};

const STRIKE_HEIGHT_PX: Record<0 | 1 | 2, string> = {
  0: "1.4px",
  1: "2.1px",
  2: "3.1px",
};

/** Build smooth quadratic Bezier SVG path in 0..1000 normalized space. */
function pointsToSmoothSvgPath(points: Array<[number, number]>): string {
  if (points.length === 0) return "";
  if (points.length === 1) {
    const [x, y] = points[0];
    return `M ${(x * 1000).toFixed(1)} ${(y * 1000).toFixed(1)} l 0.1 0.1`;
  }
  if (points.length === 2) {
    const [[x0, y0], [x1, y1]] = points;
    return `M ${(x0 * 1000).toFixed(1)} ${(y0 * 1000).toFixed(1)} L ${(
      x1 * 1000
    ).toFixed(1)} ${(y1 * 1000).toFixed(1)}`;
  }

  let d = `M ${(points[0][0] * 1000).toFixed(1)} ${(
    points[0][1] * 1000
  ).toFixed(1)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const cx = points[i][0] * 1000;
    const cy = points[i][1] * 1000;
    const mx = ((points[i][0] + points[i + 1][0]) / 2) * 1000;
    const my = ((points[i][1] + points[i + 1][1]) / 2) * 1000;
    d += ` Q ${cx.toFixed(1)} ${cy.toFixed(1)}, ${mx.toFixed(1)} ${my.toFixed(
      1
    )}`;
  }
  const last = points[points.length - 1];
  d += ` L ${(last[0] * 1000).toFixed(1)} ${(last[1] * 1000).toFixed(1)}`;
  return d;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) {
    return (px - x1) ** 2 + (py - y1) ** 2;
  }
  const t = Math.max(
    0,
    Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy))
  );
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return (px - projX) ** 2 + (py - projY) ** 2;
}

function hitTestAnnotation(
  ann: AnnotationItem,
  nx: number,
  ny: number,
  eraserRadiusRatio: number
): boolean {
  const pad = eraserRadiusRatio;
  for (const r of ann.rects ?? []) {
    if (
      nx >= r.x - pad &&
      nx <= r.x + Math.max(r.w, 0.018) + pad &&
      ny >= r.y - pad &&
      ny <= r.y + Math.max(r.h, 0.018) + pad
    ) {
      return true;
    }
  }
  const pts = ann.strokes?.points ?? [];
  if (pts.length > 0) {
    const radius = Math.max(
      eraserRadiusRatio,
      (ann.strokes?.widthRatio ?? 0.004) * 0.65 + eraserRadiusRatio * 0.75
    );
    const radiusSq = radius * radius;
    if (pts.length === 1) {
      return (nx - pts[0][0]) ** 2 + (ny - pts[0][1]) ** 2 <= radiusSq;
    }
    for (let i = 0; i < pts.length - 1; i += 1) {
      if (
        pointToSegmentDistSq(
          nx,
          ny,
          pts[i][0],
          pts[i][1],
          pts[i + 1][0],
          pts[i + 1][1]
        ) <= radiusSq
      ) {
        return true;
      }
    }
  }
  return false;
}

export function PdfPageMarkupOverlay({
  pageNumber,
  annotations,
  activeTool,
  activeColor,
  strokeSizeIndex,
  eraserSizeIndex,
  showMarkups,
  nightTone,
  onCreateFreehandStroke,
  onOpenSticky,
  onEraseAnnotation,
}: PdfPageMarkupOverlayProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const erasedInDragRef = useRef<Set<string>>(new Set());

  const [draftPoints, setDraftPoints] = useState<Array<[number, number]>>([]);
  const [isPointerDown, setIsPointerDown] = useState(false);
  const [eraserCursor, setEraserCursor] = useState<[number, number] | null>(
    null
  );

  const interactiveSurface =
    activeTool === "pen" ||
    activeTool === "free_highlight" ||
    activeTool === "eraser" ||
    activeTool === "sticky";

  const currentWidthRatio =
    activeTool === "free_highlight"
      ? FREE_HIGHLIGHT_WIDTH_RATIOS[strokeSizeIndex]
      : PEN_WIDTH_RATIOS[strokeSizeIndex];

  const getNormalizedCoords = (
    clientX: number,
    clientY: number
  ): [number, number] | null => {
    const el = surfaceRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const nx = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const ny = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return [Number(nx.toFixed(5)), Number(ny.toFixed(5))];
  };

  const currentEraserRadius = ERASER_RADIUS_RATIOS[eraserSizeIndex];

  const eraseAtPoint = (nx: number, ny: number) => {
    for (const ann of annotations) {
      if (erasedInDragRef.current.has(ann.id)) continue;
      if (hitTestAnnotation(ann, nx, ny, currentEraserRadius)) {
        erasedInDragRef.current.add(ann.id);
        onEraseAnnotation(ann.id);
      }
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interactiveSurface || e.button !== 0) return;
    const pt = getNormalizedCoords(e.clientX, e.clientY);
    if (!pt) return;

    if (activeTool === "sticky") {
      e.preventDefault();
      e.stopPropagation();
      onOpenSticky({ x: pt[0], y: pt[1], w: 0.03, h: 0.03 });
      return;
    }

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsPointerDown(true);

    if (activeTool === "eraser") {
      erasedInDragRef.current.clear();
      setEraserCursor(pt);
      eraseAtPoint(pt[0], pt[1]);
    } else if (activeTool === "pen" || activeTool === "free_highlight") {
      setDraftPoints([pt]);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interactiveSurface) return;
    const pt = getNormalizedCoords(e.clientX, e.clientY);
    if (!pt) return;

    if (activeTool === "eraser") {
      setEraserCursor(pt);
      if (isPointerDown) {
        eraseAtPoint(pt[0], pt[1]);
      }
      return;
    }

    if (!isPointerDown) return;

    if (activeTool === "pen" || activeTool === "free_highlight") {
      setDraftPoints((prev) => {
        if (prev.length === 0) return [pt];
        const start = prev[0];

        // Notability straight-line snapping when holding Shift
        if (e.shiftKey) {
          let endX = pt[0];
          let endY = pt[1];
          const dx = endX - start[0];
          const dy = endY - start[1];
          // Snap horizontal if angle within ~5 degrees
          if (Math.abs(dx) > 0.015 && Math.abs(dy / dx) < 0.09) {
            endY = start[1];
          }
          return [start, [endX, endY]];
        }

        const last = prev[prev.length - 1];
        const distSq = (pt[0] - last[0]) ** 2 + (pt[1] - last[1]) ** 2;
        if (distSq < 0.000008) return prev;
        return [...prev, pt];
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPointerDown) return;
    setIsPointerDown(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (
      (activeTool === "pen" || activeTool === "free_highlight") &&
      draftPoints.length >= 2
    ) {
      onCreateFreehandStroke(
        pageNumber,
        activeTool === "pen" ? "ink" : "free_highlight",
        {
          points: draftPoints,
          widthRatio: currentWidthRatio,
        }
      );
    }
    setDraftPoints([]);
    erasedInDragRef.current.clear();
  };

  if (!showMarkups && !interactiveSurface) {
    return null;
  }

  const textMarkups = showMarkups
    ? annotations.filter(
        (a) =>
          a.kind === "highlight" ||
          a.kind === "underline" ||
          a.kind === "strikethrough"
      )
    : [];
  const strokeMarkups = showMarkups
    ? annotations.filter(
        (a) =>
          (a.kind === "ink" || a.kind === "free_highlight") &&
          a.strokes &&
          a.strokes.points.length >= 2
      )
    : [];
  const stickyMarkups = showMarkups
    ? annotations.filter((a) => a.kind === "sticky" && a.rects.length > 0)
    : [];

  return (
    <div
      ref={surfaceRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={() => {
        if (eraserCursor) setEraserCursor(null);
      }}
      className={cn(
        "absolute inset-0 z-10 select-none",
        interactiveSurface
          ? activeTool === "sticky"
            ? "pointer-events-auto cursor-copy"
            : activeTool === "eraser"
              ? "pointer-events-auto cursor-none touch-none"
              : "pointer-events-auto cursor-crosshair touch-none"
          : "pointer-events-none"
      )}
    >
      {/* Live Variable-Size Circular Eraser Cursor Ring */}
      {activeTool === "eraser" && eraserCursor && (
        <div
          style={{
            left: `${eraserCursor[0] * 100}%`,
            top: `${eraserCursor[1] * 100}%`,
            width: `${Math.max(1.4, currentEraserRadius * 200)}%`,
            aspectRatio: "1 / 1",
            transform: "translate(-50%, -50%)",
          }}
          className={cn(
            "absolute rounded-full border-[1.5px] pointer-events-none z-30 transition-colors",
            isPointerDown
              ? "border-red-500/80 bg-red-400/15 shadow-xs"
              : "border-slate-500/75 bg-white/35 shadow-2xs"
          )}
        />
      )}
      {/* 1. Text Highlights, Underlines & Strikethroughs */}
      {textMarkups.map((ann) =>
        ann.rects.map((r, idx) => {
          if (ann.kind === "highlight") {
            return (
              <div
                key={`${ann.id}-${idx}`}
                style={{
                  left: `${r.x * 100}%`,
                  top: `${r.y * 100}%`,
                  width: `${r.w * 100}%`,
                  height: `${r.h * 100}%`,
                  backgroundColor: ann.color,
                  opacity: nightTone ? 0.34 : 0.42,
                  mixBlendMode: nightTone ? "normal" : "multiply",
                }}
                className="absolute rounded-[2px] pointer-events-none"
              />
            );
          }

          if (ann.kind === "underline") {
            return (
              <div
                key={`${ann.id}-${idx}`}
                style={{
                  left: `${r.x * 100}%`,
                  top: `${(r.y + r.h) * 100}%`,
                  width: `${r.w * 100}%`,
                  height: UNDERLINE_HEIGHT_PX[strokeSizeIndex],
                  backgroundColor: ann.color,
                }}
                className="absolute rounded-full pointer-events-none"
              />
            );
          }

          return (
            <div
              key={`${ann.id}-${idx}`}
              style={{
                left: `${r.x * 100}%`,
                top: `${(r.y + r.h * 0.54) * 100}%`,
                width: `${r.w * 100}%`,
                height: STRIKE_HEIGHT_PX[strokeSizeIndex],
                backgroundColor: ann.color,
              }}
              className="absolute rounded-full pointer-events-none"
            />
          );
        })
      )}

      {/* 2. Vector Ink & Freehand Highlighter SVG Layer */}
      {(strokeMarkups.length > 0 || draftPoints.length >= 2) && (
        <svg
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full pointer-events-none overflow-visible"
        >
          {strokeMarkups.map((ann) => {
            const pts = ann.strokes!.points;
            const widthUnits = (ann.strokes!.widthRatio || 0.0038) * 1000;
            const isFreeHl = ann.kind === "free_highlight";
            return (
              <path
                key={ann.id}
                d={pointsToSmoothSvgPath(pts)}
                fill="none"
                stroke={ann.color}
                strokeWidth={widthUnits}
                strokeLinecap={isFreeHl ? "butt" : "round"}
                strokeLinejoin="round"
                style={{
                  opacity: isFreeHl ? (nightTone ? 0.32 : 0.38) : 0.92,
                  mixBlendMode:
                    isFreeHl && !nightTone ? "multiply" : "normal",
                }}
              />
            );
          })}

          {draftPoints.length >= 2 && (
            <path
              d={pointsToSmoothSvgPath(draftPoints)}
              fill="none"
              stroke={activeColor}
              strokeWidth={currentWidthRatio * 1000}
              strokeLinecap={
                activeTool === "free_highlight" ? "butt" : "round"
              }
              strokeLinejoin="round"
              style={{
                opacity: activeTool === "free_highlight" ? 0.38 : 0.92,
                mixBlendMode:
                  activeTool === "free_highlight" && !nightTone
                    ? "multiply"
                    : "normal",
              }}
            />
          )}
        </svg>
      )}

      {stickyMarkups.map((ann) => {
        const pos = ann.rects[0];
        return (
          <button
            key={ann.id}
            type="button"
            style={{
              "--note-color": ann.color,
              left: `${Math.min(98, Math.max(2, pos.x * 100))}%`,
              top: `${Math.min(98, Math.max(2, pos.y * 100))}%`,
            } as React.CSSProperties}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              if (activeTool === "eraser") onEraseAnnotation(ann.id);
              else onOpenSticky(pos, ann);
            }}
            title={ann.title || ann.note || "点击查看便签批注"}
            className="pdf-sticky-pin absolute pointer-events-auto z-20 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded shadow-sm border border-black/15 flex items-center justify-center text-neutral-900 hover:scale-110 transition-transform"
          >
            <MessageSquareText className="h-3 w-3" />
          </button>
        );
      })}
    </div>
  );
}
