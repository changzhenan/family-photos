import { useEffect, useMemo, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { thumbUrl } from "../lib/api";
import { formatCount } from "../lib/format";
import type { PhotoItem, SemanticSearchResultItem } from "../types";

interface SemanticResultsSectionProps {
  query: string;
  searchedQuery: string;
  results: SemanticSearchResultItem[];
  total: number;
  loading: boolean;
  error: string | null;
  available: boolean;
  onOpenPhoto: (photos: PhotoItem[], index: number) => void;
}

function toPhotoItem(item: SemanticSearchResultItem): PhotoItem {
  return {
    fileid: item.fileid,
    dayid: 0,
    w: item.w,
    h: item.h,
    etag: item.etag ?? "",
    basename: item.basename,
    size: 0,
    epoch: item.epoch,
    mimetype: "image/*",
    indexed_at: 0,
  };
}

function formatDateLabel(datetaken: string): string {
  const ymd = (datetaken || "").slice(0, 10);
  return ymd ? ymd.replaceAll("-", "/") : "";
}

const INITIAL_VISIBLE = 24;

export function SemanticResultsSection({
  query,
  searchedQuery,
  results,
  total,
  loading,
  error,
  available,
  onOpenPhoto,
}: SemanticResultsSectionProps) {
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [query]);

  const photos = useMemo(() => results.map(toPhotoItem), [results]);
  const displayList = expanded ? results : results.slice(0, INITIAL_VISIBLE);
  const canExpand = !expanded && results.length > INITIAL_VISIBLE;

  if (!available && !loading && !error) {
    return null;
  }

  return (
    <section className="semantic-section">
      <div className="semantic-section__meta" role="status">
        {loading ? (
          <Loader2 size={14} className="spin semantic-section__icon" />
        ) : (
          <Sparkles size={14} className="semantic-section__icon" />
        )}
        <span>
          {error
            ? `智能画面搜索暂不可用：${error}`
            : loading && results.length === 0
              ? "正在智能理解画面内容…"
              : results.length > 0
                ? `智能画面匹配 ${formatCount(total)} 张相关照片${
                    total > results.length ? `（精选前 ${results.length} 张）` : ""
                  }`
                : loading
                  ? "正在更新画面匹配…"
                  : `画面内容中未找到与「${searchedQuery || query}」明显相关的照片`}
        </span>
      </div>

      {loading && results.length === 0 && (
        <div className="semantic-grid">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="semantic-tile semantic-tile--skeleton skeleton-box" />
          ))}
        </div>
      )}

      {results.length > 0 && (
        <>
          <div className={`semantic-grid ${loading ? "is-loading" : ""}`}>
            {displayList.map((item, idx) => {
              const dateLabel = formatDateLabel(item.datetaken);
              return (
                <button
                  key={item.fileid}
                  type="button"
                  className="semantic-tile"
                  onClick={() => onOpenPhoto(photos, idx)}
                  aria-label={`查看 ${item.basename}${dateLabel ? `（${dateLabel}）` : ""}`}
                >
                  <img
                    src={thumbUrl(item.fileid, item.etag, 256, true)}
                    alt={item.basename}
                    loading={idx < 12 ? "eager" : "lazy"}
                    decoding="async"
                    draggable={false}
                  />
                  {dateLabel && (
                    <span className="semantic-tile__overlay">
                      <span className="semantic-tile__date tnum">{dateLabel}</span>
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {canExpand && (
            <div className="semantic-section__more">
              <button
                type="button"
                className="semantic-section__more-btn"
                onClick={() => setExpanded(true)}
              >
                展开全部 {results.length} 张画面匹配
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
