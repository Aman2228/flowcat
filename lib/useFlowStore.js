"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { STORAGE_KEY, makeDefaultState } from "./data";
import { supabase, supabaseEnabled } from "./supabase";
import { describeError, runConnectionTest, TABLE, ROW_ID } from "./syncDiag";
import { uid } from "./time";

const META_KEY = "flow_cat_sync_meta_v1";
const DEVICE_KEY = "flow_cat_device_id";
const BACKUP_KEY = "flow_cat_backup_before_sync";
const PUSH_DELAY = 800;
const FETCH_TIMEOUT = 12000;

const isArr = (v) => (Array.isArray(v) ? v : []);

export function normalizeState(raw) {
  const base = makeDefaultState();
  if (!raw || typeof raw !== "object") return base;
  const baseEnergy = Object.fromEntries(base.categories.map((c) => [c.id, c.energy]));
  const categories =
    Array.isArray(raw.categories) && raw.categories.length
      ? raw.categories.map((c) => ({ ...c, energy: c.energy || baseEnergy[c.id] || "steady" }))
      : base.categories;

  return {
    ...base,
    settings: { ...base.settings, ...(raw.settings || {}) },
    categories,
    events: Array.isArray(raw.events) ? raw.events : base.events,
    patterns: { ...base.patterns, ...(raw.patterns || {}) },
    plans: raw.plans && typeof raw.plans === "object" ? raw.plans : {},
    outcomes: raw.outcomes && typeof raw.outcomes === "object" ? raw.outcomes : {},
    tasks: isArr(raw.tasks),
    milestones: isArr(raw.milestones),
    mocks: isArr(raw.mocks),
    disruptions: isArr(raw.disruptions),
    logs: isArr(raw.logs),
    logTags: Array.isArray(raw.logTags) && raw.logTags.length ? raw.logTags : base.logTags,
  };
}

function readJSON(key) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.error(`Could not read ${key}:`, e);
    return null;
  }
}

function writeJSON(key, value) {
  window.localStorage.setItem(key, JSON.stringify(value));
}

function getDeviceId() {
  try {
    let id = window.localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = uid("dev");
      window.localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return uid("dev");
  }
}

function isPristine(raw) {
  return !raw || JSON.stringify(normalizeState(raw)) === JSON.stringify(makeDefaultState());
}

async function fetchRow() {
  const request = supabase.from(TABLE).select("data, updated_at, device_id").eq("id", ROW_ID).maybeSingle();
  const timeout = new Promise((resolve) =>
    setTimeout(() => resolve({ error: { code: "TIMEOUT", message: "timeout" } }), FETCH_TIMEOUT)
  );
  const { data, error } = await Promise.race([request, timeout]);
  return { row: data ?? null, error: error || null };
}

export function useFlowStore() {
  const [state, setState] = useState(null);
  const [saveError, setSaveError] = useState(false);
  const [syncStatus, setSyncStatus] = useState(supabaseEnabled ? "idle" : "local");
  const [syncError, setSyncError] = useState(null);

  const ready = useRef(false);
  const skipPush = useRef(false);
  const latest = useRef(null);
  const changeSeq = useRef(0);
  const pushTimer = useRef(null);
  const syncedAt = useRef(null);
  const dirty = useRef(false);
  const serverChecked = useRef(false);
  const loadToken = useRef(0);
  const deviceId = useRef("");

  const saveMeta = useCallback(() => {
    try {
      writeJSON(META_KEY, { syncedAt: syncedAt.current, dirty: dirty.current });
    } catch {
      /* best effort */
    }
  }, []);

  const flush = useCallback(async () => {
    clearTimeout(pushTimer.current);
    const data = latest.current;
    if (!supabaseEnabled || !data || !dirty.current) return;
    if (!serverChecked.current) return setSyncStatus("offline");

    const seq = changeSeq.current;
    setSyncStatus("syncing");
    const { data: row, error } = await supabase
      .from(TABLE)
      .upsert({ id: ROW_ID, data, device_id: deviceId.current }, { onConflict: "id" })
      .select("updated_at")
      .single();

    if (error) {
      setSyncError(describeError(error));
      setSyncStatus("offline");
      return;
    }
    setSyncError(null);
    syncedAt.current = row.updated_at;
    if (seq === changeSeq.current) {
      dirty.current = false;
      setSyncStatus("synced");
    }
    saveMeta();
  }, [saveMeta]);

  const schedulePush = useCallback(() => {
    clearTimeout(pushTimer.current);
    setSyncStatus("syncing");
    pushTimer.current = setTimeout(flush, PUSH_DELAY);
  }, [flush]);

  const loadFromServer = useCallback(async () => {
    const token = ++loadToken.current;
    setSyncStatus("syncing");
    const meta = readJSON(META_KEY) || {};
    const { row, error } = await fetchRow();
    if (token !== loadToken.current) return;

    const local = latest.current ?? readJSON(STORAGE_KEY);
    let next = normalizeState(local);
    let pushNeeded = false;

    if (error) {
      setSyncError(describeError(error));
      dirty.current = dirty.current || !!meta.dirty;
      syncedAt.current = meta.syncedAt ?? syncedAt.current;
      serverChecked.current = Boolean(syncedAt.current);
      pushNeeded = dirty.current;
      setSyncStatus("offline");
    } else if (!row) {
      setSyncError(null);
      serverChecked.current = true;
      dirty.current = false;
      syncedAt.current = null;
      pushNeeded = true;
    } else if (meta.dirty && meta.syncedAt && meta.syncedAt === row.updated_at) {
      setSyncError(null);
      serverChecked.current = true;
      dirty.current = false;
      syncedAt.current = row.updated_at;
      pushNeeded = true;
    } else {
      if (!isPristine(local) && (meta.dirty || !meta.syncedAt)) {
        try {
          writeJSON(BACKUP_KEY, local);
        } catch {
          /* storage full */
        }
      }
      setSyncError(null);
      next = normalizeState(row.data);
      serverChecked.current = true;
      dirty.current = false;
      syncedAt.current = row.updated_at;
      setSyncStatus("synced");
    }

    skipPush.current = !pushNeeded;
    ready.current = true;
    saveMeta();
    setState(next);
  }, [saveMeta]);

  const pull = useCallback(async () => {
    if (!supabaseEnabled || !ready.current) return;
    if (!serverChecked.current) return loadFromServer();
    if (dirty.current) return flush();

    const { row, error } = await fetchRow();
    if (error) {
      setSyncError(describeError(error));
      return setSyncStatus("offline");
    }
    setSyncError(null);
    if (!row || row.updated_at === syncedAt.current || dirty.current) {
      setSyncStatus("synced");
      return;
    }

    skipPush.current = true;
    syncedAt.current = row.updated_at;
    saveMeta();
    setState(normalizeState(row.data));
    setSyncStatus("synced");
  }, [flush, loadFromServer, saveMeta]);

  const forceUpload = useCallback(async () => {
    if (!supabaseEnabled || !latest.current) return { message: "Sync is not enabled." };
    setSyncStatus("syncing");
    const { data: row, error } = await supabase
      .from(TABLE)
      .upsert({ id: ROW_ID, data: latest.current, device_id: deviceId.current }, { onConflict: "id" })
      .select("updated_at")
      .single();
    if (error) {
      const d = describeError(error);
      setSyncError(d);
      setSyncStatus("offline");
      return { message: `Upload failed: ${d.message}` };
    }
    setSyncError(null);
    serverChecked.current = true;
    dirty.current = false;
    syncedAt.current = row.updated_at;
    saveMeta();
    setSyncStatus("synced");
    return { message: "Uploaded this device's plan to the server." };
  }, [saveMeta]);

  const forceDownload = useCallback(async () => {
    if (!supabaseEnabled) return { message: "Sync is not enabled." };
    setSyncStatus("syncing");
    const { row, error } = await fetchRow();
    if (error) {
      const d = describeError(error);
      setSyncError(d);
      setSyncStatus("offline");
      return { message: `Download failed: ${d.message}` };
    }
    if (!row) return { message: "No saved plan found on the server yet." };
    try {
      if (latest.current) writeJSON(BACKUP_KEY, latest.current);
    } catch {
      /* ignore */
    }
    setSyncError(null);
    serverChecked.current = true;
    dirty.current = false;
    syncedAt.current = row.updated_at;
    skipPush.current = true;
    saveMeta();
    setState(normalizeState(row.data));
    setSyncStatus("synced");
    return { message: "Downloaded the server plan to this device." };
  }, [saveMeta]);

  const testConnection = useCallback(() => runConnectionTest(deviceId.current || getDeviceId()), []);

  useEffect(() => {
    deviceId.current = getDeviceId();
    if (!supabaseEnabled) {
      setState(normalizeState(readJSON(STORAGE_KEY)));
      ready.current = true;
      return;
    }
    loadFromServer();
    return () => {
      loadToken.current += 1;
    };
  }, [loadFromServer]);

  useEffect(() => {
    if (!state || !ready.current) return;
    latest.current = state;

    try {
      writeJSON(STORAGE_KEY, state);
      setSaveError(false);
    } catch (e) {
      console.error("Could not save planner data:", e);
      setSaveError(true);
    }

    if (!supabaseEnabled) return;
    if (skipPush.current) {
      skipPush.current = false;
      return;
    }
    changeSeq.current += 1;
    dirty.current = true;
    saveMeta();
    schedulePush();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useEffect(() => {
    if (!supabaseEnabled) return;

    const onVisibility = () => (document.visibilityState === "visible" ? pull() : flush());
    const onOnline = () => pull();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("pagehide", flush);

    const channel = supabase
      .channel("flow-planner-state")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: TABLE, filter: `id=eq.${ROW_ID}` },
        (payload) => {
          if (payload.new?.device_id !== deviceId.current) pull();
        }
      )
      .subscribe();

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pagehide", flush);
      supabase.removeChannel(channel);
    };
  }, [pull, flush]);

  const update = useCallback((fn) => setState((prev) => (prev ? fn(prev) : prev)), []);
  const replace = useCallback((next) => setState(normalizeState(next)), []);
  const reset = useCallback(() => setState(makeDefaultState()), []);

  return {
    state,
    update,
    replace,
    reset,
    saveError,
    sync: {
      enabled: supabaseEnabled,
      status: syncStatus,
      error: syncError,
      retry: pull,
      testConnection,
      forceUpload,
      forceDownload,
    },
  };
}
