import { useMemo, useState } from "react";
import { dayIdToDate, formatCount } from "../lib/format";
import type { DayBucket } from "../types";

interface YearMonthJumpSheetProps {
  open: boolean;
  days: DayBucket[];
  onJumpToDayIndex: (dayIndex: number) => void;
  onClose: () => void;
}

interface MonthEntry {
  month: number;
  count: number;
  firstDayIndex: number;
}

interface YearEntry {
  year: number;
  count: number;
  firstDayIndex: number;
  months: MonthEntry[];
}

export function YearMonthJumpSheet({
  open,
  days,
  onJumpToDayIndex,
  onClose,
}: YearMonthJumpSheetProps) {
  const years = useMemo<YearEntry[]>(() => {
    const yearMap = new Map<number, YearEntry>();
    days.forEach((b, idx) => {
      const d = dayIdToDate(b.dayid);
      if (!d) return;
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth() + 1;
      let yEntry = yearMap.get(y);
      if (!yEntry) {
        yEntry = { year: y, count: 0, firstDayIndex: idx, months: [] };
        yearMap.set(y, yEntry);
      }
      yEntry.count += b.count;
      let mEntry = yEntry.months.find((x) => x.month === m);
      if (!mEntry) {
        mEntry = { month: m, count: 0, firstDayIndex: idx };
        yEntry.months.push(mEntry);
      }
      mEntry.count += b.count;
    });
    return Array.from(yearMap.values()).sort((a, b) => b.year - a.year);
  }, [days]);

  const [selectedYear, setSelectedYear] = useState<number | null>(null);

  if (!open) return null;

  const activeYear =
    years.find((y) => y.year === selectedYear) ?? years[0] ?? null;

  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="按年月快速跳转"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ios-sheet">
        <div className="ios-sheet__grabber" aria-hidden="true" />
        <div className="ios-sheet__header">
          <span className="ios-sheet__title">按年月跳转</span>
          <button type="button" className="ios-sheet__done" onClick={onClose}>
            取消
          </button>
        </div>

        <div className="ios-sheet__body" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div>
            <div className="ios-sheet__section-label">选择年份</div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
                marginTop: 8,
              }}
            >
              {years.map((y) => {
                const isActive = activeYear?.year === y.year;
                return (
                  <button
                    key={y.year}
                    type="button"
                    className={`pill-mini-btn tnum ${isActive ? "is-active" : ""}`}
                    style={
                      isActive
                        ? {
                            background: "var(--accent)",
                            color: "#fff",
                            borderColor: "var(--accent)",
                          }
                        : undefined
                    }
                    onClick={() => setSelectedYear(y.year)}
                  >
                    {y.year} 年 ({formatCount(y.count)})
                  </button>
                );
              })}
            </div>
          </div>

          {activeYear && (
            <div>
              <div className="ios-sheet__section-label">
                {activeYear.year} 年 · 选择月份
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                  gap: 8,
                  marginTop: 8,
                }}
              >
                {activeYear.months
                  .slice()
                  .sort((a, b) => b.month - a.month)
                  .map((m) => (
                    <button
                      key={m.month}
                      type="button"
                      className="ios-sheet__card"
                      style={{
                        padding: "12px 8px",
                        border: "1px solid var(--line)",
                        borderRadius: 12,
                        textAlign: "center",
                        cursor: "pointer",
                        background: "var(--surface-solid)",
                        color: "var(--ink)",
                      }}
                      onClick={() => {
                        onJumpToDayIndex(m.firstDayIndex);
                        onClose();
                      }}
                    >
                      <div style={{ fontSize: 15, fontWeight: 600 }} className="tnum">
                        {m.month} 月
                      </div>
                      <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 2 }} className="tnum">
                        {formatCount(m.count)} 张
                      </div>
                    </button>
                  ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
