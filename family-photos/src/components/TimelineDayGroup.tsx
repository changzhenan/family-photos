import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Heart, Image as ImageIcon, Play } from "lucide-react";
import { thumbUrl } from "../lib/api";
import { formatCount, formatDayHeading, formatDuration } from "../lib/format";
import { useLongPress } from "../lib/useLongPress";
import type { GridDensity, PhotoItem } from "../types";
import type { DayLayoutItem } from "./timelineLayout";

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

export const DayGroup = memo(function DayGroup({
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
              eager={eager && idx < (item.index === 0 ? 18 : 6)}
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
