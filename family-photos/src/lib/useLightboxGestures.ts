import { useCallback, useEffect, useRef, useState, type TouchEvent } from "react";

interface UseLightboxGesturesOptions {
  photoKey: number;
  disabled?: boolean;
  canPrev: boolean;
  canNext: boolean;
  canDismiss: boolean;
  onPrev: () => void;
  onNext: () => void;
  onDismiss: () => void;
  onSingleTap: () => void;
}

export interface LightboxGestureState {
  zoom: number;
  panX: number;
  panY: number;
  dragX: number;
  dragY: number;
  isDragging: boolean;
  setZoomLevel: (next: number | ((prev: number) => number)) => void;
  resetTransform: () => void;
  handleTouchStart: (e: TouchEvent) => void;
  handleTouchMove: (e: TouchEvent) => void;
  handleTouchEnd: (e: TouchEvent) => void;
  handleMediaClick: () => void;
  handleMediaDoubleClick: () => void;
}

function getTouchDistance(t1: { clientX: number; clientY: number }, t2: { clientX: number; clientY: number }) {
  const dx = t1.clientX - t2.clientX;
  const dy = t1.clientY - t2.clientY;
  return Math.hypot(dx, dy);
}

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

export function useLightboxGestures({
  photoKey,
  disabled = false,
  canPrev,
  canNext,
  canDismiss,
  onPrev,
  onNext,
  onDismiss,
  onSingleTap,
}: UseLightboxGesturesOptions): LightboxGestureState {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;

  const gestureRef = useRef<{
    mode: "none" | "swipe" | "pan" | "pinch";
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    startDist: number;
    startZoom: number;
    axis: "x" | "y" | null;
    moved: boolean;
  }>({
    mode: "none",
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startDist: 0,
    startZoom: 1,
    axis: null,
    moved: false,
  });

  const singleTapTimerRef = useRef<number | null>(null);
  const lastTapTimeRef = useRef(0);

  const resetTransform = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDrag({ x: 0, y: 0 });
    setIsDragging(false);
  }, []);

  useEffect(() => {
    resetTransform();
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
  }, [photoKey, resetTransform]);

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
      }
    };
  }, []);

  const setZoomLevel = useCallback((next: number | ((prev: number) => number)) => {
    setZoom((prev) => {
      const target = clamp(typeof next === "function" ? next(prev) : next, 1, 4);
      if (target <= 1.01) {
        setPan({ x: 0, y: 0 });
        return 1;
      }
      return target;
    });
  }, []);

  const clampPan = useCallback((x: number, y: number, scale: number) => {
    const maxX = Math.max(0, ((scale - 1) * window.innerWidth) / 2);
    const maxY = Math.max(0, ((scale - 1) * window.innerHeight) / 2);
    return { x: clamp(x, -maxX, maxX), y: clamp(y, -maxY, maxY) };
  }, []);

  const handleTouchStart = useCallback(
    (e: TouchEvent) => {
      if (disabled) return;
      const g = gestureRef.current;
      if (e.touches.length >= 2) {
        g.mode = "pinch";
        g.startDist = getTouchDistance(e.touches[0], e.touches[1]);
        g.startZoom = zoomRef.current;
        g.moved = true;
        setIsDragging(true);
        setDrag({ x: 0, y: 0 });
        return;
      }
      if (e.touches.length === 1) {
        const t = e.touches[0];
        g.startX = t.clientX;
        g.startY = t.clientY;
        g.startPanX = panRef.current.x;
        g.startPanY = panRef.current.y;
        g.axis = null;
        g.moved = false;
        g.mode = zoomRef.current > 1.02 ? "pan" : "swipe";
        setIsDragging(true);
      }
    },
    [disabled],
  );

  const handleTouchMove = useCallback(
    (e: TouchEvent) => {
      if (disabled) return;
      const g = gestureRef.current;

      if (g.mode === "pinch" && e.touches.length >= 2) {
        const dist = getTouchDistance(e.touches[0], e.touches[1]);
        if (g.startDist > 0) {
          const nextZoom = clamp((dist / g.startDist) * g.startZoom, 1, 4);
          setZoom(nextZoom);
          if (nextZoom <= 1.02) {
            setPan({ x: 0, y: 0 });
          } else {
            setPan((prev) => clampPan(prev.x, prev.y, nextZoom));
          }
        }
        return;
      }

      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - g.startX;
      const dy = t.clientY - g.startY;
      if (Math.hypot(dx, dy) > 6) g.moved = true;

      if (g.mode === "pan" && zoomRef.current > 1.02) {
        setPan(clampPan(g.startPanX + dx, g.startPanY + dy, zoomRef.current));
        return;
      }

      if (g.mode === "swipe") {
        if (!g.axis && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
          g.axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
        }
        if (g.axis === "x") {
          const resisted =
            (dx > 0 && !canPrev) || (dx < 0 && !canNext) ? dx * 0.28 : dx;
          setDrag({ x: resisted, y: 0 });
        } else if (g.axis === "y" && canDismiss && dy > 0) {
          setDrag({ x: 0, y: dy });
        }
      }
    },
    [disabled, clampPan, canPrev, canNext, canDismiss],
  );

  const handleTouchEnd = useCallback(
    (e: TouchEvent) => {
      if (disabled) return;
      const g = gestureRef.current;

      if (g.mode === "pinch") {
        if (e.touches.length === 0) {
          g.mode = "none";
          setIsDragging(false);
          if (zoomRef.current < 1.08) {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }
        }
        return;
      }

      if (g.mode === "pan") {
        g.mode = "none";
        setIsDragging(false);
        return;
      }

      if (g.mode === "swipe") {
        const endT = e.changedTouches[0];
        const dx = endT ? endT.clientX - g.startX : 0;
        const dy = endT ? endT.clientY - g.startY : 0;
        const axis = g.axis;
        g.mode = "none";
        g.axis = null;
        setIsDragging(false);
        setDrag({ x: 0, y: 0 });

        if (axis === "x" && Math.abs(dx) > 52) {
          if (dx > 0 && canPrev) onPrev();
          else if (dx < 0 && canNext) onNext();
        } else if (axis === "y" && dy > 90 && canDismiss) {
          onDismiss();
        }
      }
    },
    [disabled, canPrev, canNext, canDismiss, onPrev, onNext, onDismiss],
  );

  const handleMediaClick = useCallback(() => {
    if (gestureRef.current.moved) {
      gestureRef.current.moved = false;
      return;
    }
    const now = Date.now();
    if (now - lastTapTimeRef.current < 260) {
      // Double tap detected
      lastTapTimeRef.current = 0;
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      setZoomLevel((z) => (z > 1.05 ? 1 : 2.2));
      return;
    }
    lastTapTimeRef.current = now;
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
    }
    singleTapTimerRef.current = window.setTimeout(() => {
      singleTapTimerRef.current = null;
      onSingleTap();
    }, 230);
  }, [onSingleTap, setZoomLevel]);

  const handleMediaDoubleClick = useCallback(() => {
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
    lastTapTimeRef.current = 0;
    setZoomLevel((z) => (z > 1.05 ? 1 : 2.2));
  }, [setZoomLevel]);

  return {
    zoom,
    panX: pan.x,
    panY: pan.y,
    dragX: drag.x,
    dragY: drag.y,
    isDragging,
    setZoomLevel,
    resetTransform,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleMediaClick,
    handleMediaDoubleClick,
  };
}
