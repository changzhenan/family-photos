import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Image as ImageIcon, Loader2, Pencil, Plus, Search, Tag, Trash2, X } from "lucide-react";
import {
  createSystemTag,
  deleteSystemTag,
  fetchDays,
  fetchPhotosForDays,
  fetchTags,
  renameSystemTag,
  thumbUrl,
} from "../lib/api";
import { getCachedTags, invalidateTagsCache, setCachedTags } from "../lib/cache";
import { formatCount } from "../lib/format";
import type { CoverTarget, TagCluster } from "../types";
import { ContextActionMenu, type ContextMenuItem } from "./ContextActionMenu";
import { CoverPickerSheet } from "./CoverPickerSheet";
import { clearSmartCoverCache } from "./SmartCover";
import { TagBrowser, useTagBrowser } from "./TagBrowser";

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

export function TagsView({
  onSelect: openTag,
}: {
  onSelect: (tag: TagCluster) => void;
}) {
  const cached = getCachedTags();
  const [tags, setTags] = useState<TagCluster[]>(() => cached ?? []);
  const browser = useTagBrowser(tags, openTag);
  const { query, changeQuery, onSelect } = browser;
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
        const next = prev.map(tag => tag.id === renamingTag.id ? { ...tag, name: nextName, city: undefined } : tag);
        setCachedTags(next);
        return next;
      });
      setRenamingTag(null);
      setRefreshTick(previous => previous + 1);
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
            onChange={(event) => changeQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="ios-search-field__clear"
              aria-label="清空搜索"
              onClick={() => changeQuery("")}
            >
              <X size={13} />
            </button>
          )}
        </div>
        <button
          type="button"
          className="pill-mini-btn"
          style={{ flexShrink: 0 }}
          onClick={async () => {
            const raw = window.prompt("请输入新标签名称：");
            if (raw === null) return;
            const name = raw.trim();
            if (!name) return;
            if (name === "已隐藏") {
              showToast("「已隐藏」为系统保留标签");
              return;
            }
            try {
              const created = await createSystemTag(name);
              invalidateTagsCache();
              setTags((prev) => {
                if (prev.some((t) => t.id === created.id || t.name === created.name)) return prev;
                const next = [
                  { id: created.id, name: created.name, count: 0, cover: null, cover_etag: null },
                  ...prev,
                ];
                setCachedTags(next);
                return next;
              });
              showToast(`已新建标签「${created.name}」`);
            } catch (err) {
              showToast(err instanceof Error ? err.message : "新建标签失败");
            }
          }}
        >
          <Plus size={13} />
          <span>新建</span>
        </button>
        {!loading && browser.count > 0 && (
          <span className="discover-count tnum">{formatCount(browser.count)} 个标签</span>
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

      {!error && !loading && browser.groups.length === 0 && (
        <div className="empty-state">
          <div className="empty-state__icon">
            <Tag size={24} strokeWidth={1.6} />
          </div>
          <h3>{query ? "未找到相关标签" : "还没有场景与标签"}</h3>
          <p>{query ? "换个关键词试试看" : "照片分类完成后会出现在这里"}</p>
        </div>
      )}

      {!error && !loading && browser.groups.length > 0 && (
        <TagBrowser
          browser={browser}
          covers={dedupCovers}
          pending={pendingDedup}
          onLongPress={handleLongPressTag}
        />
      )}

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
