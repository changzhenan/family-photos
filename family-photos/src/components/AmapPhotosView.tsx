import { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Compass, MapPin, X, ZoomIn } from "lucide-react";
import {
  fetchDays,
  fetchExcludedIds,
  fetchMapClusters,
  fetchMapInit,
  fetchPhotosForDays,
  fetchPlaces,
  thumbUrl,
} from "../lib/api";
import { formatCompactCount, formatCount, formatDuration } from "../lib/format";
import { gcjBoundsToWgsString, wgs84ToGcj02 } from "../lib/geo";
import {
  loadMapStyle,
  loadMapView,
  saveMapStyle,
  saveMapView,
  type MapStyleMode,
} from "../lib/navigation";
import type { MapCluster, PhotoItem, PlaceCluster } from "../types";
import { SfEllipsisIcon } from "./SfIcons";

interface AmapPhotosViewProps {
  /** Optional WGS-84 coordinate to fly to (e.g. from Lightbox EXIF mini-map) */
  focusCoord?: { lat: number; lon: number; label?: string } | null;
  onClearFocus?: () => void;
  onOpenPhoto: (photos: PhotoItem[], index: number) => void;
  onOpenPlaceGallery: (place: PlaceCluster) => void;
  onOpenSettings: () => void;
}

const AMAP_ROAD_URL =
  "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=2&style=8&x={x}&y={y}&z={z}";
const AMAP_ROAD_FALLBACK_URL =
  "https://wprd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=2&style=7&x={x}&y={y}&z={z}";
const AMAP_SAT_URL =
  "https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}";
const AMAP_SAT_LABEL_URL =
  "https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}";

function buildPinHtml(cluster: MapCluster): string {
  const thumb = cluster.preview
    ? thumbUrl(cluster.preview.fileid, cluster.preview.etag, 160, true)
    : "";
  const countLabel = formatCompactCount(cluster.count);
  const countBadge =
    cluster.count > 1
      ? `<span class="apple-pin__count">${countLabel}</span>`
      : "";
  return `
    <div class="apple-pin">
      ${
        thumb
          ? `<img class="apple-pin__img" src="${thumb}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" /><div class="apple-pin__fallback" style="display:none">${countLabel}</div>`
          : `<div class="apple-pin__fallback">${countLabel}</div>`
      }
      ${countBadge}
      <div class="apple-pin__caret"></div>
    </div>
  `;
}

function addTilesToGroup(group: L.LayerGroup, style: MapStyleMode) {
  group.clearLayers();
  if (style === "satellite") {
    L.tileLayer(AMAP_SAT_URL, {
      subdomains: ["1", "2", "3", "4"],
      maxZoom: 18,
      updateWhenIdle: false,
      keepBuffer: 3,
    }).addTo(group);
    L.tileLayer(AMAP_SAT_LABEL_URL, {
      subdomains: ["1", "2", "3", "4"],
      maxZoom: 18,
      opacity: 0.9,
      updateWhenIdle: false,
      keepBuffer: 2,
    }).addTo(group);
  } else {
    let switchedFallback = false;
    const roadLayer = L.tileLayer(AMAP_ROAD_URL, {
      subdomains: ["1", "2", "3", "4"],
      maxZoom: 18,
      updateWhenIdle: false,
      keepBuffer: 3,
    });
    roadLayer.on("tileerror", () => {
      if (switchedFallback) return;
      switchedFallback = true;
      roadLayer.setUrl(AMAP_ROAD_FALLBACK_URL);
    });
    roadLayer.addTo(group);
  }
}

export function AmapPhotosView({
  focusCoord,
  onClearFocus,
  onOpenPhoto,
  onOpenPlaceGallery,
  onOpenSettings,
}: AmapPhotosViewProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileGroupRef = useRef<L.LayerGroup | null>(null);
  const markerGroupRef = useRef<L.LayerGroup | null>(null);
  const debounceRef = useRef<number | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);

  const [mapStyle, setMapStyleState] = useState<MapStyleMode>(() => loadMapStyle());
  const setMapStyle = useCallback((next: MapStyleMode) => {
    setMapStyleState(next);
    saveMapStyle(next);
  }, []);
  const [visiblePhotoTotal, setVisiblePhotoTotal] = useState(0);
  const [clusterCount, setClusterCount] = useState(0);
  const [loadingClusters, setLoadingClusters] = useState(true);
  const [places, setPlaces] = useState<PlaceCluster[]>([]);

  const [drawerTitle, setDrawerTitle] = useState<string | null>(null);
  const [drawerCenterGcj, setDrawerCenterGcj] = useState<[number, number] | null>(null);
  const [drawerPhotos, setDrawerPhotos] = useState<PhotoItem[]>([]);
  const [drawerTotal, setDrawerTotal] = useState(0);
  const [drawerLoading, setDrawerLoading] = useState(false);

  const openAreaPhotos = useCallback(
    async (wgsBounds: string, title: string, centerGcj?: [number, number]) => {
      setDrawerTitle(title);
      setDrawerCenterGcj(centerGcj ?? null);
      setDrawerLoading(true);
      setDrawerPhotos([]);
      setDrawerTotal(0);

      try {
        const [dayBuckets, excl] = await Promise.all([
          fetchDays({ mapbounds: wgsBounds }),
          fetchExcludedIds().catch(() => ({
            hiddenIds: [] as number[],
            clutterIds: [] as number[],
            clutterTags: [] as string[],
          })),
        ]);
        const hiddenSet = new Set(excl.hiddenIds);
        const total = dayBuckets.reduce((s, d) => s + d.count, 0);
        setDrawerTotal(total);

        const selectedIds: number[] = [];
        let acc = 0;
        for (const b of dayBuckets) {
          selectedIds.push(b.dayid);
          acc += b.count;
          if (acc >= 120 || selectedIds.length >= 25) break;
        }
        if (selectedIds.length > 0) {
          const items = await fetchPhotosForDays(selectedIds, { mapbounds: wgsBounds });
          setDrawerPhotos(
            hiddenSet.size === 0 ? items : items.filter((p) => !hiddenSet.has(p.fileid)),
          );
        }
      } catch {
        setDrawerPhotos([]);
      } finally {
        setDrawerLoading(false);
      }
    },
    [],
  );

  const loadClustersForViewport = useCallback(
    (map: L.Map) => {
      const bounds = map.getBounds();
      const zoom = map.getZoom();
      const wgsBounds = gcjBoundsToWgsString(
        bounds.getSouth(),
        bounds.getNorth(),
        bounds.getWest(),
        bounds.getEast(),
      );

      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      setLoadingClusters(true);

      fetchMapClusters(wgsBounds, zoom, controller.signal)
        .then((clusters) => {
          if (controller.signal.aborted) return;
          const group = markerGroupRef.current;
          if (!group) return;
          group.clearLayers();

          let sum = 0;
          const sorted = [...clusters].sort((a, b) => a.count - b.count);
          for (const cluster of sorted) {
            sum += cluster.count;
            const [wgsLat, wgsLon] = cluster.center;
            const gcj = wgs84ToGcj02({ lat: wgsLat, lon: wgsLon });

            const icon = L.divIcon({
              className: "apple-pin-wrapper",
              html: buildPinHtml(cluster),
              iconSize: [52, 58],
              iconAnchor: [26, 58],
            });

            const marker = L.marker([gcj.lat, gcj.lon], {
              icon,
              zIndexOffset: Math.min(2000, cluster.count),
            });

            marker.on("click", () => {
              const curZoom = map.getZoom();
              if (curZoom < 12 && cluster.count > 40) {
                map.flyTo([gcj.lat, gcj.lon], Math.min(14, curZoom + 3), { duration: 0.6 });
                return;
              }
              const halfSpan = Math.max(0.0025, (180 / 2 ** curZoom) * 0.65);
              const cellBounds = [
                (wgsLat - halfSpan).toFixed(6),
                (wgsLat + halfSpan).toFixed(6),
                (wgsLon - halfSpan).toFixed(6),
                (wgsLon + halfSpan).toFixed(6),
              ].join(",");
              void openAreaPhotos(
                cellBounds,
                `此地点约 ${formatCount(cluster.count)} 张`,
                [gcj.lat, gcj.lon],
              );
            });

            marker.addTo(group);
          }

          setVisiblePhotoTotal(sum);
          setClusterCount(clusters.length);
          setLoadingClusters(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) setLoadingClusters(false);
        });
    },
    [openAreaPhotos],
  );

  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [39.9042, 116.4074],
      zoom: 6,
      minZoom: 3,
      maxZoom: 18,
      zoomControl: false,
      attributionControl: false,
    });

    if (window.innerWidth > 900) {
      L.control.zoom({ position: "bottomleft" }).addTo(map);
    }

    const tileGroup = L.layerGroup().addTo(map);
    const markerGroup = L.layerGroup().addTo(map);
    addTilesToGroup(tileGroup, mapStyle);

    mapRef.current = map;
    tileGroupRef.current = tileGroup;
    markerGroupRef.current = markerGroup;

    const scheduleReload = () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
      debounceRef.current = window.setTimeout(() => {
        const center = map.getCenter();
        saveMapView({ lat: center.lat, lng: center.lng, zoom: map.getZoom() });
        loadClustersForViewport(map);
      }, 180);
    };

    map.on("moveend", scheduleReload);
    map.on("zoomend", scheduleReload);

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(el);
    const rafId = window.requestAnimationFrame(() => map.invalidateSize({ animate: false }));
    const settleTimer = window.setTimeout(() => map.invalidateSize({ animate: false }), 300);

    const initController = new AbortController();
    const savedView = loadMapView();
    if (focusCoord) {
      const gcj = wgs84ToGcj02({ lat: focusCoord.lat, lon: focusCoord.lon });
      map.setView([gcj.lat, gcj.lon], 14);
      onClearFocus?.();
    } else if (savedView) {
      map.setView([savedView.lat, savedView.lng], savedView.zoom);
      scheduleReload();
    } else {
      fetchMapInit(initController.signal)
        .then((res) => {
          if (initController.signal.aborted) return;
          if (res.pos && Number.isFinite(res.pos.lat) && Number.isFinite(res.pos.lon)) {
            const gcj = wgs84ToGcj02({ lat: res.pos.lat, lon: res.pos.lon });
            map.setView([gcj.lat, gcj.lon], 10);
          } else {
            scheduleReload();
          }
        })
        .catch(() => scheduleReload());
    }

    fetchPlaces(initController.signal)
      .then((list) => setPlaces(list.slice(0, 10)))
      .catch(() => undefined);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
      resizeObserver.disconnect();
      initController.abort();
      fetchAbortRef.current?.abort();
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
      map.remove();
      mapRef.current = null;
      tileGroupRef.current = null;
      markerGroupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusCoord) return;
    const gcj = wgs84ToGcj02({ lat: focusCoord.lat, lon: focusCoord.lon });
    map.flyTo([gcj.lat, gcj.lon], 15, { duration: 0.9 });
    onClearFocus?.();
  }, [focusCoord, onClearFocus]);

  useEffect(() => {
    const group = tileGroupRef.current;
    if (!group) return;
    addTilesToGroup(group, mapStyle);
  }, [mapStyle]);

  const handleOpenViewportPhotos = () => {
    const map = mapRef.current;
    if (!map) return;
    const b = map.getBounds();
    const wgs = gcjBoundsToWgsString(b.getSouth(), b.getNorth(), b.getWest(), b.getEast());
    void openAreaPhotos(wgs, `当前视野 · ${formatCount(visiblePhotoTotal)} 张`);
  };

  const handleResetToLatest = () => {
    const map = mapRef.current;
    if (!map) return;
    void fetchMapInit().then((res) => {
      if (res.pos) {
        const gcj = wgs84ToGcj02({ lat: res.pos.lat, lon: res.pos.lon });
        map.flyTo([gcj.lat, gcj.lon], 11, { duration: 0.8 });
      }
    });
  };

  return (
    <div className={`map-page map-page--${mapStyle}`}>
      <div ref={mapContainerRef} className="map-canvas" />

      {/* Top Floating Symmetric Frosted Glass HUD */}
      <div className="map-hud-top">
        <div className="map-hud-group">
          <button
            type="button"
            className="map-glass-pill"
            onClick={handleOpenViewportPhotos}
            title="查看当前地图视野内的照片"
          >
            <MapPin size={14} color="var(--accent)" />
            <span className="tnum">
              {loadingClusters
                ? "检索足迹..."
                : `${formatCount(visiblePhotoTotal)} 张 · ${clusterCount} 处`}
            </span>
          </button>

          {places.length > 0 && (
            <div className="map-place-strip">
              {places.map((p) => (
                <button
                  key={p.osm_id}
                  type="button"
                  className="map-place-chip"
                  onClick={() => onOpenPlaceGallery(p)}
                >
                  <span>{p.name}</span>
                  <span className="map-place-chip__n tnum">{formatCompactCount(p.count)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="map-hud-group">
          <div className="map-style-switch" role="tablist" aria-label="地图样式">
            <button
              type="button"
              role="tab"
              aria-selected={mapStyle === "standard"}
              className={`map-style-switch__btn ${mapStyle === "standard" ? "is-active" : ""}`}
              onClick={() => setMapStyle("standard")}
            >
              标准
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mapStyle === "satellite"}
              className={`map-style-switch__btn ${mapStyle === "satellite" ? "is-active" : ""}`}
              onClick={() => setMapStyle("satellite")}
            >
              卫星
            </button>
          </div>

          <button
            type="button"
            className="map-glass-pill map-circle-pill"
            onClick={handleResetToLatest}
            title="回到最新足迹"
            aria-label="回到最新足迹"
          >
            <Compass size={16} />
          </button>

          <button
            type="button"
            className="map-glass-pill map-circle-pill"
            onClick={onOpenSettings}
            title="外观与账号设置"
            aria-label="更多设置"
          >
            <SfEllipsisIcon size={17} />
          </button>
        </div>
      </div>

      {/* Slide-in Desktop Panel / Mobile Bottom Sheet */}
      {drawerTitle && (
        <aside className="map-drawer">
          <div
            className="map-drawer__drag-zone"
            onTouchStart={(e) => {
              const y = e.touches[0]?.clientY;
              if (y !== undefined) {
                (e.currentTarget as HTMLElement).dataset.startY = String(y);
              }
            }}
            onTouchEnd={(e) => {
              const startY = Number((e.currentTarget as HTMLElement).dataset.startY || "0");
              const endY = e.changedTouches[0]?.clientY ?? startY;
              if (endY - startY > 60) setDrawerTitle(null);
            }}
          >
            <div className="sheet-grabber" aria-hidden="true" />
            <div className="map-drawer__head">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>{drawerTitle}</div>
              <div style={{ fontSize: 12, color: "var(--muted)" }} className="tnum">
                {drawerLoading
                  ? "正在加载该区域照片..."
                  : `已加载 ${drawerPhotos.length} / ${formatCount(drawerTotal)} 张`}
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {drawerCenterGcj && (
                <button
                  type="button"
                  className="ios-circle-btn"
                  title="放大该区域"
                  onClick={() => {
                    const map = mapRef.current;
                    if (map && drawerCenterGcj) {
                      map.flyTo(drawerCenterGcj, Math.min(17, map.getZoom() + 3), {
                        duration: 0.7,
                      });
                    }
                  }}
                >
                  <ZoomIn size={15} />
                </button>
              )}
              <button
                type="button"
                className="ios-circle-btn"
                aria-label="关闭抽屉"
                onClick={() => setDrawerTitle(null)}
              >
                <X size={16} />
              </button>
            </div>
          </div>
          </div>

          <div className="map-drawer__body">
            {drawerLoading ? (
              <div className="map-drawer__grid">
                {Array.from({ length: 12 }).map((_, i) => (
                  <div key={i} className="skeleton-box" style={{ borderRadius: 6 }} />
                ))}
              </div>
            ) : drawerPhotos.length === 0 ? (
              <div className="empty-state" style={{ padding: "32px 12px" }}>
                <p>该范围内暂无可显示的照片</p>
              </div>
            ) : (
              <div className="map-drawer__grid">
                {drawerPhotos.map((photo, idx) => (
                  <button
                    key={photo.fileid}
                    type="button"
                    className="map-drawer__tile"
                    onClick={() => onOpenPhoto(drawerPhotos, idx)}
                  >
                    <img
                      src={thumbUrl(photo.fileid, photo.etag, 256, true)}
                      alt={photo.basename}
                      loading="lazy"
                      onError={(e) => {
                        e.currentTarget.style.opacity = "0";
                      }}
                    />
                    {photo.isvideo ? (
                      <>
                        <div className="photo-tile__scrim" aria-hidden="true" />
                        <span className="photo-tile__duration tnum">
                          {formatDuration(photo.video_duration)}
                        </span>
                      </>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
