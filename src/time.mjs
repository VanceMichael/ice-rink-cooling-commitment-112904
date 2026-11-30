// 时间工具：所有窗口都是场馆当地时间的半开区间 [start, end)，内部统一用 epoch 毫秒计算，
// 跨零点不会重复计，重叠分钟用交集长度处理。

export const MINUTE = 60_000;
export const SLOT_MINUTES = 15;
export const SLOT = SLOT_MINUTES * MINUTE;
// 现物耗量按 15 分钟一份登记，不足一份的余量按分数保留，展示时统一保留两位小数。
export const EPSILON = 1e-9;

export function t(value) {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`无法解析时间：${value}`);
  return ms;
}

export function iso(ms) {
  return new Date(ms).toISOString();
}

export function minutes(ms) {
  return ms / MINUTE;
}

// 半开区间交集长度（分钟），不相交返回 0。
export function overlapMinutes(aStart, aEnd, bStart, bEnd) {
  const lo = Math.max(aStart, bStart);
  const hi = Math.min(aEnd, bEnd);
  return Math.max(0, (hi - lo) / MINUTE);
}

export function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

// 把 [start, end) 与窗口按重合分钟比例摊分的通用函数。
// weight 返回某窗口的系数（多数场景为 1，修复留量按授权总量摊时使用）。
export function prorate(amount, start, end, windows, weight = () => 1) {
  const out = [];
  const span = (end - start) / MINUTE;
  if (span <= 0) return out;
  for (const win of windows) {
    const ov = overlapMinutes(start, end, win.startMs, win.endMs);
    if (ov <= 0) continue;
    out.push({
      window: win.id,
      units: (amount * ov / span) * weight(win),
      minutes: ov,
    });
  }
  return out;
}

// 合并相交/相接区间，重复回报的窗口不会被重复计算。
export function mergeIntervals(intervals) {
  const sorted = intervals
    .map(([s, e]) => [s, e])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

export function sumMinutes(intervals) {
  return mergeIntervals(intervals).reduce((acc, [s, e]) => acc + (e - s) / MINUTE, 0);
}

export function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
