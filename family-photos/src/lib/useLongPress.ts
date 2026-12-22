import { useCallback, useRef, type MouseEvent, type TouchEvent } from "react";

interface LongPressOptions {
  /** Milliseconds to hold before triggering (default 420ms, iOS feel) */
  delay?: number;
  /** Cancel if finger moves more than this many pixels (default 10px) */
  moveThreshold?: number;
  disabled?: boolean;
  onLongPress: () => void;
}

export interface LongPressHandlers {
  onTouchStart: (e: TouchEvent) => void;
  onTouchMove: (e: TouchEvent) => void;
  onTouchEnd: () => void;
  onTouchCancel: () => void;
  onContextMenu: (e: MouseEvent) => void;
  /** Call inside onClick to ignore the synthetic click emitted right after a long-press */
  consumeLongPressClick: () => boolean;
}

/**
 * Unified mobile long-press (touch) + desktop right-click (contextmenu) handler.
 * Cancels cleanly on scroll/drag and suppresses the trailing synthetic click.
 */
export function useLongPress({
  delay = 480,
  moveThreshold = 7,
  disabled = false,
  onLongPress,
}: LongPressOptions): LongPressHandlers {
  const timerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const startScrollYRef = useRef<number>(0);
  const triggeredRef = useRef(false);

  const clear = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startPosRef.current = null;
  }, []);

  const onTouchStart = useCallback(
    (e: TouchEvent) => {
      if (disabled || e.touches.length !== 1) return;
      triggeredRef.current = false;
      const touch = e.touches[0];
      startPosRef.current = { x: touch.clientX, y: touch.clientY };
      startScrollYRef.current = typeof window !== "undefined" ? window.scrollY : 0;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (
          typeof window !== "undefined" &&
          Math.abs(window.scrollY - startScrollYRef.current) > 4
        ) {
          startPosRef.current = null;
          return;
        }
        triggeredRef.current = true;
        try {
          navigator.vibrate?.(12);
        } catch {
          // ignore if unsupported
        }
        onLongPress();
      }, delay);
    },
    [disabled, delay, onLongPress],
  );

  const onTouchMove = useCallback(
    (e: TouchEvent) => {
      if (!startPosRef.current || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - startPosRef.current.x;
      const dy = touch.clientY - startPosRef.current.y;
      if (dx * dx + dy * dy > moveThreshold * moveThreshold) {
        clear();
      }
    },
    [moveThreshold, clear],
  );

  const onTouchEnd = useCallback(() => {
    clear();
  }, [clear]);

  const onTouchCancel = useCallback(() => {
    clear();
    triggeredRef.current = false;
  }, [clear]);

  const onContextMenu = useCallback(
    (e: MouseEvent) => {
      if (disabled) return;
      e.preventDefault();
      e.stopPropagation();
      clear();
      onLongPress();
    },
    [disabled, clear, onLongPress],
  );

  const consumeLongPressClick = useCallback(() => {
    if (triggeredRef.current) {
      triggeredRef.current = false;
      return true;
    }
    return false;
  }, []);

  return {
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    onContextMenu,
    consumeLongPressClick,
  };
}
