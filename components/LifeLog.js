"use client";

import { useMemo, useState } from "react";
import { currentStreak, recentLogs, trackedDates, weekProgress, weekStats } from "../lib/planner";
import { addDays, fmtDur, fmtHours, fmtTime, longDate, nowMin, shortDate, todayStr, toMin, fromMin, uid } from "../lib/time";
import { Field, catInfo } from "./ui";

const MOODS = ["low", "medium", "high"];

function roundedNow() {
  const n = nowMin();
  return fromMin(Math.floor(n / 5) * 5);
}

function LogForm({ initial, tagOptions, onSave, onCancel, onDelete }) {
  const [d, setD] = useState({
    title: "",
    tag: tagOptions[0] || "",
    start: roundedNow(),
    hasEnd: true,
    end: fromMin(toMin(roundedNow()) + 15),
    note: "",
    mood: "medium",
    ...initial,
  });
  const [error, setError] = useState("");
  const set = (key, value) => setD((prev) => ({ ...prev, [key]: value }));

  function submit() {
    if (!d.title.trim()) return setError("Give it a title.");
    if (!d.start) return setError("Set a time.");
    if (d.hasEnd && d.end && toMin(d.end) < toMin(d.start)) return setError("End time is before start time.");
    onSave({
      title: d.title.trim(),
      tag: d.tag.trim() || "Note",
      start: d.start,
      end: d.hasEnd ? d.end : "",
      note: d.note.trim(),
      mood: d.mood,
    });
  }

  return (
    <div className="editor">
      <div className="formGrid">
        <Field label="What happened?" className="wide">
          <input value={d.title} placeholder="e.g. Good walk, cleared my head" onChange={(e) => set("title", e.target.value)} />
        </Field>
        <Field label="Tag">
          <input list="lifeLogTags" value={d.tag} onChange={(e) => set("tag", e.target.value)} />
          <datalist id="lifeLogTags">
            {tagOptions.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </Field>
        <Field label="Started">
          <input type="time" value={d.start} onChange={(e) => set("start", e.target.value)} />
        </Field>
        <Field label="Ran for a while?">
          <select value={d.hasEnd ? "yes" : "no"} onChange={(e) => set("hasEnd", e.target.value === "yes")}>
            <option value="yes">Yes</option>
            <option value="no">Just a moment</option>
          </select>
        </Field>
        {d.hasEnd && (
          <Field label="Ended">
            <input type="time" value={d.end} onChange={(e) => set("end", e.target.value)} />
          </Field>
        )}
        <Field label="Energy / mood">
          <select value={d.mood} onChange={(e) => set("mood", e.target.value)}>
            {MOODS.map((m) => (
              <option key={m} value={m}>
                {m[0].toUpperCase() + m.slice(1)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Note" className="wide">
          <textarea rows={2} value={d.note} onChange={(e) => set("note", e.target.value)} />
        </Field>
      </div>
      {error && <p className="errorText">{error}</p>}
      <div className="btnRow">
        <button className="btn primary" onClick={submit}>
          Save
        </button>
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        {onDelete && (
          <button className="btn danger" onClick={onDelete}>
            Delete
          </button>
        )}
      </div>
    </div>
  );
}

export default function LifeLog({ state, date, onDateChange, onGoToPlan, update }) {
  const { settings, categories, logTags, plans, logs } = state;
  const [showAdd, setShowAdd] = useState(false);
  const [editingId, setEditingId] = useState(null);

  // Only show blocks that were actually logged (done/partial/missed) + manual reflections
  const entries = useMemo(() => {
    const loggedBlocks = (plans[date]?.blocks || [])
      .filter((b) => b.type === "session" && b.status)
      .map((b) => ({
        kind: "block",
        id: b.id,
        start: toMin(b.start),
        end: toMin(b.end),
        ref: b,
      }));

    const dayLogs = (logs || [])
      .filter((l) => l.date === date)
      .map((l) => ({
        kind: "log",
        id: l.id,
        start: toMin(l.start),
        end: l.end ? toMin(l.end) : toMin(l.start),
        ref: l,
      }));

    return [...loggedBlocks, ...dayLogs].sort((a, b) => a.start - b.start);
  }, [plans, logs, date]);

  const tagOptions = useMemo(() => {
    const used = new Set(logTags || []);
    (logs || []).forEach((l) => l.tag && used.add(l.tag));
    return Array.from(used);
  }, [logTags, logs]);

  const dates = useMemo(() => trackedDates(plans, logs), [plans, logs]);
  const stats = useMemo(() => weekStats(plans, dates), [plans, dates]);
  const streak = useMemo(() => currentStreak(plans, logs, todayStr()), [plans, logs]);

  function addLog(entry) {
    update((s) => ({
      ...s,
      logTags: s.logTags.includes(entry.tag) ? s.logTags : [...s.logTags, entry.tag],
      logs: [{ id: uid("log"), date, createdAt: Date.now(), ...entry }, ...s.logs],
    }));
    setShowAdd(false);
  }

  function saveLog(id, patch) {
    update((s) => ({ ...s, logs: s.logs.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));
  }

  function deleteLog(id) {
    update((s) => ({ ...s, logs: s.logs.filter((l) => l.id !== id) }));
  }

  const isToday = date === todayStr();

  return (
    <div className="stack">
      <section className="panel">
        <div className="panelHead">
          <h2>
            {longDate(date)}
            {isToday && (
              <span className="todayTag" style={{ marginLeft: 8 }}>
                Today
              </span>
            )}
          </h2>
          <div className="btnRow" style={{ marginTop: 0 }}>
            <button className="btn" onClick={() => onDateChange(addDays(date, -1))}>
              ← Day
            </button>
            <button className="btn" onClick={() => onDateChange(todayStr())} disabled={isToday}>
              Today
            </button>
            <button className="btn" onClick={() => onDateChange(addDays(date, 1))}>
              Day →
            </button>
          </div>
        </div>
        <p className="muted small">
          Only what you actually completed or noted — unlogged plans and open gaps stay out of your way.
        </p>

        <div className="btnRow">
          <button className="btn primary" onClick={() => setShowAdd((v) => !v)}>
            {showAdd ? "Close" : "+ Add reflection"}
          </button>
          <button className="btn" onClick={onGoToPlan}>
            Open in Plan
          </button>
        </div>

        {showAdd && <LogForm tagOptions={tagOptions} onSave={addLog} onCancel={() => setShowAdd(false)} />}

        {entries.length === 0 ? (
          <p className="muted" style={{ marginTop: 14 }}>
            Nothing logged for this day yet.
          </p>
        ) : (
          <ol className="timeline">
            {entries.map((item) => {
              if (item.kind === "block") {
                const b = item.ref;
                const cat = catInfo(categories, b.category);
                return (
                  <li key={b.id} className="timelineRow block session" style={{ "--cat": cat.color }}>
                    <div className="timelineTime">
                      <strong>{fmtTime(b.start, settings.timeFormat)}</strong>
                      <span>{fmtDur(item.end - item.start)}</span>
                    </div>
                    <div className="timelineBody">
                      <span className="timelineTitle">{b.title}</span>
                      <span className="timelineMeta">
                        <span className="catChip" style={{ "--cat": cat.color }}>
                          {cat.label}
                        </span>
                        <span className={`statusTag ${b.status}`}>{b.status}</span>
                      </span>
                      {b.feedback?.output && <p className="timelineNote">{b.feedback.output}</p>}
                    </div>
                  </li>
                );
              }

              const l = item.ref;
              const editing = editingId === l.id;
              return (
                <li key={l.id} className="timelineRow log">
                  <div className="timelineTime">
                    <strong>{fmtTime(l.start, settings.timeFormat)}</strong>
                    <span>{l.end ? fmtDur(item.end - item.start) : "moment"}</span>
                  </div>
                  <div className="timelineBody">
                    <span className="timelineTitle">{l.title}</span>
                    <span className="timelineMeta">
                      <span className="tagChip">{l.tag}</span>
                      {l.mood && <span className="muted small">felt {l.mood}</span>}
                    </span>
                    {l.note && <p className="timelineNote">{l.note}</p>}
                  </div>
                  <button className="miniBtn" onClick={() => setEditingId(l.id)}>
                    Edit
                  </button>
                  {editing && (
                    <LogForm
                      initial={{
                        title: l.title,
                        tag: l.tag,
                        start: l.start,
                        hasEnd: !!l.end,
                        end: l.end || l.start,
                        note: l.note,
                        mood: l.mood || "medium",
                      }}
                      tagOptions={tagOptions}
                      onSave={(draft) => {
                        saveLog(l.id, draft);
                        setEditingId(null);
                      }}
                      onCancel={() => setEditingId(null)}
                      onDelete={() => {
                        deleteLog(l.id);
                        setEditingId(null);
                      }}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section className="panel">
        <h2>All-time snapshot</h2>
        <div className="statRow">
          <div className="stat">
            <strong>{dates.length}</strong>
            <span>days logged</span>
          </div>
          <div className="stat">
            <strong>{streak}</strong>
            <span>day streak</span>
          </div>
          <div className="stat">
            <strong>{fmtHours(stats.loggedMinutes)}</strong>
            <span>studied all-time</span>
          </div>
          <div className="stat">
            <strong>{stats.done}</strong>
            <span>sessions done</span>
          </div>
        </div>
      </section>
    </div>
  );
}
