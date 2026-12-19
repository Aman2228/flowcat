// lib/data.js
import { WEEK_ORDER } from "./time";

export const STORAGE_KEY = "flow_cat_state_v1";

export const BLOCK_TYPES = [
  { id: "session", label: "Study session (counts toward targets)" },
  { id: "buffer", label: "Buffer / flex time" },
  { id: "break", label: "Intentional rest / break" },
  { id: "meal", label: "Meal" },
  { id: "fixed", label: "Fixed commitment / other" },
];

export const EVENT_KINDS = BLOCK_TYPES;

export const ENERGY_LEVELS = [
  { id: "peak", label: "Peak focus" },
  { id: "steady", label: "Steady" },
  { id: "low", label: "Low energy" },
];

export const PRIORITIES = [
  { id: "important", label: "Important" },
  { id: "moderate", label: "Moderate" },
  { id: "regular", label: "Regular" },
];

export const DISRUPTION_REASONS = [
  "College / work overran",
  "Unplanned outing or guests",
  "Tired or unwell",
  "Power or internet cut",
  "Mock ran long",
  "Lost focus",
  "Poor planning",
  "Other",
];

export const DEFAULT_SETTINGS = {
  name: "Sana",
  examName: "CAT 2026",
  examDate: "2026-11-29",
  timeFormat: "12h",

  dayStart: "08:00",
  dayEnd: "21:30",

  sessionMins: 40,
  minSessionMins: 25,
  shortBreak: 5,
  longBreak: 15,
  longEvery: 3,

  // Buffer & energy windows
  bufferMins: 30,
  peakStart: "08:30",
  peakEnd: "12:30",
  lowStart: "17:00",
  lowEnd: "21:30",
};

export const DEFAULT_CATEGORIES = [
  {
    id: "varc",
    label: "VARC",
    color: "#8E4EC6",
    target: 11,
    energy: "steady",
    hint: "1–2 RC passages, para-jumbles or odd-one-out. Review every wrong answer.",
  },
  {
    id: "dilr",
    label: "DILR",
    color: "#0E9AA7",
    target: 9,
    energy: "peak",
    hint: "Solve 1–2 sets under time. Note what made you stall or skip.",
  },
  {
    id: "qa",
    label: "QA (Quant)",
    color: "#E8743B",
    target: 13,
    energy: "peak",
    hint: "One topic: quick concept recap, then timed problems. Log weak areas.",
  },
  {
    id: "mock",
    label: "Mock test",
    color: "#D6336C",
    target: 2,
    energy: "peak",
    hint: "Full mock in one sitting, exam conditions, no pauses.",
  },
  {
    id: "analysis",
    label: "Mock analysis",
    color: "#5C6F82",
    target: 3,
    energy: "steady",
    hint: "Review every question: wrong, skipped, and slow-but-right.",
  },
  {
    id: "revision",
    label: "Revision & formulas",
    color: "#4C9F5A",
    target: 5,
    energy: "low",
    hint: "Formula sheet, error log, vocabulary, shortcuts.",
  },
];

export const DEFAULT_EVENTS = [
  {
    id: "ev-breakfast",
    title: "Breakfast",
    kind: "meal",
    category: "",
    days: [...WEEK_ORDER],
    start: "08:00",
    end: "08:30",
    detail: "",
  },
  {
    id: "ev-lunch",
    title: "Lunch",
    kind: "meal",
    category: "",
    days: [...WEEK_ORDER],
    start: "13:00",
    end: "13:45",
    detail: "",
  },
  {
    id: "ev-tea",
    title: "Tea & intentional unplug",
    kind: "break",
    category: "",
    days: [...WEEK_ORDER],
    start: "16:30",
    end: "17:00",
    detail: "No phone, full recharge — rest is maintenance, not wasted time.",
  },
  {
    id: "ev-dinner",
    title: "Dinner",
    kind: "meal",
    category: "",
    days: [...WEEK_ORDER],
    start: "20:00",
    end: "20:45",
    detail: "",
  },
  {
    id: "ev-mock",
    title: "Full-length mock (CAT slot 1 timing)",
    kind: "session",
    category: "mock",
    days: ["Sun"],
    start: "08:30",
    end: "10:30",
    detail: "Same rules as the real exam: no phone, no pauses.",
  },
];

const WEEKDAY = ["qa", "dilr", "varc", "qa", "varc", "dilr", "qa", "revision", "varc"];

export const DEFAULT_PATTERNS = {
  Mon: [...WEEKDAY],
  Tue: [...WEEKDAY],
  Wed: [...WEEKDAY],
  Thu: [...WEEKDAY],
  Fri: [...WEEKDAY],
  Sat: ["dilr", "qa", "varc", "dilr", "qa", "varc", "dilr", "qa", "revision", "revision"],
  Sun: ["analysis", "analysis", "revision", "varc", "dilr", "qa"],
};

export function makeDefaultState() {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    events: DEFAULT_EVENTS.map((e) => ({ ...e, days: [...e.days] })),
    patterns: Object.fromEntries(Object.entries(DEFAULT_PATTERNS).map(([k, v]) => [k, [...v]])),
    plans: {},
    outcomes: {}, // { "YYYY-MM-DD": [{ id, text, done }] } — top 1-3 daily outcomes
    tasks: [],
    milestones: [],
    mocks: [],
    disruptions: [],
    logs: [],
    logTags: ["Distraction", "Energy", "Win", "Note"],
  };
}
