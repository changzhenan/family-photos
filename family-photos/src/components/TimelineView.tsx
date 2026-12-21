import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Film,
  Grid2x2,
  Grid3x3,
  Heart,
  Image as ImageIcon,
  LayoutGrid,
  Play,
} from "lucide-react";
import { fetchDays, fetchPhotosForDays, thumbUrl } from "../lib/api";
import { dayIdToYmd, formatCount, formatDayHeading, formatDuration } from "../lib/format";
import { loadDensity, saveDensity } from "../lib/navigation";
import type { DayBucket, GridDensity, MediaFilter, PhotoItem, TimelineFilter } from "../types";
import { IosNavBar } from "./IosNavBar";
import { TimelineScrubber, type MonthTick, type YearMarker } from "./TimelineScrubber";

interface TimelineViewProps {
  title: string;
  subtitle?: string;
  filter?: TimelineFilter;
  showMediaFilters?: boolean;
  mediaFilter?: MediaFilter;
  onMediaFilterChange?: (next: MediaFilter) => void;
  onBack?: () => void;
  onOpenPhoto: (photos: PhotoItem[], index: number) => void;
  onOpenSettings: () => void;
}

interface DayLayoutItem {
  index: number;
  bucket: DayBucket;
  year: number;
  month: number;
  day: number;
  isYearStart: boolean;
  yearTotalCount: number;
  estimatedGridHeight: number;
  top: number;
  height: number;
  bottom: number;
}

const RENDER_OVERSCAN_PX = 1400;
const FETCH_OVERSCAN_PX = 750;
const SCROLL_IDLE_MS = 1600;

const DENSITY_CYCLE: readonly GridDensity[] = ["comfortable", "compact", "justified"];
const DENSITY_LABEL: Record<GridDensity, string> = {
  comfortable: "标准网格",
  compact: "紧凑网格",
  justified: "原比例网格",
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function estimateDayMetrics(
  count: number,
  isYearStart: boolean,
  showYearBanner: boolean,
  density: GridDensity,
  containerWidth: number,
  isMobile: boolean,
): { totalHeight: number; gridHeight: number } {
  const safeCount = Math.max(1, count);
  const safeWidth = Math.max(240, containerWidth);
  const yearBannerH = isYearStart && showYearBanner ? (isMobile ? 42 : 52) : 0;
  const headH = isMobile ? 32 : 36;
  const sectionPadBottom = isMobile ? 16 : 22;

  let gridH = 180;
  if (density === "comfortable") {
    const gap = 2;
    if (isMobile) {
      const gridW = safeWidth + 28;
      const tileH = (gridW - gap * 2) / 3;
      const rows = Math.ceil(safeCount / 3);
      gridH = rows * tileH + (rows - 1) * gap;
    } else {
      const cols = Math.max(1, Math.floor((safeWidth + gap) / (172 + gap)));
      const tileH = (safeWidth - gap * (cols - 1)) / cols;
      const rows = Math.ceil(safeCount / cols);
      gridH = rows * tileH + (rows - 1) * gap;
    }
  } else if (density === "compact") {
    const gap = 2;
    if (isMobile) {
      const gridW = safeWidth + 28;
      const tileH = (gridW - gap * 4) / 5;
      const rows = Math.ceil(safeCount / 5);
      gridH = rows * tileH + (rows - 1) * gap;
    } else {
      const cols = Math.max(1, Math.floor((safeWidth + gap) / (112 + gap)));
      const tileH = (safeWidth - gap * (cols - 1)) / cols;
      const rows = Math.ceil(safeCount / cols);
      gridH = rows * tileH + (rows - 1) * gap;
    }
  } else {
    const rowH = isMobile ? 126 : 206;
    const gap = 2;
    const gridW = isMobile ? safeWidth + 28 : safeWidth;
    const avgTileW = rowH * 1.18;
    const cols = Math.max(1, Math.round((gridW + gap) / (avgTileW + gap)));
    const rows = Math.ceil(safeCount / cols);
    gridH = rows * rowH + (rows - 1) * gap;
  }

  return {
    gridHeight: Math.round(gridH),
    totalHeight: Math.round(yearBannerH + headH + gridH + sectionPadBottom),
  };
}

function findDayIndexAtY(layout: DayLayoutItem[], y: number): number {
  if (layout.length === 0) return 0;
  if (y <= 0) return 0;
  let lo = 0;
  let hi = layout.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (layout[mid].bottom <= y) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

const PhotoTile = memo(function PhotoTile({
  photo,
  density,
  onSelect,
}: {
  photo: PhotoItem;
  density: GridDensity;
  onSelect: (photo: PhotoItem) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  const aspect = photo.w > 0 && photo.h > 0 ? photo.w / photo.h : 1;
  const justifiedStyle =
    density === "justified"
      ? {
          flexGrow: Math.min(2.6, Math.max(0.65, aspect)),
          flexBasis: `${Math.round(Math.min(340, Math.max(110, 185 * aspect)))}px`,
        }
      : undefined;

  return (
    <div
      className="photo-tile"
      style={justifiedStyle}
      role="button"
      tabIndex={0}
      onClick={() => onSelect(photo)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(photo);
        }
      }}
    >
      {imgFailed ? (
        <div className={`tile-fallback ${photo.isvideo ? "tile-fallback--video" : ""}`}>
          {photo.isvideo ? (
            <div className="tile-fallback__play">
              <Play size={18} fill="#ffffff" color="#ffffff" />
            </div>
          ) : (
            <ImageIcon size={20} />
          )}
        </div>
      ) : (
        <img
          className="photo-tile__img"
          src={thumbUrl(
            photo.fileid,
            photo.etag,
            density === "compact" ? 280 : 480,
            density !== "justified",
          )}
          alt={photo.basename}
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
        />
      )}

      {/* Subtle Apple-style bottom gradient scrim for video duration or favorite */}
      {(photo.isvideo || photo.isfavorite) && (
        <div className="photo-tile__scrim" aria-hidden="true" />
      )}

      {photo.isfavorite ? (
        <Heart
          size={13}
          className="photo-tile__heart"
          fill="#ffffff"
          color="#ffffff"
          aria-label="已收藏"
        />
      ) : null}

      {photo.isvideo ? (
        <span className="photo-tile__duration tnum">
          {formatDuration(photo.video_duration)}
        </span>
      ) : null}
    </div>
  );
});

interface DayGroupProps {
  item: DayLayoutItem;
  showYearBanner: boolean;
  photos: PhotoItem[] | undefined;
  density: GridDensity;
  onMeasure: (dayid: number, height: number) => void;
  onSelectPhoto: (photo: PhotoItem) => void;
}

const DayGroup = memo(function DayGroup({
  item,
  showYearBanner,
  photos,
  density,
  onMeasure,
  onSelectPhoto,
}: DayGroupProps) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const { bucket, isYearStart, year, yearTotalCount, estimatedGridHeight } = item;
  const heading = useMemo(() => formatDayHeading(bucket.dayid), [bucket.dayid]);
  const isLoaded = photos !== undefined;

  useEffect(() => {
    if (!isLoaded) return;
    const el = sectionRef.current;
    if (!el) return;

    const report = () => {
      const h = el.offsetHeight;
      if (h > 0) onMeasure(bucket.dayid, h);
    };

    report();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isLoaded, bucket.dayid, density, onMeasure]);

  const gridClass =
    density === "compact"
      ? "photo-grid photo-grid--compact"
      : density === "justified"
        ? "photo-grid photo-grid--justified"
        : "photo-grid photo-grid--comfortable";

  const placeholderCount = Math.min(bucket.count, density === "compact" ? 20 : 12);

  return (
    <section ref={sectionRef} className="day-section">
      {showYearBanner && isYearStart && year > 1900 && (
        <div className="year-divider">
          <div className="year-divider__badge">
            <span className="year-divider__year tnum">{year} 年</span>
            <span className="year-divider__count tnum">{formatCount(yearTotalCount)} 项</span>
          </div>
          <div className="year-divider__line" aria-hidden="true" />
        </div>
      )}

      <div className="day-section__head">
        <div className="day-section__title-wrap">
          <h2 className="day-section__title">{heading.title}</h2>
          {heading.subtitle && <span className="day-section__sub">{heading.subtitle}</span>}
        </div>
        <span className="day-section__count tnum">{bucket.count}</span>
      </div>

      {photos === undefined ? (
        <div
          className={`day-placeholder ${gridClass}`}
          style={{ minHeight: estimatedGridHeight }}
        >
          {Array.from({ length: placeholderCount }).map((_, i) => (
            <div key={i} className="skeleton-box" />
          ))}
        </div>
      ) : (
        <div className={gridClass}>
          {photos.map((photo) => (
            <PhotoTile
              key={photo.fileid}
              photo={photo}
              density={density}
              onSelect={onSelectPhoto}
            />
          ))}
        </div>
      )}
    </section>
  );
});

export function TimelineView({
  title,
  subtitle,
  filter,
  showMediaFilters = false,
  mediaFilter: controlledMediaFilter,
  onMediaFilterChange,
  onBack,
  onOpenPhoto,
  onOpenSettings,
}: TimelineViewProps) {
  const [internalMediaFilter, setInternalMediaFilter] = useState<MediaFilter>("all");
  const mediaFilter = controlledMediaFilter ?? internalMediaFilter;
  const setMediaFilter = useCallback(
    (next: MediaFilter) => {
      if (onMediaFilterChange) {
        onMediaFilterChange(next);
      } else {
        setInternalMediaFilter(next);
      }
    },
    [onMediaFilterChange],
  );
  const [density, setDensityState] = useState<GridDensity>(() => loadDensity());
  const cycleDensity = useCallback(() => {
    setDensityState((prev) => {
      const idx = DENSITY_CYCLE.indexOf(prev);
      const next = DENSITY_CYCLE[(idx + 1) % DENSITY_CYCLE.length];
      saveDensity(next);
      return next;
    });
  }, []);

  const [days, setDays] = useState<DayBucket[]>([]);
  const [loadingDays, setLoadingDays] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [photosByDay, setPhotosByDay] = useState<Record<number, PhotoItem[]>>({});

  const listRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(() =>
    typeof window !== "undefined" ? Math.min(window.innerWidth - 48, 1380) : 1080,
  );
  const [viewportH, setViewportH] = useState(() =>
    typeof window !== "undefined" ? window.innerHeight : 800,
  );
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= 900 : false,
  );
  const [scrollTop, setScrollTop] = useState(0);
  const [thumbRatio, setThumbRatio] = useState(0);
  const [isScrolling, setIsScrolling] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [measureVersion, setMeasureVersion] = useState(0);

  const measuredHeightsRef = useRef<Map<number, number>>(new Map());
  const measureRafRef = useRef<number | null>(null);
  const scrollIdleTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  const photosByDayRef = useRef<Record<number, PhotoItem[]>>({});
  photosByDayRef.current = photosByDay;

  const isScrubbingRef = useRef(false);
  isScrubbingRef.current = isScrubbing;

  const scrollTopRef = useRef(0);
  scrollTopRef.current = scrollTop;

  const pendingQueueRef = useRef<number[]>([]);
  const inFlightRef = useRef<Set<number>>(new Set());
  const flushTimerRef = useRef<number | null>(null);
  const requestGenRef = useRef(0);

  const effectiveFilter = useMemo<TimelineFilter>(() => {
    const merged: TimelineFilter = { ...(filter ?? {}) };
    if (showMediaFilters) {
      if (mediaFilter === "fav") merged.fav = true;
      if (mediaFilter === "vid") merged.vid = true;
    }
    return merged;
  }, [filter, showMediaFilters, mediaFilter]);

  const filterKey = JSON.stringify(effectiveFilter);

  useEffect(() => {
    const controller = new AbortController();
    requestGenRef.current += 1;
    setLoadingDays(true);
    setError(null);
    setPhotosByDay({});
    photosByDayRef.current = {};
    measuredHeightsRef.current.clear();
    pendingQueueRef.current = [];
    inFlightRef.current.clear();
    setScrollTop(0);
    setThumbRatio(0);

    fetchDays(effectiveFilter, controller.signal)
      .then((list) => {
        setDays(list);
        setLoadingDays(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "加载照片失败");
        setLoadingDays(false);
      });

    return () => {
      controller.abort();
      if (flushTimerRef.current) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
    };
  }, [filterKey]);

  const widthBucket = Math.round(containerWidth / 12);
  useEffect(() => {
    measuredHeightsRef.current.clear();
    setMeasureVersion((v) => v + 1);
  }, [density, widthBucket, isMobile]);

  useEffect(() => {
    const onResize = () => {
      setViewportH(window.innerHeight);
      setIsMobile(window.innerWidth <= 900);
      if (listRef.current && listRef.current.clientWidth > 0) {
        setContainerWidth(listRef.current.clientWidth);
      }
    };
    onResize();
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setContainerWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [loadingDays, days.length]);

  const totalCount = useMemo(() => days.reduce((sum, d) => sum + d.count, 0), [days]);

  const yearTotals = useMemo(() => {
    const map = new Map<number, number>();
    for (const d of days) {
      const ymd = dayIdToYmd(d.dayid);
      if (ymd && ymd.year > 1900) {
        map.set(ymd.year, (map.get(ymd.year) ?? 0) + d.count);
      }
    }
    return map;
  }, [days]);

  const showYearBanners = yearTotals.size > 1 || (!onBack && yearTotals.size > 0);

  const { layout, totalHeight, yearMarkers, monthTicks } = useMemo(() => {
    const items: DayLayoutItem[] = [];
    const yMarkers: YearMarker[] = [];
    const mTicks: MonthTick[] = [];
    const seenYears = new Set<number>();
    let prevYear = -1;
    let prevMonthKey = "";
    let cursor = 0;

    for (let i = 0; i < days.length; i += 1) {
      const bucket = days[i];
      const ymd = dayIdToYmd(bucket.dayid);
      const year = ymd?.year ?? 0;
      const month = ymd?.month ?? 0;
      const day = ymd?.day ?? 0;
      const isYearStart = year > 1900 && year !== prevYear;
      if (year > 1900) prevYear = year;

      const est = estimateDayMetrics(
        bucket.count,
        isYearStart,
        showYearBanners,
        density,
        containerWidth,
        isMobile,
      );
      const measured = measuredHeightsRef.current.get(bucket.dayid);
      const height = measured ?? est.totalHeight;
      const top = cursor;
      const bottom = top + height;

      items.push({
        index: i,
        bucket,
        year,
        month,
        day,
        isYearStart,
        yearTotalCount: yearTotals.get(year) ?? 0,
        estimatedGridHeight: est.gridHeight,
        top,
        height,
        bottom,
      });

      if (year > 1900 && !seenYears.has(year)) {
        seenYears.add(year);
        yMarkers.push({
          year,
          ratio: top,
          dayIndex: i,
          count: yearTotals.get(year) ?? 0,
        });
      }

      if (year > 1900 && month > 0) {
        const mKey = `${year}-${month}`;
        if (mKey !== prevMonthKey) {
          prevMonthKey = mKey;
          if (!isYearStart) {
            mTicks.push({
              ratio: top,
              year,
              month,
            });
          }
        }
      }

      cursor = bottom;
    }

    const total = Math.max(cursor, 1);
    for (const ym of yMarkers) {
      ym.ratio = ym.dayIndex === 0 ? 0 : clamp(ym.ratio / total, 0, 1);
    }
    for (const mt of mTicks) {
      mt.ratio = clamp(mt.ratio / total, 0, 1);
    }

    return {
      layout: items,
      totalHeight: cursor,
      yearMarkers: yMarkers,
      monthTicks: mTicks,
    };
  }, [days, density, containerWidth, isMobile, showYearBanners, yearTotals, measureVersion]);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const getListTop = useCallback(() => {
    const el = listRef.current;
    if (!el) return 0;
    return el.getBoundingClientRect().top + window.scrollY;
  }, []);

  const getMaxScrollY = useCallback(() => {
    return Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  }, []);

  const handleMeasureDay = useCallback((dayid: number, newHeight: number) => {
    const prev = measuredHeightsRef.current.get(dayid);
    const currentItem = layoutRef.current.find((d) => d.bucket.dayid === dayid);
    const baseline = prev ?? currentItem?.height ?? newHeight;
    const delta = newHeight - baseline;
    if (Math.abs(delta) <= 4) return;

    measuredHeightsRef.current.set(dayid, newHeight);

    if (!isScrubbingRef.current && currentItem && currentItem.bottom <= scrollTopRef.current - 20) {
      window.scrollBy(0, delta);
    }

    if (measureRafRef.current === null) {
      measureRafRef.current = window.requestAnimationFrame(() => {
        measureRafRef.current = null;
        setMeasureVersion((v) => v + 1);
      });
    }
  }, []);

  useEffect(() => {
    return () => {
      if (measureRafRef.current !== null) window.cancelAnimationFrame(measureRafRef.current);
      if (scrollIdleTimerRef.current !== null) window.clearTimeout(scrollIdleTimerRef.current);
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  const markScrolling = useCallback(() => {
    setIsScrolling(true);
    if (scrollIdleTimerRef.current !== null) {
      window.clearTimeout(scrollIdleTimerRef.current);
    }
    scrollIdleTimerRef.current = window.setTimeout(() => {
      scrollIdleTimerRef.current = null;
      setIsScrolling(false);
    }, SCROLL_IDLE_MS);
  }, []);

  useEffect(() => {
    const syncScroll = () => {
      const sy = window.scrollY;
      const listTop = getListTop();
      const relTop = Math.max(0, sy - listTop);
      setScrollTop(relTop);
      if (!isScrubbingRef.current) {
        const maxY = getMaxScrollY();
        setThumbRatio(maxY > 0 ? clamp(sy / maxY, 0, 1) : 0);
      }
    };

    const onScroll = () => {
      if (!isScrubbingRef.current) {
        markScrolling();
      }
      if (scrollRafRef.current === null) {
        scrollRafRef.current = window.requestAnimationFrame(() => {
          scrollRafRef.current = null;
          syncScroll();
        });
      }
    };

    syncScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
    };
  }, [getListTop, getMaxScrollY, markScrolling, totalHeight]);

  const { startIdx, endIdx, topSpacerHeight, bottomSpacerHeight } = useMemo(() => {
    if (layout.length === 0) {
      return { startIdx: 0, endIdx: -1, topSpacerHeight: 0, bottomSpacerHeight: 0 };
    }
    const minY = Math.max(0, scrollTop - RENDER_OVERSCAN_PX);
    const maxY = scrollTop + viewportH + RENDER_OVERSCAN_PX;
    const sIdx = findDayIndexAtY(layout, minY);
    const eIdx = findDayIndexAtY(layout, maxY);
    return {
      startIdx: sIdx,
      endIdx: eIdx,
      topSpacerHeight: layout[sIdx].top,
      bottomSpacerHeight: Math.max(0, totalHeight - layout[eIdx].bottom),
    };
  }, [layout, scrollTop, viewportH, totalHeight]);

  const getDayAtRatio = useCallback(
    (ratio: number): DayLayoutItem | null => {
      if (layout.length === 0) return null;
      const r = clamp(ratio, 0, 1);
      const targetY = r * Math.max(0, totalHeight - 1);
      return layout[findDayIndexAtY(layout, targetY)] ?? layout[0];
    },
    [layout, totalHeight],
  );

  const getLabelAtRatio = useCallback(
    (ratio: number): string => {
      const item = getDayAtRatio(ratio);
      if (!item || item.year <= 1900) return "";
      return `${item.year}年${item.month}月`;
    },
    [getDayAtRatio],
  );

  const activeDay = useMemo(() => {
    if (layout.length === 0) return null;
    if (isScrubbing) {
      return getDayAtRatio(thumbRatio);
    }
    const focalY = clamp(
      scrollTop + thumbRatio * Math.max(0, viewportH - 140),
      0,
      Math.max(0, totalHeight - 1),
    );
    return layout[findDayIndexAtY(layout, focalY)] ?? layout[0];
  }, [layout, isScrubbing, thumbRatio, scrollTop, viewportH, totalHeight, getDayAtRatio]);

  const activeYear = activeDay && activeDay.year > 1900 ? activeDay.year : null;
  const activeLabel =
    activeDay && activeDay.year > 1900 ? `${activeDay.year}年${activeDay.month}月` : "";

  const flushBatch = useCallback(() => {
    flushTimerRef.current = null;
    const batch: number[] = [];
    while (pendingQueueRef.current.length > 0 && batch.length < 12) {
      const id = pendingQueueRef.current.shift()!;
      if (photosByDayRef.current[id] !== undefined || inFlightRef.current.has(id)) continue;
      batch.push(id);
      inFlightRef.current.add(id);
    }
    if (batch.length === 0) return;

    const gen = requestGenRef.current;
    void fetchPhotosForDays(batch, effectiveFilter)
      .then((items) => {
        if (requestGenRef.current !== gen) return;
        const grouped: Record<number, PhotoItem[]> = {};
        for (const id of batch) grouped[id] = [];
        for (const item of items) {
          if (!grouped[item.dayid]) grouped[item.dayid] = [];
          grouped[item.dayid].push(item);
        }
        setPhotosByDay((prev) => ({ ...prev, ...grouped }));
      })
      .catch(() => undefined)
      .finally(() => {
        for (const id of batch) inFlightRef.current.delete(id);
        if (
          requestGenRef.current === gen &&
          pendingQueueRef.current.length > 0 &&
          !flushTimerRef.current
        ) {
          flushTimerRef.current = window.setTimeout(flushBatch, 40);
        }
      });
  }, [effectiveFilter]);

  useEffect(() => {
    if (layout.length === 0) return;
    const fetchMinY = Math.max(0, scrollTop - FETCH_OVERSCAN_PX);
    const fetchMaxY = scrollTop + viewportH + FETCH_OVERSCAN_PX;
    const fStart = findDayIndexAtY(layout, fetchMinY);
    const fEnd = findDayIndexAtY(layout, fetchMaxY);
    const centerIdx = findDayIndexAtY(layout, scrollTop + viewportH * 0.35);

    const needed: Array<{ dayid: number; dist: number }> = [];
    for (let i = fStart; i <= fEnd; i += 1) {
      const id = layout[i].bucket.dayid;
      if (photosByDayRef.current[id] === undefined && !inFlightRef.current.has(id)) {
        needed.push({ dayid: id, dist: Math.abs(i - centerIdx) });
      }
    }
    needed.sort((a, b) => a.dist - b.dist);
    pendingQueueRef.current = needed.map((n) => n.dayid);

    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }

    if (pendingQueueRef.current.length > 0) {
      const delay = isScrubbing ? 160 : 30;
      flushTimerRef.current = window.setTimeout(flushBatch, delay);
    }
  }, [layout, scrollTop, viewportH, isScrubbing, flushBatch]);

  const handleScrubStart = useCallback(() => {
    isScrubbingRef.current = true;
    setIsScrubbing(true);
  }, []);

  const handleScrubMove = useCallback(
    (ratio: number) => {
      const r = clamp(ratio, 0, 1);
      setThumbRatio(r);
      const maxY = getMaxScrollY();
      const targetY = Math.round(r * maxY);
      const listTop = getListTop();
      setScrollTop(Math.max(0, targetY - listTop));
      window.scrollTo({ top: targetY, behavior: "instant" as ScrollBehavior });
    },
    [getMaxScrollY, getListTop],
  );

  const handleScrubEnd = useCallback(() => {
    isScrubbingRef.current = false;
    setIsScrubbing(false);
    markScrolling();
  }, [markScrolling]);

  const handleJumpToYear = useCallback(
    (_year: number, dayIndex: number) => {
      const item = layoutRef.current[dayIndex];
      if (!item) return;
      const listTop = getListTop();
      const maxY = getMaxScrollY();
      const navOffset = 58;
      const targetY = clamp(Math.round(listTop + item.top - navOffset), 0, maxY);
      const distance = Math.abs(targetY - window.scrollY);
      window.scrollTo({
        top: targetY,
        behavior: (distance > 4200 ? "instant" : "smooth") as ScrollBehavior,
      });
      markScrolling();
    },
    [getListTop, getMaxScrollY, markScrolling],
  );

  const handleSelectPhoto = useCallback(
    (clicked: PhotoItem) => {
      const flat: PhotoItem[] = [];
      for (const bucket of days) {
        const list = photosByDayRef.current[bucket.dayid];
        if (list) flat.push(...list);
      }
      const idx = flat.findIndex((p) => p.fileid === clicked.fileid);
      if (idx >= 0) {
        onOpenPhoto(flat, idx);
      } else {
        onOpenPhoto([clicked], 0);
      }
    },
    [days, onOpenPhoto],
  );

  // Dynamic title matching active media filter
  const resolvedTitle = showMediaFilters
    ? mediaFilter === "fav"
      ? "个人收藏"
      : mediaFilter === "vid"
        ? "视频"
        : "图库"
    : title;

  const resolvedSubtitle = onBack
    ? `${subtitle ? `${subtitle} · ` : ""}${formatCount(totalCount)} 项`
    : undefined;

  const DensityIcon =
    density === "compact" ? Grid3x3 : density === "justified" ? LayoutGrid : Grid2x2;

  const densityButton = (
    <button
      type="button"
      className="ios-circle-btn"
      onClick={cycleDensity}
      title={`切换网格视图（当前：${DENSITY_LABEL[density]}）`}
      aria-label={`切换网格视图，当前为${DENSITY_LABEL[density]}`}
    >
      <DensityIcon size={16} strokeWidth={1.85} />
    </button>
  );

  const showScrubber =
    !error &&
    !loadingDays &&
    days.length > 1 &&
    (yearMarkers.length > 1 || totalHeight > viewportH * 1.15);

  const visibleLayoutItems =
    endIdx >= startIdx ? layout.slice(startIdx, endIdx + 1) : [];

  const yearSpanText =
    yearMarkers.length > 1
      ? `${yearMarkers[yearMarkers.length - 1].year} – ${yearMarkers[0].year}`
      : yearMarkers.length === 1
        ? `${yearMarkers[0].year} 年`
        : "";

  const footerPrimaryText = showMediaFilters
    ? mediaFilter === "fav"
      ? `${formatCount(totalCount)} 张收藏的照片与视频`
      : mediaFilter === "vid"
        ? `${formatCount(totalCount)} 个视频`
        : `${formatCount(totalCount)} 项照片与视频`
    : `${formatCount(totalCount)} 项照片与视频`;

  return (
    <div className="timeline-page">
      <IosNavBar
        title={resolvedTitle}
        subtitle={resolvedSubtitle}
        onBack={onBack}
        rightAction={densityButton}
        onOpenSettings={onOpenSettings}
        belowTitle={
          showMediaFilters ? (
            <div className="library-filter-bar">
              <div className="ios-segmented" role="tablist" aria-label="媒体筛选">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mediaFilter === "all"}
                  className={`ios-segmented__btn ${mediaFilter === "all" ? "is-active" : ""}`}
                  onClick={() => setMediaFilter("all")}
                >
                  全部
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mediaFilter === "fav"}
                  className={`ios-segmented__btn ${mediaFilter === "fav" ? "is-active" : ""}`}
                  onClick={() => setMediaFilter("fav")}
                >
                  收藏
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mediaFilter === "vid"}
                  className={`ios-segmented__btn ${mediaFilter === "vid" ? "is-active" : ""}`}
                  onClick={() => setMediaFilter("vid")}
                >
                  视频
                </button>
              </div>
            </div>
          ) : undefined
        }
      />

      {error && (
        <div className="empty-state">
          <h3>暂时无法加载</h3>
          <p>{error}</p>
        </div>
      )}

      {!error && loadingDays && (
        <div className="day-placeholder photo-grid photo-grid--comfortable">
          {Array.from({ length: 18 }).map((_, i) => (
            <div key={i} className="skeleton-box" />
          ))}
        </div>
      )}

      {!error && !loadingDays && days.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__icon">
            {showMediaFilters && mediaFilter === "fav" ? (
              <Heart size={26} strokeWidth={1.6} />
            ) : showMediaFilters && mediaFilter === "vid" ? (
              <Film size={26} strokeWidth={1.6} />
            ) : (
              <ImageIcon size={26} strokeWidth={1.6} />
            )}
          </div>
          {showMediaFilters && mediaFilter === "fav" ? (
            <>
              <h3>还没有收藏的照片</h3>
              <p>浏览时轻点心形图标，将喜欢的瞬间保存在这里</p>
            </>
          ) : showMediaFilters && mediaFilter === "vid" ? (
            <>
              <h3>还没有视频</h3>
              <p>珍贵的动态回忆会在这里汇聚</p>
            </>
          ) : (
            <>
              <h3>这里还没有照片</h3>
              <p>换个筛选条件或稍后再来看看</p>
            </>
          )}
        </div>
      )}

      {!error && !loadingDays && days.length > 0 && (
        <>
          <div ref={listRef} className="timeline-list" style={{ minHeight: totalHeight }}>
            {topSpacerHeight > 0 && (
              <div
                className="timeline-spacer"
                style={{ height: topSpacerHeight }}
                aria-hidden="true"
              />
            )}

            {visibleLayoutItems.map((item) => (
              <DayGroup
                key={item.bucket.dayid}
                item={item}
                showYearBanner={showYearBanners}
                photos={photosByDay[item.bucket.dayid]}
                density={density}
                onMeasure={handleMeasureDay}
                onSelectPhoto={handleSelectPhoto}
              />
            ))}

            {bottomSpacerHeight > 0 && (
              <div
                className="timeline-spacer"
                style={{ height: bottomSpacerHeight }}
                aria-hidden="true"
              />
            )}
          </div>

          {/* Apple Photos Classic Quiet Bottom Summary */}
          <footer className="library-footer tnum">
            <div className="library-footer__primary">{footerPrimaryText}</div>
            {yearSpanText && <div className="library-footer__sub">{yearSpanText}</div>}
          </footer>
        </>
      )}

      {showScrubber && (
        <TimelineScrubber
          yearMarkers={yearMarkers}
          monthTicks={monthTicks}
          thumbRatio={thumbRatio}
          activeYear={activeYear}
          activeLabel={activeLabel}
          isScrolling={isScrolling}
          isScrubbing={isScrubbing}
          onScrubStart={handleScrubStart}
          onScrubMove={handleScrubMove}
          onScrubEnd={handleScrubEnd}
          onJumpToYear={handleJumpToYear}
          getLabelAtRatio={getLabelAtRatio}
        />
      )}
    </div>
  );
}
