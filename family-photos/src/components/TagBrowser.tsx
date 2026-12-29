import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { formatCount } from "../lib/format";
import { groupTags, tagIndexLabel } from "../lib/tagGroups";
import { useLongPress } from "../lib/useLongPress";
import type { TagCluster } from "../types";
import { SmartCover } from "./SmartCover";
import "../styles/tag-browser.css";

type TagCover = { fileid: number; etag: string | null };
type LongPressHandler = (tag: TagCluster, coverId: number | null, coverEtag: string | null) => void;

const TagCard = memo(function TagCard({
  tag, cover, pending, onSelect, onLongPress,
}: {
  tag: TagCluster;
  cover?: TagCover;
  pending: boolean;
  onSelect: (tag: TagCluster) => void;
  onLongPress: LongPressHandler;
}) {
  const cleanName = tag.name.replace(/^#/, "");
  const coverId = tag.cover ?? cover?.fileid ?? null;
  const coverEtag = tag.cover ? tag.cover_etag : cover?.etag ?? tag.cover_etag;
  const handleLongPress = useCallback(() => {
    onLongPress(tag, coverId, coverEtag ?? null);
  }, [onLongPress, tag, coverId, coverEtag]);
  const press = useLongPress({ onLongPress: handleLongPress });

  return (
    <button
      type="button"
      className="photo-overlay-card"
      data-tag-id={tag.id}
      onTouchStart={press.onTouchStart}
      onTouchMove={press.onTouchMove}
      onTouchEnd={press.onTouchEnd}
      onTouchCancel={press.onTouchCancel}
      onContextMenu={press.onContextMenu}
      onClick={() => {
        if (!press.consumeLongPressClick()) onSelect(tag);
      }}
    >
      {pending && !coverId ? (
        <div className="skeleton-box" style={{ width: "100%", height: "100%", borderRadius: 0 }} />
      ) : (
        <SmartCover
          backend="tags"
          clusterKey={tag.name}
          coverId={coverId}
          coverEtag={coverEtag}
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
  indexScrollTop: number;
};

export function useTagBrowser(tags: TagCluster[], openTag: (tag: TagCluster) => void) {
  const [saved] = useState<TagListPosition | undefined>(() => window.history.state?.tagList);
  const pendingPosition = useRef(saved);
  const [query, setQuery] = useState(saved?.query ?? "");
  const [columns, setColumns] = useState(saved?.columns ?? 2);
  const [expanded, setExpanded] = useState(() => new Set(saved?.expanded));
  const listRef = useRef<HTMLDivElement>(null);
  const indexRef = useRef<HTMLElement>(null);
  const visibleTags = useMemo(() => tags.filter(tag => tag.name !== "已隐藏"), [tags]);
  const groups = useMemo(() => {
    const term = query.trim().toLowerCase();
    const grouped = groupTags(visibleTags);
    if (!term) return grouped;
    return grouped.map(([title, items]): [string, TagCluster[]] => [
      title,
      title.toLowerCase().includes(term) ? items : items.filter(tag => tag.name.toLowerCase().includes(term)),
    ]).filter(([, items]) => items.length > 0);
  }, [visibleTags, query]);

  const onSelect = useCallback((tag: TagCluster) => {
    const card = listRef.current?.querySelector<HTMLElement>(`[data-tag-id="${tag.id}"]`);
    const tagList: TagListPosition = {
      expanded: [...expanded], query, columns, id: tag.id,
      top: card?.getBoundingClientRect().top,
      scrollY: window.scrollY,
      indexScrollTop: indexRef.current?.scrollTop ?? 0,
    };
    window.history.replaceState({ ...window.history.state, tagList }, "");
    openTag(tag);
  }, [expanded, query, columns, openTag]);

  useLayoutEffect(() => {
    const grid = listRef.current?.querySelector<HTMLElement>(".photo-card-grid");
    if (!grid) return;
    const measure = () => setColumns(getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [groups]);

  useLayoutEffect(() => {
    const position = pendingPosition.current;
    const list = listRef.current;
    const grid = list?.querySelector<HTMLElement>(".photo-card-grid");
    if (!position || !list || !grid) return;
    if (getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length !== columns) return;
    const card = list.querySelector<HTMLElement>(`[data-tag-id="${position.id}"]`);
    const top = card && position.top !== undefined
      ? window.scrollY + card.getBoundingClientRect().top - position.top
      : position.scrollY;
    window.scrollTo({ top, behavior: "instant" });
    if (indexRef.current) indexRef.current.scrollTop = position.indexScrollTop ?? 0;
    pendingPosition.current = undefined;
  }, [columns, groups]);

  function changeQuery(value: string) {
    if (indexRef.current) indexRef.current.scrollTop = 0;
    setQuery(value);
  }

  return {
    query, changeQuery, count: visibleTags.length, groups, columns, expanded, setExpanded,
    listRef, indexRef, onSelect,
  };
}

export function TagBrowser({
  browser, covers, pending, onLongPress,
}: {
  browser: ReturnType<typeof useTagBrowser>;
  covers: Record<string, TagCover>;
  pending: ReadonlySet<string>;
  onLongPress: LongPressHandler;
}) {
  const { groups, columns, expanded, setExpanded, query, listRef, indexRef, onSelect } = browser;
  const limit = columns * 4;
  const [activeGroup, setActiveGroup] = useState(0);
  const [scrollable, setScrollable] = useState(false);
  const [visible, setVisible] = useState(false);
  const [dragging, setDragging] = useState(false);
  const hideTimerRef = useRef<number | undefined>(undefined);
  const interactingRef = useRef(false);
  const safeActive = Math.min(activeGroup, Math.max(0, groups.length - 1));

  const scheduleHide = useCallback((delay = 1400) => {
    window.clearTimeout(hideTimerRef.current);
    if (interactingRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      setVisible(false);
    }, delay);
  }, []);

  const showIndex = useCallback((delay = 1400) => {
    setVisible(true);
    scheduleHide(delay);
  }, [scheduleHide]);

  const keepIndexOpen = useCallback(() => {
    interactingRef.current = true;
    window.clearTimeout(hideTimerRef.current);
    setVisible(true);
  }, []);

  const releaseIndex = useCallback(() => {
    interactingRef.current = false;
    scheduleHide(1100);
  }, [scheduleHide]);

  useEffect(() => {
    let lastY = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      if (Math.abs(y - lastY) >= 4) {
        showIndex(1400);
      }
      lastY = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.clearTimeout(hideTimerRef.current);
    };
  }, [showIndex]);

  useLayoutEffect(() => {
    const index = indexRef.current;
    if (!index) return;
    const measure = () => setScrollable(index.scrollHeight > index.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(index);
    return () => observer.disconnect();
  }, [groups, indexRef]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const sections = Array.from(list.children);
    let offsets: number[] = [];
    const updateActive = () => {
      const atEnd = window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      const next = offsets.findIndex(offset => offset > window.scrollY + 100);
      setActiveGroup(atEnd || next === -1 ? Math.max(0, sections.length - 1) : Math.max(0, next - 1));
    };
    const measure = () => {
      offsets = sections.map(section => section.getBoundingClientRect().top + window.scrollY);
      updateActive();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    window.addEventListener("scroll", updateActive, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", updateActive);
    };
  }, [groups, listRef]);

  useEffect(() => {
    const index = indexRef.current;
    if (!index || !scrollable) return;
    const button = index.querySelector<HTMLElement>(`[data-index="${safeActive}"]`);
    if (!button) return;
    const top = button.offsetTop;
    const bottom = top + button.offsetHeight;
    if (top < index.scrollTop + 4) {
      index.scrollTo({ top: Math.max(0, top - 4), behavior: "smooth" });
    } else if (bottom > index.scrollTop + index.clientHeight - 4) {
      index.scrollTo({ top: bottom - index.clientHeight + 4, behavior: "smooth" });
    }
  }, [safeActive, scrollable, indexRef]);

  function jumpToGroup(index: number, behavior: ScrollBehavior = "smooth") {
    const clamped = Math.max(0, Math.min(groups.length - 1, index));
    setActiveGroup(clamped);
    const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    listRef.current?.children[clamped]?.scrollIntoView({
      block: "start",
      behavior: prefersReduced ? "instant" : behavior,
    });
  }

  return (
    <div className="tag-browser">
      <div ref={listRef}>
        {groups.map(([title, items], index) => {
          const open = expanded.has(title);
          const canCollapse = !query.trim() && items.length > limit;
          const visibleItems = canCollapse && !open ? items.slice(0, limit) : items;
          return (
            <section className="tag-group" key={title}>
              <h3>{title} <span className="discover-count tnum">{items.length}</span></h3>
              <div className="photo-card-grid" id={`tag-grid-${index}`}>
                {visibleItems.map(tag => (
                  <TagCard
                    key={tag.id}
                    tag={tag}
                    cover={covers[tag.name]}
                    pending={pending.has(tag.name)}
                    onSelect={onSelect}
                    onLongPress={onLongPress}
                  />
                ))}
              </div>
              {canCollapse && (
                <button
                  type="button"
                  className="tag-toggle"
                  aria-expanded={open}
                  aria-controls={`tag-grid-${index}`}
                  onClick={() => {
                    const next = new Set(expanded);
                    if (open) next.delete(title);
                    else next.add(title);
                    setExpanded(next);
                    if (open) jumpToGroup(index, "instant");
                  }}
                >
                  {open ? "收起" : `展开剩余 ${items.length - limit} 个标签`}
                </button>
              )}
            </section>
          );
        })}
      </div>
      {groups.length > 1 && (
        <nav
          ref={indexRef}
          className={`tag-index${visible ? " is-visible" : ""}${dragging ? " is-dragging" : ""}`}
          aria-label="城市与标签分组"
          style={{
            "--index-position": safeActive,
            touchAction: scrollable ? "pan-y" : "none",
          } as CSSProperties}
          onScroll={() => showIndex(1400)}
          onPointerEnter={event => {
            if (event.pointerType === "mouse" && visible) keepIndexOpen();
          }}
          onPointerLeave={event => {
            if (event.pointerType === "mouse" && !dragging) releaseIndex();
          }}
          onPointerDown={event => {
            keepIndexOpen();
            if (scrollable || event.button !== 0) return;
            setDragging(true);
            event.currentTarget.setPointerCapture(event.pointerId);
            const button = (event.target as Element).closest("button");
            if (button) jumpToGroup(Number(button.dataset.index), "instant");
          }}
          onPointerMove={event => {
            if (scrollable || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const padY = parseFloat(getComputedStyle(event.currentTarget).paddingTop) || 0;
            const innerH = Math.max(1, rect.height - padY * 2);
            const index = Math.max(0, Math.min(groups.length - 1, Math.floor((event.clientY - rect.top - padY) / innerH * groups.length)));
            if (index !== safeActive) jumpToGroup(index, "instant");
          }}
          onPointerUp={() => {
            setDragging(false);
            releaseIndex();
          }}
          onPointerCancel={() => {
            setDragging(false);
            releaseIndex();
          }}
        >
          <span className="tag-index__pill" aria-hidden="true" />
          {groups.map(([title], index) => (
            <button
              key={title}
              type="button"
              data-index={index}
              title={title}
              aria-label={title}
              aria-current={safeActive === index ? "location" : undefined}
              onClick={event => {
                showIndex(1400);
                if (!event.detail || scrollable) jumpToGroup(index, "smooth");
              }}
            >
              {tagIndexLabel(title)}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
