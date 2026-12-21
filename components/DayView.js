"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BLOCK_TYPES, PRIORITIES, DISRUPTION_REASONS } from "../lib/data";
import { fmtTime, fmtDur, toMin, fromMin, diffDays, todayStr, addDays, shortDate, uid } from "../lib/time";
import { blockMinutes, dayHealthStats, energyMismatch, findOverlaps } from "../lib/planner";
import { CategorySelect, CatChip, Field, NumInput, catInfo } from "./ui";

const STATUS_LABEL = { done: "Done", partial: "Partial", missed: "Missed" };
const DUR_PRESETS = [15, 25, 40, 60, 90];

function parseQuickInput(raw, categories, defaultStartMin, defaultDur) {
  let text = raw.trim();
  if (!text) return null;

  let startMin = defaultStartMin;
  let durMin = defaultDur;

  if (/\bhalf\s+(an\s+)?hour\b/i.test(text)) {
    durMin = 30;
    text = text.replace(/\b(for\s+)?half\s+(an\s+)?hour\b/i, "").trim();
  }

  const timeMatch = text.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (timeMatch && (timeMatch[2] !== undefined || timeMatch[3] !== undefined)) {
    let h = parseInt(timeMatch[1], 10);
    const m = timeMatch[2] ? parseInt(timeMatch[2], 10) : 0;
    const ampm = timeMatch[3]?.toLowerCase();
    if (ampm === "pm" && h < 12) h += 12;
    if (ampm === "am" && h === 12) h = 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      startMin = h * 60 + m;
      text = text.replace(timeMatch[0], "").trim();
    }
  }

  const durMatch = text.match(/\b(?:for\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i);
  if (durMatch) {
    const val = parseFloat(durMatch[1]);
    const unit = durMatch[2].toLowerCase();
    durMin = Math.max(5, Math.round(unit.startsWith("h") ? val * 60 : val));
    text = text.replace(durMatch[0], "").trim();
  }

  text = text.replace(/^(add|schedule|plan|do|study|for|at)\s+/i, "").trim();

  const lower = text.toLowerCase();
  let type = "session";
  if (/\b(break|rest|unplug|nap|walk|tea)\b/.test(lower)) type = "break";
  else if (/\b(buffer|flex)\b/.test(lower)) type = "buffer";
  else if (/\b(breakfast|lunch|dinner|meal)\b/.test(lower)) type = "meal";

  let category = "";
  if (type === "session") {
    const matched = categories.find(
      (c) => lower.includes(c.id.toLowerCase()) || lower.includes(c.label.toLowerCase().split(" ")[0])
    );
    category = matched ? matched.id : categories[0]?.id || "";
  }

  const title =
    text ||
    (type === "break"
      ? "Intentional rest"
      : type === "buffer"
      ? "Buffer / flex time"
      : type === "meal"
      ? "Meal"
      : categories.find((c) => c.id === category)?.label || "Study session");

  return {
    type,
    title: title.charAt(0).toUpperCase() + title.slice(1),
    category,
    start: fromMin(startMin),
    end: fromMin(Math.min(1439, startMin + durMin)),
    detail: "",
  };
}

function QuickAddBar({
  blocks,
  categories,
  settings,
  defaultStartMin,
  defaultDur,
  timeFmt,
  onQuickAdd,
  onReplaceBlocks,
  onOpenFull,
  showAdd,
}) {
  const [input, setInput] = useState("");
  const [listening, setListening] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const recRef = useRef(null);

  const parsed = useMemo(
    () => parseQuickInput(input, categories, defaultStartMin, defaultDur),
    [input, categories, defaultStartMin, defaultDur]
  );

  function submit(e) {
    e.preventDefault();
    if (!parsed) return;
    onQuickAdd(parsed);
    setInput("");
    setErrorMsg("");
    setStatusMsg("");
  }

  async function runAiReplan() {
    if (!input.trim() || aiBusy) return;
    setAiBusy(true);
    setErrorMsg("");
    setStatusMsg("");
    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "replan",
          instruction: input.trim(),
          blocks,
          categories,
          settings,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "AI re-plan failed");
      if (!Array.isArray(data.blocks)) throw new Error("AI returned an invalid schedule");

      const cleaned = data.blocks.map((b) => ({
        ...b,
        id: b.id || uid(b.type || "session"),
        category: b.type === "session" ? b.category || categories[0]?.id || "" : "",
      }));
      onReplaceBlocks(cleaned);
      setInput("");
      setStatusMsg(data.summary || "Schedule updated (Undo is available).");
    } catch (e) {
      setErrorMsg(e.message);
    } finally {
      setAiBusy(false);
    }
  }

  function toggleVoice() {
    if (typeof window === "undefined") return;
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      setErrorMsg("Voice input isn't supported in this browser (try Chrome or Edge).");
      return;
    }
    if (listening && recRef.current) {
      recRef.current.stop();
      setListening(false);
      return;
    }
    setErrorMsg("");
    const rec = new SpeechRec();
    rec.lang = "en-IN";
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onstart = () => setListening(true);
    rec.onresult = (ev) => {
      const transcript = Array.from(ev.results)
        .map((r) => r[0].transcript)
        .join(" ");
      setInput(transcript);
    };
    rec.onerror = (ev) => {
      setListening(false);
      if (ev.error !== "no-speech") setErrorMsg(`Mic error: ${ev.error}`);
    };
    rec.onend = () => setListening(false);
    recRef.current = rec;
    rec.start();
  }

  const previewCat = parsed?.type === "session" ? catInfo(categories, parsed.category) : null;

  return (
    <div className="quickAddWrap">
      <form className="quickAdd" onSubmit={submit}>
        <input
          value={input}
          placeholder={
            listening
              ? "Listening… speak a block or how to re-plan today"
              : "Type or speak: “3pm 45m QA” or “Woke up late, make today light”"
          }
          onChange={(e) => setInput(e.target.value)}
        />
        <button
          type="button"
          className={`btn micBtn ${listening ? "listening" : ""}`}
          onClick={toggleVoice}
          title={listening ? "Stop listening" : "Speak"}
        >
          {listening ? "●" : "🎙️"}
        </button>
        <button
          type="button"
          className="btn"
          disabled={!input.trim() || aiBusy}
          onClick={runAiReplan}
          title="Let AI re-plan today based on what you typed/spoke"
        >
          {aiBusy ? "…" : "✨ AI"}
        </button>
        <button className="btn primary" type="submit" disabled={!parsed || aiBusy}>
          Add
        </button>
        <button type="button" className="btn" onClick={onOpenFull} title="Open full form">
          {showAdd ? "×" : "+"}
        </button>
      </form>

      {parsed && !aiBusy && (
        <div className="quickPreview">
          <span>
            Add → <strong>{fmtTime(parsed.start, timeFmt)}</strong>–{fmtTime(parsed.end, timeFmt)} (
            {fmtDur(blockMinutes(parsed))})
          </span>
          {previewCat ? <CatChip cat={previewCat} /> : <span className="muted">· {parsed.type}</span>}
          <span>· {parsed.title}</span>
          <span className="muted">· or click ✨ AI to re-plan the whole day</span>
        </div>
      )}
      {statusMsg && <p className="muted small" style={{ marginTop: 6 }}>{statusMsg}</p>}
      {errorMsg && <p className="errorText small">{errorMsg}</p>}
    </div>
  );
}

function BlockEditor({ initial, categories, mode, onSave, onCancel, onDelete, onDuplicate, onShift }) {
  const [d, setD] = useState({
    type: "session",
    title: "",
    category: categories[0]?.id || "",
    start: "",
    end: "",
    detail: "",
    status: "",
    ...initial,
  });
  const [error, setError] = useState("");
  const set = (key, value) => setD((prev) => ({ ...prev, [key]: value }));

  function setDuration(mins) {
    if (!d.start) return;
    set("end", fromMin(Math.min(1439, toMin(d.start) + mins)));
  }

  function submit() {
    if (!d.title.trim()) return setError("Give this block a title.");
    if (!d.start || !d.end) return setError("Set a start and an end time.");
    if (toMin(d.end) <= toMin(d.start)) return setError("The end time has to be after the start time.");
    onSave({ ...d, title: d.title.trim(), category: d.type === "session" ? d.category : "" });
  }

  function shift(delta) {
    onShift(delta);
    setD((prev) => ({
      ...prev,
      start: fromMin(toMin(prev.start) + delta),
      end: fromMin(toMin(prev.end) + delta),
    }));
  }

  const currentDur = d.start && d.end ? Math.max(0, toMin(d.end) - toMin(d.start)) : 0;

  return (
    <div className="editor">
      <div className="formGrid">
        <Field label="Type">
          <select value={d.type} onChange={(e) => set("type", e.target.value)}>
            {BLOCK_TYPES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Title">
          <input
            autoFocus
            value={d.title}
            placeholder="e.g. Geometry: triangles and circles"
            onChange={(e) => set("title", e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
        </Field>
        {d.type === "session" && (
          <Field label="Section">
            <CategorySelect categories={categories} value={d.category} onChange={(v) => set("category", v)} />
          </Field>
        )}
        <Field label="Starts">
          <input type="time" value={d.start} onChange={(e) => set("start", e.target.value)} />
        </Field>
        <Field label="Ends">
          <input type="time" value={d.end} onChange={(e) => set("end", e.target.value)} />
        </Field>
        <Field label="Notes" className="wide">
          <input value={d.detail} placeholder="Anything worth remembering" onChange={(e) => set("detail", e.target.value)} />
        </Field>
      </div>

      <div className="shiftRow">
        <span className="muted small">Length:</span>
        {DUR_PRESETS.map((m) => (
          <button key={m} type="button" className={`chipBtn ${currentDur === m ? "on" : ""}`} onClick={() => setDuration(m)}>
            {m}m
          </button>
        ))}
      </div>

      {error && <p className="errorText">{error}</p>}

      <div className="btnRow">
        <button className="btn primary" onClick={submit}>
          {mode === "add" ? "Add to plan" : "Save"}
        </button>
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        {mode === "edit" && (
          <>
            <button className="btn" onClick={onDuplicate}>
              Duplicate
            </button>
            <button className="btn danger" onClick={onDelete}>
              Delete
            </button>
          </>
        )}
      </div>

      {mode === "edit" && (
        <div className="shiftRow">
          <span className="muted small">Shift this & later:</span>
          {[-15, -5, 5, 15].map((n) => (
            <button key={n} type="button" className="chipBtn" onClick={() => shift(n)}>
              {n > 0 ? `+${n}` : `−${Math.abs(n)}`}m
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function FeedbackForm({ block, onSave, onCancel }) {
  const fb = block.feedback || {};
  const [d, setD] = useState({
    status: block.status || "done",
    output: fb.output || "",
    nextStep: fb.nextStep || "",
    carryNextStep: false,
    energy: fb.energy || "medium",
    attempted: fb.attempted ?? "",
    correct: fb.correct ?? "",
  });
  const set = (key, value) => setD((prev) => ({ ...prev, [key]: value }));

  return (
    <div className="editor">
      <div className="formGrid">
        <Field label="How did it go?">
          <select value={d.status} onChange={(e) => set("status", e.target.value)}>
            <option value="done">Done</option>
            <option value="partial">Partial</option>
            <option value="missed">Missed</option>
          </select>
        </Field>
        <Field label="Energy">
          <select value={d.energy} onChange={(e) => set("energy", e.target.value)}>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </Field>
        <Field label="Questions attempted">
          <NumInput value={d.attempted} min={0} onChange={(v) => set("attempted", v)} />
        </Field>
        <Field label="Correct">
          <NumInput value={d.correct} min={0} onChange={(v) => set("correct", v)} />
        </Field>
        <Field label="What did you actually do?" className="wide">
          <textarea
            rows={2}
            value={d.output}
            placeholder="e.g. 2 RC passages, got stuck on inference questions"
            onChange={(e) => set("output", e.target.value)}
          />
        </Field>
        <Field label="Next step / Error log follow-up" className="wide">
          <input value={d.nextStep} placeholder="e.g. Redo the wrong ones tomorrow" onChange={(e) => set("nextStep", e.target.value)} />
        </Field>
        {d.nextStep.trim() && (
          <label className="wide" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
            <input type="checkbox" checked={d.carryNextStep} onChange={(e) => set("carryNextStep", e.target.checked)} />
            <span>Add this “Next step” as a task for tomorrow</span>
          </label>
        )}
      </div>
      <div className="btnRow">
        <button className="btn primary" onClick={() => onSave(d)}>
          Save
        </button>
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

// -- Calm, scannable block row (click to expand controls) ----------------------

function BlockRow({
  block,
  categories,
  settings,
  timeFmt,
  timeState,
  clash,
  expanded,
  editing,
  giving,
  H,
  onToggleExpand,
  onEdit,
  onFeedback,
  onClose,
  onTimer,
}) {
  const cat = block.type === "session" ? catInfo(categories, block.category) : null;
  const mins = blockMinutes(block);
  const fb = block.feedback;
  const mismatch = energyMismatch(block, categories, settings);

  function nudgeDuration(delta) {
    const nextEnd = Math.max(toMin(block.start) + 5, Math.min(1439, toMin(block.end) + delta));
    H.saveBlock(block.id, { end: fromMin(nextEnd) });
  }

  // Render non-study blocks (breaks, buffers, meals) as quiet lightweight dividers
  if (block.type !== "session" && !editing) {
    return (
      <li className={`tlItem dividerItem ${block.type} ${timeState}`}>
        <div className={`tlNode slimNode ${block.type}`} />
        <div className="blockDivider" onClick={() => onEdit(block.id)} title="Click to edit">
          <span className="dividerTime">{fmtTime(block.start, timeFmt)}</span>
          <span className="dividerTitle">
            {block.title} · {fmtDur(mins)}
          </span>
          <button
            className="miniBtn hoverReveal"
            onClick={(e) => {
              e.stopPropagation();
              H.deleteBlock(block.id);
            }}
            title="Remove"
          >
            ×
          </button>
        </div>
      </li>
    );
  }

  const isDone = block.status === "done";

  return (
    <li className={`tlItem ${timeState}`} style={cat ? { "--cat": cat.color } : undefined}>
      <div className={`tlNode ${block.type} ${timeState} ${block.status || ""}`} />
      <div className={`calmBlock ${timeState} ${block.status || ""} ${clash ? "clash" : ""}`}>
        <div className="calmRow" onClick={() => onToggleExpand(block.id)}>
          <div className="calmTime">
            <strong>{fmtTime(block.start, timeFmt)}</strong>
            <span>{fmtDur(mins)}</span>
          </div>

          <div className="calmMain">
            <div className="calmTitleLine">
              <span className="catDot" style={{ background: cat?.color || "var(--ink-2)" }} />
              <span className={`calmTitle ${isDone ? "done" : ""}`}>{block.title}</span>
              {timeState === "current" && <span className="nowTag">Now</span>}
              {block.status && block.status !== "done" && (
                <span className={`statusTag ${block.status}`}>{STATUS_LABEL[block.status]}</span>
              )}
              {clash && <span className="clashTag">Overlaps</span>}
              {mismatch && (
                <span className="mismatchTag" title={mismatch}>
                  Low energy
                </span>
              )}
            </div>
            {fb?.output && <p className="calmSub">{fb.output}</p>}
          </div>

          <button
            type="button"
            className={`doneCircle ${isDone ? "checked" : ""}`}
            aria-label={isDone ? "Mark not done" : "Mark done"}
            onClick={(e) => {
              e.stopPropagation();
              H.setStatus(block.id, isDone ? undefined : "done");
            }}
          >
            {isDone ? "✓" : ""}
          </button>
        </div>

        {expanded && !editing && !giving && (
          <div className="calmDrawer">
            <div className="btnRow" style={{ marginTop: 0 }}>
              <button className="miniBtn" onClick={() => onTimer(block)}>
                Timer
              </button>
              <button className="miniBtn" onClick={() => H.setStatus(block.id, "partial")}>
                Partial
              </button>
              <button className="miniBtn" onClick={() => H.setStatus(block.id, "missed")}>
                Missed
              </button>
              <button className="miniBtn" onClick={() => onFeedback(block.id)}>
                Note
              </button>
              <button className="miniBtn" onClick={() => nudgeDuration(-10)}>
                −10m
              </button>
              <button className="miniBtn" onClick={() => nudgeDuration(10)}>
                +10m
              </button>
              <button className="miniBtn" onClick={() => onEdit(block.id)}>
                Edit
              </button>
              <button className="miniBtn" onClick={() => H.deleteBlock(block.id)}>
                Delete
              </button>
            </div>
          </div>
        )}

        {editing && (
          <BlockEditor
            mode="edit"
            initial={block}
            categories={categories}
            onSave={(draft) => {
              H.saveBlock(block.id, draft);
              onClose();
            }}
            onCancel={onClose}
            onDelete={() => {
              H.deleteBlock(block.id);
              onClose();
            }}
            onDuplicate={() => {
              H.duplicateBlock(block.id);
              onClose();
            }}
            onShift={(delta) => H.shiftFrom(toMin(block.start), delta)}
          />
        )}

        {giving && (
          <FeedbackForm
            block={block}
            onSave={(draft) => {
              H.saveFeedback(block.id, draft);
              onClose();
            }}
            onCancel={onClose}
          />
        )}
      </div>
    </li>
  );
}

function NowStrip({ blocks, nowMinutes, timeFmt, categories, focusMode, onToggleFocus, onTimer, onQuickShift }) {
  const current = blocks.find((b) => toMin(b.start) <= nowMinutes && nowMinutes < toMin(b.end));
  const next = blocks.find((b) => toMin(b.start) > nowMinutes);
  const cat = current && current.type === "session" ? catInfo(categories, current.category) : null;

  return (
    <section className="nowStrip" style={cat ? { "--cat": cat.color } : undefined}>
      <div className="nowMain">
        <div>
          <div className="nowLabel">◆ Right now</div>
          <div className="nowTitle">{current ? current.title : "Open / Recharge"}</div>
          <div className="muted">
            {current
              ? `${fmtTime(current.start, timeFmt)} to ${fmtTime(current.end, timeFmt)} · ${toMin(current.end) - nowMinutes} min left`
              : "Free time. Unplug or add a block below."}
          </div>
        </div>
        <div className="btnRow" style={{ marginTop: 0 }}>
          <button className="btn" onClick={onToggleFocus}>
            {focusMode ? "Exit focus" : "Focus mode"}
          </button>
          {(current || next) && (
            <button className="btn" onClick={() => onQuickShift(15)} title="Shift upcoming blocks by +15 min">
              +15m shift
            </button>
          )}
          {current && (
            <button className="btn primary" onClick={() => onTimer(current)}>
              Start timer
            </button>
          )}
        </div>
      </div>
      {next && (
        <div className="nowNext">
          Next: {fmtTime(next.start, timeFmt)} · {next.title}
        </div>
      )}
    </section>
  );
}

function PlanToolbar({ isToday, nowMinutes, dayStart, blocks, settings, H, canUndo }) {
  const [shiftFrom, setShiftFrom] = useState("");
  const [shiftBy, setShiftBy] = useState(15);
  const [copyTo, setCopyTo] = useState("");

  const fromValue = shiftFrom || (isToday ? fromMin(nowMinutes) : dayStart);
  const health = useMemo(() => dayHealthStats(blocks, settings), [blocks, settings]);

  return (
    <div className="toolbar">
      <div className="toolbarRow">
        <div className="btnRow" style={{ marginTop: 0 }}>
          <button className="btn" onClick={H.lightDay} title="Trim remaining unlogged sessions to just the next 3">
            Light day (3 left)
          </button>
          <button className="btn" onClick={H.undo} disabled={!canUndo}>
            Undo
          </button>
          <details className="moreMenu">
            <summary className="btn">More</summary>
            <div className="moreBody">
              <div className="moreGroup">
                <strong>Running early or late?</strong>
                <div className="inlineFields">
                  <Field label="From">
                    <input type="time" value={fromValue} onChange={(e) => setShiftFrom(e.target.value)} />
                  </Field>
                  <Field label="By (min)">
                    <NumInput value={shiftBy} min={-600} max={600} onChange={setShiftBy} />
                  </Field>
                  <button className="btn" onClick={() => H.shiftFrom(toMin(fromValue), Number(shiftBy) || 0)}>
                    Shift
                  </button>
                </div>
              </div>
              <div className="moreGroup">
                <strong>Copy this day's plan</strong>
                <div className="inlineFields">
                  <Field label="To date">
                    <input type="date" value={copyTo} onChange={(e) => setCopyTo(e.target.value)} />
                  </Field>
                  <button className="btn" disabled={!copyTo} onClick={() => H.copyTo(copyTo)}>
                    Copy
                  </button>
                </div>
              </div>
              <div className="moreGroup">
                <strong>Start over</strong>
                <div className="btnRow">
                  <button className="btn" onClick={H.regenerate}>
                    Rebuild from template
                  </button>
                  <button className="btn danger" onClick={H.clearDay}>
                    Clear day
                  </button>
                </div>
              </div>
            </div>
          </details>
        </div>

        <div className={`healthInline ${health.status}`}>
          <span>
            <strong>{health.breathingPct}% flex</strong> · {fmtDur(health.restMins)} rest
          </span>
          {health.breathingPct < 20 && (
            <button className="miniBtn" onClick={H.addQuickBuffer}>
              + {settings.bufferMins || 30}m buffer
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function TaskPanel({ date, tasks, blocks, draft, categories, H }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ category: categories[0]?.id || "", title: "", priority: "important", sessions: 1 });

  function save() {
    if (!form.title.trim()) return;
    H.addTask({ ...form, title: form.title.trim(), date });
    setForm({ ...form, title: "", sessions: 1 });
    setOpen(false);
  }

  return (
    <details className="panel sideAccordion" open={tasks.length > 0}>
      <summary className="accordionHead">
        <h2>Tasks {tasks.length > 0 ? `(${tasks.length})` : ""}</h2>
      </summary>
      <div className="accordionBody">
        <button className="linkBtn" onClick={() => setOpen((v) => !v)}>
          {open ? "Close" : "+ Add task"}
        </button>
        {open && (
          <div className="editor">
            <div className="formGrid">
              <Field label="Section">
                <CategorySelect categories={categories} value={form.category} onChange={(v) => setForm({ ...form, category: v })} />
              </Field>
              <Field label="Task">
                <input value={form.title} placeholder="e.g. Percentages: 30 timed Qs" onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </Field>
              <Field label="Priority">
                <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                  {PRIORITIES.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Sessions">
                <NumInput value={form.sessions} min={1} max={12} onChange={(v) => setForm({ ...form, sessions: v })} />
              </Field>
            </div>
            <div className="btnRow">
              <button className="btn primary" onClick={save}>
                Save
              </button>
              <button className="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {tasks.length > 0 && (
          <ul className="plainList">
            {tasks.map((task) => {
              const placed = blocks.some((b) => b.taskId === task.id);
              return (
                <li key={task.id} className="listItem">
                  <div>
                    <strong>{task.title}</strong>
                    <span className="muted">
                      {catInfo(categories, task.category).label} · {task.sessions}s{placed ? " · in plan" : ""}
                    </span>
                  </div>
                  <div className="miniRow">
                    {!placed && !draft && (
                      <button className="miniBtn" onClick={() => H.placeTask(task)}>
                        Put in plan
                      </button>
                    )}
                    <button className="miniBtn" onClick={() => H.deleteTask(task.id)}>
                      ×
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </details>
  );
}

function GoalsPanel({ milestones, blocks, draft, categories, H }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    category: categories[0]?.id || "",
    title: "",
    dueDate: addDays(todayStr(), 7),
    priority: "important",
    sessions: 3,
    notes: "",
  });

  function save() {
    if (!form.title.trim()) return;
    H.addMilestone({ ...form, title: form.title.trim() });
    setForm({ ...form, title: "", notes: "" });
    setOpen(false);
  }

  const sorted = useMemo(() => [...milestones].sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1)), [milestones]);

  return (
    <details className="panel sideAccordion">
      <summary className="accordionHead">
        <h2>Goals {sorted.length > 0 ? `(${sorted.length})` : ""}</h2>
      </summary>
      <div className="accordionBody">
        <button className="linkBtn" onClick={() => setOpen((v) => !v)}>
          {open ? "Close" : "+ Add goal"}
        </button>
        {open && (
          <div className="editor">
            <div className="formGrid">
              <Field label="Section">
                <CategorySelect categories={categories} value={form.category} onChange={(v) => setForm({ ...form, category: v })} />
              </Field>
              <Field label="Goal">
                <input value={form.title} placeholder="e.g. Finish Arithmetic" onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </Field>
              <Field label="Due date">
                <input type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />
              </Field>
              <Field label="Sessions">
                <NumInput value={form.sessions} min={1} max={60} onChange={(v) => setForm({ ...form, sessions: v })} />
              </Field>
            </div>
            <div className="btnRow">
              <button className="btn primary" onClick={save}>
                Save
              </button>
              <button className="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {sorted.length > 0 && (
          <ul className="plainList">
            {sorted.map((m) => {
              const left = diffDays(todayStr(), m.dueDate);
              const tone = left < 0 ? "late" : left <= 3 ? "soon" : "";
              const placed = blocks.some((b) => b.taskId === `ms-${m.id}`);
              return (
                <li key={m.id} className="listItem">
                  <div>
                    <strong>{m.title}</strong>
                    <span className="muted">
                      {catInfo(categories, m.category).label} · due {shortDate(m.dueDate)}{" "}
                      <span className={`dueTag ${tone}`}>
                        {left < 0 ? "overdue" : left === 0 ? "today" : left === 1 ? "tomorrow" : `in ${left}d`}
                      </span>
                    </span>
                  </div>
                  <div className="miniRow">
                    {!placed && !draft && (
                      <button
                        className="miniBtn"
                        onClick={() =>
                          H.placeTask({
                            id: `ms-${m.id}`,
                            category: m.category,
                            title: `Goal: ${m.title}`,
                            detail: `Due ${m.dueDate}.`,
                          })
                        }
                      >
                        Put in plan
                      </button>
                    )}
                    <button className="miniBtn" onClick={() => H.deleteMilestone(m.id)}>
                      ×
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </details>
  );
}

function DisruptionPanel({ categories, H }) {
  const [form, setForm] = useState({
    title: "",
    minutes: 60,
    reason: DISRUPTION_REASONS[0],
    affected: categories[0]?.id || "",
    action: "drop",
    note: "",
  });

  function save() {
    if (!form.title.trim()) return;
    H.addDisruption({ ...form, title: form.title.trim() });
    setForm({ ...form, title: "", note: "" });
  }

  return (
    <details className="panel sideAccordion">
      <summary className="accordionHead">
        <h2>Something came up?</h2>
      </summary>
      <div className="accordionBody">
        <div className="editor" style={{ marginTop: 8 }}>
          <div className="formGrid">
            <Field label="What happened?" className="wide">
              <input value={form.title} placeholder="e.g. Relatives visited" onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </Field>
            <Field label="Time lost (min)">
              <NumInput value={form.minutes} min={0} max={1440} onChange={(v) => setForm({ ...form, minutes: v })} />
            </Field>
            <Field label="What now?">
              <select value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>
                <option value="drop">Let it go (protect tomorrow)</option>
                <option value="recover">Add 1 make-up session tomorrow</option>
                <option value="reduce">Reduce</option>
              </select>
            </Field>
          </div>
          <div className="btnRow">
            <button className="btn primary" onClick={save}>
              Save
            </button>
          </div>
        </div>
      </div>
    </details>
  );
}

function OutcomesPanel({ outcomes, H }) {
  const [text, setText] = useState("");
  const canAdd = outcomes.length < 3;

  function submit(e) {
    e.preventDefault();
    if (!text.trim() || !canAdd) return;
    H.addOutcome(text.trim());
    setText("");
  }

  return (
    <section className="panel outcomesPanel">
      <div className="panelHead">
        <h2>Today’s Top 3 Outcomes</h2>
        <span className="muted small">
          {outcomes.filter((o) => o.done).length}/{outcomes.length} done
        </span>
      </div>

      {outcomes.length > 0 && (
        <ul className="outcomeList">
          {outcomes.map((o) => (
            <li key={o.id} className={`outcomeItem ${o.done ? "done" : ""}`}>
              <label>
                <input type="checkbox" checked={o.done} onChange={() => H.toggleOutcome(o.id)} />
                <span>{o.text}</span>
              </label>
              <button className="miniBtn" onClick={() => H.deleteOutcome(o.id)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      {canAdd && (
        <form className="outcomeForm" onSubmit={submit}>
          <input
            value={text}
            placeholder={`Outcome ${outcomes.length + 1} of 3 (what moves the needle today?)`}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="btn primary" type="submit" disabled={!text.trim()}>
            Add
          </button>
        </form>
      )}
    </section>
  );
}

export default function DayView({
  date,
  state,
  blocks,
  draft,
  isToday,
  now,
  focusMode,
  onToggleFocus,
  H,
  canUndo,
  timerApi,
  pendingFeedback,
  onPendingHandled,
  children,
}) {
  const { categories, settings } = state;
  const [expandedId, setExpandedId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [feedbackId, setFeedbackId] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showEarlier, setShowEarlier] = useState(false);

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const clashes = useMemo(() => findOverlaps(blocks), [blocks]);
  const dayTasks = useMemo(() => state.tasks.filter((t) => t.date === date), [state.tasks, date]);

  useEffect(() => {
    setExpandedId(null);
    setEditingId(null);
    setFeedbackId(null);
    setShowAdd(false);
    setShowEarlier(false);
  }, [date]);

  useEffect(() => {
    if (pendingFeedback && blocks.some((b) => b.id === pendingFeedback)) {
      setFeedbackId(pendingFeedback);
      setEditingId(null);
      onPendingHandled();
    }
  }, [pendingFeedback, blocks, onPendingHandled]);

  function startTimerFor(block) {
    const total = blockMinutes(block);
    const isCurrent = isToday && toMin(block.start) <= nowMinutes && nowMinutes < toMin(block.end);
    const minutes = isCurrent ? Math.max(1, toMin(block.end) - nowMinutes) : total || settings.sessionMins;
    const cat = block.type === "session" ? catInfo(categories, block.category) : null;
    timerApi.begin(minutes, {
      date,
      itemId: block.type === "session" ? block.id : null,
      label: block.title,
      color: cat?.color || null,
    });
  }

  const lastEndMin = blocks.length ? toMin(blocks[blocks.length - 1].end) : toMin(settings.dayStart);

  const { earlierBlocks, activeBlocks } = useMemo(() => {
    if (!isToday) return { earlierBlocks: [], activeBlocks: blocks };
    const earlier = [];
    const active = [];
    blocks.forEach((b) => {
      const isPast = nowMinutes >= toMin(b.end);
      if (isPast || b.status === "done") earlier.push(b);
      else active.push(b);
    });
    return { earlierBlocks: earlier, activeBlocks: active };
  }, [blocks, isToday, nowMinutes]);

  const visibleBlocks = showEarlier ? blocks : activeBlocks;

  return (
    <div className="dayLayout">
      {isToday && (
        <NowStrip
          blocks={blocks}
          nowMinutes={nowMinutes}
          timeFmt={settings.timeFormat}
          categories={categories}
          focusMode={focusMode}
          onToggleFocus={onToggleFocus}
          onTimer={startTimerFor}
          onQuickShift={(delta) => H.shiftFrom(nowMinutes, delta)}
        />
      )}

      <OutcomesPanel outcomes={state.outcomes?.[date] || []} H={H} />

      {focusMode ? (
        <div className="focusStack">{children}</div>
      ) : (
        <div className="dayGrid">
          <div className="dayMain">
            <section className="panel planPanel">
              <QuickAddBar
                blocks={blocks}
                categories={categories}
                settings={settings}
                defaultStartMin={lastEndMin}
                defaultDur={settings.sessionMins || 40}
                timeFmt={settings.timeFormat}
                onQuickAdd={H.addBlock}
                onReplaceBlocks={H.replaceBlocks}
                showAdd={showAdd}
                onOpenFull={() => {
                  setShowAdd((v) => !v);
                  setEditingId(null);
                  setFeedbackId(null);
                }}
              />

              <PlanToolbar
                isToday={isToday}
                nowMinutes={nowMinutes}
                dayStart={settings.dayStart}
                blocks={blocks}
                settings={settings}
                H={H}
                canUndo={canUndo}
              />

              {showAdd && (
                <BlockEditor
                  mode="add"
                  categories={categories}
                  initial={{
                    start: fromMin(lastEndMin),
                    end: fromMin(Math.min(1439, lastEndMin + (settings.sessionMins || 40))),
                  }}
                  onSave={(draftBlock) => {
                    H.addBlock(draftBlock);
                    setShowAdd(false);
                  }}
                  onCancel={() => setShowAdd(false)}
                />
              )}

              {earlierBlocks.length > 0 && (
                <button className="earlierToggle" onClick={() => setShowEarlier((v) => !v)}>
                  {showEarlier ? `Hide earlier (${earlierBlocks.length})` : `Show earlier & done (${earlierBlocks.length})`}
                </button>
              )}

              {visibleBlocks.length === 0 ? (
                <p className="emptyPlan">
                  {earlierBlocks.length > 0
                    ? "Everything scheduled for today is done. Rest up."
                    : "Nothing planned yet. Type, speak, or use More → Rebuild from template."}
                </p>
              ) : (
                <ol className="planTimeline">
                  {visibleBlocks.map((block) => {
                    let timeState = "day";
                    if (isToday) {
                      if (nowMinutes >= toMin(block.end)) timeState = "past";
                      else if (nowMinutes >= toMin(block.start)) timeState = "current";
                      else timeState = "upcoming";
                    }
                    return (
                      <BlockRow
                        key={block.id}
                        block={block}
                        categories={categories}
                        settings={settings}
                        timeFmt={settings.timeFormat}
                        timeState={timeState}
                        clash={clashes.has(block.id)}
                        expanded={expandedId === block.id}
                        editing={editingId === block.id}
                        giving={feedbackId === block.id}
                        H={H}
                        onToggleExpand={(id) => setExpandedId((prev) => (prev === id ? null : id))}
                        onEdit={(id) => {
                          setEditingId(id);
                          setFeedbackId(null);
                          setShowAdd(false);
                        }}
                        onFeedback={(id) => {
                          setFeedbackId(id);
                          setEditingId(null);
                          setShowAdd(false);
                        }}
                        onClose={() => {
                          setEditingId(null);
                          setFeedbackId(null);
                        }}
                        onTimer={startTimerFor}
                      />
                    );
                  })}
                </ol>
              )}
            </section>
          </div>

          <aside className="daySide">
            {children}
            <TaskPanel date={date} tasks={dayTasks} blocks={blocks} draft={draft} categories={categories} H={H} />
            <GoalsPanel milestones={state.milestones} blocks={blocks} draft={draft} categories={categories} H={H} />
            <DisruptionPanel categories={categories} H={H} />
          </aside>
        </div>
      )}
    </div>
  );
}
