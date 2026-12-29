import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronRight,
  Compass,
  Copy,
  EyeOff,
  Film,
  Heart,
  Image as ImageIcon,
  MapPin,
  Pin,
  PinOff,
  Shield,
  Sparkles,
  Trash2,
  Users,
  Wrench,
} from "lucide-react";
import {
  clusterPreviewUrl,
  fetchDays,
  fetchDuplicatesStatus,
  fetchExcludedIds,
  fetchPeople,
  fetchPhotosForDays,
  fetchPlaceInsights,
  fetchPlaces,
  fetchTrips,
  thumbUrl,
} from "../lib/api";
import { getCoverVersion } from "../lib/cache";
import { dayIdToYmd, formatCount } from "../lib/format";
import { loadPinnedCollections, savePinnedCollections } from "../lib/preferences";
import { useLongPress } from "../lib/useLongPress";
import type {
  CoverTarget,
  DayBucket,
  DuplicatesStatus,
  PersonCluster,
  PhotoItem,
  PinnedCollectionItem,
  PlaceCluster,
  PlaceInsight,
  TripInsight,
  UtilitySection,
} from "../types";
import { ContextActionMenu, type ContextMenuItem } from "./ContextActionMenu";
import { CoverPickerSheet } from "./CoverPickerSheet";
import { IosNavBar } from "./IosNavBar";
import { clearSmartCoverCache, SmartCover } from "./SmartCover";

interface ExploreViewProps {
  onOpenPhoto: (photos: PhotoItem[], index: number) => void;
  onOpenPlace: (place: PlaceCluster) => void;
  onOpenTrip: (trip: TripInsight) => void;
  onOpenPerson: (person: PersonCluster) => void;
  onOpenTagName: (tagName: string, title?: string) => void;
  onOpenMediaFilter: (media: "fav" | "vid" | "recent") => void;
  onOpenUtility: (section: UtilitySection) => void;
  onGoToTab: (tab: "map" | "discover") => void;
  onOpenSettings: () => void;
}

interface MemoryStory {
  id: string;
  kicker: string;
  title: string;
  subtitle: string;
  cover: PhotoItem;
  photos: PhotoItem[];
}

function formatTripRange(startDayId: number, endDayId: number): string {
  const s = dayIdToYmd(startDayId);
  const e = dayIdToYmd(endDayId);
  if (!s) return "";
  if (!e || startDayId === endDayId) return `${s.year}年${s.month}月${s.day}日`;
  if (s.year === e.year && s.month === e.month) {
    return `${s.year}年${s.month}月${s.day}–${e.day}日`;
  }
  return `${s.year}年${s.month}月${s.day}日–${e.month}月${e.day}日`;
}

const ExplorePersonTile = memo(function ExplorePersonTile({
  person,
  refreshTick,
  onSelect,
  onLongPress,
}: {
  person: PersonCluster;
  refreshTick: number;
  onSelect: (person: PersonCluster) => void;
  onLongPress: (person: PersonCluster) => void;
}) {
  const clusterKey = `${person.user_id}/${person.id}`;
  const displayName = person.name || "未命名";
  const handleLp = useCallback(() => onLongPress(person), [onLongPress, person]);
  const lp = useLongPress({ onLongPress: handleLp });

  return (
    <button
      type="button"
      className="person-item"
      onTouchStart={lp.onTouchStart}
      onTouchMove={lp.onTouchMove}
      onTouchEnd={lp.onTouchEnd}
      onTouchCancel={lp.onTouchCancel}
      onContextMenu={lp.onContextMenu}
      onClick={() => {
        if (lp.consumeLongPressClick()) return;
        onSelect(person);
      }}
    >
      <div className="person-item__avatar">
        <SmartCover
          backend="recognize"
          clusterKey={clusterKey}
          coverId={person.cover}
          coverEtag={person.cover_etag}
          cacheBust={getCoverVersion("recognize", clusterKey) + refreshTick}
          fallbackFilter={{ recognize: clusterKey }}
          alt={displayName}
          size={256}
        />
      </div>
      <div className="person-item__name">{displayName}</div>
      <div className="person-item__count tnum">{formatCount(person.count)} 张</div>
    </button>
  );
});

export function ExploreView({
  onOpenPhoto,
  onOpenPlace,
  onOpenTrip,
  onOpenPerson,
  onOpenTagName,
  onOpenMediaFilter,
  onOpenUtility,
  onGoToTab,
  onOpenSettings,
}: ExploreViewProps) {
  const [days, setDays] = useState<DayBucket[]>([]);
  const [places, setPlaces] = useState<PlaceCluster[]>([]);
  const [placeInsightMap, setPlaceInsightMap] = useState<Record<number, PlaceInsight>>({});
  const [trips, setTrips] = useState<TripInsight[]>([]);
  const [people, setPeople] = useState<PersonCluster[]>([]);
  const [stories, setStories] = useState<MemoryStory[]>([]);
  const [dupStatus, setDupStatus] = useState<DuplicatesStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [contextPerson, setContextPerson] = useState<PersonCluster | null>(null);
  const [coverPicker, setCoverPicker] = useState<CoverTarget | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  const [pinned, setPinned] = useState<PinnedCollectionItem[]>(() => loadPinnedCollections());
  const [editingPinned, setEditingPinned] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  const togglePinItem = useCallback(
    (item: PinnedCollectionItem) => {
      setPinned((prev) => {
        const exists = prev.some((x) => x.id === item.id);
        const next = exists ? prev.filter((x) => x.id !== item.id) : [item, ...prev];
        savePinnedCollections(next);
        showToast(exists ? `已取消置顶「${item.label}」` : `已置顶「${item.label}」`);
        return next;
      });
    },
    [showToast],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);

    void fetchPlaceInsights(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const m: Record<number, PlaceInsight> = {};
        for (const p of res.places) m[p.osm_id] = p;
        setPlaceInsightMap(m);
      })
      .catch(() => undefined);

    void fetchTrips(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setTrips(res.trips);
      })
      .catch(() => undefined);

    void fetchDuplicatesStatus(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setDupStatus(res);
      })
      .catch(() => undefined);

    Promise.allSettled([
      fetchDays(undefined, controller.signal),
      fetchPlaces(controller.signal),
      fetchPeople(controller.signal),
      fetchExcludedIds(controller.signal),
    ]).then(async ([daysRes, plcRes, pplRes, exclRes]) => {
      if (controller.signal.aborted) return;

      const allDays = daysRes.status === "fulfilled" ? daysRes.value : [];
      const hiddenSet = new Set<number>(
        exclRes.status === "fulfilled" ? exclRes.value.hiddenIds : [],
      );
      setDays(allDays);
      setPlaces(plcRes.status === "fulfilled" ? plcRes.value : []);
      setPeople(pplRes.status === "fulfilled" ? pplRes.value : []);

      const now = new Date();
      const curYear = now.getFullYear();
      const curMonth = now.getMonth() + 1;
      const curDay = now.getDate();

      let matched = allDays.filter((b) => {
        const ymd = dayIdToYmd(b.dayid);
        return ymd && ymd.year < curYear && ymd.month === curMonth && ymd.day === curDay;
      });
      const isExactToday = matched.length > 0;

      if (matched.length === 0) {
        matched = allDays
          .filter((b) => {
            const ymd = dayIdToYmd(b.dayid);
            return (
              ymd &&
              ymd.year < curYear &&
              ymd.month === curMonth &&
              Math.abs(ymd.day - curDay) <= 3
            );
          })
          .slice(0, 8);
      }

      const builtStories: MemoryStory[] = [];

      if (matched.length > 0) {
        try {
          const items = (
            await fetchPhotosForDays(
              matched.map((m) => m.dayid),
              undefined,
              controller.signal,
            )
          ).filter((p) => !hiddenSet.has(p.fileid));
          const byYear = new Map<number, PhotoItem[]>();
          for (const item of items) {
            const ymd = dayIdToYmd(item.dayid);
            if (!ymd) continue;
            const list = byYear.get(ymd.year) ?? [];
            list.push(item);
            byYear.set(ymd.year, list);
          }

          const sortedYears = Array.from(byYear.entries()).sort((a, b) => b[0] - a[0]);
          for (const [year, photos] of sortedYears) {
            const cover = photos.find((p) => !p.isvideo) ?? photos[0];
            if (!cover) continue;
            const yearsAgo = curYear - year;
            builtStories.push({
              id: `otd-${year}`,
              kicker: "往年今日",
              title: isExactToday ? `${year} 年的今天` : `${year} 年 ${curMonth} 月`,
              subtitle: `${yearsAgo} 年前 · ${photos.length} 份回忆`,
              cover,
              photos,
            });
          }
        } catch {
          // ignore
        }
      }

      if (builtStories.length === 0 && allDays.length > 0) {
        const recentCandidates = allDays.slice(0, 12);
        const bestRecent = [...recentCandidates].sort((a, b) => b.count - a.count)[0] ?? allDays[0];
        try {
          const recentItems = (
            await fetchPhotosForDays([bestRecent.dayid], undefined, controller.signal)
          ).filter((p) => !hiddenSet.has(p.fileid));
          const cover = recentItems.find((p) => !p.isvideo) ?? recentItems[0];
          if (cover) {
            const ymd = dayIdToYmd(bestRecent.dayid);
            const dateStr = ymd ? `${ymd.year}年${ymd.month}月${ymd.day}日` : "近期";
            builtStories.push({
              id: `recent-${bestRecent.dayid}`,
              kicker: "近期精选",
              title: `${dateStr} 的时光`,
              subtitle: `共 ${recentItems.length} 份回忆`,
              cover,
              photos: recentItems,
            });
          }
        } catch {
          // ignore
        }
      }

      if (!controller.signal.aborted) {
        setStories(builtStories);
        setLoading(false);
      }
    });

    return () => controller.abort();
  }, []);

  const footerMeta = useMemo(() => {
    const totalMedia = days.reduce((s, d) => s + d.count, 0);
    const years = days
      .map((d) => dayIdToYmd(d.dayid)?.year ?? 0)
      .filter((y) => y > 1900);
    const minYear = years.length ? Math.min(...years) : null;
    const maxYear = years.length ? Math.max(...years) : null;
    const span = minYear && maxYear ? `${minYear} – ${maxYear}` : "";
    return { totalMedia, span };
  }, [days]);

  const handleOpenPinned = (item: PinnedCollectionItem) => {
    if (editingPinned) {
      togglePinItem(item);
      return;
    }
    if (item.kind === "utility") {
      if (item.key === "fav" || item.key === "vid" || item.key === "recent") {
        onOpenMediaFilter(item.key);
      } else if (item.key === "duplicates" || item.key === "trash" || item.key === "hidden") {
        onOpenUtility(item.key);
      } else if (item.key === "docs") {
        onOpenTagName("重要证件", "重要证件");
      }
      return;
    }
    if (item.kind === "person") {
      const found = people.find((p) => `${p.user_id}/${p.id}` === item.key);
      if (found) {
        onOpenPerson(found);
      } else {
        const [uid, pid] = item.key.split("/");
        if (uid && pid) {
          onOpenPerson({
            id: Number(pid),
            user_id: uid,
            name: item.label,
            count: 0,
            cover: item.cover ?? null,
            cover_etag: item.coverEtag ?? null,
          });
        }
      }
      return;
    }
    if (item.kind === "place") {
      const found = places.find((p) => String(p.osm_id) === item.key);
      if (found) {
        onOpenPlace(found);
      } else {
        onOpenPlace({
          osm_id: Number(item.key),
          name: item.label,
          count: 0,
          cover: item.cover ?? null,
          cover_etag: item.coverEtag ?? null,
        });
      }
      return;
    }
    if (item.kind === "tag") {
      onOpenTagName(item.key, item.label);
    }
  };

  const personContextItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextPerson) return [];
    const clusterKey = `${contextPerson.user_id}/${contextPerson.id}`;
    const displayName = contextPerson.name || "未命名";
    const pinId = `person-${clusterKey}`;
    const isPinned = pinned.some((p) => p.id === pinId);
    return [
      {
        id: "open-person",
        label: "查看全部照片",
        icon: <Users size={17} />,
        onSelect: () => onOpenPerson(contextPerson),
      },
      {
        id: "pin-person",
        label: isPinned ? "取消置顶" : "置顶到精选首页",
        icon: isPinned ? <PinOff size={17} /> : <Pin size={17} />,
        onSelect: () =>
          togglePinItem({
            id: pinId,
            kind: "person",
            key: clusterKey,
            label: displayName,
            subtitle: `${formatCount(contextPerson.count)} 张`,
            cover: contextPerson.cover,
            coverEtag: contextPerson.cover_etag,
          }),
      },
      {
        id: "set-person-cover",
        label: "更换人物封面",
        icon: <ImageIcon size={17} />,
        onSelect: () =>
          setCoverPicker({
            backend: "recognize",
            name: clusterKey,
            label: displayName,
          }),
      },
    ];
  }, [contextPerson, onOpenPerson, pinned, togglePinItem]);

  const heroStory = stories[0] ?? null;
  const moreStories = stories.slice(1);

  const renderPinnedIcon = (item: PinnedCollectionItem) => {
    if (item.kind === "person") return <Users size={16} />;
    if (item.kind === "place") return <MapPin size={16} />;
    if (item.key === "fav") return <Heart size={16} />;
    if (item.key === "vid") return <Film size={16} />;
    if (item.key === "duplicates") return <Copy size={16} />;
    if (item.key === "docs") return <Shield size={16} />;
    if (item.key === "hidden") return <EyeOff size={16} />;
    if (item.key === "trash") return <Trash2 size={16} />;
    return <Sparkles size={16} />;
  };

  return (
    <div className="explore-page">
      <IosNavBar title="精选" onOpenSettings={onOpenSettings} />

      {loading && !heroStory ? (
        <div className="hero-memory-skeleton skeleton-box" />
      ) : heroStory ? (
        <section className="hero-memory-section" aria-label="精选回忆">
          <button
            type="button"
            className="hero-memory"
            onClick={() => onOpenPhoto(heroStory.photos, 0)}
          >
            <img
              className="hero-memory__img"
              src={thumbUrl(heroStory.cover.fileid, heroStory.cover.etag, 1280, true)}
              alt={heroStory.title}
            />
            <div className="hero-memory__scrim">
              <span className="hero-memory__kicker">{heroStory.kicker}</span>
              <h2 className="hero-memory__title tnum">{heroStory.title}</h2>
              <span className="hero-memory__sub tnum">{heroStory.subtitle}</span>
            </div>
          </button>
        </section>
      ) : null}

      <section>
        <div className="section-head">
          <h2>置顶合集</h2>
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            {editingPinned && (
              <button
                type="button"
                className="section-head__link"
                onClick={() => {
                  const presets: Array<Omit<PinnedCollectionItem, "cover" | "coverEtag">> = [
                    { id: "util-fav", kind: "utility", key: "fav", label: "个人收藏", subtitle: "红心照片" },
                    { id: "util-vid", kind: "utility", key: "vid", label: "视频", subtitle: "全部视频" },
                    { id: "util-recent", kind: "utility", key: "recent", label: "最近添加", subtitle: "最新入库" },
                    { id: "util-dup", kind: "utility", key: "duplicates", label: "重复项目", subtitle: "一键整理" },
                    { id: "util-hidden", kind: "utility", key: "hidden", label: "已隐藏", subtitle: "隐私相册" },
                    { id: "util-trash", kind: "utility", key: "trash", label: "最近删除", subtitle: "回收站" },
                  ];
                  const nextItem = presets.find((p) => !pinned.some((cur) => cur.id === p.id));
                  if (nextItem) {
                    togglePinItem(nextItem);
                  } else {
                    showToast("常用合集已全部置顶，也可在人物页长按人物置顶");
                  }
                }}
              >
                + 添加常用
              </button>
            )}
            <button
              type="button"
              className="section-head__link"
              onClick={() => setEditingPinned((v) => !v)}
            >
              {editingPinned ? "完成" : "自定义"}
            </button>
          </div>
        </div>
        <div className="pinned-strip">
          {pinned.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`pinned-card ${editingPinned ? "is-editing" : ""}`}
              onClick={() => handleOpenPinned(item)}
            >
              <span className="pinned-card__icon">{renderPinnedIcon(item)}</span>
              <span className="pinned-card__text">
                <span className="pinned-card__title">{item.label}</span>
                {item.subtitle && <span className="pinned-card__sub">{item.subtitle}</span>}
              </span>
              {editingPinned && <span className="pinned-card__rm">×</span>}
            </button>
          ))}
          <button
            type="button"
            className="pinned-card pinned-card--more"
            onClick={() => onOpenUtility("hub")}
          >
            <span className="pinned-card__icon">
              <Wrench size={16} />
            </span>
            <span className="pinned-card__text">
              <span className="pinned-card__title">实用工具</span>
              <span className="pinned-card__sub">
                {dupStatus?.available ? `${dupStatus.totalGroups}组重复` : "查重/回收站/隐藏"}
              </span>
            </span>
            <ChevronRight size={14} style={{ opacity: 0.5 }} />
          </button>
        </div>
      </section>

      {trips.length > 0 && (
        <section>
          <div className="section-head">
            <h2>旅程</h2>
            <span className="section-head__meta tnum">{trips.length} 次出游</span>
          </div>
          <div className="memory-strip">
            {trips.slice(0, 14).map((trip) => (
              <button
                key={trip.id}
                type="button"
                className="memory-hero-card"
                onClick={() => onOpenTrip(trip)}
              >
                <SmartCover
                  backend="places"
                  clusterKey={String(trip.osm_id)}
                  coverId={trip.cover}
                  coverEtag={trip.cover_etag}
                  fallbackFilter={{ places: String(trip.osm_id) }}
                  alt={trip.placeName}
                  size={640}
                />
                <div className="memory-hero-card__grad">
                  <span className="memory-hero-card__kicker tnum">
                    <Compass size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
                    {trip.daysCount > 1 ? `${trip.daysCount} 天旅程` : "单日出游"}
                  </span>
                  <div className="memory-hero-card__title">{trip.placeName}</div>
                  <div className="memory-hero-card__sub tnum">
                    {formatTripRange(trip.startDayId, trip.endDayId)} · {formatCount(trip.photoCount)} 张
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {moreStories.length > 0 && (
        <section>
          <div className="section-head">
            <h2>更多往年今日</h2>
          </div>
          <div className="memory-strip">
            {moreStories.map((story) => (
              <button
                key={story.id}
                type="button"
                className="memory-hero-card"
                onClick={() => onOpenPhoto(story.photos, 0)}
              >
                <img
                  src={thumbUrl(story.cover.fileid, story.cover.etag, 640, true)}
                  alt={story.title}
                  loading="lazy"
                />
                <div className="memory-hero-card__grad">
                  <span className="memory-hero-card__kicker tnum">{story.kicker}</span>
                  <div className="memory-hero-card__title tnum">{story.title}</div>
                  <div className="memory-hero-card__sub tnum">{story.subtitle}</div>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {places.length > 0 && (
        <section>
          <div className="section-head">
            <h2>热门足迹</h2>
            <button
              type="button"
              className="section-head__link"
              onClick={() => onGoToTab("map")}
            >
              查看地图
            </button>
          </div>
          <div className="photo-card-grid">
            {places.slice(0, 12).map((place) => {
              const insight = placeInsightMap[place.osm_id];
              return (
                <button
                  key={place.osm_id}
                  type="button"
                  className="photo-overlay-card"
                  onClick={() => onOpenPlace(place)}
                >
                  <SmartCover
                    backend="places"
                    clusterKey={String(place.osm_id)}
                    coverId={place.cover}
                    coverEtag={place.cover_etag}
                    fallbackFilter={{ places: String(place.osm_id) }}
                    alt={place.name}
                  />
                  <div className="photo-overlay-card__scrim">
                    <div className="photo-overlay-card__title">{place.name}</div>
                    <div className="photo-overlay-card__meta tnum">
                      {insight && insight.visitCount > 0 ? `打卡 ${insight.visitCount} 次 · ` : ""}
                      {formatCount(place.count)} 张
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {people.length > 0 && (
        <section>
          <div className="section-head">
            <h2>家人与朋友</h2>
            <button
              type="button"
              className="section-head__link"
              onClick={() => onGoToTab("discover")}
            >
              查看全部
            </button>
          </div>
          <div className="people-grid">
            {people.slice(0, 10).map((person) => (
              <ExplorePersonTile
                key={person.id}
                person={person}
                refreshTick={refreshTick}
                onSelect={onOpenPerson}
                onLongPress={setContextPerson}
              />
            ))}
          </div>
        </section>
      )}

      {toast && (
        <div className="floating-toast" role="status">
          <Check size={14} />
          <span>{toast}</span>
        </div>
      )}

      <ContextActionMenu
        open={contextPerson !== null}
        title={contextPerson?.name || "未命名人物"}
        subtitle={contextPerson ? `${formatCount(contextPerson.count)} 张照片` : undefined}
        previewUrl={
          contextPerson
            ? clusterPreviewUrl(
                "recognize",
                `${contextPerson.user_id}/${contextPerson.id}`,
                contextPerson.cover_etag,
                contextPerson.cover,
                getCoverVersion("recognize", `${contextPerson.user_id}/${contextPerson.id}`) +
                  refreshTick,
              )
            : null
        }
        previewRound
        items={personContextItems}
        onClose={() => setContextPerson(null)}
      />

      <CoverPickerSheet
        target={coverPicker}
        onClose={() => setCoverPicker(null)}
        onUpdated={({ target }) => {
          clearSmartCoverCache("recognize", target.name);
          setRefreshTick((t) => t + 1);
          void fetchPeople().then(setPeople).catch(() => undefined);
          showToast(`已更新「${target.label}」的封面`);
        }}
      />

      {footerMeta.totalMedia > 0 && (
        <footer className="explore-footer tnum">
          {footerMeta.span ? `${footerMeta.span} · ` : ""}
          共记录 {formatCount(footerMeta.totalMedia)} 份家庭记忆
        </footer>
      )}
    </div>
  );
}
