import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpDown, Check, Image as ImageIcon, Pencil, Pin, PinOff, Search, Users, X } from "lucide-react";
import { clusterPreviewUrl, fetchPeople, renamePersonCluster } from "../lib/api";
import { getCachedPeople, getCoverVersion, setCachedPeople } from "../lib/cache";
import { formatCount } from "../lib/format";
import { loadPinnedCollections, savePinnedCollections } from "../lib/preferences";
import { useLongPress } from "../lib/useLongPress";
import type { CoverTarget, PersonCluster, PinnedCollectionItem } from "../types";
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
  const [sortBy, setSortBy] = useState<"count" | "name">("count");
  const [pinned, setPinned] = useState<PinnedCollectionItem[]>(() => loadPinnedCollections());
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
    const base = !q ? people : people.filter((p) => (p.name || "").toLowerCase().includes(q));
    return [...base].sort((a, b) =>
      sortBy === "name"
        ? (a.name || "未命名").localeCompare(b.name || "未命名", "zh-CN")
        : b.count - a.count,
    );
  }, [people, query, sortBy]);

  const handleRenamePerson = useCallback(
    async (person: PersonCluster) => {
      const nextName = window.prompt("请输入新的人物名称：", person.name || "");
      if (nextName === null) return;
      const trimmedName = nextName.trim();
      if (!trimmedName || trimmedName === person.name) return;
      try {
        await renamePersonCluster(person.id, trimmedName);
        setPeople((prev) => {
          const updated = prev.map((p) => (p.id === person.id ? { ...p, name: trimmedName } : p));
          setCachedPeople(updated);
          return updated;
        });
        showToast(`已重命名为「${trimmedName}」`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "重命名失败");
      }
    },
    [showToast],
  );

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
        onSelect: () => onSelect(contextPerson),
      },
      {
        id: "pin-person",
        label: isPinned ? "取消置顶" : "置顶到回忆首页",
        icon: isPinned ? <PinOff size={17} /> : <Pin size={17} />,
        onSelect: () => {
          const next = isPinned
            ? pinned.filter((p) => p.id !== pinId)
            : [
                ...pinned,
                {
                  id: pinId,
                  kind: "person" as const,
                  key: clusterKey,
                  label: displayName,
                  subtitle: `${formatCount(contextPerson.count)} 张`,
                  cover: contextPerson.cover,
                  coverEtag: contextPerson.cover_etag,
                },
              ];
          setPinned(next);
          savePinnedCollections(next);
          showToast(isPinned ? `已取消置顶「${displayName}」` : `已置顶「${displayName}」到回忆首页`);
        },
      },
      {
        id: "rename-person",
        label: "重命名人物",
        icon: <Pencil size={17} />,
        onSelect: () => void handleRenamePerson(contextPerson),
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
  }, [contextPerson, onSelect, pinned, showToast, handleRenamePerson]);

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
        <button
          type="button"
          className="pill-mini-btn"
          style={{ flexShrink: 0 }}
          onClick={() => setSortBy((s) => (s === "count" ? "name" : "count"))}
          title="切换排序方式"
        >
          <ArrowUpDown size={13} />
          <span>{sortBy === "count" ? "按照片数" : "按姓名"}</span>
        </button>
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
