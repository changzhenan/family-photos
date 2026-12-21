import { useEffect, useState } from "react";
import { Check, Loader2, Play, Sparkles } from "lucide-react";
import { fetchDays, fetchPhotosForDays, setClusterCover, thumbUrl } from "../lib/api";
import { notifyCoverChanged } from "../lib/cache";
import { formatDuration } from "../lib/format";
import type { CoverTarget, DayBucket, PhotoItem, TimelineFilter } from "../types";

interface CoverPickerSheetProps {
  target: CoverTarget | null;
  currentCoverFileId?: number | null;
  onClose: () => void;
  onUpdated: (info: { target: CoverTarget; photo: PhotoItem }) => void;
}

const PAGE_PHOTOS_TARGET = 48;

export function CoverPickerSheet({
  target,
  currentCoverFileId,
  onClose,
  onUpdated,
}: CoverPickerSheetProps) {
  const [days, setDays] = useState<DayBucket[]>([]);
  const [loadedDayCursor, setLoadedDayCursor] = useState(0);
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [savingId, setSavingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filter: TimelineFilter | undefined = target
    ? target.backend === "recognize"
      ? { recognize: target.name }
      : { tags: target.name }
    : undefined;

  useEffect(() => {
    if (!target || !filter) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setPhotos([]);
    setDays([]);
    setLoadedDayCursor(0);

    void (async () => {
      try {
        const list = await fetchDays(filter, controller.signal);
        if (controller.signal.aborted) return;
        setDays(list);

        // Consume any preloaded days first, then fetch additional days up to ~48 photos
        const collected: PhotoItem[] = [];
        const needFetch: number[] = [];
        let cursor = 0;
        let est = 0;

        for (let i = 0; i < list.length && est < PAGE_PHOTOS_TARGET && needFetch.length < 18; i += 1) {
          cursor = i + 1;
          const b = list[i];
          if (Array.isArray(b.detail) && b.detail.length > 0) {
            collected.push(...b.detail);
            est += b.detail.length;
          } else {
            needFetch.push(b.dayid);
            est += b.count;
          }
        }

        if (needFetch.length > 0) {
          const fetched = await fetchPhotosForDays(needFetch, filter, controller.signal);
          if (controller.signal.aborted) return;
          collected.push(...fetched);
        }

        // Deduplicate by fileid while preserving chronological order
        const seen = new Set<number>();
        const unique = collected.filter((p) => {
          if (seen.has(p.fileid)) return false;
          seen.add(p.fileid);
          return true;
        });

        setPhotos(unique);
        setLoadedDayCursor(cursor);
        setLoading(false);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "加载候选照片失败");
        setLoading(false);
      }
    })();

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && savingId === null) onClose();
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      controller.abort();
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [target?.backend, target?.name]);

  if (!target || !filter) return null;

  const hasMore = loadedDayCursor < days.length;

  const handleLoadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const batch: number[] = [];
      let cursor = loadedDayCursor;
      let est = 0;
      while (cursor < days.length && est < PAGE_PHOTOS_TARGET && batch.length < 18) {
        batch.push(days[cursor].dayid);
        est += days[cursor].count;
        cursor += 1;
      }
      if (batch.length > 0) {
        const more = await fetchPhotosForDays(batch, filter);
        setPhotos((prev) => {
          const seen = new Set(prev.map((p) => p.fileid));
          const merged = [...prev];
          for (const item of more) {
            if (!seen.has(item.fileid)) {
              seen.add(item.fileid);
              merged.push(item);
            }
          }
          return merged;
        });
      }
      setLoadedDayCursor(cursor);
    } catch {
      // ignore
    } finally {
      setLoadingMore(false);
    }
  };

  const handlePick = async (photo: PhotoItem) => {
    if (savingId !== null) return;
    setSavingId(photo.fileid);
    setError(null);
    try {
      await setClusterCover(target.backend, target.name, photo.fileid);
      notifyCoverChanged(target.backend, target.name, photo.fileid, photo.etag);
      onUpdated({ target, photo });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "设置封面失败");
      setSavingId(null);
    }
  };

  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`设置${target.label}的封面`}
      onClick={(e) => {
        if (e.target === e.currentTarget && savingId === null) onClose();
      }}
    >
      <div className="ios-sheet ios-sheet--picker">
        <div className="ios-sheet__grabber" aria-hidden="true" />

        <div className="ios-sheet__header">
          <div style={{ minWidth: 0 }}>
            <div className="ios-sheet__title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Sparkles size={16} color="var(--accent)" />
              <span>设置封面 · {target.label}</span>
            </div>
            <div className="sheet-header-sub">
              {target.backend === "recognize"
                ? "点击任意照片设为人物头像（自动居中裁切人脸）"
                : "点击任意照片设为该标签的封面"}
            </div>
          </div>
          <button
            type="button"
            className="ios-sheet__done"
            onClick={onClose}
            disabled={savingId !== null}
          >
            关闭
          </button>
        </div>

        <div className="cover-picker__body">
          {error && (
            <div className="login-error" style={{ marginBottom: 10 }}>
              {error}
            </div>
          )}

          {loading ? (
            <div className="cover-picker__grid">
              {Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="skeleton-box" style={{ borderRadius: 8 }} />
              ))}
            </div>
          ) : photos.length === 0 ? (
            <div className="empty-state" style={{ padding: "40px 16px" }}>
              <p>暂无可选照片</p>
            </div>
          ) : (
            <>
              <div className="cover-picker__grid">
                {photos.map((photo) => {
                  const isCurrent = currentCoverFileId === photo.fileid;
                  const isSaving = savingId === photo.fileid;
                  return (
                    <button
                      key={photo.fileid}
                      type="button"
                      className={`cover-picker__tile ${isCurrent ? "is-current" : ""}`}
                      onClick={() => void handlePick(photo)}
                      disabled={savingId !== null}
                    >
                      <img
                        src={thumbUrl(photo.fileid, photo.etag, 256, true)}
                        alt={photo.basename}
                        loading="lazy"
                        decoding="async"
                      />
                      {photo.isvideo ? (
                        <>
                          <div className="photo-tile__scrim" aria-hidden="true" />
                          <span className="photo-tile__duration tnum">
                            <Play size={10} fill="#fff" style={{ display: "inline", marginRight: 2 }} />
                            {formatDuration(photo.video_duration)}
                          </span>
                        </>
                      ) : null}
                      {isCurrent && (
                        <span className="cover-picker__badge">
                          <Check size={11} strokeWidth={2.8} /> 当前
                        </span>
                      )}
                      {isSaving && (
                        <div className="cover-picker__saving">
                          <Loader2 size={20} className="spin" />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {hasMore && (
                <div className="cover-picker__more">
                  <button
                    type="button"
                    className="cover-picker__more-btn"
                    onClick={() => void handleLoadMore()}
                    disabled={loadingMore}
                  >
                    {loadingMore ? (
                      <>
                        <Loader2 size={14} className="spin" /> 加载更多...
                      </>
                    ) : (
                      "加载更多照片"
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
