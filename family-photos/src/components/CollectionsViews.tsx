import { groupTags } from "../lib/tagGroups";
import { memo, useCallback, useEffect, useMemo, useRef, useLayoutEffect, useState } from "react";
import {
  Check,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Search,
  Tag,
  Trash2,
  Users,
  X,
} from "lucide-react";
import {
  clusterPreviewUrl,
  deleteSystemTag,
  fetchDays,
  fetchPeople,
  fetchPhotosForDays,
  fetchTags,
  renameSystemTag,
  thumbUrl,
} from "../lib/api";
import {
  getCachedPeople,
  getCachedTags,
  getCoverVersion,
  invalidateTagsCache,
  setCachedPeople,
  setCachedTags,
} from "../lib/cache";
import { formatCount } from "../lib/format";
import { useLongPress } from "../lib/useLongPress";
import type { CoverTarget, PersonCluster, TagCluster } from "../types";
import { ContextActionMenu, type ContextMenuItem } from "./ContextActionMenu";
import { CoverPickerSheet } from "./CoverPickerSheet";
import { clearSmartCoverCache, SmartCover } from "./SmartCover";

/* ---------------- People View (Pure Apple Photos + Long-Press Menu) ---------------- */

const PersonCard = memo(function PersonCard({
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

  const handleLongPress = useCallback(() => {
    onLongPress(person);
  }, [onLongPress, person]);

  const lp = useLongPress({ onLongPress: handleLongPress });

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

export function PeopleView({
  onSelect,
}: {
  onSelect: (person: PersonCluster) => void;
}) {
  const cached = getCachedPeople();
  const [people, setPeople] = useState<PersonCluster[]>(() => cached ?? []);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(() => cached === null);
  const [error, setError] = useState<string | null>(null);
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
    const c = new AbortController();
    fetchPeople(c.signal)
      .then((list) => {
        setPeople(list);
        setCachedPeople(list);
        setLoading(false);
      })
      .catch((err) => {
        if (c.signal.aborted) return;
        if (!cached) {
          setError(err instanceof Error ? err.message : "加载人物失败");
        }
        setLoading(false);
      });
    return () => c.abort();
  }, [refreshTick]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return people;
    return people.filter((p) => (p.name || "").toLowerCase().includes(q));
  }, [people, query]);

  const personContextItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextPerson) return [];
    const clusterKey = `${contextPerson.user_id}/${contextPerson.id}`;
    const displayName = contextPerson.name || "未命名";
    return [
      {
        id: "open-person",
        label: "查看全部照片",
        icon: <Users size={17} />,
        onSelect: () => onSelect(contextPerson),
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
  }, [contextPerson, onSelect]);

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

      {toast && (
        <div className="floating-toast" role="status">
          <Check size={14} />
          <span>{toast}</span>
        </div>
      )}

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
            <PersonCard
              key={person.id}
              person={person}
              refreshTick={refreshTick}
              onSelect={onSelect}
              onLongPress={setContextPerson}
            />
          ))}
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
          showToast(`已更新「${target.label}」的封面`);
        }}
      />
    </div>
  );
}

/* ---------------- Scene & Tags View (Pure Apple Photos + Long-Press Menu) ---------------- */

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

    for (const d of days) {
      if (!Array.isArray(d.detail)) continue;
      for (const item of d.detail) {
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

    const maxDays = Math.min(days.length, 25);
    for (let i = 0; i < maxDays; i += 5) {
      if (signal.aborted) return null;
      const batch = days
        .slice(i, i + 5)
        .filter((d) => !Array.isArray(d.detail))
        .map((d) => d.dayid);
      if (batch.length === 0) continue;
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

const TagCard = memo(function TagCard({
  tag,
  effectiveCoverId,
  effectiveCoverEtag,
  isWaitingDedup,
  onSelect,
  onLongPress,
}: {
  tag: TagCluster;
  effectiveCoverId: number | null;
  effectiveCoverEtag: string | null | undefined;
  isWaitingDedup: boolean;
  onSelect: (tag: TagCluster) => void;
  onLongPress: (tag: TagCluster, coverId: number | null, coverEtag: string | null) => void;
}) {
  const cleanName = tag.name.replace(/^#/, "");

  const handleLongPress = useCallback(() => {
    onLongPress(tag, effectiveCoverId, effectiveCoverEtag ?? null);
  }, [onLongPress, tag, effectiveCoverId, effectiveCoverEtag]);

  const lp = useLongPress({ onLongPress: handleLongPress });

  return (
    <button
      type="button"
      className="photo-overlay-card"
      data-tag-id={tag.id}
      onTouchStart={lp.onTouchStart}
      onTouchMove={lp.onTouchMove}
      onTouchEnd={lp.onTouchEnd}
      onTouchCancel={lp.onTouchCancel}
      onContextMenu={lp.onContextMenu}
      onClick={() => {
        if (lp.consumeLongPressClick()) return;
        onSelect(tag);
      }}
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
          coverId={effectiveCoverId}
          coverEtag={effectiveCoverEtag}
          fallbackFilter={{ tags: tag.name }}
          alt={cleanName}
          size={256}
        />
      )}
      <div className="photo-overlay-card__scrim">
        <div className="photo-overlay-card__title">{cleanName}</div>
        <div className="photo-overlay-card__meta tnum">{formatCount(tag.count)} 张</div>
      </div>
    </button>
  );
});

type TagListPosition = {
  expanded: string[];
  query: string;
  columns: number;
  id: TagCluster["id"];
  top?: number;
  scrollY: number;
};

export function TagsView({
  onSelect: openTag,
}: {
  onSelect: (tag: TagCluster) => void;
}) {
  const cached = getCachedTags();
  const [tags, setTags] = useState<TagCluster[]>(() => cached ?? []);
  const [saved] = useState<TagListPosition | undefined>(() => window.history.state?.tagList);
  const pendingPosition = useRef(saved);
  const [query, setQuery] = useState(saved?.query ?? "");
  const [loading, setLoading] = useState(() => cached === null);
  const [error, setError] = useState<string | null>(null);
  const [dedupCovers, setDedupCovers] = useState<Record<string, ResolvedTagCover>>({});
  const [pendingDedup, setPendingDedup] = useState<Set<string>>(() => new Set());

  const [contextTag, setContextTag] = useState<{
    tag: TagCluster;
    coverId: number | null;
    coverEtag: string | null;
  } | null>(null);
  const [coverPicker, setCoverPicker] = useState<{
    target: CoverTarget;
    currentCoverId: number | null;
  } | null>(null);
  const [renamingTag, setRenamingTag] = useState<TagCluster | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deletingTag, setDeletingTag] = useState<TagCluster | null>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  useEffect(() => {
    const c = new AbortController();
    fetchTags(c.signal)
      .then((list) => {
        const sorted = [...list].sort((a, b) => b.count - a.count);
        setTags(sorted);
        setCachedTags(sorted);
        setLoading(false);
      })
      .catch((err) => {
        if (c.signal.aborted) return;
        if (!cached) {
          setError(err instanceof Error ? err.message : "加载标签失败");
        }
        setLoading(false);
      });
    return () => c.abort();
  }, [refreshTick]);

  // Honor explicit tag.cover from Nextcloud first; dedup only missing covers
  useEffect(() => {
    if (tags.length === 0) return;
    const c = new AbortController();
    const persisted = loadTagDedupCache();
    const usedIds = new Set<number>();
    const initialAssigned: Record<string, ResolvedTagCover> = {};
    const toResolve: TagCluster[] = [];

    for (const tag of tags) {
      if (tag.cover) {
        usedIds.add(tag.cover);
        initialAssigned[tag.name] = { fileid: tag.cover, etag: tag.cover_etag ?? null };
      }
    }

    const scope = tags.slice(0, DEDUP_LIMIT);
    for (const tag of scope) {
      if (initialAssigned[tag.name]) continue;

      const cachedCover = persisted[tag.name];
      if (cachedCover && typeof cachedCover.fileid === "number" && !usedIds.has(cachedCover.fileid)) {
        usedIds.add(cachedCover.fileid);
        initialAssigned[tag.name] = cachedCover;
        continue;
      }

      toResolve.push(tag);
    }

    setDedupCovers(initialAssigned);
    setPendingDedup(new Set(toResolve.map((t) => t.name)));

    if (toResolve.length === 0) return () => c.abort();

    void (async () => {
      const nextCache = { ...persisted, ...initialAssigned };
      let idx = 0;
      const workers = Array.from({ length: Math.min(3, toResolve.length) }, async () => {
        while (idx < toResolve.length) {
          if (c.signal.aborted) return;
          const tag = toResolve[idx];
          idx += 1;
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
      });
      await Promise.all(workers);
    })();

    return () => c.abort();
  }, [tags]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter((t) => t.name.toLowerCase().includes(q));
  }, [tags, query]);

  const groups = useMemo(() => groupTags(filtered), [filtered]);
  const listRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(saved?.columns ?? 2);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(saved?.expanded));
  const [active, setActive] = useState("");
  const searching = Boolean(query.trim());
  const indexRef = useRef<HTMLElement>(null);
  const hideIndexTimer = useRef<number | undefined>(undefined);
  const revealIndex = useCallback((opacity: number) => {
    const nav = indexRef.current;
    if (!nav) return;
    nav.style.setProperty("--index-opacity", opacity.toFixed(3));
    nav.classList.add("is-visible");
    window.clearTimeout(hideIndexTimer.current);
    hideIndexTimer.current = window.setTimeout(() => nav.classList.remove("is-visible"), 1500);
  }, []);
  const showIndex = useCallback(() => revealIndex(1), [revealIndex]);

  useEffect(() => {
    let lastY = window.scrollY;
    let lastTime = performance.now();
    let speed = 0;
    const onScroll = () => {
      const now = performance.now();
      const elapsed = now - lastTime;
      const distance = Math.abs(window.scrollY - lastY);
      if (elapsed > 160) speed = 0;
      // Smooth CSS pixels per millisecond independently of the display refresh rate.
      const dt = elapsed > 160 ? 16 : Math.max(4, elapsed);
      const sample = Math.min(distance / dt, 3);
      speed += (sample - speed) * (1 - Math.exp(-dt / 70));
      lastY = window.scrollY;
      lastTime = now;
      revealIndex(0.28 + 0.72 * Math.min(speed / 2, 1));
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.clearTimeout(hideIndexTimer.current);
    };
  }, [revealIndex]);

  useLayoutEffect(() => {
    const list = listRef.current;
    const grid = list?.querySelector<HTMLElement>(".photo-card-grid");
    if (!list || !grid) return;
    const sections = Array.from(list.querySelectorAll<HTMLElement>(".tag-group"));
    let offsets: number[] = [];
    const updateActive = () => {
      const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      let index = 0;
      for (let i = 1; i < sections.length; i++) {
        if (offsets[i] > window.scrollY + 100) break;
        index = i;
      }
      setActive(groups[atEnd ? groups.length - 1 : index][0]);
    };
    const measure = () => {
      offsets = sections.map(section => section.getBoundingClientRect().top + window.scrollY);
      // Read the resolved tracks so the four-row limit follows the CSS breakpoints.
      setColumns(getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length);
      updateActive();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    observer.observe(list);
    window.addEventListener("scroll", updateActive, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", updateActive);
    };
  }, [groups, loading, error]);

  const onSelect = useCallback((tag: TagCluster) => {
    const card = listRef.current?.querySelector<HTMLElement>(`[data-tag-id="${tag.id}"]`);
    const tagList: TagListPosition = {
      expanded: [...expanded], query, columns, id: tag.id,
      top: card?.getBoundingClientRect().top,
      scrollY: window.scrollY,
    };
    window.history.replaceState({ ...window.history.state, tagList }, "");
    openTag(tag);
  }, [expanded, query, columns, openTag]);

  useLayoutEffect(() => {
    const position = pendingPosition.current;
    const list = listRef.current;
    const grid = list?.querySelector<HTMLElement>(".photo-card-grid");
    if (!position || !list || !grid || loading) return;
    // Wait for the responsive grid to finish the four-row layout.
    if (getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length !== columns) return;
    const card = list.querySelector<HTMLElement>(`[data-tag-id="${position.id}"]`);
    const top = card && position.top !== undefined
      ? window.scrollY + card.getBoundingClientRect().top - position.top
      : position.scrollY;
    window.scrollTo({ top, behavior: "instant" });
    pendingPosition.current = undefined;
  }, [columns, groups, loading]);

  function jumpToGroup(index: number) {
    listRef.current?.children[index]?.scrollIntoView({ block: "start" });
  }


  const handleLongPressTag = useCallback(
    (tag: TagCluster, coverId: number | null, coverEtag: string | null) => {
      setContextTag({ tag, coverId, coverEtag });
    },
    [],
  );

  const tagContextItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextTag) return [];
    const { tag, coverId } = contextTag;
    const cleanName = tag.name.replace(/^#/, "");
    return [
      {
        id: "open-tag",
        label: "查看全部照片",
        icon: <Tag size={17} />,
        onSelect: () => onSelect(tag),
      },
      {
        id: "set-tag-cover",
        label: "更换标签封面",
        icon: <ImageIcon size={17} />,
        onSelect: () =>
          setCoverPicker({
            target: { backend: "tags", name: tag.name, label: cleanName },
            currentCoverId: coverId,
          }),
      },
      {
        id: "rename-tag",
        label: "重命名标签",
        icon: <Pencil size={17} />,
        onSelect: () => {
          setModalError(null);
          setRenameValue(tag.name);
          setRenamingTag(tag);
        },
      },
      {
        id: "delete-tag",
        label: "删除标签",
        icon: <Trash2 size={17} />,
        destructive: true,
        onSelect: () => {
          setModalError(null);
          setDeletingTag(tag);
        },
      },
    ];
  }, [contextTag, onSelect]);

  const handleRenameSubmit = async () => {
    if (!renamingTag || modalBusy) return;
    const nextName = renameValue.trim();
    if (!nextName) {
      setModalError("标签名称不能为空");
      return;
    }
    if (nextName === renamingTag.name) {
      setRenamingTag(null);
      return;
    }
    setModalBusy(true);
    setModalError(null);
    try {
      await renameSystemTag(renamingTag.id, nextName);
      invalidateTagsCache();
      setTags((prev) => {
        const next = prev.map((t) => (t.id === renamingTag.id ? { ...t, name: nextName } : t));
        setCachedTags(next);
        return next;
      });
      setRenamingTag(null);
      showToast(`已重命名为「${nextName.replace(/^#/, "")}」`);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "重命名标签失败");
    } finally {
      setModalBusy(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deletingTag || modalBusy) return;
    setModalBusy(true);
    setModalError(null);
    try {
      await deleteSystemTag(deletingTag.id);
      invalidateTagsCache();
      setTags((prev) => {
        const next = prev.filter((t) => t.id !== deletingTag.id);
        setCachedTags(next);
        return next;
      });
      const label = deletingTag.name.replace(/^#/, "");
      setDeletingTag(null);
      showToast(`已删除标签「${label}」`);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "删除标签失败");
    } finally {
      setModalBusy(false);
    }
  };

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

      {toast && (
        <div className="floating-toast" role="status">
          <Check size={14} />
          <span>{toast}</span>
        </div>
      )}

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

      {!error && !loading && groups.length > 1 && (
        <nav ref={indexRef} className="tag-index" aria-label="快速选择标签分类"
          style={{
            "--index-count": groups.length,
            "--index-position": Math.max(0, groups.findIndex(([title]) => title === active)),
          } as React.CSSProperties}
          onScroll={showIndex}
          onPointerUp={showIndex}
          onPointerCancel={showIndex}
          onPointerDown={event => {
            if (event.button !== 0 || event.currentTarget.scrollHeight > event.currentTarget.clientHeight) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const button = (event.target as Element).closest("button");
            if (button) jumpToGroup(Number(button.dataset.index));
          }}
          onPointerMove={event => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const buttons = event.currentTarget.children;
            const rect = event.currentTarget.getBoundingClientRect();
            const index = Math.floor((event.clientY - rect.top) / rect.height * buttons.length);
            if (index >= 0 && index < buttons.length) jumpToGroup(index);
          }}
        >
          {groups.map(([title], index) => (
            <button key={title} data-index={index} aria-label={title} title={title}
              aria-current={active === title ? "location" : undefined}
              onClick={event => { if (!event.detail || event.currentTarget.parentElement!.scrollHeight > event.currentTarget.parentElement!.clientHeight) jumpToGroup(index); }}>
              {title === "人物关系与回忆" ? "回忆" : title === "跨城市" ? "跨城" : title === "整理与资料" ? "整理" : title}
            </button>
          ))}
        </nav>
      )}
      <div ref={listRef}>
        {!error && !loading && groups.map(([title, items], index) => {
          const limit = columns * 4;
          const open = expanded.has(title);
          const canCollapse = !searching && items.length > limit;
          const visible = canCollapse && !open ? items.slice(0, limit) : items;
          return (
              <section className="tag-group" key={title}>
                <h3>{title} <span className="discover-count tnum">{items.length}</span></h3>
                <div className="photo-card-grid" id={`tag-grid-${index}`}>
                  {visible.map((tag) => {
                    const assigned = dedupCovers[tag.name];
                    const effectiveCoverId = tag.cover ?? assigned?.fileid ?? null;
                    const effectiveCoverEtag = tag.cover ? tag.cover_etag : assigned?.etag ?? tag.cover_etag;
                    const isWaitingDedup = !tag.cover && pendingDedup.has(tag.name) && !assigned;

                    return (
                      <TagCard
                        key={tag.id}
                        tag={tag}
                        effectiveCoverId={effectiveCoverId}
                        effectiveCoverEtag={effectiveCoverEtag}
                        isWaitingDedup={isWaitingDedup}
                        onSelect={onSelect}
                        onLongPress={handleLongPressTag}
                      />
                    );
                  })}
                </div>
                {canCollapse && (
                  <button className="tag-toggle" aria-expanded={open} aria-controls={`tag-grid-${index}`}
                    onClick={() => {
                      setExpanded(previous => {
                        const next = new Set(previous);
                        if (open) next.delete(title);
                        else next.add(title);
                        return next;
                      });
                      if (open) jumpToGroup(index);
                    }}>
                    {open ? "收起" : `展开剩余 ${items.length - limit} 个标签`}
                  </button>
                )}
              </section>
          );
        })}
      </div>

      {/* Long-Press / Right-Click iOS Context Menu for Tags */}
      <ContextActionMenu
        open={contextTag !== null}
        title={contextTag ? contextTag.tag.name.replace(/^#/, "") : ""}
        subtitle={contextTag ? `${formatCount(contextTag.tag.count)} 张照片` : undefined}
        previewUrl={
          contextTag?.coverId
            ? thumbUrl(contextTag.coverId, contextTag.coverEtag, 256, true)
            : null
        }
        items={tagContextItems}
        onClose={() => setContextTag(null)}
      />

      {/* Cover Picker Modal */}
      <CoverPickerSheet
        target={coverPicker?.target ?? null}
        currentCoverFileId={coverPicker?.currentCoverId}
        onClose={() => setCoverPicker(null)}
        onUpdated={({ target, photo }) => {
          clearSmartCoverCache("tags", target.name);
          setTags((prev) => {
            const next = prev.map((t) =>
              t.name === target.name ? { ...t, cover: photo.fileid, cover_etag: photo.etag } : t,
            );
            setCachedTags(next);
            return next;
          });
          setDedupCovers((prev) => ({
            ...prev,
            [target.name]: { fileid: photo.fileid, etag: photo.etag },
          }));
          setRefreshTick((t) => t + 1);
          showToast(`已更新「${target.label}」的封面`);
        }}
      />

      {/* Rename Tag Modal */}
      {renamingTag && (
        <div
          className="sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="重命名标签"
          onClick={(e) => {
            if (e.target === e.currentTarget && !modalBusy) setRenamingTag(null);
          }}
        >
          <div className="ios-sheet">
            <div className="ios-sheet__header">
              <span className="ios-sheet__title">重命名标签</span>
              <button
                type="button"
                className="ios-sheet__done"
                disabled={modalBusy}
                onClick={() => setRenamingTag(null)}
              >
                取消
              </button>
            </div>
            <div className="ios-sheet__body">
              <input
                className="apple-input"
                autoFocus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleRenameSubmit();
                }}
                placeholder="输入新的标签名"
                disabled={modalBusy}
              />
              {modalError && <div className="login-error">{modalError}</div>}
              <button
                type="button"
                className="apple-btn-primary"
                disabled={modalBusy || !renameValue.trim()}
                onClick={() => void handleRenameSubmit()}
              >
                {modalBusy ? (
                  <>
                    <Loader2 size={15} className="spin" /> 正在保存...
                  </>
                ) : (
                  "确认修改"
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Tag Confirmation Modal */}
      {deletingTag && (
        <div
          className="sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="删除标签"
          onClick={(e) => {
            if (e.target === e.currentTarget && !modalBusy) setDeletingTag(null);
          }}
        >
          <div className="ios-sheet">
            <div className="ios-sheet__header">
              <span className="ios-sheet__title">删除标签</span>
              <button
                type="button"
                className="ios-sheet__done"
                disabled={modalBusy}
                onClick={() => setDeletingTag(null)}
              >
                取消
              </button>
            </div>
            <div className="ios-sheet__body">
              <p style={{ fontSize: 14, color: "var(--ink-2)", lineHeight: 1.55 }}>
                确定要删除标签「<strong>{deletingTag.name.replace(/^#/, "")}</strong>」吗？
                <br />
                该标签会从全部 {formatCount(deletingTag.count)} 张照片上移除，
                <strong>不会删除任何照片文件</strong>。
              </p>
              {modalError && <div className="login-error">{modalError}</div>}
              <button
                type="button"
                className="apple-btn-primary apple-btn-danger"
                disabled={modalBusy}
                onClick={() => void handleDeleteConfirm()}
              >
                {modalBusy ? (
                  <>
                    <Loader2 size={15} className="spin" /> 正在删除...
                  </>
                ) : (
                  "确认删除标签"
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
