import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronRight,
  Copy,
  EyeOff,
  FileText,
  Film,
  Heart,
  ImageOff,
  Layers,
  Loader2,
  Lock,
  RotateCcw,
  Shield,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  batchDeletePhotos,
  fetchDuplicateGroups,
  fetchDuplicatesStatus,
  fetchTags,
  fetchTrashItems,
  permanentlyDeleteTrashItems,
  restoreTrashItems,
  thumbUrl,
  trashPreviewUrl,
} from "../lib/api";
import { invalidateDaysCache, invalidateTagsCache } from "../lib/cache";
import { formatBytes, formatCount, formatFullDateTime } from "../lib/format";
import {
  clearHiddenPin,
  hasHiddenPin,
  isHiddenUnlocked,
  lockHiddenAlbum,
  setHiddenPin,
  verifyHiddenPin,
} from "../lib/preferences";
import type {
  DuplicateGroup,
  DuplicatesStatus,
  PhotoItem,
  TagCluster,
  TrashPhotoItem,
  UtilitySection,
} from "../types";
import { IosNavBar } from "./IosNavBar";
import { TimelineView } from "./TimelineView";

interface UtilitiesViewProps {
  section: UtilitySection;
  removedFileIds?: Set<number>;
  onChangeSection: (next: UtilitySection) => void;
  onBack: () => void;
  onOpenTagName: (tagName: string, title?: string) => void;
  onOpenMediaFilter: (media: "fav" | "vid" | "recent") => void;
  onOpenPhoto: (photos: PhotoItem[], index: number) => void;
  onOpenSettings: () => void;
  onPhotoDeleted?: (fileid: number) => void;
}

const SPECIAL_UTILITY_TAGS = [
  { name: "重要证件", label: "重要证件", desc: "身份证、户口本、护照等", icon: Shield },
  { name: "待清理-病历发票", label: "票据与病历", desc: "发票、缴费单、门诊病历", icon: FileText },
  { name: "待清理-截图杂图", label: "截图与杂图", desc: "聊天截图、订单、二维码", icon: Layers },
  { name: "待清理-模糊废片", label: "模糊与废片", desc: "AI 筛出的失焦/误拍图", icon: ImageOff },
];

export function UtilitiesView({
  section,
  removedFileIds,
  onChangeSection,
  onBack,
  onOpenTagName,
  onOpenMediaFilter,
  onOpenPhoto,
  onOpenSettings,
  onPhotoDeleted,
}: UtilitiesViewProps) {
  const [dupStatus, setDupStatus] = useState<DuplicatesStatus | null>(null);
  const [dupGroups, setDupGroups] = useState<DuplicateGroup[]>([]);
  const [dupKind, setDupKind] = useState<"all" | "exact" | "similar">("all");
  const [dupLoading, setDupLoading] = useState(false);
  const [mergingGroupId, setMergingGroupId] = useState<string | null>(null);
  const [keptByGroup, setKeptByGroup] = useState<Record<string, number>>({});
  const [trashPreviewItem, setTrashPreviewItem] = useState<TrashPhotoItem | null>(null);

  const [trashItems, setTrashItems] = useState<TrashPhotoItem[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [restoringHref, setRestoringHref] = useState<string | null>(null);

  const [tags, setTags] = useState<TagCluster[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  // Hidden PIN lock state
  const [pinConfigured, setPinConfigured] = useState(() => hasHiddenPin());
  const [unlocked, setUnlocked] = useState(() => isHiddenUnlocked());
  const [pinInput, setPinInput] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  // Load summary counts for hub
  useEffect(() => {
    const controller = new AbortController();
    void fetchDuplicatesStatus(controller.signal)
      .then(setDupStatus)
      .catch(() => undefined);
    void fetchTags(controller.signal)
      .then(setTags)
      .catch(() => undefined);
    void fetchTrashItems(controller.signal)
      .then((res) => setTrashItems(res.items))
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  // Load duplicates when entering duplicates section
  useEffect(() => {
    if (section !== "duplicates") return;
    const controller = new AbortController();
    setDupLoading(true);
    void fetchDuplicateGroups(dupKind, 80, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setDupGroups(res.groups);
          setDupLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setDupLoading(false);
      });
    return () => controller.abort();
  }, [section, dupKind]);

  // Refresh trash when entering trash section
  useEffect(() => {
    if (section !== "trash") return;
    const controller = new AbortController();
    setTrashLoading(true);
    void fetchTrashItems(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setTrashItems(res.items);
          setTrashLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setTrashLoading(false);
      });
    return () => controller.abort();
  }, [section]);

  const tagCountMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tags) m.set(t.name, t.count);
    return m;
  }, [tags]);

  const handleMergeGroup = async (group: DuplicateGroup) => {
    if (mergingGroupId) return;
    const retainedId = keptByGroup[group.groupId] ?? group.bestFileId;
    if (!group.items.some((it) => it.fileid === retainedId)) {
      showToast("保留照片不在当前分组中，请刷新重复项目后重试");
      return;
    }
    const toDelete = group.items
      .filter((it) => it.fileid !== retainedId)
      .map((it) => it.fileid);
    if (toDelete.length === 0) return;

    const keptItem = group.items.find((it) => it.fileid === retainedId);
    if (
      !window.confirm(
        `确认保留「${keptItem?.basename || "选中照片"}」，并将其余 ${toDelete.length} 张移入「最近删除」回收站吗？`,
      )
    ) {
      return;
    }

    setMergingGroupId(group.groupId);
    try {
      const res = await batchDeletePhotos(toDelete, retainedId);
      const alreadyMissing = res.alreadyMissing ?? [];
      const succeededIds = new Set([...res.succeeded, ...alreadyMissing]);
      const remainingItems = group.items.filter((it) => !succeededIds.has(it.fileid));
      const remainingBytes = remainingItems
        .filter((it) => it.fileid !== retainedId)
        .reduce((total, it) => total + it.size, 0);
      const complete = toDelete.every((fileid) => succeededIds.has(fileid));
      if (succeededIds.size > 0) {
        invalidateDaysCache(false);
        invalidateTagsCache();
        for (const fid of succeededIds) onPhotoDeleted?.(fid);
        setDupGroups((prev) =>
          prev.flatMap((current) =>
            current.groupId !== group.groupId
              ? [current]
              : complete
                ? []
                : [{
                    ...current,
                    items: remainingItems,
                    itemCount: remainingItems.length,
                    reclaimableBytes: remainingBytes,
                  }],
          ),
        );
        setDupStatus((prev) =>
          prev
            ? {
                ...prev,
                totalGroups: Math.max(0, prev.totalGroups - (complete ? 1 : 0)),
                reclaimableBytes: Math.max(
                  0,
                  prev.reclaimableBytes - Math.max(0, group.reclaimableBytes - remainingBytes),
                ),
              }
            : prev,
        );
      }
      if (res.indexWarning) {
        showToast(res.indexWarning);
      } else if (complete) {
        showToast(
          `已合并：保留 1 张，${res.succeeded.length} 张移入回收站` +
          (alreadyMissing.length > 0 ? `，清除 ${alreadyMissing.length} 条失效记录` : ""),
        );
      } else {
        const reason = res.failed[0]?.error || "服务未返回具体原因，请刷新后重试";
        showToast(
          succeededIds.size > 0
            ? `已处理 ${succeededIds.size} 项，剩余 ${toDelete.length - succeededIds.size} 项失败：${reason}`
            : `合并失败：${reason}`,
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "合并失败");
      void fetchDuplicateGroups(dupKind, 80).then((res) => setDupGroups(res.groups)).catch(() => undefined);
    } finally {
      void fetchDuplicatesStatus().then(setDupStatus).catch(() => undefined);
      setMergingGroupId(null);
    }
  };

  const handleRestoreTrash = async (item: TrashPhotoItem) => {
    if (restoringHref) return;
    setRestoringHref(item.href);
    try {
      const res = await restoreTrashItems([item.href]);
      if (res.succeeded.length > 0) {
        invalidateDaysCache(false);
        invalidateTagsCache();
        setTrashItems((prev) => prev.filter((x) => x.href !== item.href));
        showToast(`已恢复「${item.filename}」到原相册`);
      } else {
        showToast(res.failed[0]?.error || "恢复失败");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "恢复失败");
    } finally {
      setRestoringHref(null);
    }
  };

  const handleRestoreAllTrash = async () => {
    if (trashItems.length === 0 || restoringHref) return;
    setRestoringHref("__all__");
    try {
      const res = await restoreTrashItems(trashItems.map((i) => i.href));
      if (res.succeeded.length > 0) {
        invalidateDaysCache(false);
        invalidateTagsCache();
        const doneSet = new Set(res.succeeded);
        setTrashItems((prev) => prev.filter((x) => !doneSet.has(x.href)));
        showToast(`已恢复 ${res.succeeded.length} 项到原相册`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "批量恢复失败");
    } finally {
      setRestoringHref(null);
    }
  };

  const handleSubmitPin = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pinInput.trim();
    if (!/^\d{4,6}$/.test(cleaned)) {
      setPinError("请输入 4–6 位数字密码");
      return;
    }
    if (!pinConfigured) {
      if (cleaned !== pinConfirm.trim()) {
        setPinError("两次输入的密码不一致");
        return;
      }
      setHiddenPin(cleaned);
      setPinConfigured(true);
      setUnlocked(true);
      setPinInput("");
      setPinConfirm("");
      setPinError(null);
      showToast("已设置隐私相册密码");
      return;
    }
    if (verifyHiddenPin(cleaned)) {
      setUnlocked(true);
      setPinInput("");
      setPinError(null);
    } else {
      setPinError("密码不正确，请重试");
      setPinInput("");
    }
  };

  /* ---------------- Sub-view: Hidden Album ---------------- */
  if (section === "hidden") {
    if (!unlocked) {
      return (
        <div className="utilities-page">
          <IosNavBar
            title="已隐藏"
            onBack={() => onChangeSection("hub")}
            onOpenSettings={onOpenSettings}
          />
          <div className="pin-gate">
            <div className="pin-gate__icon">
              <Lock size={28} />
            </div>
            <h3>{pinConfigured ? "输入密码解锁「已隐藏」" : "为「已隐藏」设置保护密码"}</h3>
            <p>
              {pinConfigured
                ? "此密码保存在当前设备，保护隐私照片与重要证件不被随手翻到。"
                : "首次访问可设置 4–6 位数字 PIN 码（仅存本机浏览器）。"}
            </p>
            <form className="pin-gate__form" onSubmit={handleSubmitPin}>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                placeholder={pinConfigured ? "输入 4–6 位数字密码" : "设置 4–6 位数字密码"}
                value={pinInput}
                onChange={(e) => {
                  setPinInput(e.target.value.replace(/\D/g, ""));
                  setPinError(null);
                }}
                autoFocus
              />
              {!pinConfigured && (
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="再次确认密码"
                  value={pinConfirm}
                  onChange={(e) => {
                    setPinConfirm(e.target.value.replace(/\D/g, ""));
                    setPinError(null);
                  }}
                />
              )}
              {pinError && <div className="pin-gate__error">{pinError}</div>}
              <button type="submit" className="pin-gate__btn">
                {pinConfigured ? "解锁查看" : "确认并开启保护"}
              </button>
              {!pinConfigured && (
                <button
                  type="button"
                  className="pin-gate__skip"
                  onClick={() => setUnlocked(true)}
                >
                  暂不设密码，直接进入
                </button>
              )}
            </form>
          </div>
        </div>
      );
    }

    return (
      <div className="utilities-page">
        <div className="hidden-unlock-bar">
          <span>
            <EyeOff size={14} /> 已解锁隐私相册
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            {pinConfigured && (
              <button
                type="button"
                className="pill-mini-btn"
                onClick={() => {
                  lockHiddenAlbum();
                  setUnlocked(false);
                }}
              >
                <Lock size={12} /> 立即锁定
              </button>
            )}
            {pinConfigured && (
              <button
                type="button"
                className="pill-mini-btn"
                onClick={() => {
                  if (!window.confirm("确认清除已隐藏相册的访问密码吗？")) return;
                  clearHiddenPin();
                  setPinConfigured(false);
                  showToast("已清除本机隐私锁密码");
                }}
              >
                清除密码
              </button>
            )}
          </div>
        </div>
        <TimelineView
          title="已隐藏"
          subtitle="隐私保护相册"
          filter={{ tags: "已隐藏" }}
          removedFileIds={removedFileIds}
          onBack={() => onChangeSection("hub")}
          onOpenPhoto={onOpenPhoto}
          onOpenSettings={onOpenSettings}
        />
      </div>
    );
  }

  /* ---------------- Sub-view: Duplicates ---------------- */
  if (section === "duplicates") {
    return (
      <div className="utilities-page">
        <IosNavBar
          title="重复项目"
          subtitle={
            dupStatus?.available
              ? `${formatCount(dupStatus.totalGroups)} 组 · 可释放 ${formatBytes(dupStatus.reclaimableBytes)}`
              : "离线查重与连拍合并"
          }
          onBack={() => onChangeSection("hub")}
          onOpenSettings={onOpenSettings}
        />

        <div className="util-filter-bar">
          {(["all", "exact", "similar"] as const).map((k) => (
            <button
              key={k}
              type="button"
              className={`util-filter-pill ${dupKind === k ? "is-active" : ""}`}
              onClick={() => setDupKind(k)}
            >
              {k === "all" ? "全部" : k === "exact" ? "完全重复" : "相似连拍"}
            </button>
          ))}
        </div>

        {!dupStatus?.available ? (
          <div className="empty-state">
            <div className="empty-state__icon">
              <Copy size={26} strokeWidth={1.6} />
            </div>
            <h3>尚未生成查重索引</h3>
            <p>完成离线查重扫描后，即可在这里一键识别并合并重复照片与连拍照片（只读原图，不修改原始文件）。</p>
          </div>
        ) : dupLoading ? (
          <div className="empty-state">
            <Loader2 size={24} className="spin" />
            <p>正在加载重复照片分组…</p>
          </div>
        ) : dupGroups.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state__icon">
              <Sparkles size={26} strokeWidth={1.6} />
            </div>
            <h3>没有发现重复项目</h3>
            <p>当前筛选下图库非常整洁。</p>
          </div>
        ) : (
          <div className="dup-groups-list">
            {dupGroups.map((group) => {
              const photosForLb: PhotoItem[] = group.items.map((it) => ({
                fileid: it.fileid,
                dayid: 0,
                w: it.w,
                h: it.h,
                etag: it.etag,
                basename: it.basename,
                size: it.size,
                epoch: it.epoch,
                mimetype: "image/*",
                indexed_at: 0,
              }));
              const isMerging = mergingGroupId === group.groupId;
              return (
                <section key={group.groupId} className="dup-group-card">
                  <div className="dup-group-card__head">
                    <div>
                      <span className={`dup-kind-badge dup-kind-badge--${group.kind}`}>
                        {group.kind === "exact" ? "完全重复" : "相似连拍"}
                      </span>
                      <span className="dup-group-card__meta tnum">
                        {group.items.length} 张 · 可省 {formatBytes(group.reclaimableBytes)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="dup-merge-btn"
                      disabled={mergingGroupId !== null}
                      onClick={() => void handleMergeGroup(group)}
                    >
                      {isMerging ? (
                        <>
                          <Loader2 size={13} className="spin" /> 合并中…
                        </>
                      ) : (
                        <>合并 {group.items.length} 项</>
                      )}
                    </button>
                  </div>
                  <div className="dup-group-grid">
                    {group.items.map((it, idx) => {
                      const activeKeptId = keptByGroup[group.groupId] ?? group.bestFileId;
                      const isKept = it.fileid === activeKeptId;
                      return (
                        <div key={it.fileid} className={`dup-item ${isKept ? "dup-item--best" : ""}`}>
                          <button
                            type="button"
                            className="dup-item__thumb"
                            style={{ border: 0, padding: 0, width: "100%", cursor: "pointer" }}
                            onClick={() => onOpenPhoto(photosForLb, idx)}
                            title="点击查看大图对比"
                          >
                            <img
                              src={thumbUrl(it.fileid, it.etag, 256, true)}
                              alt={it.basename}
                              loading="lazy"
                            />
                            {isKept && <span className="dup-item__keep">保留此张</span>}
                          </button>
                          <div className="dup-item__info tnum">
                            <div className="dup-item__name">{it.basename}</div>
                            <div className="dup-item__spec">
                              {it.w}×{it.h} · {formatBytes(it.size)}
                            </div>
                            {!isKept && (
                              <button
                                type="button"
                                className="pill-mini-btn"
                                style={{ marginTop: 6, width: "100%", justifyContent: "center", fontSize: 11 }}
                                onClick={() =>
                                  setKeptByGroup((prev) => ({ ...prev, [group.groupId]: it.fileid }))
                                }
                              >
                                改留这张
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {toast && (
          <div className="floating-toast" role="status">
            <Check size={14} />
            <span>{toast}</span>
          </div>
        )}
      </div>
    );
  }

  /* ---------------- Sub-view: Trashbin (Recently Deleted) ---------------- */
  if (section === "trash") {
    return (
      <div className="utilities-page">
        <IosNavBar
          title="最近删除"
          subtitle={trashItems.length > 0 ? `${formatCount(trashItems.length)} 项可恢复` : "回收站为空"}
          onBack={() => onChangeSection("hub")}
          onOpenSettings={onOpenSettings}
          rightAction={
            trashItems.length > 0 ? (
              <div style={{ display: "flex", gap: 6 }}>
                {trashItems.length > 1 && (
                  <button
                    type="button"
                    className="pill-mini-btn"
                    disabled={restoringHref !== null}
                    onClick={() => void handleRestoreAllTrash()}
                  >
                    <RotateCcw size={13} /> 全部恢复
                  </button>
                )}
                <button
                  type="button"
                  className="pill-mini-btn"
                  style={{ color: "var(--destructive)" }}
                  disabled={restoringHref !== null}
                  onClick={async () => {
                    if (
                      !window.confirm(
                        `确认永久清空回收站中的全部 ${trashItems.length} 项吗？此操作不可恢复！`,
                      )
                    ) {
                      return;
                    }
                    setRestoringHref("__all__");
                    try {
                      const res = await permanentlyDeleteTrashItems(trashItems.map((t) => t.href));
                      const delSet = new Set(res.succeeded);
                      setTrashItems((prev) => prev.filter((t) => !delSet.has(t.href)));
                      showToast(`已永久删除 ${res.succeeded.length} 项`);
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : "清空回收站失败");
                    } finally {
                      setRestoringHref(null);
                    }
                  }}
                >
                  <Trash2 size={13} /> 清空
                </button>
              </div>
            ) : undefined
          }
        />

        {trashLoading ? (
          <div className="empty-state">
            <Loader2 size={24} className="spin" />
            <p>正在读取最近删除…</p>
          </div>
        ) : trashItems.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state__icon">
              <Trash2 size={26} strokeWidth={1.6} />
            </div>
            <h3>最近删除为空</h3>
            <p>删除的照片和视频会暂存在相册回收站，随时可以在这里一键恢复。</p>
          </div>
        ) : (
          <div className="trash-grid">
            {trashItems.map((item) => (
              <div key={item.href} className="trash-card">
                <button
                  type="button"
                  className="trash-card__thumb"
                  style={{ border: 0, padding: 0, width: "100%", cursor: "pointer" }}
                  onClick={() => setTrashPreviewItem(item)}
                  title="点击预览"
                >
                  {!item.isVideo ? (
                    <img src={trashPreviewUrl(item.href)} alt={item.filename} loading="lazy" />
                  ) : (
                    <div className="trash-card__video-placeholder">
                      <Film size={26} />
                    </div>
                  )}
                </button>
                <div className="trash-card__body">
                  <div className="trash-card__name">{item.filename}</div>
                  {item.originalLocation && (
                    <div
                      className="trash-card__meta"
                      style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      title={item.originalLocation}
                    >
                      原位置：{item.originalLocation}
                    </div>
                  )}
                  <div className="trash-card__meta tnum">
                    {formatBytes(item.size)} · 删除于 {formatFullDateTime(item.deletionTime)}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="trash-restore-btn"
                      style={{ flex: 1 }}
                      disabled={restoringHref !== null}
                      onClick={() => void handleRestoreTrash(item)}
                    >
                      {restoringHref === item.href ? (
                        <Loader2 size={13} className="spin" />
                      ) : (
                        <RotateCcw size={13} />
                      )}
                      <span>恢复</span>
                    </button>
                    <button
                      type="button"
                      className="trash-restore-btn"
                      style={{ color: "var(--destructive)", borderColor: "var(--line)" }}
                      disabled={restoringHref !== null}
                      onClick={async () => {
                        if (!window.confirm(`确认永久删除「${item.filename}」吗？删除后无法恢复。`)) {
                          return;
                        }
                        setRestoringHref(item.href);
                        try {
                          await permanentlyDeleteTrashItems([item.href]);
                          setTrashItems((prev) => prev.filter((t) => t.href !== item.href));
                          showToast(`已永久删除「${item.filename}」`);
                        } catch (err) {
                          showToast(err instanceof Error ? err.message : "永久删除失败");
                        } finally {
                          setRestoringHref(null);
                        }
                      }}
                      title="彻底删除"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {trashPreviewItem && (
          <div
            className="sheet-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="回收站预览"
            onClick={() => setTrashPreviewItem(null)}
          >
            <div
              className="ios-sheet"
              style={{ maxWidth: 640 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="ios-sheet__header">
                <span className="ios-sheet__title" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {trashPreviewItem.filename}
                </span>
                <button
                  type="button"
                  className="ios-sheet__done"
                  onClick={() => setTrashPreviewItem(null)}
                >
                  关闭
                </button>
              </div>
              <div className="ios-sheet__body" style={{ textAlign: "center" }}>
                {trashPreviewItem.isVideo ? (
                  <video
                    src={trashPreviewUrl(trashPreviewItem.href)}
                    controls
                    playsInline
                    style={{ maxWidth: "100%", maxHeight: "62vh", borderRadius: 12 }}
                  />
                ) : (
                  <img
                    src={trashPreviewUrl(trashPreviewItem.href)}
                    alt={trashPreviewItem.filename}
                    style={{ maxWidth: "100%", maxHeight: "62vh", borderRadius: 12, objectFit: "contain" }}
                  />
                )}
              </div>
            </div>
          </div>
        )}

        {toast && (
          <div className="floating-toast" role="status">
            <Check size={14} />
            <span>{toast}</span>
          </div>
        )}
      </div>
    );
  }

  /* ---------------- Hub View: Apple Photos Utilities List ---------------- */
  const hiddenCount = tagCountMap.get("已隐藏") ?? 0;

  return (
    <div className="utilities-page">
      <IosNavBar title="实用工具" onBack={onBack} onOpenSettings={onOpenSettings} />

      <div className="util-list-group">
        <h3 className="util-group-title">核心整理</h3>
        <div className="util-list-card">
          <button
            type="button"
            className="util-row"
            onClick={() => onOpenMediaFilter("fav")}
          >
            <span className="util-row__icon util-row__icon--rose">
              <Heart size={16} />
            </span>
            <span className="util-row__label">个人收藏</span>
            <ChevronRight size={16} className="util-row__chev" />
          </button>

          <button
            type="button"
            className="util-row"
            onClick={() => onOpenMediaFilter("vid")}
          >
            <span className="util-row__icon util-row__icon--blue">
              <Film size={16} />
            </span>
            <span className="util-row__label">视频</span>
            <ChevronRight size={16} className="util-row__chev" />
          </button>

          <button
            type="button"
            className="util-row"
            onClick={() => onOpenMediaFilter("recent")}
          >
            <span className="util-row__icon util-row__icon--teal">
              <Sparkles size={16} />
            </span>
            <span className="util-row__label">最近添加</span>
            <ChevronRight size={16} className="util-row__chev" />
          </button>

          <button
            type="button"
            className="util-row"
            onClick={() => onChangeSection("duplicates")}
          >
            <span className="util-row__icon util-row__icon--amber">
              <Copy size={16} />
            </span>
            <span className="util-row__label">重复项目与连拍</span>
            <span className="util-row__count tnum">
              {dupStatus?.available ? `${formatCount(dupStatus.totalGroups)} 组` : "未扫描"}
            </span>
            <ChevronRight size={16} className="util-row__chev" />
          </button>

          <button
            type="button"
            className="util-row"
            onClick={() => onChangeSection("hidden")}
          >
            <span className="util-row__icon util-row__icon--indigo">
              <EyeOff size={16} />
            </span>
            <span className="util-row__label">已隐藏</span>
            <span className="util-row__count tnum">
              {pinConfigured && <Lock size={12} style={{ marginRight: 4, verticalAlign: -1 }} />}
              {hiddenCount > 0 ? `${formatCount(hiddenCount)} 张` : ""}
            </span>
            <ChevronRight size={16} className="util-row__chev" />
          </button>

          <button
            type="button"
            className="util-row"
            onClick={() => onChangeSection("trash")}
          >
            <span className="util-row__icon util-row__icon--gray">
              <Trash2 size={16} />
            </span>
            <span className="util-row__label">最近删除</span>
            <span className="util-row__count tnum">
              {trashItems.length > 0 ? `${formatCount(trashItems.length)} 项` : ""}
            </span>
            <ChevronRight size={16} className="util-row__chev" />
          </button>
        </div>
      </div>

      <div className="util-list-group">
        <h3 className="util-group-title">AI 智能分类（票据 · 证件 · 杂图）</h3>
        <div className="util-list-card">
          {SPECIAL_UTILITY_TAGS.map((item) => {
            const Icon = item.icon;
            const cnt = tagCountMap.get(item.name) ?? 0;
            return (
              <button
                key={item.name}
                type="button"
                className="util-row"
                onClick={() => onOpenTagName(item.name, item.label)}
              >
                <span className="util-row__icon util-row__icon--slate">
                  <Icon size={16} />
                </span>
                <span className="util-row__main">
                  <span className="util-row__label">{item.label}</span>
                  <span className="util-row__desc">{item.desc}</span>
                </span>
                <span className="util-row__count tnum">
                  {cnt > 0 ? `${formatCount(cnt)} 张` : "0"}
                </span>
                <ChevronRight size={16} className="util-row__chev" />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
