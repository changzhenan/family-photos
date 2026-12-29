import { useEffect, useState } from "react";
import { ChevronRight, Link2, LogOut, Monitor, Moon, Sun, User } from "lucide-react";
import { useTheme, type ThemePreference } from "../lib/theme";
import type { SessionState } from "../types";
import { ShareManagerSheet } from "./ShareManagerSheet";

interface SettingsSheetProps {
  open: boolean;
  session: SessionState;
  onClose: () => void;
  onLogout: () => void;
}

const APPEARANCE_OPTIONS: Array<{ value: ThemePreference; label: string; icon: typeof Monitor }> = [
  { value: "system", label: "跟随系统", icon: Monitor },
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
];

export function SettingsSheet({ open, session, onClose, onLogout }: SettingsSheetProps) {
  const { preference, setPreference } = useTheme();
  const [sharesOpen, setSharesOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const displayName = session.user?.displayName || session.user?.id || "家庭成员";

  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="设置"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ios-sheet">
        <div className="ios-sheet__grabber" aria-hidden="true" />

        <div className="ios-sheet__header">
          <span className="ios-sheet__title">设置</span>
          <button type="button" className="ios-sheet__done" onClick={onClose}>
            完成
          </button>
        </div>

        <div className="ios-sheet__body">
          {/* Appearance Section */}
          <div className="ios-sheet__section">
            <div className="ios-sheet__section-label">外观</div>
            <div className="ios-sheet__card">
              <div className="appearance-grid" role="radiogroup" aria-label="外观模式">
                {APPEARANCE_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = preference === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`appearance-option ${active ? "is-active" : ""}`}
                      onClick={() => setPreference(opt.value)}
                    >
                      <Icon size={17} strokeWidth={active ? 2.1 : 1.75} />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Share Links Management */}
          <div className="ios-sheet__section">
            <div className="ios-sheet__section-label">分享管理</div>
            <div className="ios-sheet__card ios-sheet__list">
              <button
                type="button"
                className="ios-sheet__action"
                style={{ justifyContent: "space-between", width: "100%" }}
                onClick={() => setSharesOpen(true)}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Link2 size={16} />
                  <span>管理已分享的公开链接</span>
                </span>
                <ChevronRight size={16} style={{ opacity: 0.45 }} />
              </button>
            </div>
          </div>

          {/* Account Section */}
          <div className="ios-sheet__section">
            <div className="ios-sheet__section-label">账号</div>
            <div className="ios-sheet__card ios-sheet__list">
              <div className="ios-sheet__row">
                <div className="ios-sheet__avatar">
                  <User size={16} />
                </div>
                <div className="ios-sheet__account-meta">
                  <div className="ios-sheet__account-name">{displayName}</div>
                  <div className="ios-sheet__account-sub">家庭相册成员</div>
                </div>
              </div>

              {!session.autoAuth && (
                <>
                  <div className="ios-sheet__divider" />
                  <button
                    type="button"
                    className="ios-sheet__action ios-sheet__action--destructive"
                    onClick={() => {
                      onClose();
                      onLogout();
                    }}
                  >
                    <LogOut size={16} />
                    <span>退出登录</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
      <ShareManagerSheet open={sharesOpen} onClose={() => setSharesOpen(false)} />
    </div>
  );
}
