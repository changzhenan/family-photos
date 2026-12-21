import { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Plus, Search, Tag, Undo2, X } from "lucide-react";
import {
  batchUpdatePhotoTags,
  createSystemTag,
  fetchAllSystemTags,
  fetchTags,
  inspectBatchPhotoTags,
} from "../lib/api";
import {
  getCachedAllSystemTags,
  invalidateTagsCache,
  setCachedAllSystemTags,
} from "../lib/cache";
import type { BatchTagInspectItem, PhotoTag, SystemTagItem } from "../types";

interface BatchTagSheetProps {
  open: boolean;
  fileids: number[];
  /** If opened from inside a specific tag drilldown, allow 1-tap removal of this tag */
  contextTagName?: string | null;
  onClose: () => void;
  onApplied: (summary: {
    fileids: number[];
    added: PhotoTag[];
    removed: PhotoTag[];
  }) => void;
}

export function BatchTagSheet({
  open,
  fileids,
  contextTagName,
  onClose,
  onApplied,
}: BatchTagSheetProps) {
  const [allTags, setAllTags] = useState<SystemTagItem[]>(() => getCachedAllSystemTags() ?? []);
  const [existingTags, setExistingTags] = useState<BatchTagInspectItem[]>([]);
  const [inspectedCount, setInspectedCount] = useState(0);
  const [loadingInspect, setLoadingInspect] = useState(false);

  const [toAdd, setToAdd] = useState<Map<number, PhotoTag>>(() => new Map());
  const [toRemove, setToRemove] = useState<Map<number, PhotoTag>>(() => new Map());
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset state & load tags whenever opened
  useEffect(() => {
    if (!open) return;
    setToAdd(new Map());
    setToRemove(new Map());
    setQuery("");
    setError(null);

    const controller = new AbortController();

    // Load full tag directory (merge DAV systemtags + Memories counts)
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
        for (const t of sysRes.value) {
          merged.set(t.id, { ...t, count: countMap.get(t.id) ?? 0 });
        }
      }
      if (clusterRes.status === "fulfilled") {
        for (const c of clusterRes.value) {
          if (!merged.has(c.id)) {
            merged.set(c.id, { id: c.id, name: c.name, count: c.count });
          }
        }
      }
      const list = Array.from(merged.values()).sort(
        (a, b) => (b.count ?? 0) - (a.count ?? 0) || a.name.localeCompare(b.name, "zh-CN"),
      );
      setAllTags(list);
      setCachedAllSystemTags(list);
    });

    // Inspect tags currently present on the selected photos
    if (fileids.length > 0) {
      setLoadingInspect(true);
      inspectBatchPhotoTags(fileids, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          setExistingTags(res.tags);
          setInspectedCount(res.inspectedCount);
          setLoadingInspect(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) setLoadingInspect(false);
        });
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      controller.abort();
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, fileids.join(",")]);

  const contextTagObj = useMemo(() => {
    if (!contextTagName) return null;
    const fromExisting = existingTags.find((t) => t.name === contextTagName);
    if (fromExisting) return { id: fromExisting.id, name: fromExisting.name };
    const fromAll = allTags.find((t) => t.name === contextTagName);
    if (fromAll) return { id: fromAll.id, name: fromAll.name };
    return null;
  }, [contextTagName, existingTags, allTags]);

  const trimmedQuery = query.trim();

  const filteredCandidates = useMemo(() => {
    const q = trimmedQuery.toLowerCase();
    const list = q
      ? allTags.filter((t) => t.name.toLowerCase().includes(q))
      : allTags.slice(0, 48);
    return list.slice(0, 48);
  }, [allTags, trimmedQuery]);

  const exactMatchExists = useMemo(() => {
    if (!trimmedQuery) return true;
    const q = trimmedQuery.toLowerCase();
    return allTags.some(
      (t) => t.name.toLowerCase() === q || t.name.replace(/^#/, "").toLowerCase() === q,
    );
  }, [allTags, trimmedQuery]);

  if (!open) return null;

  const toggleRemoveTag = (tag: PhotoTag) => {
    setToRemove((prev) => {
      const next = new Map(prev);
      if (next.has(tag.id)) {
        next.delete(tag.id);
      } else {
        next.set(tag.id, tag);
      }
      return next;
    });
    // Ensure not simultaneously in toAdd
    setToAdd((prev) => {
      if (!prev.has(tag.id)) return prev;
      const next = new Map(prev);
      next.delete(tag.id);
      return next;
    });
  };

  const toggleAddTag = (tag: PhotoTag) => {
    setToAdd((prev) => {
      const next = new Map(prev);
      if (next.has(tag.id)) {
        next.delete(tag.id);
      } else {
        next.set(tag.id, tag);
      }
      return next;
    });
    setToRemove((prev) => {
      if (!prev.has(tag.id)) return prev;
      const next = new Map(prev);
      next.delete(tag.id);
      return next;
    });
  };

  const handleCreateAndSelect = async () => {
    if (!trimmedQuery || creating) return;
    setCreating(true);
    setError(null);
    try {
      const created = await createSystemTag(trimmedQuery);
      const tagObj: SystemTagItem = { id: created.id, name: created.name, count: 0 };
      setAllTags((prev) => {
        if (prev.some((t) => t.id === created.id)) return prev;
        const next = [tagObj, ...prev];
        setCachedAllSystemTags(next);
        return next;
      });
      toggleAddTag({ id: created.id, name: created.name });
      setQuery("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建标签失败");
    } finally {
      setCreating(false);
    }
  };

  const handleApply = async () => {
    if (submitting) return;
    const addList = Array.from(toAdd.values());
    const removeList = Array.from(toRemove.values());
    if (addList.length === 0 && removeList.length === 0) {
      onClose();
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await batchUpdatePhotoTags(fileids, {
        add: addList.map((t) => t.id),
        remove: removeList.map((t) => t.id),
      });
      invalidateTagsCache();
      if (res.failed.length > 0 && res.succeeded.length === 0) {
        setError(res.failed[0]?.error || "批量修改标签失败");
        setSubmitting(false);
        return;
      }
      onApplied({
        fileids: res.succeeded,
        added: addList,
        removed: removeList,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "批量修改标签失败");
    } finally {
      setSubmitting(false);
    }
  };

  const pendingChangesCount = toAdd.size + toRemove.size;

  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="批量编辑标签"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="ios-sheet ios-sheet--wide">
        <div className="ios-sheet__grabber" aria-hidden="true" />

        <div className="ios-sheet__header">
          <div>
            <span className="ios-sheet__title">编辑标签</span>
            <span className="sheet-header-count tnum">已选 {fileids.length} 项</span>
          </div>
          <button
            type="button"
            className="ios-sheet__done"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </button>
        </div>

        <div className="ios-sheet__body sheet-scroll-body">
          {/* Quick remove context tag if inside a tag drilldown */}
          {contextTagObj && !toRemove.has(contextTagObj.id) && (
            <button
              type="button"
              className="quick-danger-banner"
              onClick={() => toggleRemoveTag(contextTagObj)}
            >
              <X size={15} />
              <span>
                将所选 {fileids.length} 项从「{contextTagObj.name.replace(/^#/, "")}」标签中移除
              </span>
            </button>
          )}

          {/* Existing tags on selected photos */}
          <div className="ios-sheet__section">
            <div className="ios-sheet__section-label">
              当前已有标签（轻点可移除）
              {inspectedCount > 0 && inspectedCount < fileids.length
                ? ` · 已统计前 ${inspectedCount} 项`
                : ""}
            </div>
            <div className="ios-sheet__card tag-card-pad">
              {loadingInspect ? (
                <div className="sheet-inline-loading">
                  <Loader2 size={14} className="spin" />
                  <span>正在读取所选照片的标签...</span>
                </div>
              ) : existingTags.length === 0 ? (
                <div className="sheet-empty-hint">所选照片暂无标签</div>
              ) : (
                <div className="tag-chip-list">
                  {existingTags.map((t) => {
                    const markedRemove = toRemove.has(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className={`tag-edit-chip ${markedRemove ? "is-removing" : ""}`}
                        onClick={() => toggleRemoveTag({ id: t.id, name: t.name })}
                        title={markedRemove ? "撤销移除" : "点击批量移除此标签"}
                      >
                        <span>{t.name.replace(/^#/, "")}</span>
                        {inspectedCount > 1 && (
                          <span className="tag-edit-chip__count tnum">
                            {t.count}/{inspectedCount}
                          </span>
                        )}
                        {markedRemove ? <Undo2 size={12} /> : <X size={12} />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Search & add tags */}
          <div className="ios-sheet__section">
            <div className="ios-sheet__section-label">添加标签（可搜索或新建）</div>
            <div className="ios-search-field sheet-search-field">
              <Search size={15} className="ios-search-field__icon" />
              <input
                className="ios-search-field__input"
                placeholder="搜索标签，或输入新标签名称..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && trimmedQuery && !exactMatchExists) {
                    e.preventDefault();
                    void handleCreateAndSelect();
                  }
                }}
              />
              {query && (
                <button
                  type="button"
                  className="ios-search-field__clear"
                  aria-label="清空"
                  onClick={() => setQuery("")}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <div className="ios-sheet__card tag-card-pad" style={{ marginTop: 10 }}>
              {trimmedQuery && !exactMatchExists && (
                <button
                  type="button"
                  className="tag-create-row"
                  onClick={() => void handleCreateAndSelect()}
                  disabled={creating}
                >
                  {creating ? <Loader2 size={14} className="spin" /> : <Plus size={14} />}
                  <span>创建并添加新标签「{trimmedQuery}」</span>
                </button>
              )}

              <div className="tag-chip-list tag-chip-list--scroll">
                {filteredCandidates.map((t) => {
                  const selected = toAdd.has(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`tag-edit-chip tag-edit-chip--candidate ${
                        selected ? "is-adding" : ""
                      }`}
                      onClick={() => toggleAddTag({ id: t.id, name: t.name })}
                    >
                      {selected ? <Check size={12} /> : <Tag size={11} />}
                      <span>{t.name.replace(/^#/, "")}</span>
                      {typeof t.count === "number" && t.count > 0 && (
                        <span className="tag-edit-chip__count tnum">{t.count}</span>
                      )}
                    </button>
                  );
                })}
                {filteredCandidates.length === 0 && exactMatchExists && (
                  <div className="sheet-empty-hint">未找到匹配标签</div>
                )}
              </div>
            </div>
          </div>

          {error && <div className="login-error">{error}</div>}
        </div>

        <div className="sheet-footer-bar">
          <div className="sheet-footer-bar__summary">
            {pendingChangesCount === 0 ? (
              <span>选择要移除或添加的标签</span>
            ) : (
              <span>
                {toRemove.size > 0 ? `移除 ${toRemove.size} 个` : ""}
                {toRemove.size > 0 && toAdd.size > 0 ? " · " : ""}
                {toAdd.size > 0 ? `添加 ${toAdd.size} 个` : ""}
              </span>
            )}
          </div>
          <button
            type="button"
            className="apple-btn-primary sheet-footer-bar__btn"
            disabled={submitting || pendingChangesCount === 0}
            onClick={() => void handleApply()}
          >
            {submitting ? (
              <>
                <Loader2 size={15} className="spin" /> 正在保存...
              </>
            ) : (
              "应用修改"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
