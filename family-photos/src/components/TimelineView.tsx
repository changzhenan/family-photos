import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckSquare,
  EyeOff,
  Film,
  Grid2x2,
  Grid3x3,
  Heart,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  MapPin,
  Play,
  Search,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import {
  batchDeletePhotos,
  batchSetPhotoFavorite,
  batchUpdatePhotoTags,
  deletePhoto,
  fetchDays,
  fetchExcludedIds,
  fetchPhotosForDays,
  fetchRecentlyAdded,
  fetchSinglePlaceInsight,
  fetchTags,
  setClusterCover,
  setPhotoFavorite,
  setPhotosHidden,
  thumbUrl,
} from "../lib/api";
import {
  getCachedDays,
  invalidateDaysCache,
  invalidateTagsCache,
  notifyCoverChanged,
  setCachedDays,
} from "../lib/cache";
import {
  dayIdToYmd,
  formatCount,
  formatDayHeading,
  formatDuration,
  formatFullDateTime,
} from "../lib/format";
import { loadDensity, saveDensity } from "../lib/navigation";
import { useLongPress } from "../lib/useLongPress";
import type {
  CoverTarget,
  DayBucket,
  GridDensity,
  MediaFilter,
  PhotoItem,
  PlaceInsight,
  TimelineFilter,
} from "../types";
import { ContextActionMenu, type ContextMenuItem } from "./ContextActionMenu";
import { IosNavBar } from "./IosNavBar";
import { clearSmartCoverCache } from "./SmartCover";
import { TimelineScrubber, type MonthTick, type YearMarker } from "./TimelineScrubber";

const BatchTagSheet = lazy(() =>
  import("./BatchTagSheet").then((m) => ({ default: m.BatchTagSheet })),
);

interface TimelineViewProps {
  title: string;
  subtitle?: string;
  filter?: TimelineFilter;
  /** Optional pre-fetched days from /api/bootstrap to eliminate first-screen waterfall */
  initialDays?: DayBucket[] | null;
  /** Optional explicit dayIds subset (e.g. for a specific Trip or Check-in Visit) */
  dayIds?: number[];
  /** Optional place osm_id to display Check-in Count & Visit timeline pills */
  placeOsmId?: number;
  /** Optional target for setting manual cover (present in Person & Tag drilldowns) */
  coverTarget?: CoverTarget | null;
  /** External removed/deleted fileids (from Lightbox single delete or tag removal) */
  removedFileIds?: ReadonlySet<number>;
  /** External favorite overrides from Lightbox */
  favoriteOverrides?: Readonly<Record<number, boolean>>;
  showMediaFilters?: boolean;
  mediaFilter?: MediaFilter;
  onMediaFilterChange?: (next: MediaFilter) => void;
  onBack?: () => void;
  /** Open OCR full-text search page (shown on the top-level library tab) */
  onOpenSearch?: () => void;
  onOpenPhoto: (photos: PhotoItem[], index: number, coverContext?: CoverTarget | null) => void;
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

function hydratePreloadedPhotos(daysList: DayBucket[]): Record<number, PhotoItem[]> {
  const initial: Record<number, PhotoItem[]> = {};
  for (const d of daysList) {
    if (Array.isArray(d.detail) && d.detail.length > 0) {
      initial[d.dayid] = d.detail;
    }
  }
  return initial;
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
  isMobile,
  eager,
  highPriority,
  selectMode,
  selected,
  onSelect,
  onLongPressPhoto,
}: {
  photo: PhotoItem;
  density: GridDensity;
  isMobile: boolean;
  eager: boolean;
  highPriority: boolean;
  selectMode: boolean;
  selected: boolean;
  onSelect: (photo: PhotoItem, shiftKey: boolean) => void;
  onLongPressPhoto: (photo: PhotoItem) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const touchMovedRef = useRef(false);

  const handleLongPress = useCallback(() => {
    onLongPressPhoto(photo);
  }, [onLongPressPhoto, photo]);

  const lp = useLongPress({
    disabled: selectMode,
    onLongPress: handleLongPress,
  });

  const aspect = photo.w > 0 && photo.h > 0 ? photo.w / photo.h : 1;
  const justifiedStyle =
    density === "justified"
      ? {
          flexGrow: Math.min(2.6, Math.max(0.65, aspect)),
          flexBasis: `${Math.round(Math.min(340, Math.max(110, 185 * aspect)))}px`,
        }
      : undefined;

  // Use 256px for square grids (matches Nextcloud's cached 256px bucket: ~11KB vs 99KB!)
  const thumbSize = density === "justified" && !isMobile ? 480 : 256;

  return (
    <div
      className={`photo-tile ${selectMode ? "photo-tile--selectable" : ""} ${
        selected ? "is-selected" : ""
      }`}
      data-fileid={photo.fileid}
      data-dayid={photo.dayid}
      style={justifiedStyle}
      role="button"
      tabIndex={0}
      aria-pressed={selectMode ? selected : undefined}
      onTouchStart={(e) => {
        if (e.touches.length === 1) {
          touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
          touchMovedRef.current = false;
        }
        lp.onTouchStart(e);
      }}
      onTouchMove={(e) => {
        if (touchStartRef.current && e.touches.length === 1) {
          const dx = e.touches[0].clientX - touchStartRef.current.x;
          const dy = e.touches[0].clientY - touchStartRef.current.y;
          if (dx * dx + dy * dy > 64) {
            touchMovedRef.current = true;
          }
        }
        lp.onTouchMove(e);
      }}
      onTouchEnd={() => {
        touchStartRef.current = null;
        lp.onTouchEnd();
      }}
      onTouchCancel={() => {
        touchStartRef.current = null;
        touchMovedRef.current = false;
        lp.onTouchCancel();
      }}
      onContextMenu={lp.onContextMenu}
      onClick={(e) => {
        if (touchMovedRef.current) {
          touchMovedRef.current = false;
          return;
        }
        if (lp.consumeLongPressClick()) return;
        onSelect(photo, e.shiftKey);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(photo, e.shiftKey);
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
          src={thumbUrl(photo.fileid, photo.etag, thumbSize, density !== "justified")}
          alt={photo.basename}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          fetchPriority={highPriority ? "high" : undefined}
          draggable={false}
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

      {/* Apple Photos style selection ring / blue checkmark */}
      {selectMode && (
        <span className={`photo-tile__check ${selected ? "is-checked" : ""}`} aria-hidden="true">
          {selected && <Check size={13} strokeWidth={3} />}
        </span>
      )}
    </div>
  );
});

interface DayGroupProps {
  item: DayLayoutItem;
  showYearBanner: boolean;
  photos: PhotoItem[] | undefined;
  density: GridDensity;
  isMobile: boolean;
  eager: boolean;
  selectMode: boolean;
  selectedIds: ReadonlySet<number>;
  onToggleDaySelection: (photos: PhotoItem[]) => void;
  onMeasure: (dayid: number, height: number) => void;
  onSelectPhoto: (photo: PhotoItem, shiftKey: boolean) => void;
  onLongPressPhoto: (photo: PhotoItem) => void;
}

const DayGroup = memo(function DayGroup({
  item,
  showYearBanner,
  photos,
  density,
  isMobile,
  eager,
  selectMode,
  selectedIds,
  onToggleDaySelection,
  onMeasure,
  onSelectPhoto,
  onLongPressPhoto,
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

  if (photos !== undefined && photos.length === 0) {
    return null;
  }

  const gridClass =
    density === "compact"
      ? "photo-grid photo-grid--compact"
      : density === "justified"
        ? "photo-grid photo-grid--justified"
        : "photo-grid photo-grid--comfortable";

  const placeholderCount = Math.min(bucket.count, density === "compact" ? 20 : 12);

  const allDaySelected =
    selectMode &&
    photos !== undefined &&
    photos.length > 0 &&
    photos.every((p) => selectedIds.has(p.fileid));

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
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {selectMode && photos && photos.length > 0 && (
            <button
              type="button"
              className="day-select-all-btn"
              onClick={() => onToggleDaySelection(photos)}
            >
              {allDaySelected ? "取消当日" : "全选当日"}
            </button>
          )}
          <span className="day-section__count tnum">{photos ? photos.length : bucket.count}</span>
        </div>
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
          {photos.map((photo, idx) => (
            <PhotoTile
              key={photo.fileid}
              photo={photo}
              density={density}
              isMobile={isMobile}
              eager={eager}
              highPriority={item.index === 0 && idx < 6}
              selectMode={selectMode}
              selected={selectedIds.has(photo.fileid)}
              onSelect={onSelectPhoto}
              onLongPressPhoto={onLongPressPhoto}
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
  initialDays,
  dayIds,
  placeOsmId,
  coverTarget,
  removedFileIds,
  favoriteOverrides,
  showMediaFilters = false,
  mediaFilter: controlledMediaFilter,
  onMediaFilterChange,
  onBack,
  onOpenSearch,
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

  const [excludedHiddenIds, setExcludedHiddenIds] = useState<Set<number>>(() => new Set());
  const [placeInsight, setPlaceInsight] = useState<PlaceInsight | null>(null);
  const [activeVisitId, setActiveVisitId] = useState<string | null>(null);
  const [localFavOverrides, setLocalFavOverrides] = useState<Record<number, boolean>>({});

  const isViewingHiddenTag = filter?.tags === "已隐藏";
  const isRecentMode = showMediaFilters && mediaFilter === "recent";

  // Load hidden exclusion set in background
  useEffect(() => {
    if (isViewingHiddenTag) return;
    const controller = new AbortController();
    void fetchExcludedIds(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setExcludedHiddenIds(new Set(res.hiddenIds));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [isViewingHiddenTag]);

  // Load place check-in count & visit breakdown when drilling into a Place
  useEffect(() => {
    setActiveVisitId(null);
    if (!placeOsmId) {
      setPlaceInsight(null);
      return;
    }
    const controller = new AbortController();
    void fetchSinglePlaceInsight(placeOsmId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setPlaceInsight(res);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [placeOsmId]);

  const effectiveFilter = useMemo<TimelineFilter>(() => {
    const merged: TimelineFilter = { ...(filter ?? {}) };
    if (showMediaFilters) {
      if (mediaFilter === "fav") merged.fav = true;
      if (mediaFilter === "vid") merged.vid = true;
    }
    return merged;
  }, [filter, showMediaFilters, mediaFilter]);

  const activeDayIdSubset = useMemo<Set<number> | null>(() => {
    if (activeVisitId && placeInsight) {
      const found = placeInsight.visits.find((v) => v.id === activeVisitId);
      if (found) return new Set(found.dayIds);
    }
    if (dayIds && dayIds.length > 0) return new Set(dayIds);
    return null;
  }, [activeVisitId, placeInsight, dayIds]);

  const filterKey = `${isRecentMode ? "__recent__" : JSON.stringify(effectiveFilter)}:${dayIds?.join(",") ?? ""}`;

  const initialSeed = useMemo(() => {
    if (initialDays && initialDays.length > 0) return initialDays;
    return getCachedDays(filterKey);
  }, [filterKey, initialDays]);

  const [days, setDays] = useState<DayBucket[]>(() => initialSeed ?? []);
  const [loadingDays, setLoadingDays] = useState(() => initialSeed === null);
  const [error, setError] = useState<string | null>(null);
  const [photosByDay, setPhotosByDay] = useState<Record<number, PhotoItem[]>>(() =>
    initialSeed ? hydratePreloadedPhotos(initialSeed) : {},
  );

  // Selection, Long-Press Context Menu, Tag Editor & Delete Confirmation State
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const lastSelectedIdRef = useRef<number | null>(null);
  const [anchorPhoto, setAnchorPhoto] = useState<{ fileid: number; dayid: number } | null>(null);
  const [anchorScrollTop, setAnchorScrollTop] = useState<number | null>(null);
  const [rangeSelecting, setRangeSelecting] = useState(false);
  const guideLineRef = useRef<HTMLDivElement | null>(null);
  const lastScrollAtRef = useRef<number>(0);

  const [contextPhoto, setContextPhoto] = useState<PhotoItem | null>(null);
  const [tagSheetFileIds, setTagSheetFileIds] = useState<number[] | null>(null);
  const [deleteConfirmIds, setDeleteConfirmIds] = useState<number[] | null>(null);
  const [quickBusy, setQuickBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Reset selection when switching filter/view
  useEffect(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
    lastSelectedIdRef.current = null;
    setContextPhoto(null);
  }, [filterKey]);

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

  const usedBootstrapRef = useRef<DayBucket[] | null>(initialDays ?? null);

  useEffect(() => {
    const controller = new AbortController();
    requestGenRef.current += 1;
    setError(null);
    measuredHeightsRef.current.clear();
    pendingQueueRef.current = [];
    inFlightRef.current.clear();
    setScrollTop(0);
    setThumbRatio(0);

    if (isRecentMode) {
      setLoadingDays(true);
      setPhotosByDay({});
      photosByDayRef.current = {};
      fetchRecentlyAdded(180, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          const byDay = new Map<number, PhotoItem[]>();
          for (const item of res.items) {
            const list = byDay.get(item.dayid) ?? [];
            list.push(item);
            byDay.set(item.dayid, list);
          }
          const buckets: DayBucket[] = Array.from(byDay.entries())
            .sort((a, b) => b[0] - a[0])
            .map(([dayid, detail]) => ({ dayid, count: detail.length, detail }));
          setDays(buckets);
          const preloaded = hydratePreloadedPhotos(buckets);
          setPhotosByDay(preloaded);
          photosByDayRef.current = preloaded;
          setLoadingDays(false);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setError(err instanceof Error ? err.message : "加载最近添加失败");
          setLoadingDays(false);
        });
      return () => controller.abort();
    }

    if (initialDays && initialDays === usedBootstrapRef.current && (!dayIds || dayIds.length === 0)) {
      usedBootstrapRef.current = null;
      const preloaded = hydratePreloadedPhotos(initialDays);
      setDays(initialDays);
      setPhotosByDay(preloaded);
      photosByDayRef.current = preloaded;
      setCachedDays(filterKey, initialDays);
      setLoadingDays(false);
      return () => controller.abort();
    }

    const cached = getCachedDays(filterKey);
    if (cached && cached.length > 0) {
      const preloaded = hydratePreloadedPhotos(cached);
      setDays(cached);
      setPhotosByDay(preloaded);
      photosByDayRef.current = preloaded;
      setLoadingDays(false);
    } else {
      setLoadingDays(true);
      setPhotosByDay({});
      photosByDayRef.current = {};
    }

    fetchDays(effectiveFilter, controller.signal)
      .then((rawList) => {
        const list =
          dayIds && dayIds.length > 0
            ? rawList.filter((b) => dayIds.includes(b.dayid))
            : rawList;
        setCachedDays(filterKey, list);
        setDays(list);
        const preloaded = hydratePreloadedPhotos(list);
        if (Object.keys(preloaded).length > 0) {
          setPhotosByDay((prev) => {
            const merged = { ...preloaded, ...prev };
            for (const [k, v] of Object.entries(preloaded)) {
              merged[Number(k)] = v;
            }
            photosByDayRef.current = merged;
            return merged;
          });
        }
        setLoadingDays(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (!cached) {
          setError(err instanceof Error ? err.message : "加载照片失败");
        }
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

  const effectivePhotosByDay = useMemo(() => {
    const hasExclusions =
      (removedFileIds && removedFileIds.size > 0) ||
      (!isViewingHiddenTag && excludedHiddenIds.size > 0);
    const hasFavOverrides =
      (favoriteOverrides && Object.keys(favoriteOverrides).length > 0) ||
      Object.keys(localFavOverrides).length > 0;
    if (!hasExclusions && !hasFavOverrides) return photosByDay;

    const filtered: Record<number, PhotoItem[]> = {};
    for (const [k, list] of Object.entries(photosByDay)) {
      filtered[Number(k)] = list
        .filter((p) => {
          if (removedFileIds?.has(p.fileid)) return false;
          if (!isViewingHiddenTag && excludedHiddenIds.has(p.fileid)) return false;
          return true;
        })
        .map((p) => {
          const ov =
            p.fileid in localFavOverrides
              ? localFavOverrides[p.fileid]
              : favoriteOverrides && p.fileid in favoriteOverrides
                ? favoriteOverrides[p.fileid]
                : undefined;
          return ov !== undefined ? { ...p, isfavorite: ov ? 1 : 0 } : p;
        });
    }
    return filtered;
  }, [
    photosByDay,
    removedFileIds,
    isViewingHiddenTag,
    excludedHiddenIds,
    favoriteOverrides,
    localFavOverrides,
  ]);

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

  const displayDays = useMemo(
    () => (activeDayIdSubset ? days.filter((d) => activeDayIdSubset.has(d.dayid)) : days),
    [days, activeDayIdSubset],
  );

  const totalCount = useMemo(
    () => displayDays.reduce((sum, d) => sum + d.count, 0),
    [displayDays],
  );

  const yearTotals = useMemo(() => {
    const map = new Map<number, number>();
    for (const d of displayDays) {
      const ymd = dayIdToYmd(d.dayid);
      if (ymd && ymd.year > 1900) {
        map.set(ymd.year, (map.get(ymd.year) ?? 0) + d.count);
      }
    }
    return map;
  }, [displayDays]);

  const showYearBanners = yearTotals.size > 1 || (!onBack && yearTotals.size > 0);

  const { layout, totalHeight, yearMarkers, monthTicks } = useMemo(() => {
    const items: DayLayoutItem[] = [];
    const yMarkers: YearMarker[] = [];
    const mTicks: MonthTick[] = [];
    const seenYears = new Set<number>();
    let prevYear = -1;
    let prevMonthKey = "";
    let cursor = 0;

    for (let i = 0; i < displayDays.length; i += 1) {
      const bucket = displayDays[i];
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
  }, [displayDays, density, containerWidth, isMobile, showYearBanners, yearTotals, measureVersion]);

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
      lastScrollAtRef.current = performance.now();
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
          flushTimerRef.current = window.setTimeout(flushBatch, 25);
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
      if (isScrubbing) {
        flushTimerRef.current = window.setTimeout(flushBatch, 150);
      } else {
        flushBatch();
      }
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

  const flatLoadedPhotos = useCallback((): PhotoItem[] => {
    const flat: PhotoItem[] = [];
    for (const bucket of days) {
      const list = effectivePhotosByDay[bucket.dayid];
      if (list) flat.push(...list);
    }
    return flat;
  }, [days, effectivePhotosByDay]);

  const handleSelectPhoto = useCallback(
    (clicked: PhotoItem, shiftKey: boolean) => {
      // Guard against accidental clicks while scrubbing or stopping a fast momentum scroll
      if (isScrubbingRef.current || performance.now() - lastScrollAtRef.current < 140) {
        return;
      }

      if (selectMode) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (shiftKey && lastSelectedIdRef.current !== null) {
            const flat = flatLoadedPhotos();
            const a = flat.findIndex((p) => p.fileid === lastSelectedIdRef.current);
            const b = flat.findIndex((p) => p.fileid === clicked.fileid);
            if (a >= 0 && b >= 0) {
              const [lo, hi] = a < b ? [a, b] : [b, a];
              for (let i = lo; i <= hi; i += 1) {
                next.add(flat[i].fileid);
              }
              lastSelectedIdRef.current = clicked.fileid;
              return next;
            }
          }
          if (next.has(clicked.fileid)) {
            next.delete(clicked.fileid);
          } else {
            next.add(clicked.fileid);
          }
          lastSelectedIdRef.current = clicked.fileid;
          return next;
        });
        setAnchorPhoto({ fileid: clicked.fileid, dayid: clicked.dayid });
        setAnchorScrollTop(scrollTopRef.current);
        return;
      }

      const flat = flatLoadedPhotos();
      const idx = flat.findIndex((p) => p.fileid === clicked.fileid);
      if (idx >= 0) {
        onOpenPhoto(flat, idx, coverTarget ?? null);
      } else {
        onOpenPhoto([clicked], 0, coverTarget ?? null);
      }
    },
    [selectMode, flatLoadedPhotos, onOpenPhoto, coverTarget],
  );

  // Range-select from anchorPhoto up to the photo currently aligned with the horizontal guide line
  const handleSelectRangeToGuide = useCallback(async () => {
    if (!anchorPhoto || rangeSelecting) return;
    const guideY =
      guideLineRef.current?.getBoundingClientRect().top ??
      Math.round(window.innerHeight - 138);

    // Find the photo tile intersecting (or closest to) the horizontal guide line
    let targetFileId: number | null = null;
    let targetDayId: number | null = null;

    if (listRef.current) {
      const tiles = listRef.current.querySelectorAll<HTMLElement>(".photo-tile[data-fileid]");
      let bestDist = Infinity;
      let intersectingLast: { fileid: number; dayid: number; right: number } | null = null;

      tiles.forEach((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.height <= 0) return;
        const fid = Number(el.dataset.fileid);
        const did = Number(el.dataset.dayid);
        if (!fid) return;

        if (rect.top <= guideY && rect.bottom >= guideY) {
          // Pick the rightmost tile on the row cut by the guide line
          if (!intersectingLast || rect.right >= intersectingLast.right) {
            intersectingLast = { fileid: fid, dayid: did, right: rect.right };
          }
        } else {
          const midY = (rect.top + rect.bottom) / 2;
          const dist = Math.abs(midY - guideY);
          if (dist < bestDist) {
            bestDist = dist;
            targetFileId = fid;
            targetDayId = did;
          }
        }
      });

      if (intersectingLast !== null) {
        const chosen = intersectingLast as { fileid: number; dayid: number };
        targetFileId = chosen.fileid;
        targetDayId = chosen.dayid;
      }
    }

    // Fallback to the day layout item at guideY if tiles are still loading
    if (targetDayId === null && layoutRef.current.length > 0) {
      const relY = Math.max(0, window.scrollY + guideY - getListTop());
      const idx = findDayIndexAtY(layoutRef.current, relY);
      const dayItem = layoutRef.current[idx];
      if (dayItem) targetDayId = dayItem.bucket.dayid;
    }

    if (targetDayId === null) return;

    const anchorIdx = displayDays.findIndex((d) => d.dayid === anchorPhoto.dayid);
    const targetIdx = displayDays.findIndex((d) => d.dayid === targetDayId);
    if (anchorIdx < 0 || targetIdx < 0) return;

    const [loIdx, hiIdx] = anchorIdx <= targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
    const rangeBuckets = displayDays.slice(loIdx, Math.min(hiIdx + 1, loIdx + 120));

    // Fetch any unloaded days between anchor and target so the selection is 100% continuous
    const missingDayIds = rangeBuckets
      .map((b) => b.dayid)
      .filter((did) => photosByDayRef.current[did] === undefined);

    setRangeSelecting(true);
    try {
      const mergedMap: Record<number, PhotoItem[]> = { ...effectivePhotosByDay };
      if (missingDayIds.length > 0) {
        const fetchedByDay: Record<number, PhotoItem[]> = {};
        for (let i = 0; i < missingDayIds.length; i += 40) {
          const chunk = missingDayIds.slice(i, i + 40);
          const items = await fetchPhotosForDays(chunk, effectiveFilter);
          for (const did of chunk) fetchedByDay[did] = [];
          for (const it of items) {
            if (!fetchedByDay[it.dayid]) fetchedByDay[it.dayid] = [];
            fetchedByDay[it.dayid].push(it);
          }
        }
        setPhotosByDay((prev) => ({ ...prev, ...fetchedByDay }));
        Object.assign(mergedMap, fetchedByDay);
      }

      const ordered: PhotoItem[] = [];
      for (const b of rangeBuckets) {
        const list = mergedMap[b.dayid];
        if (list) ordered.push(...list);
      }
      if (ordered.length === 0) return;

      const aPos = ordered.findIndex((p) => p.fileid === anchorPhoto.fileid);
      const tPos =
        targetFileId !== null
          ? ordered.findIndex((p) => p.fileid === targetFileId)
          : anchorIdx <= targetIdx
            ? ordered.length - 1
            : 0;

      const startPos = aPos >= 0 ? aPos : 0;
      const endPos = tPos >= 0 ? tPos : ordered.length - 1;
      const [s, e] = startPos <= endPos ? [startPos, endPos] : [endPos, startPos];
      const slice = ordered.slice(s, e + 1);

      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const p of slice) next.add(p.fileid);
        return next;
      });
      const endPhoto = ordered[endPos];
      if (endPhoto) {
        lastSelectedIdRef.current = endPhoto.fileid;
        setAnchorPhoto({ fileid: endPhoto.fileid, dayid: endPhoto.dayid });
      }
      setAnchorScrollTop(scrollTopRef.current);
      showToast(`已连续选中 ${slice.length} 项`);
    } catch {
      showToast("连续选择失败，请稍后重试");
    } finally {
      setRangeSelecting(false);
    }
  }, [
    anchorPhoto,
    rangeSelecting,
    displayDays,
    effectivePhotosByDay,
    effectiveFilter,
    getListTop,
    showToast,
  ]);

  const handleLongPressPhoto = useCallback((photo: PhotoItem) => {
    setContextPhoto(photo);
  }, []);

  const handleToggleDaySelection = useCallback((dayPhotos: PhotoItem[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = dayPhotos.every((p) => next.has(p.fileid));
      for (const p of dayPhotos) {
        if (allSelected) next.delete(p.fileid);
        else next.add(p.fileid);
      }
      return next;
    });
  }, []);

  const removeFileIdsFromLocalState = useCallback((idsToRemove: number[]) => {
    const rmSet = new Set(idsToRemove);
    setPhotosByDay((prev) => {
      const next: Record<number, PhotoItem[]> = {};
      for (const [dayid, list] of Object.entries(prev)) {
        next[Number(dayid)] = list.filter((p) => !rmSet.has(p.fileid));
      }
      return next;
    });
    setDays((prev) =>
      prev
        .map((d) => {
          const cur = photosByDayRef.current[d.dayid];
          if (!cur) return d;
          const removedInDay = cur.filter((p) => rmSet.has(p.fileid)).length;
          return removedInDay > 0 ? { ...d, count: Math.max(0, d.count - removedInDay) } : d;
        })
        .filter((d) => d.count > 0),
    );
  }, []);

  const selectedFileIds = useMemo(() => Array.from(selectedIds), [selectedIds]);

  const removePhotosFromContextTag = useCallback(
    async (ids: number[]) => {
      if (!effectiveFilter.tags || ids.length === 0 || quickBusy) return;
      setQuickBusy(true);
      try {
        const tagClusters = await fetchTags();
        const targetTag = tagClusters.find((t) => t.name === effectiveFilter.tags);
        if (!targetTag) {
          showToast("未找到该标签");
          return;
        }
        const res = await batchUpdatePhotoTags(ids, { remove: [targetTag.id] });
        invalidateTagsCache();
        if (res.succeeded.length > 0) {
          removeFileIdsFromLocalState(res.succeeded);
          setSelectedIds(new Set());
          setSelectMode(false);
          showToast(`已从「${title}」移出 ${res.succeeded.length} 项`);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "移出标签失败");
      } finally {
        setQuickBusy(false);
      }
    },
    [effectiveFilter.tags, quickBusy, removeFileIdsFromLocalState, showToast, title],
  );

  const setPhotoAsActiveCover = useCallback(
    async (photo: PhotoItem) => {
      if (!coverTarget || quickBusy) return;
      setQuickBusy(true);
      try {
        await setClusterCover(coverTarget.backend, coverTarget.name, photo.fileid);
        notifyCoverChanged(coverTarget.backend, coverTarget.name, photo.fileid, photo.etag);
        clearSmartCoverCache(coverTarget.backend, coverTarget.name);
        setSelectedIds(new Set());
        setSelectMode(false);
        showToast(`已设为「${coverTarget.label}」的封面`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "设置封面失败");
      } finally {
        setQuickBusy(false);
      }
    },
    [coverTarget, quickBusy, showToast],
  );

  const handleConfirmDelete = async () => {
    if (!deleteConfirmIds || deleteConfirmIds.length === 0 || quickBusy) return;
    setQuickBusy(true);
    try {
      if (deleteConfirmIds.length === 1) {
        const id = deleteConfirmIds[0];
        await deletePhoto(id);
        invalidateDaysCache(false);
        invalidateTagsCache();
        removeFileIdsFromLocalState([id]);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        setDeleteConfirmIds(null);
        showToast("已删除（已移入回收站）");
      } else {
        const res = await batchDeletePhotos(deleteConfirmIds);
        invalidateDaysCache(false);
        invalidateTagsCache();
        if (res.succeeded.length > 0) {
          removeFileIdsFromLocalState(res.succeeded);
          setSelectedIds(new Set());
          setSelectMode(false);
          setDeleteConfirmIds(null);
          showToast(
            res.failed.length > 0
              ? `已删除 ${res.succeeded.length} 项（${res.failed.length} 项失败）`
              : `已删除 ${res.succeeded.length} 项（已移入回收站）`,
          );
        } else {
          showToast(res.failed[0]?.error || "删除照片失败");
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败");
    } finally {
      setQuickBusy(false);
    }
  };

  const toggleSingleFavorite = useCallback(
    async (photo: PhotoItem) => {
      if (quickBusy) return;
      const nextFav = !photo.isfavorite;
      setQuickBusy(true);
      setLocalFavOverrides((prev) => ({ ...prev, [photo.fileid]: nextFav }));
      try {
        await setPhotoFavorite(photo.fileid, nextFav);
        invalidateDaysCache(false);
        showToast(nextFav ? "已添加到个人收藏" : "已取消收藏");
      } catch (err) {
        setLocalFavOverrides((prev) => ({ ...prev, [photo.fileid]: !nextFav }));
        showToast(err instanceof Error ? err.message : "收藏操作失败");
      } finally {
        setQuickBusy(false);
      }
    },
    [quickBusy, showToast],
  );

  const batchFavoriteSelected = useCallback(
    async (ids: number[], favorite: boolean) => {
      if (ids.length === 0 || quickBusy) return;
      setQuickBusy(true);
      try {
        const res = await batchSetPhotoFavorite(ids, favorite);
        invalidateDaysCache(false);
        if (res.succeeded.length > 0) {
          setLocalFavOverrides((prev) => {
            const next = { ...prev };
            for (const fid of res.succeeded) next[fid] = favorite;
            return next;
          });
          setSelectedIds(new Set());
          setSelectMode(false);
          showToast(
            favorite
              ? `已收藏 ${res.succeeded.length} 项`
              : `已取消收藏 ${res.succeeded.length} 项`,
          );
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "批量收藏失败");
      } finally {
        setQuickBusy(false);
      }
    },
    [quickBusy, showToast],
  );

  const toggleHidePhotos = useCallback(
    async (ids: number[], hidden: boolean) => {
      if (ids.length === 0 || quickBusy) return;
      setQuickBusy(true);
      try {
        const res = await setPhotosHidden(ids, hidden);
        invalidateDaysCache(false);
        invalidateTagsCache();
        if (res.succeeded.length > 0) {
          if (hidden && !isViewingHiddenTag) {
            setExcludedHiddenIds((prev) => {
              const next = new Set(prev);
              for (const fid of res.succeeded) next.add(fid);
              return next;
            });
          } else if (!hidden && isViewingHiddenTag) {
            removeFileIdsFromLocalState(res.succeeded);
          }
          setSelectedIds(new Set());
          setSelectMode(false);
          showToast(
            hidden
              ? `已隐藏 ${res.succeeded.length} 项（可在实用工具查看）`
              : `已恢复显示 ${res.succeeded.length} 项`,
          );
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "操作失败");
      } finally {
        setQuickBusy(false);
      }
    },
    [isViewingHiddenTag, quickBusy, removeFileIdsFromLocalState, showToast],
  );

  // Build iOS Long-Press Context Menu items for a single photo tile
  const photoContextItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextPhoto) return [];
    const items: ContextMenuItem[] = [
      {
        id: "toggle-fav",
        label: contextPhoto.isfavorite ? "取消收藏" : "添加到个人收藏",
        icon: (
          <Heart
            size={17}
            fill={contextPhoto.isfavorite ? "#ff375f" : "none"}
            color={contextPhoto.isfavorite ? "#ff375f" : "currentColor"}
          />
        ),
        onSelect: () => void toggleSingleFavorite(contextPhoto),
      },
      {
        id: "edit-tags",
        label: "编辑标签",
        icon: <Tag size={17} />,
        onSelect: () => setTagSheetFileIds([contextPhoto.fileid]),
      },
      {
        id: "toggle-hidden",
        label: isViewingHiddenTag ? "取消隐藏" : "移入「已隐藏」",
        icon: <EyeOff size={17} />,
        onSelect: () => void toggleHidePhotos([contextPhoto.fileid], !isViewingHiddenTag),
      },
    ];

    if (coverTarget) {
      items.push({
        id: "set-cover",
        label: `设为「${coverTarget.label}」封面`,
        icon: <ImageIcon size={17} />,
        onSelect: () => void setPhotoAsActiveCover(contextPhoto),
      });
    }

    if (effectiveFilter.tags) {
      items.push({
        id: "remove-from-tag",
        label: `从「${title}」移出`,
        icon: <X size={17} />,
        onSelect: () => void removePhotosFromContextTag([contextPhoto.fileid]),
      });
    }

    items.push({
      id: "multi-select",
      label: "多选此项",
      icon: <CheckSquare size={17} />,
      onSelect: () => {
        setSelectMode(true);
        setSelectedIds(new Set([contextPhoto.fileid]));
        lastSelectedIdRef.current = contextPhoto.fileid;
        setAnchorPhoto({ fileid: contextPhoto.fileid, dayid: contextPhoto.dayid });
        setAnchorScrollTop(scrollTopRef.current);
      },
    });

    items.push({
      id: "delete-photo",
      label: contextPhoto.isvideo ? "删除视频" : "删除照片",
      icon: <Trash2 size={17} />,
      destructive: true,
      onSelect: () => setDeleteConfirmIds([contextPhoto.fileid]),
    });

    return items;
  }, [
    contextPhoto,
    coverTarget,
    effectiveFilter.tags,
    title,
    isViewingHiddenTag,
    toggleSingleFavorite,
    toggleHidePhotos,
    setPhotoAsActiveCover,
    removePhotosFromContextTag,
  ]);

  // Dynamic title matching active media filter
  const resolvedTitle = showMediaFilters
    ? mediaFilter === "fav"
      ? "个人收藏"
      : mediaFilter === "vid"
        ? "视频"
        : mediaFilter === "recent"
          ? "最近添加"
          : "图库"
    : title;

  const resolvedSubtitle = onBack
    ? `${subtitle ? `${subtitle} · ` : ""}${formatCount(totalCount)} 项`
    : undefined;

  const DensityIcon =
    density === "compact" ? Grid3x3 : density === "justified" ? LayoutGrid : Grid2x2;

  const navRightActions = (
    <>
      {days.length > 0 && (!showMediaFilters || selectMode) && (
        <button
          type="button"
          className={`ios-pill-btn ${selectMode ? "is-active" : ""}`}
          onClick={() => {
            if (selectMode) {
              setSelectMode(false);
              setSelectedIds(new Set());
              lastSelectedIdRef.current = null;
              setAnchorPhoto(null);
              setAnchorScrollTop(null);
            } else {
              setSelectMode(true);
            }
          }}
        >
          {selectMode ? "取消" : "选择"}
        </button>
      )}
      <button
        type="button"
        className="ios-circle-btn"
        onClick={cycleDensity}
        title={`切换网格视图（当前：${DENSITY_LABEL[density]}）`}
        aria-label={`切换网格视图，当前为${DENSITY_LABEL[density]}`}
      >
        <DensityIcon size={16} strokeWidth={1.85} />
      </button>
    </>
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

  const selectedSinglePhoto = useMemo(() => {
    if (!coverTarget || selectedFileIds.length !== 1) return null;
    const id = selectedFileIds[0];
    return flatLoadedPhotos().find((p) => p.fileid === id) ?? null;
  }, [coverTarget, selectedFileIds, flatLoadedPhotos]);

  return (
    <div className={`timeline-page ${selectMode ? "timeline-page--selecting" : ""}`}>
      <IosNavBar
        title={resolvedTitle}
        subtitle={resolvedSubtitle}
        onBack={onBack}
        rightAction={navRightActions}
        onOpenSettings={onOpenSettings}
        belowTitle={
          showMediaFilters ? (
            <div className="library-filter-bar">
              {onOpenSearch && (
                <button
                  type="button"
                  className="library-search-entry"
                  onClick={onOpenSearch}
                  aria-label="搜索人物、地点、年份或画面文字"
                >
                  <Search size={15} />
                  <span>搜索人物、地点、年份或文字</span>
                </button>
              )}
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

      {/* Place Check-in Count & Visit Breakdown Banner */}
      {placeInsight && placeInsight.visitCount > 0 && (
        <div className="place-checkin-bar">
          <div className="place-checkin-bar__summary tnum">
            <MapPin size={14} />
            <span>
              共打卡 <strong>{placeInsight.visitCount}</strong> 次 · 跨越 {placeInsight.totalDays} 天
            </span>
          </div>
          {placeInsight.visits.length > 1 && (
            <div className="place-checkin-bar__pills">
              <button
                type="button"
                className={`checkin-pill ${activeVisitId === null ? "is-active" : ""}`}
                onClick={() => setActiveVisitId(null)}
              >
                全部 ({formatCount(placeInsight.count)})
              </button>
              {placeInsight.visits.slice(0, 16).map((v) => {
                const startYmd = dayIdToYmd(v.startDayId);
                const endYmd = dayIdToYmd(v.endDayId);
                const label = startYmd
                  ? v.startDayId === v.endDayId || !endYmd
                    ? `${startYmd.year}/${startYmd.month}/${startYmd.day}`
                    : startYmd.year === endYmd.year && startYmd.month === endYmd.month
                      ? `${startYmd.year}/${startYmd.month}/${startYmd.day}–${endYmd.day}`
                      : `${startYmd.year}/${startYmd.month}/${startYmd.day}–${endYmd.month}/${endYmd.day}`
                  : "一次打卡";
                return (
                  <button
                    key={v.id}
                    type="button"
                    className={`checkin-pill tnum ${activeVisitId === v.id ? "is-active" : ""}`}
                    onClick={() => setActiveVisitId((prev) => (prev === v.id ? null : v.id))}
                  >
                    {label} · {v.photoCount}张
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {toast && (
        <div className="floating-toast" role="status">
          <Check size={14} />
          <span>{toast}</span>
        </div>
      )}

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
                photos={effectivePhotosByDay[item.bucket.dayid]}
                density={density}
                isMobile={isMobile}
                eager={item.index < 3}
                selectMode={selectMode}
                selectedIds={selectedIds}
                onToggleDaySelection={handleToggleDaySelection}
                onMeasure={handleMeasureDay}
                onSelectPhoto={handleSelectPhoto}
                onLongPressPhoto={handleLongPressPhoto}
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

          <footer className="library-footer tnum">
            <div className="library-footer__primary">{footerPrimaryText}</div>
            {yearSpanText && <div className="library-footer__sub">{yearSpanText}</div>}
          </footer>
        </>
      )}

      {/* Multi-Select Range Guide Line + "选择到这里" Button */}
      {selectMode &&
        anchorPhoto !== null &&
        anchorScrollTop !== null &&
        Math.abs(scrollTop - anchorScrollTop) > 60 && (
          <div ref={guideLineRef} className="select-range-guide" aria-live="polite">
            <div className="select-range-guide__line" aria-hidden="true" />
            <button
              type="button"
              className="select-range-guide__btn"
              disabled={rangeSelecting}
              onClick={() => void handleSelectRangeToGuide()}
            >
              {rangeSelecting ? (
                <>
                  <Loader2 size={13} className="spin" />
                  <span>正在选中…</span>
                </>
              ) : (
                <>
                  <CheckSquare size={13} />
                  <span>选择到这里</span>
                </>
              )}
            </button>
          </div>
        )}

      {/* Floating Batch Selection Action Bar */}
      {selectMode && (
        <div className="selection-bar" role="region" aria-label="批量操作栏">
          <div className="selection-bar__info tnum">
            {selectedFileIds.length > 0 ? `已选 ${selectedFileIds.length} 项` : "轻点照片多选"}
          </div>
          <div className="selection-bar__actions">
            {selectedSinglePhoto && (
              <button
                type="button"
                className="selection-bar__btn"
                disabled={quickBusy}
                onClick={() => void setPhotoAsActiveCover(selectedSinglePhoto)}
              >
                {quickBusy ? <Loader2 size={14} className="spin" /> : <ImageIcon size={14} />}
                <span>设为封面</span>
              </button>
            )}
            {effectiveFilter.tags && selectedFileIds.length > 0 && (
              <button
                type="button"
                className="selection-bar__btn"
                disabled={quickBusy}
                onClick={() => void removePhotosFromContextTag(selectedFileIds)}
              >
                {quickBusy ? <Loader2 size={14} className="spin" /> : <X size={14} />}
                <span>移出标签</span>
              </button>
            )}
            <button
              type="button"
              className="selection-bar__btn"
              disabled={selectedFileIds.length === 0 || quickBusy}
              onClick={() => void batchFavoriteSelected(selectedFileIds, true)}
            >
              <Heart size={14} />
              <span>收藏</span>
            </button>
            <button
              type="button"
              className="selection-bar__btn"
              disabled={selectedFileIds.length === 0 || quickBusy}
              onClick={() => void toggleHidePhotos(selectedFileIds, !isViewingHiddenTag)}
            >
              <EyeOff size={14} />
              <span>{isViewingHiddenTag ? "取消隐藏" : "隐藏"}</span>
            </button>
            <button
              type="button"
              className="selection-bar__btn selection-bar__btn--danger"
              disabled={selectedFileIds.length === 0 || quickBusy}
              onClick={() => setDeleteConfirmIds(selectedFileIds)}
            >
              <Trash2 size={14} />
              <span>删除</span>
            </button>
            <button
              type="button"
              className="selection-bar__btn selection-bar__btn--primary"
              disabled={selectedFileIds.length === 0 || quickBusy}
              onClick={() => setTagSheetFileIds(selectedFileIds)}
            >
              <Tag size={14} />
              <span>编辑标签</span>
            </button>
          </div>
        </div>
      )}

      {/* Long-Press / Right-Click iOS Context Action Sheet */}
      <ContextActionMenu
        open={contextPhoto !== null}
        title={contextPhoto ? formatFullDateTime(contextPhoto.epoch) : ""}
        subtitle={contextPhoto?.basename}
        previewUrl={
          contextPhoto ? thumbUrl(contextPhoto.fileid, contextPhoto.etag, 256, true) : null
        }
        items={photoContextItems}
        onClose={() => setContextPhoto(null)}
      />

      {/* Single / Batch Tag Editor Modal (lazy) */}
      {tagSheetFileIds && (
        <Suspense fallback={null}>
          <BatchTagSheet
            open={true}
            fileids={tagSheetFileIds}
            contextTagName={effectiveFilter.tags ?? null}
            onClose={() => setTagSheetFileIds(null)}
            onApplied={({ fileids, added, removed }) => {
              if (
                effectiveFilter.tags &&
                removed.some((t) => t.name === effectiveFilter.tags)
              ) {
                removeFileIdsFromLocalState(fileids);
              }
              setSelectedIds(new Set());
              setSelectMode(false);
              const parts: string[] = [];
              if (removed.length > 0) parts.push(`移除 ${removed.length} 个标签`);
              if (added.length > 0) parts.push(`添加 ${added.length} 个标签`);
              showToast(`已更新 ${fileids.length} 项（${parts.join("，")}）`);
            }}
          />
        </Suspense>
      )}

      {/* Single / Batch Delete Confirmation Modal */}
      {deleteConfirmIds && deleteConfirmIds.length > 0 && (
        <div
          className="sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="确认删除"
          onClick={(e) => {
            if (e.target === e.currentTarget && !quickBusy) setDeleteConfirmIds(null);
          }}
        >
          <div className="ios-sheet">
            <div className="ios-sheet__header">
              <span className="ios-sheet__title">
                {deleteConfirmIds.length === 1
                  ? "删除这项内容？"
                  : `删除所选 ${deleteConfirmIds.length} 项？`}
              </span>
              <button
                type="button"
                className="ios-sheet__done"
                disabled={quickBusy}
                onClick={() => setDeleteConfirmIds(null)}
              >
                取消
              </button>
            </div>
            <div className="ios-sheet__body">
              <p style={{ fontSize: 14, color: "var(--ink-2)", lineHeight: 1.55 }}>
                将移入 Nextcloud 回收站，如需找回可随时在 Nextcloud 回收站中恢复。
              </p>
              <button
                type="button"
                className="apple-btn-primary apple-btn-danger"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                }}
                disabled={quickBusy}
                onClick={() => void handleConfirmDelete()}
              >
                {quickBusy ? (
                  <>
                    <Loader2 size={15} className="spin" /> 正在删除...
                  </>
                ) : (
                  <>
                    <Trash2 size={15} />{" "}
                    {deleteConfirmIds.length === 1
                      ? "移入回收站"
                      : `移入回收站 (${deleteConfirmIds.length})`}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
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
