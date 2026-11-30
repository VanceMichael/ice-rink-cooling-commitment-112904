import assert from 'node:assert/strict';
import test from 'node:test';
import { t, overlapMinutes, mergeIntervals, prorate, round2, sumMinutes } from '../src/time.mjs';

test('半开区间交集按分钟计算，跨零点不重复', () => {
  const a = [t('2026-11-29T23:50:00+08:00'), t('2026-11-30T00:10:00+08:00')];
  const b = [t('2026-11-30T00:00:00+08:00'), t('2026-11-30T00:20:00+08:00')];
  assert.equal(overlapMinutes(...a, ...b), 10);
  assert.equal(overlapMinutes(a[0], a[1], t('2026-11-30T01:00:00+08:00'), t('2026-11-30T02:00:00+08:00')), 0);
});

test('mergeIntervals 合并重叠与相接区间，重复窗口只计一次', () => {
  const merged = mergeIntervals([
    [t('2026-11-29T22:00:00+08:00'), t('2026-11-29T22:30:00+08:00')],
    [t('2026-11-29T22:15:00+08:00'), t('2026-11-29T22:45:00+08:00')],
    [t('2026-11-29T23:00:00+08:00'), t('2026-11-29T23:10:00+08:00')],
  ]);
  assert.equal(sumMinutes(merged), 55);
});

test('prorate 按重合分钟摊分总量，各份之和等于原量（全程被覆盖时）', () => {
  const windows = [
    { id: 'w1', startMs: t('2026-11-29T22:00:00+08:00'), endMs: t('2026-11-29T22:30:00+08:00') },
    { id: 'w2', startMs: t('2026-11-29T22:30:00+08:00'), endMs: t('2026-11-29T23:00:00+08:00') },
  ];
  const shares = prorate(10, windows[0].startMs, windows[1].endMs, windows);
  assert.deepEqual(shares.map((s) => s.window), ['w1', 'w2']);
  assert.equal(round2(shares.reduce((a, s) => a + s.units, 0)), 10);
});
