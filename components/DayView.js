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

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// -- Quick-Add + Direct Gemini Voice + AI Preview ------------------------------

function QuickAddBar({
  blocks,
  categories,
  settings,
  nowMinutes,
  defaultStartMin,
  defaultDur,
  timeFmt,
  onQuickAdd,
  onReplaceBlocks,
  onOpenFull,
  showAdd,
}) {
  const [input, setInput] = useState("");
  const [recording, setRecording] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiPreview, setAiPreview] = useState(null); // { blocks, summary, transcript }
  const [hintMsg, setHintMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const inputRef = useRef(null);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);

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
    setHintMsg("");
  }

  async function requestAiReplan({ instruction = "", audioBase64 = null, audioMimeType = null }) {
    setAiBusy(true);
    setErrorMsg("");
    setHintMsg("");
    setAiPreview(null);
    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "replan",
          instruction,
          audioBase64,
          audioMimeType,
          blocks,
          categories,
          settings,
          currentTime: fromMin(nowMinutes),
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

      setAiPreview({
        blocks: cleaned,
        summary: data.summary || "Proposed schedule update ready.",
        transcript: data.transcript || "",
      });
    } catch (e) {
      setErrorMsg(e.message);
    } finally {
      setAiBusy(false);
    }
  }

  function handleAiClick() {
    if (aiBusy) return;
    if (!input.trim()) {
      setHintMsg("Type what changed (e.g. “Woke up late, push Quant to 5pm”) or tap 🎙️ Voice, then click ✨ AI Re-plan.");
      inputRef.current?.focus();
      return;
    }
    requestAiReplan({ instruction: input.trim() });
  }

  async function toggleVoice() {
    if (aiBusy) return;

    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setErrorMsg("Microphone recording is not available in this browser.");
      return;
    }

    setErrorMsg("");
    setHintMsg("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (blob.size < 200) {
          setErrorMsg("Recording was too short. Try holding for a couple of seconds.");
          return;
        }
        const audioBase64 = await blobToBase64(blob);
        requestAiReplan({ audioBase64, audioMimeType: blob.type || "audio/webm" });
      };

      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (e) {
      setRecording(false);
      setErrorMsg(
        e.name === "NotAllowedError"
          ? "Microphone permission was denied. Allow mic access in your browser bar."
          : `Could not start microphone: ${e.message}`
      );
    }
  }

  function applyPreview() {
    if (!aiPreview) return;
    onReplaceBlocks(aiPreview.blocks);
    setAiPreview(null);
    setInput("");
    setHintMsg("Schedule updated. Use Undo if you want to revert.");
  }

  const previewCat = parsed?.type === "session" ? catInfo(categories, parsed.category) : null;

  return (
    <div className="quickAddWrap">
      <form className="quickAdd" onSubmit={submit}>
        <input
          ref={inputRef}
          value={input}
          placeholder={
            recording
              ? "Recording voice… tap ● Stop when done"
              : "Type or speak: “3pm 45m QA” or “Woke up late, make today light”"
          }
          onChange={(e) => {
            setInput(e.target.value);
            if (hintMsg) setHintMsg("");
          }}
        />
        <button
          type="button"
          className={`btn micBtn ${recording ? "listening" : ""}`}
          onClick={toggleVoice}
          disabled={aiBusy}
        >
          {recording ? "● Stop" : "🎙️ Voice"}
        </button>
        <button type="button" className="btn" onClick={handleAiClick} disabled={aiBusy || recording}>
          {aiBusy ? "Thinking…" : "✨ AI Re-plan"}
        </button>
        <button className="btn primary" type="submit" disabled={!parsed || aiBusy || recording}>
          Add
        </button>
        <button type="button" className="btn" onClick={onOpenFull}>
          {showAdd ? "Close form" : "Full form"}
        </button>
      </form>

      {parsed && !aiBusy && !aiPreview && (
        <div className="quickPreview">
          <span>
            Quick add → <strong>{fmtTime(parsed.start, timeFmt)}</strong>–{fmtTime(parsed.end, timeFmt)} (
            {fmtDur(blockMinutes(parsed))})
          </span>
          {previewCat ? <CatChip cat={previewCat} /> : <span className="muted">· {parsed.type}</span>}
          <span>· {parsed.title}</span>
        </div>
      )}

      {aiPreview && (
        <div className="aiPreviewCard">
          <div className="aiPreviewHead">
            <strong>✨ AI Proposal</strong>
            <div className="btnRow" style={{ marginTop: 0 }}>
              <button type="button" className="btn primary" onClick={applyPreview}>
                Apply changes
              </button>
              <button type="button" className="btn" onClick={() => setAiPreview(null)}>
                Discard
              </button>
            </div>
          </div>
          {aiPreview.transcript && (
            <p className="muted small">
              Heard: “{aiPreview.transcript}”
            </p>
          )}
          <p className="aiSummary">{aiPreview.summary}</p>
          <ul className="aiPreviewList">
            {aiPreview.blocks.map((b) => (
              <li key={b.id}>
                <span>
                  {fmtTime(b.start, timeFmt)}–{fmtTime(b.end, timeFmt)}
                </span>
                <strong>{b.title}</strong>
                {b.status && <span className={`statusTag ${b.status}`}>{b.status}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {hintMsg && (
        <p className="muted small" style={{ marginTop: 6 }}>
          {hintMsg}
        </p>
      )}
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
  const [customShift, setCustomShift] = useState("");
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
    if (!delta) return;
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
          {[-30, -15, 15, 30, 60].map((n) => (
            <button key={n} type="button" className="chipBtn" onClick={() => shift(n)}>
              {n > 0 ? `+${n}` : `−${Math.abs(n)}`}m
            </button>
          ))}
          <input
            type="number"
            className="customShiftInput"
            placeholder="± min"
            value={customShift}
            onChange={(e) => setCustomShift(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && Number(customShift)) {
                e.preventDefault();
                shift(Number(customShift));
                setCustomShift("");
              }
            }}
          />
          <button
            type="button"
            className="chipBtn"
            disabled={!Number(customShift)}
            onClick={() => {
              shift(Number(customShift));
              setCustomShift("");
            }}
          >
            Go
          </button>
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

function BlockRow({
  block,
  categories,
  settings,
  timeFmt,
  timeState,
  isToday,
  clash,
  editing,
  giving,
  H,
  onStartNow,
  onEdit,
  onFeedback,
  onClose,
  onTimer,
}) {
  const cat = block.type === "session" ? catInfo(categories, block.category) : null;
  const mins = blockMinutes(block);
  const fb = block.feedback;
  const mismatch = energyMismatch(block, categories, settings);

  if (block.type !== "session" && !editing) {
    return (
      <li className={`tlItem dividerItem ${block.type} ${timeState}`}>
        <div className={`tlNode slimNode ${block.type}`} />
        <div className="blockDivider">
          <span className="dividerTime">{fmtTime(block.start, timeFmt)}</span>
          <span className="dividerTitle">
            {block.title} · {fmtDur(mins)}
          </span>
          <button className="miniBtn" onClick={() => onEdit(block.id)}>
            Edit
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
        <div className="calmRowVisible">
          <div className="calmTime">
            <strong>{fmtTime(block.start, timeFmt)}</strong>
            <span>{fmtDur(mins)}</span>
          </div>

          <div className="calmMain">
            <div className="calmTitleLine">
              <span className="catDot" style={{ background: cat?.color || "var(--ink-2)" }} />
              <span className={`calmTitle ${isDone ? "done" : ""}`}>{block.title}</span>
              {timeState === "current" && <span className="nowTag">Now</span>}
              {clash && <span className="clashTag">Overlaps</span>}
              {mismatch && (
                <span className="mismatchTag" title={mismatch}>
                  Low energy
                </span>
              )}
            </div>
            {fb?.output && <p className="calmSub">{fb.output}</p>}
          </div>

          <div className="blockActions">
            <div className="segmented" role="group" aria-label="Log this session">
              {["done", "partial", "missed"].map((s) => (
                <button
                  key={s}
                  aria-pressed={block.status === s}
                  className={block.status === s ? `on ${s}` : ""}
                  onClick={() => H.setStatus(block.id, block.status === s ? undefined : s)}
                >
                  {STATUS_LABEL[s]}
                </button>
              ))}
            </div>
            <div className="miniRow">
              {isToday && timeState === "upcoming" && !block.status && (
                <button className="miniBtn" onClick={() => onStartNow(block)} title="Pull this block to right now">
                  Start now
                </button>
              )}
              <button className="miniBtn" onClick={() => onTimer(block)}>
                Timer
              </button>
              <button className="miniBtn" onClick={() => onFeedback(block.id)}>
                Note
              </button>
              <button className="miniBtn" onClick={() => onEdit(block.id)}>
                Edit
              </button>
            </div>
          </div>
        </div>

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
  const [customMins, setCustomMins] = useState("");
  const current = blocks.find((b) => toMin(b.start) <= nowMinutes && nowMinutes < toMin(b.end));
  const next = blocks.find((b) => toMin(b.start) > nowMinutes);
  const cat = current && current.type === "session" ? catInfo(categories, current.category) : null;

  function applyCustom(e) {
    e.preventDefault();
    const n = Number(customMins);
    if (!n) return;
    onQuickShift(n);
    setCustomMins("");
  }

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
          {current && (
            <button className="btn primary" onClick={() => onTimer(current)}>
              Start timer
            </button>
          )}
        </div>
      </div>

      {(current || next) && (
        <div className="nowShiftBar">
          <span className="muted small">Shift rest of day:</span>
          {[-15, 15, 30, 60].map((m) => (
            <button key={m} type="button" className="chipBtn" onClick={() => onQuickShift(m)}>
              {m > 0 ? (m === 60 ? "+1h" : `+${m}m`) : `−${Math.abs(m)}m`}
            </button>
          ))}
          <form className="customShiftForm" onSubmit={applyCustom}>
            <input
              type="number"
              className="customShiftInput"
              placeholder="± min"
              aria-label="Custom shift minutes"
              value={customMins}
              onChange={(e) => setCustomMins(e.target.value)}
            />
            <button type="submit" className="chipBtn" disabled={!Number(customMins)}>
              Shift
            </button>
          </form>
        </div>
      )}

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
                <strong>Shift from a specific time</strong>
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
                      Delete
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
                      Delete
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
                Remove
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
  const [editingId, setEditingId] = useState(null);
  const [feedbackId, setFeedbackId] = useState(null);
  const [showAdd, setShowAdd] = useState(false);

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const clashes = useMemo(() => findOverlaps(blocks), [blocks]);
  const dayTasks = useMemo(() => state.tasks.filter((t) => t.date === date), [state.tasks, date]);

  useEffect(() => {
    setEditingId(null);
    setFeedbackId(null);
    setShowAdd(false);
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

  // Pull an upcoming block to right now and nudge any overlapping unlogged blocks after it
  function handleStartNow(target) {
    const dur = blockMinutes(target) || settings.sessionMins || 40;
    const newStart = nowMinutes;
    const newEnd = Math.min(1439, newStart + dur);

    let cursor = newEnd;
    const updated = blocks.map((b) => {
      if (b.id === target.id) {
        return { ...b, start: fromMin(newStart), end: fromMin(newEnd) };
      }
      if (b.status || b.type === "meal" || b.type === "fixed") return b;
      const s = toMin(b.start);
      const e = toMin(b.end);
      if (e > newStart && s < cursor) {
        const len = Math.max(5, e - s);
        const shiftedStart = cursor;
        const shiftedEnd = Math.min(1439, shiftedStart + len);
        cursor = shiftedEnd;
        return { ...b, start: fromMin(shiftedStart), end: fromMin(shiftedEnd) };
      }
      return b;
    });

    H.replaceBlocks(updated);
  }

  const lastEndMin = blocks.length ? toMin(blocks[blocks.length - 1].end) : toMin(settings.dayStart);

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
                nowMinutes={nowMinutes}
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

              {blocks.length === 0 ? (
                <p className="emptyPlan">
                  Nothing planned yet. Type, speak, or use More → Rebuild from template.
                </p>
              ) : (
                <ol className="planTimeline">
                  {blocks.map((block) => {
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
                        isToday={isToday}
                        clash={clashes.has(block.id)}
                        editing={editingId === block.id}
                        giving={feedbackId === block.id}
                        H={H}
                        onStartNow={handleStartNow}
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
