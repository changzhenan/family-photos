import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Check, Image as ImageIcon, Users } from "lucide-react";
import {
  clusterPreviewUrl,
  fetchDays,
  fetchPeople,
  fetchPhotosForDays,
  fetchPlaces,
  thumbUrl,
} from "../lib/api";
import { getCoverVersion } from "../lib/cache";
import { dayIdToYmd, formatCount } from "../lib/format";
import { useLongPress } from "../lib/useLongPress";
import type {
  CoverTarget,
  DayBucket,
  PersonCluster,
  PhotoItem,
  PlaceCluster,
} from "../types";
import { ContextActionMenu, type ContextMenuItem } from "./ContextActionMenu";
import { CoverPickerSheet } from "./CoverPickerSheet";
import { IosNavBar } from "./IosNavBar";
import { clearSmartCoverCache, SmartCover } from "./SmartCover";

interface ExploreViewProps {
  onOpenPhoto: (photos: PhotoItem[], index: number) => void;
  onOpenPlace: (place: PlaceCluster) => void;
  onOpenPerson: (person: PersonCluster) => void;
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
  onOpenPerson,
  onGoToTab,
  onOpenSettings,
}: ExploreViewProps) {
  const [days, setDays] = useState<DayBucket[]>([]);
  const [places, setPlaces] = useState<PlaceCluster[]>([]);
  const [people, setPeople] = useState<PersonCluster[]>([]);
  const [stories, setStories] = useState<MemoryStory[]>([]);
  const [loading, setLoading] = useState(true);
  const [contextPerson, setContextPerson] = useState<PersonCluster | null>(null);
  const [coverPicker, setCoverPicker] = useState<CoverTarget | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);

    Promise.allSettled([
      fetchDays(undefined, controller.signal),
      fetchPlaces(controller.signal),
      fetchPeople(controller.signal),
    ]).then(async ([daysRes, plcRes, pplRes]) => {
      if (controller.signal.aborted) return;

      const allDays = daysRes.status === "fulfilled" ? daysRes.value : [];
      setDays(allDays);
      setPlaces(plcRes.status === "fulfilled" ? plcRes.value : []);
      setPeople(pplRes.status === "fulfilled" ? pplRes.value : []);

      const now = new Date();
      const curYear = now.getFullYear();
      const curMonth = now.getMonth() + 1;
      const curDay = now.getDate();

      // 1. Try exact "On This Day" in previous years
      let matched = allDays.filter((b) => {
        const ymd = dayIdToYmd(b.dayid);
        return ymd && ymd.year < curYear && ymd.month === curMonth && ymd.day === curDay;
      });
      let isExactToday = matched.length > 0;

      // 2. Try ±3 days in previous years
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
          const items = await fetchPhotosForDays(
            matched.map((m) => m.dayid),
            undefined,
            controller.signal,
          );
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

      // 3. Fallback: pick a rich recent highlight day so Hero Card is always vivid & full-bleed
      if (builtStories.length === 0 && allDays.length > 0) {
        const recentCandidates = allDays.slice(0, 12);
        const bestRecent = [...recentCandidates].sort((a, b) => b.count - a.count)[0] ?? allDays[0];
        try {
          const recentItems = await fetchPhotosForDays(
            [bestRecent.dayid],
            undefined,
            controller.signal,
          );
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

  const personContextItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextPerson) return [];
    const clusterKey = `${contextPerson.user_id}/${contextPerson.id}`;
    const displayName = contextPerson.name || "未命名";
    return [
      {
        id: "open-person",
        label: "查看全部照片",
        icon: <Users size={17} />,
        onSelect: () => onOpenPerson(contextPerson),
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
  }, [contextPerson, onOpenPerson]);

  const heroStory = stories[0] ?? null;
  const moreStories = stories.slice(1);

  return (
    <div className="explore-page">
      <IosNavBar title="精选" onOpenSettings={onOpenSettings} />

      {/* Full-bleed 16:10 Apple Photos Memory Hero Card */}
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

      {/* Additional On This Day Memories */}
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

      {/* Top Places — Photo-first frameless rounded cards */}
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
            {places.slice(0, 12).map((place) => (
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
                    {formatCount(place.count)} 张
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* People — Borderless Apple circular portraits */}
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

      {/* Quiet bottom memory summary */}
      {footerMeta.totalMedia > 0 && (
        <footer className="explore-footer tnum">
          {footerMeta.span ? `${footerMeta.span} · ` : ""}
          共记录 {formatCount(footerMeta.totalMedia)} 份家庭记忆
        </footer>
      )}
    </div>
  );
}
