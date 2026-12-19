// lib/planner.js
import { toMin, fromMin, dayNameOf, diffDays } from "./time";

export function sortBlocks(blocks) {
  return [...blocks].sort((a, b) => toMin(a.start) - toMin(b.start) || toMin(a.end) - toMin(b.end));
}

export function blockMinutes(block) {
  return Math.max(0, toMin(block.end) - toMin(block.start));
}

export function isLoggable(block) {
  return block.type === "session";
}

const PRIORITY_SCORE = { important: 100, moderate: 60, regular: 25 };
const ENERGY_RANK = { peak: 0, steady: 1, low: 2 };

function findCategory(categories, id) {
  return categories.find((c) => c.id === id);
}

// -- Energy & Day Health helpers -------------------------------------------

export function energyMismatch(block, categories, settings) {
  if (block.type !== "session") return null;
  const cat = findCategory(categories, block.category);
  const demand = cat?.energy || "steady";
  if (demand !== "peak") return null;

  const start = toMin(block.start);
  const lowStart = toMin(settings.lowStart || "17:00");
  const lowEnd = toMin(settings.lowEnd || "21:30");

  if (start >= lowStart && start < lowEnd) {
    return "Peak-focus task in a low-energy window — consider moving to peak hours.";
  }
  return null;
}

export function dayHealthStats(blocks, settings) {
  const dayStart = toMin(settings.dayStart || "08:00");
  const dayEnd = toMin(settings.dayEnd || "21:30");
  const totalWindowMins = Math.max(60, dayEnd - dayStart);

  let sessionMins = 0;
  let bufferMins = 0;
  let restMins = 0;
  let otherMins = 0;

  blocks.forEach((b) => {
    const m = blockMinutes(b);
    if (b.type === "session") sessionMins += m;
    else if (b.type === "buffer") bufferMins += m;
    else if (b.type === "break") restMins += m;
    else otherMins += m;
  });

  const busyMins = sessionMins + otherMins;
  const unscheduledMins = Math.max(0, totalWindowMins - (busyMins + bufferMins + restMins));
  const breathingMins = bufferMins + unscheduledMins;
  const breathingPct = Math.round((breathingMins / totalWindowMins) * 100);

  let status = "good";
  if (breathingPct < 15) status = "tight";
  else if (breathingPct < 20) status = "ok";

  return {
    totalWindowMins,
    sessionMins,
    bufferMins,
    restMins,
    unscheduledMins,
    breathingMins,
    breathingPct,
    status,
  };
}

// -- Slots -----------------------------------------------------------------

function taskSlots(tasks) {
  const out = [];
  tasks.forEach((task) => {
    const count = Math.max(1, Number(task.sessions || 1));
    for (let i = 0; i < count; i++) {
      out.push({
        category: task.category,
        title: task.title,
        detail: `Priority: ${task.priority}. Session ${i + 1} of ${count}.`,
        taskId: task.id,
        score: PRIORITY_SCORE[task.priority] || 25,
      });
    }
  });
  return out;
}

function milestoneSlots(date, milestones) {
  const out = [];
  milestones.forEach((m) => {
    const left = diffDays(date, m.dueDate);
    if (left < 0 || left > 7) return;
    const total = Math.max(1, Number(m.sessions || 1));
    const perDay = Math.ceil(total / (left + 1));
    const urgency = left <= 1 ? 140 : left <= 3 ? 110 : 80;
    for (let i = 0; i < perDay; i++) {
      out.push({
        category: m.category,
        title: `Goal: ${m.title}`,
        detail: `Due ${m.dueDate}.${m.notes ? " " + m.notes : ""}`,
        taskId: `ms-${m.id}`,
        score: urgency + (PRIORITY_SCORE[m.priority] || 0) / 10,
      });
    }
  });
  return out;
}

function buildSlots({ day, date, patterns, tasks, milestones, categories, autoSortEnergy }) {
  const merged = (patterns[day] || []).map((category) => ({ category }));
  const specials = [...taskSlots(tasks), ...milestoneSlots(date, milestones)].sort(
    (a, b) => b.score - a.score
  );
  const extras = [];
  specials.forEach((slot) => {
    const i = merged.findIndex((s) => !s.taskId && s.category === slot.category);
    if (i >= 0) merged[i] = slot;
    else extras.push(slot);
  });
  const combined = [...merged, ...extras];
  if (!autoSortEnergy) return combined;

  // Sort peak-focus sessions earliest, steady in the middle, low-energy last
  return combined
    .map((slot, idx) => ({
      slot,
      idx,
      rank: ENERGY_RANK[findCategory(categories, slot.category)?.energy || "steady"] ?? 1,
    }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .map((x) => x.slot);
}

// -- Generator -------------------------------------------------------------

export function generateDayBlocks({ date, settings, categories, events, patterns, tasks, milestones }) {
  const day = dayNameOf(date);
  const dayStart = toMin(settings.dayStart);
  const dayEnd = toMin(settings.dayEnd);
  const sessionMins = Math.max(5, Number(settings.sessionMins) || 40);
  const minSession = Math.max(5, Number(settings.minSessionMins) || 25);
  const shortBreak = Math.max(0, Number(settings.shortBreak) || 0);
  const longBreak = Math.max(0, Number(settings.longBreak) || 0);
  const longEvery = Math.max(1, Number(settings.longEvery) || 3);
  const bufferMins = Math.max(0, Number(settings.bufferMins ?? 30));

  const blocks = [];
  let counter = 0;
  const nextId = (type, start) => `${date}-${type}-${start}-${counter++}`;

  const todays = events
    .filter((e) => (e.days || []).includes(day) && toMin(e.end) > toMin(e.start))
    .sort((a, b) => toMin(a.start) - toMin(b.start));

  todays.forEach((e) => {
    const type = e.kind || "fixed";
    blocks.push({
      id: nextId(type, e.start),
      type,
      start: e.start,
      end: e.end,
      title: e.title,
      detail: e.detail || "",
      category: type === "session" ? e.category || "" : "",
    });
  });

  const windows = [];
  let cursor = dayStart;
  todays.forEach((e) => {
    const s = toMin(e.start);
    const end = toMin(e.end);
    if (s > cursor) {
      const wEnd = Math.min(s, dayEnd);
      if (wEnd > cursor) windows.push([cursor, wEnd]);
    }
    cursor = Math.max(cursor, end);
  });
  if (cursor < dayEnd) windows.push([cursor, dayEnd]);

  const slots = buildSlots({
    day,
    date,
    patterns,
    tasks,
    milestones,
    categories,
    autoSortEnergy: settings.autoSortEnergy !== false,
  });
  let slotIndex = 0;

  windows.forEach(([wStart, wEnd]) => {
    let t = wStart;
    let run = 0;
    while (slotIndex < slots.length && wEnd - t >= minSession) {
      const slot = slots[slotIndex++];
      const cat = findCategory(categories, slot.category);
      const len = Math.min(sessionMins, wEnd - t);

      blocks.push({
        id: nextId("session", fromMin(t)),
        type: "session",
        start: fromMin(t),
        end: fromMin(t + len),
        title: slot.title || cat?.label || "Study session",
        detail: slot.detail || cat?.hint || "",
        category: slot.category || "",
        taskId: slot.taskId || undefined,
      });
      t += len;
      run += 1;

      if (slotIndex >= slots.length) break;
      const remaining = wEnd - t;
      if (remaining <= 0) break;

      const isLong = run % longEvery === 0;

      if (isLong && bufferMins > 0 && remaining - bufferMins >= minSession) {
        blocks.push({
          id: nextId("buffer", fromMin(t)),
          type: "buffer",
          start: fromMin(t),
          end: fromMin(t + bufferMins),
          title: "Buffer / flex time",
          detail: "Absorbs overruns, unexpected messages, or mental fatigue.",
          category: "",
        });
        t += bufferMins;
        continue;
      }

      const gap = isLong ? longBreak : shortBreak;

      if (gap > 0 && remaining - gap >= minSession) {
        blocks.push({
          id: nextId("break", fromMin(t)),
          type: "break",
          start: fromMin(t),
          end: fromMin(t + gap),
          title: isLong ? "Intentional recharge" : "Short unplug",
          detail: isLong ? "Step away from screens — rest is maintenance." : "",
          category: "",
        });
        t += gap;
      } else if (gap === 0 && remaining >= minSession) {
        // back to back
      } else if (remaining >= 5) {
        blocks.push({
          id: nextId("buffer", fromMin(t)),
          type: "buffer",
          start: fromMin(t),
          end: fromMin(wEnd),
          title: "Buffer / flex time",
          detail: "Breathing room before the next commitment.",
          category: "",
        });
        t = wEnd;
      } else {
        t = wEnd;
      }
    }
  });

  return sortBlocks(blocks);
}

export function getBlocksForDate(state, date) {
  const stored = state.plans[date];
  if (stored) return { blocks: stored.blocks, draft: false };
  return {
    blocks: generateDayBlocks({
      date,
      settings: state.settings,
      categories: state.categories,
      events: state.events,
      patterns: state.patterns,
      tasks: state.tasks.filter((t) => t.date === date),
      milestones: state.milestones,
    }),
    draft: true,
  };
}

export function regenerateKeepingLogged(oldBlocks, freshBlocks) {
  const kept = oldBlocks.filter((b) => b.status);
  const clear = freshBlocks.filter(
    (f) => !kept.some((k) => toMin(f.start) < toMin(k.end) && toMin(k.start) < toMin(f.end))
  );
  return sortBlocks([...kept, ...clear]);
}

export function shiftBlocks(blocks, fromMinute, delta) {
  return blocks.map((b) =>
    toMin(b.start) >= fromMinute
      ? { ...b, start: fromMin(toMin(b.start) + delta), end: fromMin(toMin(b.end) + delta) }
      : b
  );
}

export function findOverlaps(blocks) {
  const sorted = sortBlocks(blocks);
  const clash = new Set();
  let maxEnd = -1;
  let maxId = null;
  sorted.forEach((b) => {
    const s = toMin(b.start);
    const e = toMin(b.end);
    if (s < maxEnd) {
      clash.add(b.id);
      if (maxId) clash.add(maxId);
    }
    if (e > maxEnd) {
      maxEnd = e;
      maxId = b.id;
    }
  });
  return clash;
}

export function blockCredit(block) {
  if (block.type !== "session") return 0;
  const mins = blockMinutes(block);
  if (block.status === "done") return mins;
  if (block.status === "partial") return mins / 2;
  return 0;
}

export function weekProgress(plans, dates) {
  const minutes = {};
  dates.forEach((date) => {
    (plans[date]?.blocks || []).forEach((b) => {
      const credit = blockCredit(b);
      if (credit > 0) minutes[b.category] = (minutes[b.category] || 0) + credit;
    });
  });
  return minutes;
}

export function weekStats(plans, dates) {
  const stats = { done: 0, partial: 0, missed: 0, attempted: 0, correct: 0, loggedMinutes: 0 };
  dates.forEach((date) => {
    (plans[date]?.blocks || []).forEach((b) => {
      if (b.type !== "session" || !b.status) return;
      stats[b.status] += 1;
      stats.loggedMinutes += blockCredit(b);
      const fb = b.feedback;
      if (fb && Number(fb.attempted) > 0) {
        stats.attempted += Number(fb.attempted);
        stats.correct += Math.min(Number(fb.correct || 0), Number(fb.attempted));
      }
    });
  });
  return stats;
}

export function weekOutcomeStats(outcomes, dates) {
  let total = 0;
  let done = 0;
  dates.forEach((date) => {
    (outcomes?.[date] || []).forEach((o) => {
      total += 1;
      if (o.done) done += 1;
    });
  });
  return { total, done, pct: total > 0 ? Math.round((done / total) * 100) : null };
}

export function weekEnergyStats(plans, dates) {
  const byEnergy = {
    high: { sessions: 0, done: 0, attempted: 0, correct: 0 },
    medium: { sessions: 0, done: 0, attempted: 0, correct: 0 },
    low: { sessions: 0, done: 0, attempted: 0, correct: 0 },
  };
  dates.forEach((date) => {
    (plans[date]?.blocks || []).forEach((b) => {
      if (b.type !== "session" || !b.feedback?.energy) return;
      const bucket = byEnergy[b.feedback.energy];
      if (!bucket) return;
      bucket.sessions += 1;
      if (b.status === "done") bucket.done += 1;
      if (Number(b.feedback.attempted) > 0) {
        bucket.attempted += Number(b.feedback.attempted);
        bucket.correct += Math.min(Number(b.feedback.correct || 0), Number(b.feedback.attempted));
      }
    });
  });
  return byEnergy;
}

export function recentLogs(plans, limit = 10) {
  const rows = [];
  Object.entries(plans).forEach(([date, plan]) => {
    (plan.blocks || []).forEach((b) => {
      if (b.type === "session" && b.status) rows.push({ date, block: b });
    });
  });
  rows.sort((a, b) => (a.date === b.date ? toMin(b.block.start) - toMin(a.block.start) : a.date < b.date ? 1 : -1));
  return rows.slice(0, limit);
}

// -- Life log helpers ------------------------------------------------------

export function buildTimeline(blocks, dayLogs, dayStart = "08:00", dayEnd = "21:30") {
  const items = [];
  (blocks || []).forEach((b) => {
    items.push({ kind: "block", id: b.id, start: toMin(b.start), end: toMin(b.end), ref: b });
  });
  (dayLogs || []).forEach((l) => {
    const s = toMin(l.start);
    const e = l.end ? toMin(l.end) : s;
    items.push({ kind: "log", id: l.id, start: s, end: Math.max(s, e), ref: l });
  });
  items.sort((a, b) => a.start - b.start || a.end - b.end);

  const out = [];
  let cursor = toMin(dayStart);
  const endMin = toMin(dayEnd);

  items.forEach((item) => {
    if (item.start > cursor) {
      out.push({ kind: "gap", start: cursor, end: item.start });
    }
    out.push(item);
    cursor = Math.max(cursor, item.end);
  });

  if (cursor < endMin) {
    out.push({ kind: "gap", start: cursor, end: endMin });
  }
  return out;
}

export function trackedDates(plans, logs) {
  const set = new Set();
  Object.entries(plans || {}).forEach(([date, plan]) => {
    if ((plan?.blocks || []).some((b) => b.type === "session" && b.status)) {
      set.add(date);
    }
  });
  (logs || []).forEach((l) => {
    if (l.date) set.add(l.date);
  });
  return Array.from(set).sort();
}

export function currentStreak(plans, logs, today) {
  const set = new Set(trackedDates(plans, logs));
  if (set.size === 0) return 0;

  let streak = 0;
  let d = today;
  if (!set.has(d)) {
    const [y, m, day] = d.split("-").map(Number);
    const prev = new Date(y, m - 1, day - 1);
    d = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}-${String(prev.getDate()).padStart(2, "0")}`;
  }

  while (set.has(d)) {
    streak += 1;
    const [y, m, day] = d.split("-").map(Number);
    const prev = new Date(y, m - 1, day - 1);
    d = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}-${String(prev.getDate()).padStart(2, "0")}`;
  }
  return streak;
}
