import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronsUpDown } from "lucide-react";

export interface YearMarker {
  year: number;
  ratio: number;
  dayIndex: number;
  count: number;
}

export interface MonthTick {
  ratio: number;
  year: number;
  month: number;
}

interface TimelineScrubberProps {
  yearMarkers: YearMarker[];
  monthTicks: MonthTick[];
  thumbRatio: number;
  activeYear: number | null;
  activeLabel: string;
  isScrolling: boolean;
  isScrubbing: boolean;
  onScrubStart: () => void;
  onScrubMove: (ratio: number) => void;
  onScrubEnd: () => void;
  onJumpToYear: (year: number, dayIndex: number) => void;
  getLabelAtRatio: (ratio: number) => string;
}

const MIN_YEAR_LABEL_GAP_PX = 24;
const MIN_MONTH_TICK_GAP_PX = 14;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function TimelineScrubber({
  yearMarkers,
  monthTicks,
  thumbRatio,
  activeYear,
  activeLabel,
  isScrolling,
  isScrubbing,
  onScrubStart,
  onScrubMove,
  onScrubEnd,
  onJumpToYear,
  getLabelAtRatio,
}: TimelineScrubberProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [trackHeight, setTrackHeight] = useState(420);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [isPointerInside, setIsPointerInside] = useState(false);

  const isVisible = isScrolling || isScrubbing || isPointerInside;

  useEffect(() => {
    if (!isVisible) {
      setHoverRatio(null);
    }
  }, [isVisible]);

  const dragStateRef = useRef<{
    pointerId: number | null;
    startY: number;
    moved: boolean;
    clickedYear: YearMarker | null;
  }>({
    pointerId: null,
    startY: 0,
    moved: false,
    clickedYear: null,
  });

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const update = () => {
      const h = el.clientHeight;
      if (h > 0) setTrackHeight(h);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Prevent accidental text selection while scrubbing
  useEffect(() => {
    if (!isScrubbing) return;
    const prev = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.userSelect = prev;
    };
  }, [isScrubbing]);

  const computeRatioFromClientY = useCallback((clientY: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return 0;
    return clamp((clientY - rect.top) / rect.height, 0, 1);
  }, []);

  // Anti-collision layout for year tags so labels never overlap
  const laidOutYears = useMemo(() => {
    if (yearMarkers.length === 0) return [];
    const total = yearMarkers.length;
    const lastPx = yearMarkers[total - 1].ratio * trackHeight;
    let prevShownPx = -Infinity;

    return yearMarkers.map((marker, idx) => {
      const yPx = marker.ratio * trackHeight;
      const isFirst = idx === 0;
      const isLast = idx === total - 1;
      let showLabel = false;

      if (isFirst) {
        showLabel = true;
      } else if (isLast) {
        showLabel = yPx - prevShownPx >= MIN_YEAR_LABEL_GAP_PX - 2;
      } else {
        const farFromPrev = yPx - prevShownPx >= MIN_YEAR_LABEL_GAP_PX;
        const farFromLast = lastPx - yPx >= MIN_YEAR_LABEL_GAP_PX - 2;
        showLabel = farFromPrev && farFromLast;
      }

      if (showLabel) {
        prevShownPx = yPx;
      }

      return { ...marker, showLabel };
    });
  }, [yearMarkers, trackHeight]);

  // Sparse subtle horizontal ticks for months between year markers
  const visibleMonthTicks = useMemo(() => {
    if (monthTicks.length === 0 || trackHeight < 120) return [];
    const yearPositions = yearMarkers.map((m) => m.ratio * trackHeight);
    const result: MonthTick[] = [];
    let lastPx = -Infinity;

    for (const tick of monthTicks) {
      const yPx = tick.ratio * trackHeight;
      if (yPx - lastPx < MIN_MONTH_TICK_GAP_PX) continue;
      const nearYear = yearPositions.some((yp) => Math.abs(yp - yPx) < 12);
      if (nearYear) continue;
      result.push(tick);
      lastPx = yPx;
    }
    return result;
  }, [monthTicks, yearMarkers, trackHeight]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const el = trackRef.current;
    if (!el) return;

    // Check if user pressed directly on a year tag button or the thumb handle
    const targetEl = e.target as HTMLElement | null;
    const yearBtn = targetEl?.closest<HTMLElement>("[data-year-index]");
    const onThumb = Boolean(targetEl?.closest(".timeline-scrubber__thumb-wrap"));
    const clickedYear =
      yearBtn && yearBtn.dataset.yearIndex !== undefined
        ? (yearMarkers[Number(yearBtn.dataset.yearIndex)] ?? null)
        : null;

    dragStateRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      moved: false,
      clickedYear,
    };

    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unavailable
    }

    // On touchscreens, avoid accidental instant jump when brushing the track;
    // only jump immediately if pressing the thumb directly or using a mouse.
    if (!clickedYear && (e.pointerType !== "touch" || onThumb)) {
      dragStateRef.current.moved = true;
      onScrubStart();
      onScrubMove(computeRatioFromClientY(e.clientY));
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ratio = computeRatioFromClientY(e.clientY);

    if (dragStateRef.current.pointerId === e.pointerId) {
      if (!dragStateRef.current.moved) {
        const threshold = e.pointerType === "touch" ? 8 : 4;
        if (Math.abs(e.clientY - dragStateRef.current.startY) >= threshold) {
          dragStateRef.current.moved = true;
          onScrubStart();
          onScrubMove(ratio);
        }
      } else {
        onScrubMove(ratio);
      }
      return;
    }

    if (e.pointerType === "mouse") {
      setHoverRatio(ratio);
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (dragStateRef.current.pointerId !== e.pointerId) return;
    const { moved, clickedYear } = dragStateRef.current;
    dragStateRef.current.pointerId = null;
    dragStateRef.current.clickedYear = null;

    try {
      trackRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (moved) {
      onScrubEnd();
    } else if (!cancelled && clickedYear) {
      onJumpToYear(clickedYear.year, clickedYear.dayIndex);
    }
  };

  const hoverLabel = hoverRatio !== null ? getLabelAtRatio(hoverRatio) : "";
  const showActiveBubble = (isScrubbing || isScrolling) && Boolean(activeLabel);
  const showHoverBubble = !isScrubbing && hoverRatio !== null && Boolean(hoverLabel);

  // Keep bubble vertically within track bounds so it doesn't clip at top/bottom
  const clampedThumbPct = clamp(thumbRatio, 0, 1) * 100;
  const clampedHoverPct = hoverRatio !== null ? clamp(hoverRatio, 0, 1) * 100 : 0;

  return (
    <aside
      className={`timeline-scrubber ${isVisible ? "is-visible" : ""} ${
        isScrubbing ? "is-scrubbing" : ""
      } ${isScrolling ? "is-scrolling" : ""}`}
      aria-label="时间线年份快速导航"
      aria-hidden={!isVisible}
    >
      <div
        ref={trackRef}
        className="timeline-scrubber__track"
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") {
            setIsPointerInside(true);
          }
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onPointerLeave={() => {
          setIsPointerInside(false);
          if (dragStateRef.current.pointerId === null) {
            setHoverRatio(null);
          }
        }}
      >
        {/* Subtle vertical track rail */}
        <div className="timeline-scrubber__rail" aria-hidden="true" />

        {/* Subtle intermediate month ticks */}
        {visibleMonthTicks.map((tick) => (
          <div
            key={`${tick.year}-${tick.month}`}
            className="timeline-scrubber__month-tick"
            style={{ top: `${tick.ratio * 100}%` }}
            aria-hidden="true"
          />
        ))}

        {/* Year tag + horizontal tick markers */}
        {laidOutYears.map((marker, idx) => {
          const isActive = activeYear === marker.year;
          return (
            <button
              key={marker.year}
              type="button"
              data-year-index={idx}
              className={`timeline-scrubber__year ${isActive ? "is-active" : ""} ${
                marker.showLabel ? "" : "is-compact"
              }`}
              style={{ top: `${marker.ratio * 100}%` }}
              title={`跳转到 ${marker.year} 年 (${marker.count} 项)`}
            >
              {marker.showLabel && (
                <span className="timeline-scrubber__year-tag tnum">{marker.year}</span>
              )}
              <span className="timeline-scrubber__year-line" aria-hidden="true" />
            </button>
          );
        })}

        {/* Hover preview hairline + YYYY年M月 tooltip (desktop mouse hover) */}
        {showHoverBubble && (
          <div
            className="timeline-scrubber__hover-indicator"
            style={{ top: `${clampedHoverPct}%` }}
            aria-hidden="true"
          >
            <div className="timeline-scrubber__bubble timeline-scrubber__bubble--hover tnum">
              {hoverLabel}
            </div>
            <div className="timeline-scrubber__hover-line" />
          </div>
        )}

        {/* Active draggable scrollbar thumb + YYYY年M月 floating bubble */}
        <div
          className="timeline-scrubber__thumb-wrap"
          style={{ top: `${clampedThumbPct}%` }}
          aria-hidden="true"
        >
          {showActiveBubble && (
            <div
              className={`timeline-scrubber__bubble tnum ${
                isScrubbing ? "timeline-scrubber__bubble--scrubbing" : ""
              }`}
            >
              {activeLabel}
            </div>
          )}
          <div className="timeline-scrubber__thumb">
            <ChevronsUpDown size={11} strokeWidth={2.5} className="timeline-scrubber__thumb-icon" />
          </div>
        </div>
      </div>
    </aside>
  );
}
