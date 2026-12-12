"use client";
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { dockSpot, type Area } from "@/draw/placement";
import { nearestEdge, type Edge } from "@/draw/routing";

export const DOCK_MARGIN = 10;
const ARROW_EDGE: Record<string, Edge> = { ArrowUp: "top", ArrowDown: "bottom", ArrowLeft: "left", ArrowRight: "right" };
const NOTHING: Area[] = [];

export type Dock = { edge: Edge; offset: number };

/**
 * A bar docked to a screen edge, never free-floating: dragged by its grip, it
 * docks to the edge nearest where it is let go, `offset` px along it, and an
 * arrow key on the grip sends it to that edge. It stays on screen and clear of
 * `avoid`. The toolbar and the AI panel both move this way.
 */
export function useDock<T extends HTMLElement>({
  initial,
  viewport,
  avoid = NOTHING,
  onPlaced,
  onDock,
}: {
  initial: Dock;
  viewport: { w: number; h: number };
  avoid?: Area[];
  /** where the bar ended up, each time it settles after a move or resize */
  onPlaced?: (rect: DOMRect) => void;
  /** each new dock, so a bar that closes can open where it was left */
  onDock?: (dock: Dock) => void;
}) {
  const [dock, setDockState] = useState(initial);
  // where it shows instead while something in `avoid` is in the way
  const [aside, setAside] = useState<{ offset: number; inset: number } | null>(null);
  const [dragAt, setDragAt] = useState<{ x: number; y: number } | null>(null);
  const ref = useRef<T>(null);
  const grab = useRef({ dx: 0, dy: 0, x: 0, y: 0, lastX: 0, lastY: 0, w: 0, h: 0 });
  const vertical = dock.edge === "left" || dock.edge === "right";

  const setDock = (next: Dock) => {
    setDockState(next);
    setAside(null);
    onDock?.(next);
  };

  // Its length changes with orientation, so the offset can only be kept on
  // screen once it is laid out - after a re-dock, a window resize, or its own
  // size changing.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || dragAt) return;
    const place = () => {
      const r = el.getBoundingClientRect();
      const length = vertical ? r.height : r.width;
      const span = vertical ? window.innerHeight : window.innerWidth;
      const offset = Math.max(DOCK_MARGIN, Math.min(dock.offset, span - length - DOCK_MARGIN));
      if (offset !== dock.offset) {
        setDockState({ edge: dock.edge, offset });
        onDock?.({ edge: dock.edge, offset });
        return;
      }
      const spot = dockSpot(dock.edge, offset, r, { width: window.innerWidth, height: window.innerHeight }, DOCK_MARGIN, avoid);
      const next = spot.offset === offset && spot.inset === DOCK_MARGIN ? null : spot;
      if (next?.offset !== aside?.offset || next?.inset !== aside?.inset) return setAside(next);
      onPlaced?.(r);
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(el);
    return () => resized.disconnect();
  }, [dock, dragAt, vertical, viewport.w, viewport.h, avoid, aside, onPlaced, onDock]);

  function drop(x: number, y: number) {
    if (!dragAt) return;
    setDragAt(null);
    const g = grab.current;
    // a click, not a drag: near a corner the nearest edge would be a coin toss
    if (Math.hypot(x - g.x, y - g.y) < 4) return;
    const edge = nearestEdge(x, y, window.innerWidth, window.innerHeight);
    setDock({ edge, offset: edge === "top" || edge === "bottom" ? dragAt.x : dragAt.y });
  }

  const grip = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      const r = ref.current!.getBoundingClientRect();
      grab.current = {
        dx: e.clientX - r.left,
        dy: e.clientY - r.top,
        x: e.clientX,
        y: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        w: r.width,
        h: r.height,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragAt({ x: r.left, y: r.top });
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      if (!dragAt) return;
      const g = grab.current;
      // Released where the page was not told, such as over the browser's own
      // tabs or address bar: drop it where it was let go.
      if (e.buttons === 0) return drop(g.lastX, g.lastY);
      g.lastX = e.clientX;
      g.lastY = e.clientY;
      // Kept inside the window, so the grip can always be caught again even if
      // a release is missed.
      setDragAt({
        x: Math.max(0, Math.min(e.clientX - g.dx, window.innerWidth - g.w)),
        y: Math.max(0, Math.min(e.clientY - g.dy, window.innerHeight - g.h)),
      });
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      drop(e.clientX, e.clientY);
    },
    onPointerCancel() {
      setDragAt(null);
    },
    onKeyDown(e: KeyboardEvent<HTMLElement>) {
      const edge = ARROW_EDGE[e.key];
      if (!edge) return;
      e.preventDefault();
      setDock({ edge, offset: dock.offset });
    },
  };

  const at = aside ?? { offset: dock.offset, inset: DOCK_MARGIN };
  const style: CSSProperties = {
    position: "fixed",
    ...(dragAt
      ? { left: dragAt.x, top: dragAt.y }
      : dock.edge === "top"
        ? { top: at.inset, left: at.offset }
        : dock.edge === "bottom"
          ? { bottom: at.inset, left: at.offset }
          : dock.edge === "left"
            ? { left: at.inset, top: at.offset }
            : { right: at.inset, top: at.offset }),
  };

  return { ref, dock, vertical, dragging: dragAt !== null, style, grip };
}
