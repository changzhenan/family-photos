import { useEffect, type ReactNode } from "react";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

interface ContextActionMenuProps {
  open: boolean;
  title: string;
  subtitle?: string;
  /** Optional thumbnail preview displayed at the top of the iOS context sheet */
  previewUrl?: string | null;
  /** Render preview as circular avatar (for People) */
  previewRound?: boolean;
  items: ContextMenuItem[];
  onClose: () => void;
}

/**
 * Native iOS Photos style long-press / right-click context action sheet.
 * Displays a compact visual preview header + grouped action rows + Cancel button.
 */
export function ContextActionMenu({
  open,
  title,
  subtitle,
  previewUrl,
  previewRound = false,
  items,
  onClose,
}: ContextActionMenuProps) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="ctx-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ctx-sheet">
        <div className="ctx-card">
          <div className="ctx-header">
            {previewUrl && (
              <div className={`ctx-thumb ${previewRound ? "ctx-thumb--round" : ""}`}>
                <img src={previewUrl} alt="" />
              </div>
            )}
            <div className="ctx-header__meta">
              <div className="ctx-header__title">{title}</div>
              {subtitle && <div className="ctx-header__sub tnum">{subtitle}</div>}
            </div>
          </div>

          <div className="ctx-actions" role="menu">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className={`ctx-action ${item.destructive ? "ctx-action--destructive" : ""}`}
                disabled={item.disabled}
                onClick={() => {
                  onClose();
                  item.onSelect();
                }}
              >
                <span className="ctx-action__label">{item.label}</span>
                <span className="ctx-action__icon" aria-hidden="true">
                  {item.icon}
                </span>
              </button>
            ))}
          </div>
        </div>

        <button type="button" className="ctx-cancel" onClick={onClose}>
          取消
        </button>
      </div>
    </div>
  );
}
