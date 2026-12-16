import { useEffect, useRef, useState } from "react";
import type { PanelLayoutState } from "@/types/workbench";
import { cn } from "@/lib/utils";
import type { WorkspaceBackground } from "./useWorkspaceBackground";

interface WorkspaceLayoutProps {
  background: Pick<WorkspaceBackground, "url" | "visibility">;
  layout: PanelLayoutState;
  onLayoutChange: (updater: (prev: PanelLayoutState) => PanelLayoutState) => void;
  topBar: React.ReactNode;
  leftSidebar: React.ReactNode;
  centerWorkspace: React.ReactNode;
  rightPanel: React.ReactNode;
  bottomConsole: (height: number) => React.ReactNode;
}

const MIN_LEFT = 180;
const MAX_LEFT = 380;
const DEFAULT_LEFT = 240;

const MIN_RIGHT = 310;
const MAX_RIGHT = 620;
const DEFAULT_RIGHT = 400;

const MIN_CENTER = 400;

const MIN_BOTTOM = 64;
const MAX_BOTTOM = 300;
const DEFAULT_BOTTOM = 130;
const SNAP_COLLAPSE_BOTTOM = 52;

type DragTarget = "left" | "right" | "bottom" | null;

export function WorkspaceLayout({
  background,
  layout,
  onLayoutChange,
  topBar,
  leftSidebar,
  centerWorkspace,
  rightPanel,
  bottomConsole,
}: WorkspaceLayoutProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState<DragTarget>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440
  );

  useEffect(() => {
    const resetRootScroll = () => {
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      if (document.documentElement.scrollTop !== 0) {
        document.documentElement.scrollTop = 0;
      }
      if (document.body.scrollTop !== 0) {
        document.body.scrollTop = 0;
      }
    };
    resetRootScroll();
    window.addEventListener("scroll", resetRootScroll, { passive: true });
    return () => window.removeEventListener("scroll", resetRootScroll);
  }, []);

  useEffect(() => {
    const updateWidth = () => {
      const el = containerRef.current;
      setViewportWidth(el ? el.clientWidth : window.innerWidth);
    };
    updateWidth();
    window.addEventListener("resize", updateWidth);
    return () => window.removeEventListener("resize", updateWidth);
  }, []);

  // Derive rendered widths without destructively overwriting user-saved widths on small windows
  const rawLeft = layout.leftCollapsed ? 0 : layout.leftWidth;
  const rawRight = layout.rightCollapsed ? 0 : layout.rightWidth;
  const overflow = Math.max(0, rawLeft + rawRight + MIN_CENTER - viewportWidth);

  const renderedRightWidth = layout.rightCollapsed
    ? 0
    : Math.max(MIN_RIGHT, layout.rightWidth - overflow);
  const remainingOverflow = Math.max(
    0,
    rawLeft + renderedRightWidth + MIN_CENTER - viewportWidth
  );
  const renderedLeftWidth = layout.leftCollapsed
    ? 0
    : Math.max(MIN_LEFT, layout.leftWidth - remainingOverflow);

  useEffect(() => {
    if (!dragging) return;

    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor =
      dragging === "bottom" ? "row-resize" : "col-resize";
    document.body.style.userSelect = "none";

    let rafId: number | null = null;
    let latestX = 0;
    let latestY = 0;

    const flushDragUpdate = () => {
      rafId = null;
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();

      if (dragging === "left") {
        const rawLeft = latestX - rect.left;
        onLayoutChange((prev) => {
          const rightSpace = prev.rightCollapsed ? 0 : prev.rightWidth;
          const dynamicMax = Math.min(
            MAX_LEFT,
            Math.max(MIN_LEFT, rect.width - rightSpace - MIN_CENTER)
          );
          const clamped = Math.min(Math.max(rawLeft, MIN_LEFT), dynamicMax);
          if (prev.leftWidth === clamped && !prev.leftCollapsed) return prev;
          return { ...prev, leftWidth: clamped, leftCollapsed: false };
        });
      } else if (dragging === "right") {
        const rawRight = rect.right - latestX;
        onLayoutChange((prev) => {
          const leftSpace = prev.leftCollapsed ? 0 : prev.leftWidth;
          const dynamicMax = Math.min(
            MAX_RIGHT,
            Math.max(MIN_RIGHT, rect.width - leftSpace - MIN_CENTER)
          );
          const clamped = Math.min(Math.max(rawRight, MIN_RIGHT), dynamicMax);
          if (prev.rightWidth === clamped && !prev.rightCollapsed) return prev;
          return { ...prev, rightWidth: clamped, rightCollapsed: false };
        });
      } else if (dragging === "bottom") {
        const rawBottom = rect.bottom - latestY;
        if (rawBottom < SNAP_COLLAPSE_BOTTOM) {
          onLayoutChange((prev) =>
            prev.bottomCollapsed ? prev : { ...prev, bottomCollapsed: true }
          );
          return;
        }
        const dynamicMaxBottom = Math.min(
          MAX_BOTTOM,
          Math.max(MIN_BOTTOM, Math.round(rect.height * 0.42))
        );
        const clamped = Math.min(
          Math.max(Math.round(rawBottom), MIN_BOTTOM),
          dynamicMaxBottom
        );
        onLayoutChange((prev) => {
          if (prev.bottomHeight === clamped && !prev.bottomCollapsed) {
            return prev;
          }
          return {
            ...prev,
            bottomHeight: clamped,
            bottomCollapsed: false,
          };
        });
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      latestX = e.clientX;
      latestY = e.clientY;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flushDragUpdate);
      }
    };

    const handlePointerUp = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      setDragging(null);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [dragging, onLayoutChange]);

  return (
    <div
      ref={containerRef}
      onScroll={(e) => {
        if (e.currentTarget.scrollTop !== 0) {
          e.currentTarget.scrollTop = 0;
        }
      }}
      className={cn("fixed inset-0 flex flex-col overflow-hidden bg-background text-foreground",
        background.url && "with-wallpaper")}
    >
      {background.url && (
        <img
          alt=""
          draggable={false}
          src={background.url}
          className="workspace-wallpaper"
          style={{ opacity: background.visibility / 100 }}
        />
      )}
      {/* Top IDE Title Bar */}
      {topBar}

      {/* Main Three-Column Workspace */}
      <div className="workspace-body flex-1 min-h-0 overflow-hidden">
        {/* Left Literature Management Column */}
        {!layout.leftCollapsed && (
          <>
            <div
              style={{ width: renderedLeftWidth }}
              className="h-full shrink-0 overflow-hidden"
            >
              {leftSidebar}
            </div>

            {/* Left Resizable Splitter */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="拖动调整左侧文献栏宽度（双击重置）"
              title="拖动调整宽度（双击重置为 240px）"
              data-resize-handle-active={dragging === "left" ? "" : undefined}
              onPointerDown={(e) => {
                e.preventDefault();
                setDragging("left");
              }}
              onDoubleClick={() =>
                onLayoutChange((prev) => ({ ...prev, leftWidth: DEFAULT_LEFT }))
              }
              className="resize-handle"
            />
          </>
        )}

        {/* Center PDF Reader Area (auto-fills remaining width) */}
        <div className="flex-1 min-w-0 h-full overflow-hidden">
          {centerWorkspace}
        </div>

        {/* Right Research Agent Column */}
        {!layout.rightCollapsed && (
          <>
            {/* Right Resizable Splitter */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="拖动调整右侧 Research Agent 宽度（双击重置）"
              title="拖动调整宽度（双击重置为 400px）"
              data-resize-handle-active={dragging === "right" ? "" : undefined}
              onPointerDown={(e) => {
                e.preventDefault();
                setDragging("right");
              }}
              onDoubleClick={() =>
                onLayoutChange((prev) => ({
                  ...prev,
                  rightWidth: DEFAULT_RIGHT,
                }))
              }
              className="resize-handle"
            />

            <div
              style={{ width: renderedRightWidth }}
              className="h-full shrink-0 overflow-hidden"
            >
              {rightPanel}
            </div>
          </>
        )}
      </div>

      {/* Horizontal Splitter when Bottom Experiment Console is Expanded */}
      {!layout.bottomCollapsed && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖动调整底部实验控制台高度（向下拖到底可自动收起，双击重置）"
          title="上下拖动调整高度（向下拖到底自动收起，双击重置为 130px）"
          data-resize-handle-active={dragging === "bottom" ? "" : undefined}
          onPointerDown={(e) => {
            e.preventDefault();
            setDragging("bottom");
          }}
          onDoubleClick={() =>
            onLayoutChange((prev) => ({
              ...prev,
              bottomHeight: DEFAULT_BOTTOM,
            }))
          }
          className="resize-handle-row"
        />
      )}

      {/* Bottom Collapsible Experiment Console */}
      {bottomConsole(layout.bottomHeight)}
    </div>
  );
}
