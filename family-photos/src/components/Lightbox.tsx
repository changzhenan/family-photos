import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Download,
  Info,
  MapPin,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  fetchPhotoInfo,
  highResUrl,
  livePhotoUrl,
  streamUrl,
  thumbUrl,
} from "../lib/api";
import {
  formatAperture,
  formatBytes,
  formatExposure,
  formatFocalLength,
  formatFullDateTime,
} from "../lib/format";
import { wgs84ToGcj02 } from "../lib/geo";
import type { PhotoInfo, PhotoItem } from "../types";

interface LightboxProps {
  photos: PhotoItem[];
  index: number;
  onChangeIndex: (next: number) => void;
  onClose: () => void;
  onJumpToMap?: (lat: number, lon: number, label?: string) => void;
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
  onChangeIndex,
  onClose,
  onJumpToMap,
}: LightboxProps) {
  const photo = photos[index];
  const [showInfo, setShowInfo] = useState(false);
  const [info, setInfo] = useState<PhotoInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [playingLive, setPlayingLive] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);

  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);

  // Reset zoom and live photo state on photo change
  useEffect(() => {
    setZoom(1);
    setPlayingLive(false);
  }, [photo?.fileid]);

  // Fetch EXIF & metadata
  useEffect(() => {
    if (!photo) return;
    const controller = new AbortController();
    setLoadingInfo(true);
    setInfo(null);
    fetchPhotoInfo(photo.fileid, controller.signal)
      .then((data) => {
        setInfo(data);
        setLoadingInfo(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadingInfo(false);
      });
    return () => controller.abort();
  }, [photo?.fileid]);

  // Preload adjacent high-res photos for instant arrow switching
  useEffect(() => {
    const preload = (idx: number) => {
      const p = photos[idx];
      if (!p || p.isvideo) return;
      const img = new Image();
      img.src = highResUrl(p.fileid, p.etag);
    };
    preload(index + 1);
    preload(index - 1);
  }, [photos, index]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && index > 0) onChangeIndex(index - 1);
      else if (e.key === "ArrowRight" && index < photos.length - 1) onChangeIndex(index + 1);
      else if (e.key === "i" || e.key === "I") setShowInfo((s) => !s);
      else if (e.key === "+" || e.key === "=") setZoom((z) => Math.min(3, +(z + 0.5).toFixed(1)));
      else if (e.key === "-") setZoom((z) => Math.max(1, +(z - 0.5).toFixed(1)));
      else if (e.key === "0") setZoom(1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [index, photos.length, onChangeIndex, onClose]);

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

  if (!photo) return null;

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

  return (
    <div
      className={`lightbox ${chromeVisible ? "" : "lightbox--clean"}`}
      role="dialog"
      aria-modal="true"
      aria-label="照片预览"
    >
      {/* Top Bar */}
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

          {!photo.isvideo && (
            <>
              <button
                type="button"
                className="lb-btn"
                onClick={() => setZoom((z) => (z > 1 ? 1 : 2))}
                title={zoom > 1 ? "还原缩放" : "放大"}
              >
                {zoom > 1 ? <ZoomOut size={16} /> : <ZoomIn size={16} />}
              </button>
            </>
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
            className={`lb-btn ${showInfo ? "is-active" : ""}`}
            onClick={() => setShowInfo((s) => !s)}
            title="照片信息 (i)"
          >
            <Info size={16} />
          </button>

          <button type="button" className="lb-btn" onClick={onClose} title="关闭 (Esc)">
            <X size={18} />
          </button>
        </div>
      </div>

      {/* Center Stage + Optional EXIF Inspector */}
      <div className="lightbox__body">
        <div
          className="lightbox__stage"
          onTouchStart={(e) => {
            touchStartX.current = e.touches[0]?.clientX ?? null;
            touchStartY.current = e.touches[0]?.clientY ?? null;
          }}
          onTouchEnd={(e) => {
            const startX = touchStartX.current;
            const startY = touchStartY.current;
            const endX = e.changedTouches[0]?.clientX;
            const endY = e.changedTouches[0]?.clientY;
            touchStartX.current = null;
            touchStartY.current = null;
            if (startX === null || startY === null || endX === undefined || endY === undefined) return;
            const dx = endX - startX;
            const dy = endY - startY;
            if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy)) {
              if (dx > 0 && index > 0) onChangeIndex(index - 1);
              if (dx < 0 && index < photos.length - 1) onChangeIndex(index + 1);
            } else if (dy > 95 && Math.abs(dy) > Math.abs(dx) && !showInfo) {
              onClose();
            }
          }}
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
              src={highResUrl(photo.fileid, photo.etag)}
              alt={photo.basename}
              style={{
                transform: `scale(${zoom})`,
                cursor: zoom > 1 ? "zoom-out" : "zoom-in",
              }}
              onClick={() => setChromeVisible((v) => !v)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setZoom((z) => (z > 1 ? 1 : 2));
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

        {/* Apple Photos EXIF Inspector */}
        {showInfo && (
          <aside className="lightbox__inspector">
            <div className="sheet-grabber sheet-grabber--dark" aria-hidden="true" />
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h3 style={{ color: "#ffffff", fontSize: 16 }}>照片信息</h3>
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
                {/* Camera & Lens Card */}
                {(cameraLabel || aperture || exposure || focal || iso) && (
                  <div className="inspector-card">
                    <div className="inspector-card__title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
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
                    <div className="inspector-card__title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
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

                {/* Tags */}
                {info?.tags && info.tags.length > 0 && (
                  <div className="inspector-card">
                    <div className="inspector-card__title">标签</div>
                    <div className="exif-pills">
                      {info.tags.map((t) => (
                        <span key={t.id} className="exif-pill">
                          {t.name.replace(/^#/, "")}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </aside>
        )}
      </div>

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
              <img src={thumbUrl(item.fileid, item.etag, 120, true)} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
