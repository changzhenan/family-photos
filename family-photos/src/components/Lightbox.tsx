import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  Heart,
  Image as ImageIcon,
  Info,
  Loader2,
  MapPin,
  MoreHorizontal,
  Music,
  VolumeX,
  Pause,
  Play,
  Plus,
  Share2,
  Sparkles,
  Tag,
  Trash2,
  Users,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  createShareLink,
  createSystemTag,
  deletePhoto,
  fetchAllSystemTags,
  fetchPhotoInfo,
  fetchTags,
  highResUrl,
  livePhotoUrl,
  setClusterCover,
  setPhotoFavorite,
  setPhotosHidden,
  streamUrl,
  thumbUrl,
  updatePhotoTags,
} from "../lib/api";
import {
  getCachedAllSystemTags,
  invalidateDaysCache,
  invalidateTagsCache,
  notifyCoverChanged,
  setCachedAllSystemTags,
} from "../lib/cache";
import {
  formatAperture,
  formatBytes,
  formatExposure,
  formatFocalLength,
  formatFullDateTime,
} from "../lib/format";
import { wgs84ToGcj02 } from "../lib/geo";
import { isLocationTag } from "../lib/tagGroups";
import { useLightboxGestures } from "../lib/useLightboxGestures";
import type { CoverTarget, PhotoInfo, PhotoItem, PhotoTag, SystemTagItem } from "../types";
import { LightboxMobileFooter, LightboxMoreSheet } from "./LightboxMobileChrome";

interface LightboxProps {
  photos: PhotoItem[];
  index: number;
  /** Active person/tag context when Lightbox was opened from a drilldown */
  coverContext?: CoverTarget | null;
  onChangeIndex: (next: number) => void;
  onClose: () => void;
  onJumpToMap?: (lat: number, lon: number, label?: string) => void;
  onPhotoTagsChanged?: (fileid: number, change: { added?: PhotoTag; removed?: PhotoTag }) => void;
  onPhotoDeleted?: (fileid: number) => void;
  onPhotoFavoriteChanged?: (fileid: number, favorite: boolean) => void;
  onPhotoHiddenChanged?: (fileid: number, hidden: boolean) => void;
  onCoverUpdated?: (target: CoverTarget, photo: PhotoItem) => void;
  onRequestMore?: () => void;
}

function MiniAmap({ lat, lon }: { lat: number; lon: number }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const gcj = wgs84ToGcj02({ lat, lon });
    const map = L.map(el, {
      center: [gcj.lat, gcj.lon],
      zoom: 15,
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
    });

    L.tileLayer(
      "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=2&style=8&x={x}&y={y}&z={z}",
      { subdomains: ["1", "2", "3", "4"], maxZoom: 18 },
    ).addTo(map);

    const dot = L.divIcon({
      className: "apple-pin-wrapper",
      html: '<div style="width:14px;height:14px;border-radius:50%;background:#0a84ff;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.45)"></div>',
      iconSize: [14, 14],
      iconAnchor: [7, 7],
    });
    L.marker([gcj.lat, gcj.lon], { icon: dot }).addTo(map);

    return () => {
      map.remove();
    };
  }, [lat, lon]);

  return <div ref={ref} className="mini-map-box" />;
}

export function Lightbox({
  photos,
  index,
  coverContext,
  onChangeIndex,
  onClose,
  onJumpToMap,
  onPhotoTagsChanged,
  onPhotoDeleted,
  onPhotoFavoriteChanged,
  onPhotoHiddenChanged,
  onCoverUpdated,
  onRequestMore,
}: LightboxProps) {
  const photo = photos[index];
  const [showInfo, setShowInfo] = useState(false);
  const [info, setInfo] = useState<PhotoInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [playingLive, setPlayingLive] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);

  // Inline Tag Editing State
  const [allTags, setAllTags] = useState<SystemTagItem[]>(() => getCachedAllSystemTags() ?? []);
  const [tagInput, setTagInput] = useState("");
  const [tagBusyId, setTagBusyId] = useState<number | "new" | null>(null);
  const [coverBusyKey, setCoverBusyKey] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [deletingPhoto, setDeletingPhoto] = useState(false);
  const [favOverrides, setFavOverrides] = useState<Record<number, boolean>>({});
  const [favBusy, setFavBusy] = useState(false);
  const [hiddenBusy, setHiddenBusy] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [slideshowPlaying, setSlideshowPlaying] = useState(false);
  const [musicEnabled, setMusicEnabled] = useState(true);
  const [visible, setVisible] = useState(!document.hidden);
  const musicRef = useRef<HTMLAudioElement>(null);
  const playing = slideshowPlaying && visible && photos.length > 1 && Boolean(photo);
  const canPlayMusic = !photo?.isvideo && !playingLive;
  const [toast, setToast] = useState<string | null>(null);

  const tagInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const gestures = useLightboxGestures({
    photoKey: photo?.fileid ?? 0,
    disabled: Boolean(photo?.isvideo),
    canPrev: index > 0,
    canNext: index < photos.length - 1,
    canDismiss: !showInfo,
    onPrev: () => onChangeIndex(index - 1),
    onNext: () => onChangeIndex(index + 1),
    onDismiss: onClose,
    onSingleTap: () => setChromeVisible((v) => !v),
  });
  const { zoom, setZoomLevel: setZoom } = gestures;

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 2400);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Reset live photo state on photo change
  useEffect(() => {
    setPlayingLive(false);
    setTagInput("");
    setConfirmDeleteOpen(false);
    setMoreSheetOpen(false);
  }, [photo?.fileid]);

  // Auto-load more photos when approaching the end of the loaded list
  useEffect(() => {
    if (onRequestMore && photos.length > 0 && index >= photos.length - 5) {
      onRequestMore();
    }
  }, [index, photos.length, onRequestMore]);

  // Fetch EXIF & metadata (fixed: no PlacesBackend error!)
  useEffect(() => {
    if (!photo) return;
    const controller = new AbortController();
    setLoadingInfo(true);
    setInfo(null);
    fetchPhotoInfo(photo.fileid, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setInfo(data);
        setLoadingInfo(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadingInfo(false);
      });
    return () => controller.abort();
  }, [photo?.fileid]);

  // Lazy-load full tag list when inspector is open
  useEffect(() => {
    if (!showInfo) return;
    if (allTags.length > 0) return;
    const controller = new AbortController();
    void Promise.allSettled([
      fetchAllSystemTags(controller.signal),
      fetchTags(controller.signal),
    ]).then(([sysRes, clusterRes]) => {
      if (controller.signal.aborted) return;
      const countMap = new Map<number, number>();
      if (clusterRes.status === "fulfilled") {
        for (const c of clusterRes.value) countMap.set(c.id, c.count);
      }
      const merged = new Map<number, SystemTagItem>();
      if (sysRes.status === "fulfilled") {
        for (const t of sysRes.value) merged.set(t.id, { ...t, count: countMap.get(t.id) ?? 0 });
      }
      if (clusterRes.status === "fulfilled") {
        for (const c of clusterRes.value) {
          if (!merged.has(c.id)) merged.set(c.id, { id: c.id, name: c.name, count: c.count });
        }
      }
      const list = Array.from(merged.values()).sort(
        (a, b) => (b.count ?? 0) - (a.count ?? 0) || a.name.localeCompare(b.name, "zh-CN"),
      );
      setAllTags(list);
      setCachedAllSystemTags(list);
    });
    return () => controller.abort();
  }, [showInfo, allTags.length]);

  // Let rapid swipes settle before requesting adjacent full-size images.
  useEffect(() => {
    const connection = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }).connection;
    if (!visible || !photo || photo.isvideo || connection?.saveData ||
        ['slow-2g', '2g'].includes(connection?.effectiveType ?? '')) return;

    const timer = window.setTimeout(() => {
      if (document.hidden) return;
      for (const neighbor of [photos[index + 1], photos[index - 1]]) {
        if (!neighbor || neighbor.isvideo) continue;
        const img = new Image();
        img.fetchPriority = "low";
        img.src = highResUrl(neighbor.fileid, neighbor.etag);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [photos, photo, index, visible]);

  // Keyboard shortcuts (ignored while typing inside an input)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);

      if (e.key === "Escape") {
        if (confirmDeleteOpen) {
          if (!deletingPhoto) setConfirmDeleteOpen(false);
          return;
        }
        if (isTyping) {
          (target as HTMLInputElement).blur();
          return;
        }
        onClose();
        return;
      }
      if (isTyping || confirmDeleteOpen) return;

      if (e.key === "ArrowLeft" && index > 0) onChangeIndex(index - 1);
      else if (e.key === "ArrowRight" && index < photos.length - 1) onChangeIndex(index + 1);
      else if (e.key === "i" || e.key === "I") setShowInfo((s) => !s);
      else if (e.key === "t" || e.key === "T") {
        setShowInfo(true);
        window.setTimeout(() => tagInputRef.current?.focus(), 60);
      } else if (e.key === "+" || e.key === "=") setZoom((z) => Math.min(3, +(z + 0.5).toFixed(1)));
      else if (e.key === "-") setZoom((z) => Math.max(1, +(z - 0.5).toFixed(1)));
      else if (e.key === "0") setZoom(1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [index, photos.length, onChangeIndex, onClose, confirmDeleteOpen, deletingPhoto]);

  // Prevent background page scroll
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Windowed filmstrip (±18 around current index)
  const stripItems = useMemo(() => {
    const start = Math.max(0, index - 18);
    const end = Math.min(photos.length, index + 19);
    return photos.slice(start, end).map((item, offset) => ({
      item,
      realIndex: start + offset,
    }));
  }, [photos, index]);

  const photoTags = info?.tags ?? [];
  const locations = info && info.fileid === photo?.fileid
    ? [...new Set(
        photoTags
          .filter(tag => isLocationTag(tag.name))
          .map(tag => tag.name.replace(/^#/, "").trim())
          .filter(Boolean),
      )]
    : [];
  const photoTagIdSet = useMemo(() => new Set(photoTags.map((t) => t.id)), [photoTags]);

  const tagSuggestions = useMemo(() => {
    const q = tagInput.trim().toLowerCase();
    const candidates = allTags.filter((t) => !photoTagIdSet.has(t.id));
    if (!q) return candidates.slice(0, 12);
    return candidates.filter((t) => t.name.toLowerCase().includes(q)).slice(0, 12);
  }, [allTags, photoTagIdSet, tagInput]);

  const exactTagExists = useMemo(() => {
    const q = tagInput.trim().toLowerCase();
    if (!q) return true;
    return allTags.some(
      (t) => t.name.toLowerCase() === q || t.name.replace(/^#/, "").toLowerCase() === q,
    );
  }, [allTags, tagInput]);

  const exif = info?.exif;
  const gpsLat = typeof exif?.GPSLatitude === "number" ? exif.GPSLatitude : null;
  const gpsLon = typeof exif?.GPSLongitude === "number" ? exif.GPSLongitude : null;
  const hasGps =
    gpsLat !== null &&
    gpsLon !== null &&
    Number.isFinite(gpsLat) &&
    Number.isFinite(gpsLon) &&
    (gpsLat !== 0 || gpsLon !== 0);

  const cameraLabel = [exif?.Make, exif?.Model]
    .filter(Boolean)
    .map(String)
    .join(" ")
    .replace(/\b(\w+)\s+\1\b/gi, "$1");
  const aperture = formatAperture(exif?.FNumber);
  const exposure = formatExposure(exif?.ExposureTime);
  const focal = formatFocalLength(exif?.FocalLengthIn35mmFormat ?? exif?.FocalLength);
  const iso = exif?.ISO ? `ISO ${exif.ISO}` : null;

  const handleRemoveTag = async (tag: PhotoTag) => {
    if (tagBusyId !== null) return;
    setTagBusyId(tag.id);
    const prevTags = photoTags;
    setInfo((prev) =>
      prev ? { ...prev, tags: (prev.tags ?? []).filter((t) => t.id !== tag.id) } : prev,
    );
    try {
      await updatePhotoTags(photo.fileid, { remove: [tag.id] });
      invalidateTagsCache();
      onPhotoTagsChanged?.(photo.fileid, { removed: tag });
      showToast(`已移除标签「${tag.name.replace(/^#/, "")}」`);
    } catch (err) {
      setInfo((prev) => (prev ? { ...prev, tags: prevTags } : prev));
      showToast(err instanceof Error ? err.message : "移除标签失败");
    } finally {
      setTagBusyId(null);
    }
  };

  const handleAddTag = async (tag: PhotoTag) => {
    if (tagBusyId !== null || photoTagIdSet.has(tag.id)) return;
    setTagBusyId(tag.id);
    const prevTags = photoTags;
    setInfo((prev) =>
      prev
        ? {
            ...prev,
            tags: [...(prev.tags ?? []), tag].sort((a, b) => a.name.localeCompare(b.name, "zh-CN")),
          }
        : prev,
    );
    setTagInput("");
    try {
      await updatePhotoTags(photo.fileid, { add: [tag.id] });
      invalidateTagsCache();
      onPhotoTagsChanged?.(photo.fileid, { added: tag });
      showToast(`已添加标签「${tag.name.replace(/^#/, "")}」`);
    } catch (err) {
      setInfo((prev) => (prev ? { ...prev, tags: prevTags } : prev));
      showToast(err instanceof Error ? err.message : "添加标签失败");
    } finally {
      setTagBusyId(null);
    }
  };

  const handleCreateAndAddTag = async () => {
    const trimmed = tagInput.trim();
    if (!trimmed || tagBusyId !== null) return;
    setTagBusyId("new");
    try {
      const created = await createSystemTag(trimmed);
      const newTag: PhotoTag = { id: created.id, name: created.name };
      setAllTags((prev) => {
        if (prev.some((t) => t.id === created.id)) return prev;
        const next = [{ ...newTag, count: 1 }, ...prev];
        setCachedAllSystemTags(next);
        return next;
      });
      await updatePhotoTags(photo.fileid, { add: [created.id] });
      invalidateTagsCache();
      setInfo((prev) =>
        prev
          ? {
              ...prev,
              tags: [...(prev.tags ?? []), newTag].sort((a, b) =>
                a.name.localeCompare(b.name, "zh-CN"),
              ),
            }
          : prev,
      );
      setTagInput("");
      onPhotoTagsChanged?.(photo.fileid, { added: newTag });
      showToast(`已创建并添加「${created.name.replace(/^#/, "")}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "创建标签失败");
    } finally {
      setTagBusyId(null);
    }
  };

  const handleSetAsCover = async (target: CoverTarget) => {
    const busyKey = `${target.backend}:${target.name}`;
    if (coverBusyKey !== null) return;
    setCoverBusyKey(busyKey);
    try {
      await setClusterCover(target.backend, target.name, photo.fileid);
      notifyCoverChanged(target.backend, target.name, photo.fileid, photo.etag);
      onCoverUpdated?.(target, photo);
      showToast(`已设为「${target.label}」的封面`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "设置封面失败");
    } finally {
      setCoverBusyKey(null);
    }
  };

  const handleOpenTagEditor = () => {
    setShowInfo(true);
    window.setTimeout(() => {
      tagInputRef.current?.focus();
      tagInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
  };

  const isFavorite = photo
    ? photo.fileid in favOverrides
      ? favOverrides[photo.fileid]
      : Boolean(photo.isfavorite)
    : false;

  const isHidden = Boolean(info?.tags?.some((t) => t.name === "已隐藏"));

  useEffect(() => {
    const syncVisibility = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, []);

  useEffect(() => {
    if (!playing) return;
    if (!navigator.wakeLock) {
      showToast("当前环境无法保持屏幕常亮，请使用支持常亮的浏览器和 HTTPS");
      return;
    }
    let cancelled = false;
    let lock: WakeLockSentinel | undefined;
    let retry: number | undefined;
    const acquire = async () => {
      try {
        const sentinel = await navigator.wakeLock.request("screen");
        if (cancelled) {
          await sentinel.release();
          return;
        }
        lock = sentinel;
        sentinel.addEventListener("release", () => {
          if (!cancelled && !document.hidden) retry = window.setTimeout(acquire, 2000);
        }, { once: true });
      } catch {
        if (!cancelled && !document.hidden) showToast("系统未允许屏幕常亮，轮播将继续");
      }
    };
    void acquire();
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      void lock?.release().catch(() => {});
    };
  }, [playing]);

  const startMusic = () => {
    const audio = musicRef.current;
    if (!audio?.paused) return;
    audio.volume = 0.35;
    void audio.play().catch((error) => {
      if (error.name === "AbortError" || !musicRef.current) return;
      setMusicEnabled(false);
      showToast("音乐未能播放，可点音乐按钮重试");
    });
  };

  useEffect(() => {
    if (!playing || !musicEnabled || !canPlayMusic) return;
    const audio = musicRef.current;
    startMusic();
    return () => audio?.pause();
  }, [playing, musicEnabled, canPlayMusic]);

  useEffect(() => {
    if (!slideshowPlaying || !visible || photo?.isvideo) return;
    if (photos.length <= 1) {
      setSlideshowPlaying(false);
      return;
    }
    const timer = window.setInterval(() => {
      if (index < photos.length - 1) {
        onChangeIndex(index + 1);
      } else {
        setSlideshowPlaying(false);
        setChromeVisible(true);
      }
    }, 3500);
    return () => window.clearInterval(timer);
  }, [slideshowPlaying, visible, photo?.isvideo, index, photos.length, onChangeIndex]);

  if (!photo) return null;

  const handleToggleFavorite = async () => {
    if (!photo || favBusy) return;
    const next = !isFavorite;
    setFavBusy(true);
    setFavOverrides((prev) => ({ ...prev, [photo.fileid]: next }));
    try {
      await setPhotoFavorite(photo.fileid, next);
      invalidateDaysCache(false);
      onPhotoFavoriteChanged?.(photo.fileid, next);
      showToast(next ? "已添加到个人收藏" : "已取消收藏");
    } catch (err) {
      setFavOverrides((prev) => ({ ...prev, [photo.fileid]: !next }));
      showToast(err instanceof Error ? err.message : "收藏操作失败");
    } finally {
      setFavBusy(false);
    }
  };

  const handleToggleHidden = async () => {
    if (!photo || hiddenBusy) return;
    const nextHidden = !isHidden;
    setHiddenBusy(true);
    try {
      const res = await setPhotosHidden([photo.fileid], nextHidden);
      invalidateDaysCache(false);
      invalidateTagsCache();
      setInfo((prev) => {
        if (!prev) return prev;
        const cur = prev.tags ?? [];
        if (nextHidden) {
          if (cur.some((t) => t.name === "已隐藏")) return prev;
          return { ...prev, tags: [...cur, { id: res.tagId, name: "已隐藏" }] };
        }
        return { ...prev, tags: cur.filter((t) => t.name !== "已隐藏") };
      });
      onPhotoHiddenChanged?.(photo.fileid, nextHidden);
      showToast(nextHidden ? "已移入「已隐藏」相册" : "已从「已隐藏」恢复显示");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "隐藏操作失败");
    } finally {
      setHiddenBusy(false);
    }
  };

  const handleShareLink = async () => {
    if (!photo || shareBusy) return;
    setShareBusy(true);
    try {
      const res = await createShareLink(photo.fileid, 30);
      if (navigator.share) {
        try {
          await navigator.share({
            title: photo.basename,
            text: `家庭相册分享（有效期至 ${res.expireDate}）`,
            url: res.url,
          });
          showToast("已调起系统分享");
          return;
        } catch {
          // fall back to clipboard copy
        }
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.url);
        showToast(`已复制 30 天只读链接（至 ${res.expireDate}）`);
      } else {
        window.prompt("复制 30 天只读分享链接：", res.url);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "创建分享链接失败");
    } finally {
      setShareBusy(false);
    }
  };

  const handleConfirmDeletePhoto = async () => {
    if (deletingPhoto) return;
    setDeletingPhoto(true);
    try {
      await deletePhoto(photo.fileid);
      invalidateDaysCache(false);
      invalidateTagsCache();
      setConfirmDeleteOpen(false);
      onPhotoDeleted?.(photo.fileid);
      showToast("已删除并移入回收站");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeletingPhoto(false);
    }
  };

  return (
    <div
      className={`lightbox ${chromeVisible ? "" : "lightbox--clean"}`}
      role="dialog"
      aria-modal="true"
      aria-label="照片预览"
    >
      <audio ref={musicRef} src="/slideshow.mp3" preload="none" loop />
      {/* Mobile Top Bar (<= 900px): clean Apple Photos style */}
      <div className="lightbox__mobile-bar">
        <button
          type="button"
          className="lb-btn lb-mobile-icon-btn"
          onClick={onClose}
          aria-label="返回"
        >
          <ChevronLeft size={21} strokeWidth={2.2} />
        </button>

        <div className="lightbox__mobile-title">
          <div className="lightbox__date tnum">
            {formatFullDateTime(info?.datetaken ?? photo.epoch)}
          </div>
          <div className="lightbox__sub tnum">
            {index + 1} / {photos.length}
            {info?.address_short ? ` · ${info.address_short}` : ""}
          </div>
        </div>

        <div className="lightbox__mobile-right">
          {photo.liveid && !photo.isvideo ? (
            <button
              type="button"
              className={`lb-btn lb-mobile-live-btn ${playingLive ? "is-active" : ""}`}
              onClick={() => setPlayingLive((v) => !v)}
              aria-label="播放实况照片"
            >
              LIVE
            </button>
          ) : null}
          {slideshowPlaying && (
            <button
              type="button"
              className="lb-btn lb-mobile-icon-btn is-active"
              onClick={() => setSlideshowPlaying(false)}
              aria-label="暂停幻灯片"
            >
              <Pause size={16} />
            </button>
          )}
          <button
            type="button"
            className="lb-btn lb-mobile-icon-btn"
            onClick={() => setMoreSheetOpen(true)}
            aria-label="更多操作"
          >
            <MoreHorizontal size={19} />
          </button>
        </div>
      </div>

      {/* Desktop Top Bar (> 900px) */}
      <div className="lightbox__bar">
        <div className="lightbox__title-group">
          <div className="lightbox__date tnum">
            {formatFullDateTime(info?.datetaken ?? photo.epoch)}
          </div>
          <div className="lightbox__sub">
            {info?.address_short ? `${info.address_short} · ` : ""}
            {photo.basename}
            <span className="tnum" style={{ marginLeft: 8, opacity: 0.7 }}>
              {index + 1} / {photos.length}
            </span>
          </div>
        </div>

        <div className="lightbox__actions">
          {coverContext && (
            <button
              type="button"
              className="lb-btn lb-btn--accent"
              disabled={coverBusyKey !== null}
              onClick={() => void handleSetAsCover(coverContext)}
              title={`设为「${coverContext.label}」封面`}
            >
              {coverBusyKey === `${coverContext.backend}:${coverContext.name}` ? (
                <Loader2 size={14} className="spin" />
              ) : (
                <ImageIcon size={14} />
              )}
              <span className="lb-btn__label">设为封面</span>
            </button>
          )}

          {photo.liveid && !photo.isvideo ? (
            <button
              type="button"
              className={`lb-btn ${playingLive ? "is-active" : ""}`}
              onClick={() => setPlayingLive((v) => !v)}
              title="播放实况照片"
            >
              <Sparkles size={14} /> LIVE
            </button>
          ) : null}

          <button
            type="button"
            className={`lb-btn ${isFavorite ? "lb-btn--fav is-active" : ""}`}
            disabled={favBusy}
            onClick={() => void handleToggleFavorite()}
            title={isFavorite ? "取消收藏" : "添加到个人收藏"}
          >
            <Heart
              size={15}
              fill={isFavorite ? "#ff375f" : "none"}
              color={isFavorite ? "#ff375f" : "currentColor"}
            />
          </button>

          {photos.length > 1 && (
            <button
              type="button"
              className={`lb-btn ${slideshowPlaying ? "is-active" : ""}`}
              onClick={() => {
                if (!slideshowPlaying) {
                  if (musicEnabled && canPlayMusic) startMusic();
                  setChromeVisible(false);
                }
                setSlideshowPlaying(!slideshowPlaying);
              }}
              title={slideshowPlaying ? "暂停幻灯片" : "自动播放幻灯片"}
            >
              {slideshowPlaying ? <Pause size={15} /> : <Play size={15} />}
            </button>
          )}
          {photos.length > 1 && slideshowPlaying && (
            <button
              type="button"
              className={`lb-btn ${musicEnabled ? "is-active" : ""}`}
              aria-pressed={musicEnabled}
              title={musicEnabled ? "关闭轮播音乐" : "开启轮播音乐"}
              onClick={() => {
                if (!musicEnabled && playing && canPlayMusic) startMusic();
                setMusicEnabled(!musicEnabled);
              }}
            >
              {musicEnabled ? <Music size={15} /> : <VolumeX size={15} />}
            </button>
          )}

          <button
            type="button"
            className="lb-btn"
            disabled={shareBusy}
            onClick={() => void handleShareLink()}
            title="生成 30 天只读分享链接"
          >
            {shareBusy ? <Loader2 size={15} className="spin" /> : <Share2 size={15} />}
          </button>

          <button
            type="button"
            className={`lb-btn ${isHidden ? "is-active" : ""}`}
            disabled={hiddenBusy}
            onClick={() => void handleToggleHidden()}
            title={isHidden ? "取消隐藏" : "移入「已隐藏」相册"}
          >
            {isHidden ? <Eye size={15} /> : <EyeOff size={15} />}
          </button>

          <button
            type="button"
            className={`lb-btn ${showInfo ? "is-active" : ""}`}
            onClick={handleOpenTagEditor}
            title="编辑标签 (T)"
          >
            <Tag size={15} />
            <span className="lb-btn__label">标签</span>
          </button>

          {!photo.isvideo && (
            <button
              type="button"
              className="lb-btn"
              onClick={() => setZoom((z) => (z > 1 ? 1 : 2))}
              title={zoom > 1 ? "还原缩放" : "放大"}
            >
              {zoom > 1 ? <ZoomOut size={16} /> : <ZoomIn size={16} />}
            </button>
          )}

          <a
            className="lb-btn"
            href={streamUrl(photo.fileid)}
            download={photo.basename}
            title="下载原文件"
          >
            <Download size={16} />
          </a>

          <button
            type="button"
            className="lb-btn lb-btn--danger"
            disabled={deletingPhoto}
            onClick={() => setConfirmDeleteOpen(true)}
            title={photo.isvideo ? "删除视频" : "删除照片"}
          >
            <Trash2 size={15} />
          </button>

          <button
            type="button"
            className={`lb-btn ${showInfo ? "is-active" : ""}`}
            onClick={() => setShowInfo((s) => !s)}
            title="照片信息 (i)"
          >
            <Info size={16} />
          </button>
        </div>

        <button
          type="button"
          className="lb-btn lightbox__close-pin"
          onClick={onClose}
          title="关闭 (Esc)"
          aria-label="关闭"
        >
          <X size={18} />
        </button>
      </div>

      {/* Subtle Toast Notification */}
      {toast && (
        <div className="lb-toast" role="status">
          <Check size={14} />
          <span>{toast}</span>
        </div>
      )}

      {/* Center Stage + Optional EXIF & Tag Inspector */}
      <div className="lightbox__body">
        <div
          className="lightbox__stage"
          onTouchStart={gestures.handleTouchStart}
          onTouchMove={gestures.handleTouchMove}
          onTouchEnd={gestures.handleTouchEnd}
          onClick={(e) => {
            if (e.target === e.currentTarget && !photo.isvideo) {
              setChromeVisible((v) => !v);
            }
          }}
        >
          {index > 0 && (
            <button
              type="button"
              className="lightbox__nav lightbox__nav--prev"
              onClick={() => onChangeIndex(index - 1)}
              aria-label="上一张"
            >
              <ChevronLeft size={24} />
            </button>
          )}

          {photo.isvideo ? (
            <video
              key={photo.fileid}
              className="lightbox__video"
              src={streamUrl(photo.fileid)}
              poster={highResUrl(photo.fileid, photo.etag)}
              controls
              autoPlay
              playsInline
              onEnded={() => {
                if (!slideshowPlaying) return;
                if (index < photos.length - 1) {
                  onChangeIndex(index + 1);
                } else {
                  setSlideshowPlaying(false);
                  setChromeVisible(true);
                }
              }}
            />
          ) : playingLive && photo.liveid ? (
            <video
              key={`live-${photo.fileid}`}
              className="lightbox__video"
              src={livePhotoUrl(photo.fileid)}
              autoPlay
              playsInline
              onEnded={() => setPlayingLive(false)}
            />
          ) : (
            <img
              key={photo.fileid}
              className="lightbox__media"
              fetchPriority="high"
              src={highResUrl(photo.fileid, photo.etag)}
              alt={photo.basename}
              draggable={false}
              style={{
                transform: `translate3d(${gestures.panX + gestures.dragX}px, ${gestures.panY + gestures.dragY}px, 0) scale(${zoom})`,
                transition: gestures.isDragging ? "none" : "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
                opacity: gestures.dragY > 0 ? Math.max(0.35, 1 - gestures.dragY / 360) : 1,
                cursor: zoom > 1 ? "grab" : "zoom-in",
                touchAction: "none",
              }}
              onClick={gestures.handleMediaClick}
              onDoubleClick={(e) => {
                e.stopPropagation();
                gestures.handleMediaDoubleClick();
              }}
            />
          )}

          {index < photos.length - 1 && (
            <button
              type="button"
              className="lightbox__nav lightbox__nav--next"
              onClick={() => onChangeIndex(index + 1)}
              aria-label="下一张"
            >
              <ChevronRight size={24} />
            </button>
          )}
        </div>

        {/* Apple Photos Inspector (Tags, People Cover, EXIF, Location) */}
        {showInfo && (
          <aside className="lightbox__inspector">
            <div className="sheet-grabber sheet-grabber--dark" aria-hidden="true" />
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h3 style={{ color: "#ffffff", fontSize: 16 }}>照片信息与标签</h3>
              <button
                type="button"
                className="lb-btn"
                style={{ height: 30, minWidth: 30 }}
                onClick={() => setShowInfo(false)}
              >
                <X size={15} />
              </button>
            </div>

            {loadingInfo ? (
              <div style={{ color: "rgba(255,255,255,0.6)", fontSize: 13 }}>正在加载照片信息...</div>
            ) : (
              <>
                {/* Editable Tags Card (placed at top for instant correction while viewing!) */}
                <div className="inspector-card">
                  <div
                    className="inspector-card__title"
                    style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Tag size={12} /> 标签（点击 × 删除，点击封面图标设为标签封面）
                    </span>
                  </div>

                  {photoTags.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "rgba(255,255,255,0.48)", marginBottom: 8 }}>
                      暂无标签，在下方添加
                    </div>
                  ) : (
                    <div className="exif-pills" style={{ marginTop: 4, marginBottom: 10 }}>
                      {photoTags.map((t) => {
                        const cleanName = t.name.replace(/^#/, "");
                        const coverKey = `tags:${t.name}`;
                        return (
                          <span key={t.id} className="lb-tag-pill">
                            <span>{cleanName}</span>
                            <button
                              type="button"
                              className="lb-tag-pill__action"
                              title={`将当前照片设为「${cleanName}」标签封面`}
                              disabled={coverBusyKey !== null}
                              onClick={() =>
                                void handleSetAsCover({
                                  backend: "tags",
                                  name: t.name,
                                  label: cleanName,
                                })
                              }
                            >
                              {coverBusyKey === coverKey ? (
                                <Loader2 size={11} className="spin" />
                              ) : (
                                <ImageIcon size={11} />
                              )}
                            </button>
                            <button
                              type="button"
                              className="lb-tag-pill__remove"
                              title={`移除标签「${cleanName}」`}
                              disabled={tagBusyId !== null}
                              onClick={() => void handleRemoveTag(t)}
                            >
                              <X size={11} />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  {/* Quick Add / Create Tag Input */}
                  <div className="lb-tag-input-wrap">
                    <input
                      ref={tagInputRef}
                      className="lb-tag-input"
                      placeholder="输入标签名添加或新建..."
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && tagInput.trim()) {
                          e.preventDefault();
                          const exact = tagSuggestions.find(
                            (s) => s.name.toLowerCase() === tagInput.trim().toLowerCase(),
                          );
                          if (exact) void handleAddTag({ id: exact.id, name: exact.name });
                          else if (!exactTagExists) void handleCreateAndAddTag();
                          else if (tagSuggestions[0]) {
                            void handleAddTag({
                              id: tagSuggestions[0].id,
                              name: tagSuggestions[0].name,
                            });
                          }
                        }
                      }}
                    />
                  </div>

                  {/* Suggestions / Create New */}
                  {(tagInput.trim() || tagSuggestions.length > 0) && (
                    <div className="lb-tag-suggestions">
                      {tagInput.trim() && !exactTagExists && (
                        <button
                          type="button"
                          className="lb-tag-suggest lb-tag-suggest--create"
                          disabled={tagBusyId !== null}
                          onClick={() => void handleCreateAndAddTag()}
                        >
                          {tagBusyId === "new" ? (
                            <Loader2 size={11} className="spin" />
                          ) : (
                            <Plus size={11} />
                          )}
                          <span>新建「{tagInput.trim()}」</span>
                        </button>
                      )}
                      {tagSuggestions.slice(0, 8).map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          className="lb-tag-suggest"
                          disabled={tagBusyId !== null}
                          onClick={() => void handleAddTag({ id: s.id, name: s.name })}
                        >
                          <Plus size={11} />
                          <span>{s.name.replace(/^#/, "")}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Recognized People (with 1-tap Set Person Cover!) */}
                {info?.recognize && info.recognize.length > 0 && (
                  <div className="inspector-card">
                    <div
                      className="inspector-card__title"
                      style={{ display: "flex", alignItems: "center", gap: 6 }}
                    >
                      <Users size={12} /> 画面中的人物（可设为人物封面）
                    </div>
                    <div className="exif-pills" style={{ marginTop: 4 }}>
                      {info.recognize.map((person) => {
                        const label = person.name || "未命名人物";
                        const clusterName = `${person.user_id}/${person.id}`;
                        const coverKey = `recognize:${clusterName}`;
                        return (
                          <button
                            key={person.id}
                            type="button"
                            className="lb-person-cover-btn"
                            disabled={coverBusyKey !== null}
                            title={`将当前照片设为「${label}」的人物封面`}
                            onClick={() =>
                              void handleSetAsCover({
                                backend: "recognize",
                                name: clusterName,
                                label,
                              })
                            }
                          >
                            <span>{label}</span>
                            <span className="lb-person-cover-btn__tag">
                              {coverBusyKey === coverKey ? (
                                <Loader2 size={11} className="spin" />
                              ) : (
                                <>
                                  <ImageIcon size={11} /> 设为封面
                                </>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Camera & Lens Card */}
                {(cameraLabel || aperture || exposure || focal || iso) && (
                  <div className="inspector-card">
                    <div
                      className="inspector-card__title"
                      style={{ display: "flex", alignItems: "center", gap: 6 }}
                    >
                      <Camera size={12} /> 拍摄设备
                    </div>
                    <div style={{ fontSize: 14, fontWeight: 600, color: "#fff" }}>
                      {cameraLabel || "未知相机"}
                    </div>
                    {exif?.LensModel ? (
                      <div style={{ fontSize: 12, color: "rgba(255,255,255,0.62)", marginTop: 2 }}>
                        {String(exif.LensModel)}
                      </div>
                    ) : null}
                    <div className="exif-pills">
                      {focal && <span className="exif-pill">{focal}</span>}
                      {aperture && <span className="exif-pill">{aperture}</span>}
                      {exposure && <span className="exif-pill">{exposure}</span>}
                      {iso && <span className="exif-pill">{iso}</span>}
                    </div>
                  </div>
                )}

                {/* Location + Mini AMap */}
                {(hasGps || info?.address) && (
                  <div className="inspector-card">
                    <div
                      className="inspector-card__title"
                      style={{ display: "flex", alignItems: "center", gap: 6 }}
                    >
                      <MapPin size={12} /> 拍摄地点
                    </div>
                    {info?.address && (
                      <div style={{ fontSize: 13, color: "#fff", lineHeight: 1.4 }}>
                        {info.address}
                      </div>
                    )}
                    {hasGps && gpsLat !== null && gpsLon !== null && (
                      <>
                        <MiniAmap lat={gpsLat} lon={gpsLon} />
                        {onJumpToMap && (
                          <button
                            type="button"
                            className="lb-btn"
                            style={{ width: "100%", marginTop: 10, justifyContent: "center" }}
                            onClick={() => {
                              onJumpToMap(gpsLat, gpsLon, info?.address_short);
                            }}
                          >
                            <MapPin size={14} /> 在地图中查看
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* File Metadata */}
                <div className="inspector-card">
                  <div className="inspector-card__title">文件详情</div>
                  <div className="exif-row">
                    <span className="exif-row__k">拍摄时间</span>
                    <span className="exif-row__v tnum">
                      {formatFullDateTime(info?.datetaken ?? photo.epoch)}
                    </span>
                  </div>
                  <div className="exif-row">
                    <span className="exif-row__k">文件名</span>
                    <span className="exif-row__v">{photo.basename}</span>
                  </div>
                  <div className="exif-row">
                    <span className="exif-row__k">分辨率</span>
                    <span className="exif-row__v tnum">
                      {photo.w > 0 && photo.h > 0 ? `${photo.w} × ${photo.h}` : "—"}
                    </span>
                  </div>
                  <div className="exif-row">
                    <span className="exif-row__k">文件大小</span>
                    <span className="exif-row__v tnum">{formatBytes(info?.size ?? photo.size)}</span>
                  </div>
                  <div className="exif-row">
                    <span className="exif-row__k">格式</span>
                    <span className="exif-row__v">{info?.mimetype ?? photo.mimetype}</span>
                  </div>
                </div>
              </>
            )}
          </aside>
        )}
      </div>

      {locations.length > 0 && (
        <div className="lightbox__locations" aria-label="拍摄地点">
          {locations.map(name => (
            <span key={name}><MapPin size={13} aria-hidden />{name}</span>
          ))}
        </div>
      )}
      {/* Filmstrip */}
      {photos.length > 1 && (
        <div className="lightbox__strip">
          {stripItems.map(({ item, realIndex }) => (
            <button
              key={item.fileid}
              type="button"
              className={`strip-thumb ${realIndex === index ? "is-active" : ""}`}
              onClick={() => onChangeIndex(realIndex)}
            >
              <img src={thumbUrl(item.fileid, item.etag, 256, true)} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}

      {/* Mobile Bottom Action Bar (<= 900px): thumb-zone 5 core actions */}
      <LightboxMobileFooter
        isFavorite={isFavorite}
        favBusy={favBusy}
        shareBusy={shareBusy}
        showInfo={showInfo}
        deletingPhoto={deletingPhoto}
        onShare={() => void handleShareLink()}
        onToggleFavorite={() => void handleToggleFavorite()}
        onOpenTags={handleOpenTagEditor}
        onToggleInfo={() => setShowInfo((s) => !s)}
        onRequestDelete={() => setConfirmDeleteOpen(true)}
      />

      {/* Mobile More Actions Sheet */}
      <LightboxMoreSheet
        open={moreSheetOpen}
        photo={photo}
        photosCount={photos.length}
        coverContext={coverContext}
        coverBusyKey={coverBusyKey}
        slideshowPlaying={slideshowPlaying}
        musicEnabled={musicEnabled}
        isHidden={isHidden}
        hiddenBusy={hiddenBusy}
        onClose={() => setMoreSheetOpen(false)}
        onSetAsCover={(target) => void handleSetAsCover(target)}
        onToggleSlideshow={() => {
          if (!slideshowPlaying) {
            if (musicEnabled && canPlayMusic) startMusic();
            setChromeVisible(false);
          }
          setSlideshowPlaying(!slideshowPlaying);
        }}
        onToggleMusic={() => {
          if (!musicEnabled && playing && canPlayMusic) startMusic();
          setMusicEnabled(!musicEnabled);
        }}
        onToggleHidden={() => void handleToggleHidden()}
      />

      {/* Delete Photo Confirmation Modal */}
      {confirmDeleteOpen && (
        <div
          className="sheet-backdrop"
          style={{ zIndex: 1100 }}
          role="dialog"
          aria-modal="true"
          aria-label="确认删除"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingPhoto) setConfirmDeleteOpen(false);
          }}
        >
          <div className="ios-sheet">
            <div className="ios-sheet__header">
              <span className="ios-sheet__title">
                {photo.isvideo ? "删除这段视频？" : "删除这张照片？"}
              </span>
              <button
                type="button"
                className="ios-sheet__done"
                disabled={deletingPhoto}
                onClick={() => setConfirmDeleteOpen(false)}
              >
                取消
              </button>
            </div>
            <div className="ios-sheet__body">
              <p style={{ fontSize: 14, color: "var(--ink-2)", lineHeight: 1.55 }}>
                将移入「最近删除」回收站，如需找回可随时在实用工具中一键恢复。
              </p>
              <button
                type="button"
                className="apple-btn-primary apple-btn-danger"
                style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
                disabled={deletingPhoto}
                onClick={() => void handleConfirmDeletePhoto()}
              >
                {deletingPhoto ? (
                  <>
                    <Loader2 size={15} className="spin" /> 正在删除...
                  </>
                ) : (
                  <>
                    <Trash2 size={15} /> 移入回收站
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
