import {
  Download,
  Eye,
  EyeOff,
  Heart,
  Image as ImageIcon,
  Info,
  Loader2,
  Music,
  Pause,
  Play,
  Share2,
  Tag,
  Trash2,
  VolumeX,
} from "lucide-react";
import { streamUrl } from "../lib/api";
import type { CoverTarget, PhotoItem } from "../types";

interface LightboxMobileFooterProps {
  isFavorite: boolean;
  favBusy: boolean;
  shareBusy: boolean;
  showInfo: boolean;
  deletingPhoto: boolean;
  onShare: () => void;
  onToggleFavorite: () => void;
  onOpenTags: () => void;
  onToggleInfo: () => void;
  onRequestDelete: () => void;
}

export function LightboxMobileFooter({
  isFavorite,
  favBusy,
  shareBusy,
  showInfo,
  deletingPhoto,
  onShare,
  onToggleFavorite,
  onOpenTags,
  onToggleInfo,
  onRequestDelete,
}: LightboxMobileFooterProps) {
  return (
    <div className="lightbox__mobile-footer" role="toolbar" aria-label="照片操作">
      <button
        type="button"
        className="lb-tab-btn"
        disabled={shareBusy}
        onClick={onShare}
      >
        {shareBusy ? <Loader2 size={20} className="spin" /> : <Share2 size={20} strokeWidth={1.85} />}
        <span>分享</span>
      </button>

      <button
        type="button"
        className={`lb-tab-btn ${isFavorite ? "is-fav" : ""}`}
        disabled={favBusy}
        onClick={onToggleFavorite}
      >
        <Heart
          size={20}
          strokeWidth={1.85}
          fill={isFavorite ? "#ff375f" : "none"}
          color={isFavorite ? "#ff375f" : "currentColor"}
        />
        <span>{isFavorite ? "已收藏" : "收藏"}</span>
      </button>

      <button
        type="button"
        className={`lb-tab-btn ${showInfo ? "is-active" : ""}`}
        onClick={onOpenTags}
      >
        <Tag size={20} strokeWidth={1.85} />
        <span>标签</span>
      </button>

      <button
        type="button"
        className={`lb-tab-btn ${showInfo ? "is-active" : ""}`}
        onClick={onToggleInfo}
      >
        <Info size={20} strokeWidth={1.85} />
        <span>信息</span>
      </button>

      <button
        type="button"
        className="lb-tab-btn lb-tab-btn--danger"
        disabled={deletingPhoto}
        onClick={onRequestDelete}
      >
        <Trash2 size={20} strokeWidth={1.85} />
        <span>删除</span>
      </button>
    </div>
  );
}

interface LightboxMoreSheetProps {
  open: boolean;
  photo: PhotoItem;
  photosCount: number;
  coverContext?: CoverTarget | null;
  coverBusyKey: string | null;
  slideshowPlaying: boolean;
  musicEnabled: boolean;
  isHidden: boolean;
  hiddenBusy: boolean;
  onClose: () => void;
  onSetAsCover: (target: CoverTarget) => void;
  onToggleSlideshow: () => void;
  onToggleMusic: () => void;
  onToggleHidden: () => void;
}

export function LightboxMoreSheet({
  open,
  photo,
  photosCount,
  coverContext,
  coverBusyKey,
  slideshowPlaying,
  musicEnabled,
  isHidden,
  hiddenBusy,
  onClose,
  onSetAsCover,
  onToggleSlideshow,
  onToggleMusic,
  onToggleHidden,
}: LightboxMoreSheetProps) {
  if (!open) return null;

  return (
    <div
      className="sheet-backdrop"
      style={{ zIndex: 1080 }}
      role="dialog"
      aria-modal="true"
      aria-label="更多照片操作"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ios-sheet">
        <div className="ios-sheet__grabber" aria-hidden="true" />
        <div className="ios-sheet__header">
          <span className="ios-sheet__title">更多操作</span>
          <button type="button" className="ios-sheet__done" onClick={onClose}>
            取消
          </button>
        </div>

        <div className="ios-sheet__body">
          <div className="ios-sheet__card ios-sheet__list">
            <a
              className="ios-sheet__action"
              href={streamUrl(photo.fileid)}
              download={photo.basename}
              onClick={onClose}
            >
              <Download size={17} />
              <span>下载原文件</span>
            </a>

            {photosCount > 1 && (
              <>
                <div className="ios-sheet__divider" />
                <button
                  type="button"
                  className="ios-sheet__action"
                  onClick={() => {
                    onClose();
                    onToggleSlideshow();
                  }}
                >
                  {slideshowPlaying ? <Pause size={17} /> : <Play size={17} />}
                  <span>{slideshowPlaying ? "暂停幻灯片" : "播放幻灯片"}</span>
                </button>
              </>
            )}

            {photosCount > 1 && slideshowPlaying && (
              <>
                <div className="ios-sheet__divider" />
                <button
                  type="button"
                  className="ios-sheet__action"
                  onClick={() => {
                    onToggleMusic();
                    onClose();
                  }}
                >
                  {musicEnabled ? <VolumeX size={17} /> : <Music size={17} />}
                  <span>{musicEnabled ? "关闭轮播配乐" : "开启轮播配乐"}</span>
                </button>
              </>
            )}

            <div className="ios-sheet__divider" />
            <button
              type="button"
              className="ios-sheet__action"
              disabled={hiddenBusy}
              onClick={() => {
                onClose();
                onToggleHidden();
              }}
            >
              {isHidden ? <Eye size={17} /> : <EyeOff size={17} />}
              <span>{isHidden ? "取消隐藏" : "移入「已隐藏」相册"}</span>
            </button>

            {coverContext && (
              <>
                <div className="ios-sheet__divider" />
                <button
                  type="button"
                  className="ios-sheet__action"
                  disabled={coverBusyKey !== null}
                  onClick={() => {
                    onClose();
                    onSetAsCover(coverContext);
                  }}
                >
                  {coverBusyKey === `${coverContext.backend}:${coverContext.name}` ? (
                    <Loader2 size={17} className="spin" />
                  ) : (
                    <ImageIcon size={17} />
                  )}
                  <span>设为「{coverContext.label}」封面</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
