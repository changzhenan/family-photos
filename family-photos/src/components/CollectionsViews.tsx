import { useEffect, useMemo, useState } from "react";
import { Search, Tag, Users, X } from "lucide-react";
import {
  fetchDays,
  fetchPeople,
  fetchPhotosForDays,
  fetchTags,
} from "../lib/api";
import { formatCount } from "../lib/format";
import type { PersonCluster, TagCluster } from "../types";
import { SmartCover } from "./SmartCover";

/* ---------------- People View ---------------- */

export function PeopleView({
  onSelect,
}: {
  onSelect: (person: PersonCluster) => void;
}) {
  const [people, setPeople] = useState<PersonCluster[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const c = new AbortController();
    fetchPeople(c.signal)
      .then((list) => {
        setPeople(list);
        setLoading(false);
      })
      .catch((err) => {
        if (c.signal.aborted) return;
        setError(err instanceof Error ? err.message : "加载人物失败");
        setLoading(false);
      });
    return () => c.abort();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return people;
    return people.filter((p) => (p.name || "").toLowerCase().includes(q));
  }, [people, query]);

  return (
    <div className="discover-section">
      <div className="discover-toolbar">
        <div className="ios-search-field">
          <Search size={15} className="ios-search-field__icon" />
          <input
            className="ios-search-field__input"
            placeholder="搜索人物"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="ios-search-field__clear"
              aria-label="清空搜索"
              onClick={() => setQuery("")}
            >
              <X size={13} />
            </button>
          )}
        </div>
        {!loading && people.length > 0 && (
          <span className="discover-count tnum">{formatCount(people.length)} 位人物</span>
        )}
      </div>

      {error && <div className="empty-state">{error}</div>}

      {!error && loading && (
        <div className="people-grid">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="person-skeleton">
              <div className="skeleton-box person-skeleton__circle" />
              <div className="skeleton-box person-skeleton__line" />
            </div>
          ))}
        </div>
      )}

      {!error && !loading && filtered.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__icon">
            <Users size={24} strokeWidth={1.6} />
          </div>
          <h3>{query ? "未找到相关人物" : "还没有人物记录"}</h3>
          <p>{query ? "尝试换个名字搜索" : "整理好的人物相册会显示在这里"}</p>
        </div>
      )}

      {!error && !loading && filtered.length > 0 && (
        <div className="people-grid">
          {filtered.map((person) => (
            <button
              key={person.id}
              type="button"
              className="person-item"
              onClick={() => onSelect(person)}
            >
              <div className="person-item__avatar">
                <SmartCover
                  backend="recognize"
                  clusterKey={`${person.user_id}/${person.id}`}
                  coverEtag={person.cover_etag}
                  fallbackFilter={{ recognize: `${person.user_id}/${person.id}` }}
                  alt={person.name || "未命名人物"}
                  size={260}
                />
              </div>
              <div className="person-item__name">{person.name || "未命名"}</div>
              <div className="person-item__count tnum">{formatCount(person.count)} 张</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- Scene & Tags View (with Cover Deduplication) ---------------- */

interface ResolvedTagCover {
  fileid: number;
  etag: string | null;
}

const TAG_DEDUP_CACHE_KEY = "fp-tag-dedup-covers-v1";
const DEDUP_LIMIT = 48;

function loadTagDedupCache(): Record<string, ResolvedTagCover> {
  try {
    const raw = window.localStorage.getItem(TAG_DEDUP_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, ResolvedTagCover>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveTagDedupCache(map: Record<string, ResolvedTagCover>) {
  try {
    const entries = Object.entries(map).slice(0, 200);
    window.localStorage.setItem(TAG_DEDUP_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore
  }
}

async function findUniqueTagPhoto(
  tagName: string,
  usedIds: Set<number>,
  signal: AbortSignal,
): Promise<ResolvedTagCover | null> {
  try {
    const days = await fetchDays({ tags: tagName }, signal);
    if (signal.aborted || days.length === 0) return null;

    let firstAnyUnused: ResolvedTagCover | null = null;
    let firstStillFallback: ResolvedTagCover | null = null;

    // Inspect up to 35 day buckets in batches of 5 to find the newest unused still photo
    const maxDays = Math.min(days.length, 35);
    for (let i = 0; i < maxDays; i += 5) {
      if (signal.aborted) return null;
      const batch = days.slice(i, i + 5).map((d) => d.dayid);
      const items = await fetchPhotosForDays(batch, { tags: tagName }, signal);
      for (const item of items) {
        if (!item.isvideo && !firstStillFallback) {
          firstStillFallback = { fileid: item.fileid, etag: item.etag };
        }
        if (!usedIds.has(item.fileid)) {
          if (!item.isvideo) {
            return { fileid: item.fileid, etag: item.etag };
          }
          if (!firstAnyUnused) {
            firstAnyUnused = { fileid: item.fileid, etag: item.etag };
          }
        }
      }
    }

    return firstAnyUnused ?? firstStillFallback;
  } catch {
    return null;
  }
}

export function TagsView({
  onSelect,
}: {
  onSelect: (tag: TagCluster) => void;
}) {
  const [tags, setTags] = useState<TagCluster[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dedupCovers, setDedupCovers] = useState<Record<string, ResolvedTagCover>>({});
  const [pendingDedup, setPendingDedup] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const c = new AbortController();
    fetchTags(c.signal)
      .then((list) => {
        const sorted = [...list].sort((a, b) => b.count - a.count);
        setTags(sorted);
        setLoading(false);
      })
      .catch((err) => {
        if (c.signal.aborted) return;
        setError(err instanceof Error ? err.message : "加载标签失败");
        setLoading(false);
      });
    return () => c.abort();
  }, []);

  // Deterministic cover deduplication across sorted tags so top tags never repeat the same cover photo
  useEffect(() => {
    if (tags.length === 0) return;
    const c = new AbortController();
    const persisted = loadTagDedupCache();
    const usedIds = new Set<number>();
    const initialAssigned: Record<string, ResolvedTagCover> = {};
    const toResolve: TagCluster[] = [];

    const scope = tags.slice(0, DEDUP_LIMIT);
    for (const tag of scope) {
      if (tag.cover && !usedIds.has(tag.cover)) {
        usedIds.add(tag.cover);
        initialAssigned[tag.name] = { fileid: tag.cover, etag: tag.cover_etag ?? null };
        continue;
      }

      const cached = persisted[tag.name];
      if (cached && typeof cached.fileid === "number" && !usedIds.has(cached.fileid)) {
        usedIds.add(cached.fileid);
        initialAssigned[tag.name] = cached;
        continue;
      }

      toResolve.push(tag);
    }

    setDedupCovers(initialAssigned);
    setPendingDedup(new Set(toResolve.map((t) => t.name)));

    if (toResolve.length === 0) return () => c.abort();

    void (async () => {
      const nextCache = { ...persisted, ...initialAssigned };
      for (const tag of toResolve) {
        if (c.signal.aborted) return;
        const found = await findUniqueTagPhoto(tag.name, usedIds, c.signal);
        if (c.signal.aborted) return;

        if (found) {
          usedIds.add(found.fileid);
          nextCache[tag.name] = found;
          setDedupCovers((prev) => ({ ...prev, [tag.name]: found }));
          saveTagDedupCache(nextCache);
        }

        setPendingDedup((prev) => {
          if (!prev.has(tag.name)) return prev;
          const copy = new Set(prev);
          copy.delete(tag.name);
          return copy;
        });
      }
    })();

    return () => c.abort();
  }, [tags]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter((t) => t.name.toLowerCase().includes(q));
  }, [tags, query]);

  return (
    <div className="discover-section">
      <div className="discover-toolbar">
        <div className="ios-search-field">
          <Search size={15} className="ios-search-field__icon" />
          <input
            className="ios-search-field__input"
            placeholder="搜索场景与标签"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="ios-search-field__clear"
              aria-label="清空搜索"
              onClick={() => setQuery("")}
            >
              <X size={13} />
            </button>
          )}
        </div>
        {!loading && tags.length > 0 && (
          <span className="discover-count tnum">{formatCount(tags.length)} 个标签</span>
        )}
      </div>

      {error && <div className="empty-state">{error}</div>}

      {!error && loading && (
        <div className="photo-card-grid">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="skeleton-box photo-overlay-skeleton" />
          ))}
        </div>
      )}

      {!error && !loading && filtered.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__icon">
            <Tag size={24} strokeWidth={1.6} />
          </div>
          <h3>{query ? "未找到相关标签" : "还没有场景与标签"}</h3>
          <p>{query ? "换个关键词试试看" : "照片分类完成后会出现在这里"}</p>
        </div>
      )}

      {!error && !loading && filtered.length > 0 && (
        <div className="photo-card-grid">
          {filtered.slice(0, 120).map((tag) => {
            const cleanName = tag.name.replace(/^#/, "");
            const assigned = dedupCovers[tag.name];
            const isWaitingDedup = pendingDedup.has(tag.name) && !assigned;

            return (
              <button
                key={tag.id}
                type="button"
                className="photo-overlay-card"
                onClick={() => onSelect(tag)}
              >
                {isWaitingDedup ? (
                  <div
                    className="skeleton-box"
                    style={{ width: "100%", height: "100%", borderRadius: 0 }}
                  />
                ) : (
                  <SmartCover
                    backend="tags"
                    clusterKey={tag.name}
                    coverId={assigned ? assigned.fileid : tag.cover}
                    coverEtag={assigned ? assigned.etag : tag.cover_etag}
                    fallbackFilter={{ tags: tag.name }}
                    alt={cleanName}
                    size={480}
                  />
                )}
                <div className="photo-overlay-card__scrim">
                  <div className="photo-overlay-card__title">{cleanName}</div>
                  <div className="photo-overlay-card__meta tnum">
                    {formatCount(tag.count)} 张
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
