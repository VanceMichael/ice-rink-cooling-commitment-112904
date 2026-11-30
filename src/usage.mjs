// 现场事件还原：实际开和停由当班场务回报，服务只按来件还原事实，不判断现场安全。
// - open/stopped 按冰面配对成半开区间；晚到回报（reported）仍按事件实际 at 落账。
// - 同一冰面重复窗口经 mergeIntervals 去重，跨零点按 epoch 计算不重复计。
// - 联用合同只有各片同时开场的分钟算足约；单片仍开的分钟单独保留，用于厘清冷量与场地处置。
// - repair_started/repair_finished 还原修复区间，authorized_units 是本次留量，未给则用冰面 maintenance_min。
import { t, MINUTE, mergeIntervals, sumMinutes } from './time.mjs';

function pairLifecycles(events, startAction, stopAction) {
  const byRink = new Map();
  for (const ev of events) {
    if (ev.action !== startAction && ev.action !== stopAction) continue;
    if (!byRink.has(ev.rink)) byRink.set(ev.rink, []);
    byRink.get(ev.rink).push(ev);
  }
  const intervals = [];
  for (const [rink, list] of byRink) {
    // 每片冰面的同类生命周期事件自成一条时间线（open/stopped 与 repair 互不串台），
    // 按时间 FIFO 配对；晚到回报仍按事件实际 at 落账，reported 只表示收件时间。
    list.sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));
    let openAt = null;
    let opener = null;
    for (const ev of list) {
      if (ev.action === startAction) {
        if (openAt === null) {
          openAt = ev.atMs;
          opener = ev;
        }
      } else if (openAt !== null) {
        intervals.push({ rink, startMs: openAt, endMs: ev.atMs, evidence: [opener.id, ev.id] });
        openAt = null;
        opener = null;
      }
    }
    if (openAt !== null) {
      // 未收到停场回报时不擅自封口，调用方决定如何使用该事实。
      intervals.push({ rink, startMs: openAt, endMs: null, evidence: [opener.id], openEnded: true });
    }
  }
  return intervals;
}

export function reconstructUsage(ledger) {
  const events = [...ledger.events.values()].sort((a, b) => a.atMs - b.atMs);

  const business = pairLifecycles(events, 'open', 'stopped')
    .map((interval) => {
      // 合同直接取开启该区间的 open 来件，避免同冰面不同合同串单。
      const opener = events.find((e) => e.id === interval.evidence[0]);
      return { ...interval, contract: opener?.contract ?? null };
    });

  const repairs = pairLifecycles(events, 'repair_started', 'repair_finished')
    .map((interval) => {
      const starter = events.find((e) => e.action === 'repair_started' && e.rink === interval.rink && e.atMs === interval.startMs);
      const rink = ledger.rinks.get(interval.rink);
      const authorizedUnits = starter.authorized_units ?? rink.maintenanceMin;
      return {
        ...interval,
        authorizedUnits,
        window: starter.window ?? null,
        evidence: interval.evidence,
      };
    });

  return { business, repairs, events };
}

// 某合同在某冰面上的实际营业区间（合并去重）。
export function contractRinkIntervals(usage, contractId, rinkId) {
  const raw = usage.business
    .filter((i) => i.contract === contractId && i.rink === rinkId && i.endMs !== null)
    .map((i) => [i.startMs, i.endMs]);
  return mergeIntervals(raw);
}

// 联用履约：needs 里各冰面同时开场的分钟才算足约；
// 任一片单独仍开的分钟保留在 singleRinkMinutes，不计合同履约。
export function contractPerformance(usage, contract) {
  const perRink = new Map();
  for (const rinkId of contract.needs) {
    perRink.set(rinkId, contractRinkIntervals(usage, contract.id, rinkId));
  }
  let jointMs = 0;
  const singleMs = new Map(contract.needs.map((id) => [id, 0]));
  // 以分钟为粒度扫描，全部冰面在该分钟都处于开场状态才算联用分钟。
  const allStarts = [...perRink.values()].flat().map(([s]) => s);
  const allEnds = [...perRink.values()].flat().map(([, e]) => e);
  if (allStarts.length === 0) {
    return { jointMinutes: 0, singleRinkMinutes: Object.fromEntries(singleMs), perRink };
  }
  const scanStart = Math.min(...allStarts);
  const scanEnd = Math.max(...allEnds);
  const openAt = (intervals, ms) => intervals.some(([s, e]) => ms >= s && ms < e);
  for (let ms = scanStart; ms < scanEnd; ms += MINUTE) {
    const openRinks = contract.needs.filter((rinkId) => openAt(perRink.get(rinkId), ms));
    if (openRinks.length === contract.needs.length) jointMs += MINUTE;
    else for (const rinkId of openRinks) singleMs.set(rinkId, singleMs.get(rinkId) + MINUTE);
  }
  return {
    jointMinutes: jointMs / MINUTE,
    singleRinkMinutes: Object.fromEntries([...singleMs].map(([k, v]) => [k, v / MINUTE])),
    perRink,
  };
}

// 改场提议与运营方确认：change_offer 只是提议，只有 accept_shortened 实际确认的窗口才计入履约。
export function acceptedChanges(ledger, contractId) {
  const out = [];
  for (const ev of ledger.events.values()) {
    if (ev.contract !== contractId || ev.action !== 'accept_shortened') continue;
    const offer = ledger.events.get(ev.offer);
    if (offer.action !== 'change_offer') continue;
    out.push({
      acceptance: ev.id,
      offer: offer.id,
      rink: offer.rink,
      startMs: t(offer.offer_start),
      endMs: t(offer.offer_end),
      acceptedAtMs: ev.atMs,
    });
  }
  return out;
}

export function totalRepairMinutes(repairs, fromMs = null, toMs = null) {
  const intervals = repairs
    .filter((r) => r.endMs !== null)
    .map((r) => [
      fromMs === null ? r.startMs : Math.max(r.startMs, fromMs),
      toMs === null ? r.endMs : Math.min(r.endMs, toMs),
    ]);
  return sumMinutes(intervals);
}
