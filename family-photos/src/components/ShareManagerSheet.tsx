import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Link2, Loader2, Trash2 } from "lucide-react";
import { fetchShareLinks, revokeShareLink } from "../lib/api";
import type { ShareLinkItem } from "../types";

interface ShareManagerSheetProps {
  open: boolean;
  onClose: () => void;
}

export function ShareManagerSheet({ open, onClose }: ShareManagerSheetProps) {
  const [items, setItems] = useState<ShareLinkItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchShareLinks();
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载分享链接失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  if (!open) return null;

  const handleCopy = async (item: ShareLinkItem) => {
    try {
      await navigator.clipboard.writeText(item.url);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1800);
    } catch {
      window.prompt("请复制以下链接：", item.url);
    }
  };

  const handleRevoke = async (item: ShareLinkItem) => {
    if (busyId) return;
    if (!window.confirm(`确认撤销「${item.filename}」的公开分享链接吗？撤销后原链接将立即失效。`)) {
      return;
    }
    setBusyId(item.id);
    try {
      await revokeShareLink(item.id);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "撤销失败");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="已分享的外链"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ios-sheet">
        <div className="ios-sheet__grabber" aria-hidden="true" />
        <div className="ios-sheet__header">
          <span className="ios-sheet__title">已分享的外链</span>
          <button type="button" className="ios-sheet__done" onClick={onClose}>
            完成
          </button>
        </div>

        <div className="ios-sheet__body">
          {loading ? (
            <div className="empty-state" style={{ padding: "28px 0" }}>
              <Loader2 size={22} className="spin" />
              <p>正在读取公开分享链接…</p>
            </div>
          ) : error ? (
            <div className="empty-state" style={{ padding: "24px 0" }}>
              <p>{error}</p>
              <button type="button" className="pill-mini-btn" onClick={() => void load()}>
                重试
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="empty-state" style={{ padding: "28px 0" }}>
              <Link2 size={24} style={{ opacity: 0.45 }} />
              <p>当前没有生效中的公开分享链接</p>
            </div>
          ) : (
            <div className="ios-sheet__card ios-sheet__list">
              {items.map((item, idx) => (
                <div key={item.id}>
                  {idx > 0 && <div className="ios-sheet__divider" />}
                  <div className="ios-sheet__row" style={{ justifyContent: "space-between", gap: 10 }}>
                    <div className="ios-sheet__account-meta" style={{ minWidth: 0 }}>
                      <div className="ios-sheet__account-name" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {item.filename}
                      </div>
                      <div className="ios-sheet__account-sub tnum">
                        {item.expiration ? `有效期至 ${item.expiration}` : "长期有效"}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="pill-mini-btn"
                        onClick={() => void handleCopy(item)}
                        title="复制链接"
                      >
                        {copiedId === item.id ? <Check size={13} /> : <Copy size={13} />}
                        <span>{copiedId === item.id ? "已复制" : "复制"}</span>
                      </button>
                      <button
                        type="button"
                        className="pill-mini-btn"
                        style={{ color: "var(--destructive)" }}
                        disabled={busyId === item.id}
                        onClick={() => void handleRevoke(item)}
                        title="撤销外链"
                      >
                        {busyId === item.id ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />}
                        <span>撤销</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
