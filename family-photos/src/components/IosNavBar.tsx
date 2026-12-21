import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { SfEllipsisIcon } from "./SfIcons";

interface IosNavBarProps {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  rightAction?: ReactNode;
  onOpenSettings: () => void;
  /** Optional extra content rendered directly beneath the Large Title (e.g. segmented control) */
  belowTitle?: ReactNode;
  /** Hide the expanded large title block if the page only wants the compact bar */
  compactOnly?: boolean;
}

const COLLAPSE_SCROLL_Y = 44;

export function IosNavBar({
  title,
  subtitle,
  onBack,
  backLabel = "返回",
  rightAction,
  onOpenSettings,
  belowTitle,
  compactOnly = false,
}: IosNavBarProps) {
  const [collapsed, setCollapsed] = useState(compactOnly);

  useEffect(() => {
    if (compactOnly) {
      setCollapsed(true);
      return;
    }
    const update = () => {
      setCollapsed(window.scrollY > COLLAPSE_SCROLL_Y);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, [compactOnly]);

  const settingsButton = (
    <button
      type="button"
      className="ios-circle-btn"
      onClick={onOpenSettings}
      aria-label="更多设置"
      title="外观与账号设置"
    >
      <SfEllipsisIcon size={18} />
    </button>
  );

  // On top-level tabs (!onBack), actions live inline on the exact same row as the Large Title,
  // and the compact frosted-glass bar floats in smoothly only once the user scrolls down.
  const isFloatingBar = !onBack && !compactOnly;

  return (
    <>
      <header
        className={`ios-navbar ${isFloatingBar ? "ios-navbar--floating" : "ios-navbar--sticky"} ${
          collapsed ? "is-collapsed" : ""
        }`}
        aria-hidden={isFloatingBar && !collapsed}
      >
        <div className="ios-navbar__inner">
          <div className="ios-navbar__left">
            {onBack && (
              <button type="button" className="ios-back-btn" onClick={onBack}>
                <ChevronLeft size={21} strokeWidth={2.2} />
                <span>{backLabel}</span>
              </button>
            )}
          </div>

          <div className="ios-navbar__center" aria-hidden={!collapsed}>
            <span className="ios-navbar__compact-title">{title}</span>
          </div>

          <div className="ios-navbar__right">
            {rightAction}
            {settingsButton}
          </div>
        </div>
      </header>

      {!compactOnly && (
        <div className={`ios-large-header ${onBack ? "ios-large-header--drill" : ""}`}>
          <div className="ios-large-header__row">
            <div className="ios-large-header__titles">
              <h1 className="ios-large-title">{title}</h1>
              {subtitle && <p className="ios-large-subtitle tnum">{subtitle}</p>}
            </div>

            {!onBack && (
              <div className="ios-large-header__actions">
                {rightAction}
                {settingsButton}
              </div>
            )}
          </div>
          {belowTitle && <div className="ios-large-header__extra">{belowTitle}</div>}
        </div>
      )}
    </>
  );
}
