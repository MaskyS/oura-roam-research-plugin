import {
  DEFAULT_OURA_PAGE,
  SYNC_INTERVAL_MS,
  buildDayMarkdown,
  buildRangeBarSvg,
  buildOuraByDay,
  buildSleepStageSvg,
  buildSparklineSvg,
  buildWeeklySurfaceMarkdown,
  canonClassTag,
  computeBaselinesForWindow,
  computeRangesForWindow,
  dateFromISODate,
  dateRangeToOuraDateTimeParams,
  fmtSecondsAsDuration,
  formatLocalISODate,
  managedRootKey,
  parseMarkdownTree,
  parseNumericSeries,
  parseSleepPhaseString,
  roamPageTitleFromISO,
  scoreTier,
  stripDotClassTags,
} from "./oura-core.js";

const OURA_BASE = "https://api.ouraring.com/v2/usercollection";
const LOG_PREFIX = "[oura]";
const DEFAULT_DAYS_TO_SYNC = 7;
const MAX_DAYS_TO_SYNC = 90;
const DEFAULT_BACKFILL_DAYS = 365;
const MAX_BACKFILL_DAYS = 3650;
const OURA_FETCH_CHUNK_DAYS = 30;
const HEARTBEAT_STALE_MS = 6 * 60 * 1000;
const SYNC_TICK_MS = 60 * 1000;
const WEEKLY_SLEEP_AXIS_START_MIN = 18 * 60;
const WEEKLY_SLEEP_AXIS_END_MIN = 34 * 60;
const ROAM_MUTATION_WINDOW_MS = 60_000;
const ROAM_MUTATION_LIMIT = 1500;
const ROAM_MUTATION_HEADROOM = 100;
const ROAM_MUTATION_BURST_WINDOW_MS = 2_000;
const ROAM_MUTATION_BURST_LIMIT = 50;
const ROAM_MUTATION_RETRY_PAD_MS = 1_000;
const MIN_MUTATION_WAIT_MS = 50;
const YIELD_BATCH_SIZE = 25;
const DETAIL_SECTIONS_COLLAPSED_ON_CREATE = new Set([
  "Views",
  "Daily metrics",
  "Weekly metrics",
  "Sleep",
  "Readiness",
  "Activity",
  "Vitals",
  "My Health",
  "Workouts",
  "Tags",
]);

// Row tuples: [display label, source attribute key, canonical class (or null)].
// When a canonical exists, the table cell becomes a plain `((canon-uid))` ref
// (renders as the bare value). Without a canonical, fall back to the legacy
// aliased ref to the attribute block.
const DAILY_METRICS_TABLE_GROUPS = [
  {
    label: "Sleep",
    rows: [
      ["Sleep score", "Sleep Score", "oura-canon-sleep-score"],
      ["Total sleep", "Total sleep", "oura-canon-total-sleep"],
      ["Time in bed", "Time in bed", "oura-canon-time-in-bed"],
      ["Bedtime", "Bedtime", null],
      ["In bed at", "In bed at", null],
      ["Out of bed at", "Out of bed at", null],
      ["Deep sleep", "Deep sleep", null],
      ["REM sleep", "REM sleep", null],
      ["Light sleep", "Light sleep", null],
      ["Awake", "Awake", null],
      ["Efficiency", "Efficiency", null],
      ["Latency", "Latency", null],
      ["Avg breath", "Avg breath", null],
    ],
  },
  {
    label: "Readiness",
    rows: [
      ["Readiness score", "Readiness Score", "oura-canon-readiness-score"],
      ["HRV", "HRV", "oura-canon-hrv"],
      ["Resting HR", "Resting HR", "oura-canon-resting-hr"],
      ["Temperature deviation", "Temperature deviation", null],
      ["Temperature trend", "Temperature trend", null],
    ],
  },
  {
    label: "Activity",
    rows: [
      ["Activity score", "Activity Score", "oura-canon-activity-score"],
      ["Steps", "Steps", "oura-canon-steps"],
      ["Distance", "Distance", null],
      ["Active calories", "Active calories", "oura-canon-active-calories"],
      ["Target calories", "Target calories", null],
      ["Total calories", "Total calories", null],
    ],
  },
  {
    label: "Vitals",
    rows: [
      ["Avg HR", "Avg HR", "oura-canon-avg-hr"],
      ["SpO2 average", "SpO2 average", "oura-canon-spo2-average"],
      ["Day stress", "Day stress", "oura-canon-day-stress"],
      ["High stress", "High stress", null],
      ["High recovery", "High recovery", null],
    ],
  },
  {
    label: "Health",
    rows: [
      ["Resilience", "Resilience", "oura-canon-resilience"],
      ["Cardiovascular age", "Cardiovascular age", "oura-canon-cardiovascular-age"],
      ["VO2 max", "VO2 max", "oura-canon-vo2-max"],
    ],
  },
];

const runtime = {
  extensionAPI: null,
  syncInProgress: false,
  intervalId: null,
  initialTimerId: null,
  observer: null,
  visualObserver: null,
  visualTimer: null,
  summaryNavClickHandler: null,
  summaryNavKeyHandler: null,
  slashLabels: [],
  registeredCallout: false,
  mutationCount: 0,
  mutationTimestamps: [],
  dnpObserverTimer: null,
  lastDnpAutoSyncAt: 0,
  lastSyncAt: null,
  reactRoots: new Map(),
};

const BASELINE_DELTA_THRESHOLDS = {
  sleep_score: 5,
  readiness_score: 5,
  activity_score: 5,
  hrv: 5,
  rhr: 3,
  steps: 2000,
};

const CHIP_BASELINE_KEYS = {
  Sleep: "sleep_score",
  Readiness: "readiness_score",
  Activity: "activity_score",
  HRV: "hrv",
  RHR: "rhr",
  Steps: "steps",
};

const log = (...args) => console.log(LOG_PREFIX, ...args);
const warn = (...args) => console.warn(LOG_PREFIX, ...args);
const err = (...args) => console.error(LOG_PREFIX, ...args);

const escapeHtml = (value) => String(value)
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

function getReactRuntime() {
  if (typeof window === "undefined") return null;
  const React = window.React;
  const ReactDOM = window.ReactDOM;
  if (!React || !ReactDOM) return null;
  return { React, ReactDOM };
}

function reactView(render) {
  return { render };
}

function isReactView(view) {
  return view && typeof view === "object" && typeof view.render === "function";
}

const VISUALIZATION_LOADING_FALLBACK = '<div class="oura-component-fallback">Loading Oura visualization…</div>';

function renderReactView(el, view) {
  if (!isReactView(view)) return false;
  const runtimeApi = getReactRuntime();
  if (!runtimeApi) return false;
  const { React, ReactDOM } = runtimeApi;
  try {
    const element = view.render(React);
    if (!element) return false;
    if (typeof ReactDOM.createRoot === "function") {
      const root = ReactDOM.createRoot(el);
      runtime.reactRoots.set(el, root);
      root.render(element);
    } else if (typeof ReactDOM.render === "function") {
      ReactDOM.render(element, el);
      runtime.reactRoots.set(el, { unmount: () => ReactDOM.unmountComponentAtNode?.(el) });
    } else {
      return false;
    }
    el.dataset.ouraRenderMode = "react";
    return true;
  } catch (e) {
    warn("React visualization render failed; falling back to HTML", e);
    return false;
  }
}

function unmountVisualizationElement(el) {
  if (!el) return;
  const root = runtime.reactRoots.get(el);
  if (root?.unmount) {
    try {
      root.unmount();
    } catch (e) {
      warn("React visualization unmount failed", e);
    }
  } else if (el.dataset?.ouraRenderMode === "react") {
    try {
      getReactRuntime()?.ReactDOM?.unmountComponentAtNode?.(el);
    } catch (e) {
      warn("legacy React visualization unmount failed", e);
    }
  }
  runtime.reactRoots.delete(el);
}

function hText(React, value, options = {}) {
  const text = String(value ?? "");
  const BlockString = window.roamAlphaAPI?.ui?.react?.BlockString;
  const shouldRenderRoam = BlockString && /(?:\[\[|\(\(|\*\*|__|#\.)/.test(text);
  if (!shouldRenderRoam) return text;
  return React.createElement(
    "span",
    { className: options.className || "oura-roam-string" },
    React.createElement(BlockString, { string: text }),
  );
}

function readSettings(extensionAPI) {
  const get = (key) => extensionAPI.settings.get(key);
  const interval = get("syncInterval") || "1h";
  const syncOnOpenRaw = get("syncOnOpenToday");
  const syncOnOpenToday = syncOnOpenRaw == null
    ? ["12h", "24h", "Manual"].includes(interval)
    : asBool(syncOnOpenRaw, false);
  return {
    token: get("token") || "",
    pageTitle: get("ouraPageTitle") || DEFAULT_OURA_PAGE,
    embedOnDaily: asBool(get("embedOnDaily"), true),
    embedPosition: get("embedPosition") || "bottom",
    syncInterval: interval,
    syncOnOpenToday,
    staleThresholdMin: asNumber(get("staleThresholdMin"), 60),
    daysToSync: clamp(asNumber(get("daysToSync"), DEFAULT_DAYS_TO_SYNC), 1, MAX_DAYS_TO_SYNC),
    backfillDays: clamp(asNumber(get("backfillDays"), DEFAULT_BACKFILL_DAYS), 1, MAX_BACKFILL_DAYS),
    registerCalloutType: asBool(get("registerCalloutType"), true),
    includeHeartRate: asBool(get("includeHeartRate"), true),
    includeSpo2: asBool(get("includeSpo2"), true),
    includeStress: asBool(get("includeStress"), true),
    includeResilience: asBool(get("includeResilience"), true),
    includeCardiovascularAge: asBool(get("includeCardiovascularAge"), true),
    includeVo2Max: asBool(get("includeVo2Max"), true),
    debugLogs: asBool(get("debugLogs"), false),
  };
}

function asBool(value, fallback) {
  if (value == null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return ["true", "yes", "1", "on"].includes(value.toLowerCase());
  return Boolean(value);
}

function asNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function backfillDaysFromDateInput(input, today = new Date()) {
  const raw = String(input || "").trim();
  if (!raw) return { ok: false, reason: "empty" };
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return { ok: false, reason: "format" };
  const [, yearRaw, monthRaw, dayRaw] = match;
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const day = Number(dayRaw);
  const start = new Date(year, month - 1, day);
  if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== day) {
    return { ok: false, reason: "invalid" };
  }
  const todayStart = new Date(today);
  todayStart.setHours(0, 0, 0, 0);
  start.setHours(0, 0, 0, 0);
  if (start.getTime() > todayStart.getTime()) return { ok: false, reason: "future" };
  const days = Math.floor((todayStart.getTime() - start.getTime()) / 86_400_000) + 1;
  const clampedDays = clamp(days, 1, MAX_BACKFILL_DAYS);
  return { ok: true, days: clampedDays, clamped: clampedDays !== days };
}

function showStatusMessage(message, type = "info") {
  const setStatus = window.roamAlphaAPI?.ui?.mainWindow?.setStatusMessage;
  if (typeof setStatus === "function") {
    setStatus({ message, type });
    return;
  }
  if (type === "error") err(message);
  else if (type === "warning") warn(message);
  else log(message);
}

function isBrowserOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resetMutationPacing() {
  runtime.mutationCount = 0;
  runtime.mutationTimestamps = [];
}

async function yieldToMain() {
  if (globalThis.scheduler?.yield) {
    await globalThis.scheduler.yield();
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function isRoamMutationLimitError(e) {
  return String(e?.message || e).includes("maximum mutation rate limit exceeded");
}

function parseMutationWindowFromError(e) {
  const match = String(e?.message || e).match(/(\d+)\s+per\s+(\d+)\s+milliseconds/i);
  const windowMs = Number(match?.[2]);
  return Number.isFinite(windowMs) && windowMs > 0 ? windowMs : ROAM_MUTATION_WINDOW_MS;
}

async function mutateRoam(action) {
  await waitForMutationBudget();
  if (runtime.mutationCount > 0 && runtime.mutationCount % YIELD_BATCH_SIZE === 0) {
    await yieldToMain();
  }

  try {
    const result = await action();
    recordMutation();
    return result;
  } catch (e) {
    if (!isRoamMutationLimitError(e)) throw e;
    const retryMs = mutationLimitRetryDelay(e);
    warn(`Roam mutation limit reached; waiting ${Math.ceil(retryMs / 1000)} seconds before retrying.`);
    showStatusMessage(`Oura sync paused for Roam's mutation limit. It will resume in about ${Math.ceil(retryMs / 1000)} seconds.`, "warning");
    await sleep(retryMs);
    resetMutationPacing();
    await waitForMutationBudget();
    const result = await action();
    recordMutation();
    return result;
  }
}

function pruneMutationTimestamps(now = Date.now()) {
  runtime.mutationTimestamps = runtime.mutationTimestamps
    .filter((ts) => now - ts < ROAM_MUTATION_WINDOW_MS);
}

function nextMutationBudgetDelay(now = Date.now()) {
  pruneMutationTimestamps(now);
  const safeLimit = ROAM_MUTATION_LIMIT - ROAM_MUTATION_HEADROOM;
  const windowFull = runtime.mutationTimestamps.length >= safeLimit;
  const recent = runtime.mutationTimestamps
    .filter((ts) => now - ts < ROAM_MUTATION_BURST_WINDOW_MS);
  const burstFull = recent.length >= ROAM_MUTATION_BURST_LIMIT;
  if (!windowFull && !burstFull) return 0;

  const windowWait = windowFull
    ? ROAM_MUTATION_WINDOW_MS - (now - runtime.mutationTimestamps[0])
    : 0;
  const burstWait = burstFull
    ? ROAM_MUTATION_BURST_WINDOW_MS - (now - recent[0])
    : 0;
  return Math.max(windowWait, burstWait, MIN_MUTATION_WAIT_MS) + 25;
}

function mutationLimitRetryDelay(e) {
  return parseMutationWindowFromError(e) + ROAM_MUTATION_RETRY_PAD_MS;
}

async function waitForMutationBudget() {
  while (true) {
    const waitMs = nextMutationBudgetDelay();
    if (waitMs <= 0) return;
    await sleep(waitMs);
  }
}

function recordMutation() {
  runtime.mutationCount += 1;
  runtime.mutationTimestamps.push(Date.now());
}

async function ouraFetch(token, path, params = {}, { optional = false } = {}) {
  const proxyBase = window.roamAlphaAPI?.constants?.corsAnywhereProxyUrl;
  if (!proxyBase) throw new Error("Roam CORS proxy URL not available; are you in Roam?");

  const all = [];
  let nextToken;
  do {
    const reqParams = new URLSearchParams(params);
    if (nextToken) reqParams.set("next_token", nextToken);
    const reqUrl = `${proxyBase}/${OURA_BASE}${path}?${reqParams.toString()}`;
    const resp = await fetchWithRetry(reqUrl, { headers: { Authorization: `Bearer ${token}` } });
    if (!resp.ok) {
      const body = await resp.text();
      const message = `Oura ${path} failed: ${resp.status} ${body.slice(0, 200)}`;
      if (optional) {
        warn(message);
        return all;
      }
      throw new Error(message);
    }
    const json = await resp.json();
    if (Array.isArray(json.data)) all.push(...json.data);
    nextToken = json.next_token;
  } while (nextToken);
  return all;
}

async function fetchWithRetry(url, init) {
  let resp = await fetch(url, init);
  if (resp.status !== 429) return resp;
  const retryAfter = Number(resp.headers.get("retry-after"));
  const waitMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 2000;
  await sleep(waitMs);
  resp = await fetch(url, init);
  return resp;
}

async function fetchOuraWindow(token, startISO, endISO, settings) {
  if (settings.debugLogs) log(`fetching ${startISO} to ${endISO}`);
  const dateParams = { start_date: startISO, end_date: endISO };
  const [
    dailySleep,
    dailyReadiness,
    dailyActivity,
    sleepDetail,
    workouts,
    tags,
    dailySpo2,
    dailyStress,
    dailyResilience,
    dailyCardiovascularAge,
    vo2Max,
    heartrate,
  ] = await Promise.all([
    ouraFetch(token, "/daily_sleep", dateParams),
    ouraFetch(token, "/daily_readiness", dateParams),
    ouraFetch(token, "/daily_activity", dateParams),
    ouraFetch(token, "/sleep", dateParams),
    ouraFetch(token, "/workout", dateParams, { optional: true }),
    ouraFetch(token, "/enhanced_tag", dateParams, { optional: true }),
    settings.includeSpo2 ? ouraFetch(token, "/daily_spo2", dateParams, { optional: true }) : [],
    settings.includeStress ? ouraFetch(token, "/daily_stress", dateParams, { optional: true }) : [],
    settings.includeResilience ? ouraFetch(token, "/daily_resilience", dateParams, { optional: true }) : [],
    settings.includeCardiovascularAge ? ouraFetch(token, "/daily_cardiovascular_age", dateParams, { optional: true }) : [],
    settings.includeVo2Max ? ouraFetch(token, "/vO2_max", dateParams, { optional: true }) : [],
    settings.includeHeartRate ? fetchHeartrate(token, startISO, endISO) : [],
  ]);

  return buildOuraByDay({
    dailySleep,
    dailyReadiness,
    dailyActivity,
    sleepDetail,
    workouts,
    tags,
    dailySpo2,
    dailyStress,
    dailyResilience,
    dailyCardiovascularAge,
    vo2Max,
    heartrate,
  });
}

function addDaysISO(dayISO, offset) {
  const date = dateFromISODate(dayISO);
  if (!date) return dayISO;
  date.setDate(date.getDate() + offset);
  return formatLocalISODate(date);
}

function splitOuraDateRange(startISO, endISO, chunkDays = OURA_FETCH_CHUNK_DAYS) {
  const ranges = [];
  let cursor = startISO;
  while (cursor <= endISO) {
    const candidateEnd = addDaysISO(cursor, chunkDays - 1);
    const chunkEnd = candidateEnd < endISO ? candidateEnd : endISO;
    ranges.push([cursor, chunkEnd]);
    cursor = addDaysISO(chunkEnd, 1);
  }
  return ranges;
}

function mergeOuraByDay(target, source) {
  for (const [dayISO, dayData] of Object.entries(source || {})) {
    target[dayISO] = { ...(target[dayISO] || {}), ...dayData };
  }
  return target;
}

async function fetchOuraWindowChunked(token, startISO, endISO, settings) {
  const chunks = splitOuraDateRange(startISO, endISO);
  if (chunks.length <= 1) return fetchOuraWindow(token, startISO, endISO, settings);
  const merged = {};
  for (const [chunkStart, chunkEnd] of chunks) {
    mergeOuraByDay(merged, await fetchOuraWindow(token, chunkStart, chunkEnd, settings));
  }
  return merged;
}

async function fetchHeartrate(token, startISO, endISO) {
  const params = dateRangeToOuraDateTimeParams(startISO, endISO);
  if (!params) return [];
  return ouraFetch(token, "/heartrate", params, { optional: true });
}

function q(query, ...inputs) {
  return window.roamAlphaAPI.data.q(query, ...inputs);
}

function getPageUidByTitle(title) {
  return q(`
    [:find ?u .
     :in $ ?title
     :where
       [?p :node/title ?title]
       [?p :block/uid ?u]]
  `, title) || null;
}

function configuredOuraPageUid() {
  const settings = runtime.extensionAPI ? readSettings(runtime.extensionAPI) : { pageTitle: DEFAULT_OURA_PAGE };
  const cachedUid = runtime.extensionAPI?.settings?.get("ouraPageUid") || null;
  if (cachedUid && pageTitleByUid(cachedUid)) return cachedUid;
  return getPageUidByTitle(settings.pageTitle);
}

function getBasicTreeByParentUid(parentUid) {
  const rows = q(`
    [:find ?string ?uid ?order
     :in $ ?parentUid
     :where
       [?parent :block/uid ?parentUid]
       [?parent :block/children ?child]
       [?child :block/string ?string]
       [?child :block/uid ?uid]
       [?child :block/order ?order]]
  `, parentUid) || [];
  return rows
    .map(([text, uid, order]) => ({
      text: text || "",
      uid,
      order: order || 0,
      children: getBasicTreeByParentUid(uid),
    }))
    .sort((a, b) => a.order - b.order);
}

function findDayBlocksOnOuraPage(ouraPageUid, dayISO) {
  return getBasicTreeByParentUid(ouraPageUid)
    .filter((node) => node.children?.some((child) => dayISOFromOuraDateMarker(child.text) === dayISO));
}

function indexDayBlocksOnOuraPage(ouraPageUid) {
  const roots = getBasicTreeByParentUid(ouraPageUid);
  const byDay = new Map();
  for (const root of roots) {
    const dayISO = root.children?.map((child) => dayISOFromOuraDateMarker(child.text)).find(Boolean);
    if (!dayISO) continue;
    const existing = byDay.get(dayISO) || [];
    existing.push(root);
    byDay.set(dayISO, existing);
  }
  return byDay;
}

function dayISOFromOuraDateMarker(text) {
  const clean = stripDotClassTags(String(text || ""));
  return clean.match(/^oura-date::?\s*(\d{4}-\d{2}-\d{2})$/i)?.[1] || null;
}

function resolveCanonicalUidMap(ouraPageUid, dayISO) {
  const map = new Map();
  const matches = findDayBlocksOnOuraPage(ouraPageUid, dayISO);
  const root = matches[matches.length - 1];
  if (root) {
    const queue = [...(root.children || [])];
    while (queue.length > 0) {
      const node = queue.shift();
      const tag = canonClassTag(node.text);
      if (tag) map.set(tag, node.uid);
      if (node.children?.length) queue.push(...node.children);
    }
  }
  return {
    get(canonKey) {
      if (!map.has(canonKey)) map.set(canonKey, window.roamAlphaAPI.util.generateUID());
      return map.get(canonKey);
    },
    has(canonKey) { return map.has(canonKey); },
    snapshot() { return new Map(map); },
  };
}

async function ensureOuraPage(title) {
  const cachedUid = runtime.extensionAPI?.settings?.get("ouraPageUid") || null;
  if (cachedUid) {
    const cachedTitle = pageTitleByUid(cachedUid);
    if (cachedTitle) {
      if (cachedTitle !== title) {
        log(`Oura page UID ${cachedUid} resolves to "${cachedTitle}", expected "${title}". Reusing the cached UID (page may have been renamed).`);
      }
      return cachedUid;
    }
  }
  let uid = getPageUidByTitle(title);
  if (!uid) {
    uid = window.roamAlphaAPI.util.generateUID();
    await mutateRoam(() => window.roamAlphaAPI.data.page.create({ page: { title, uid } }));
    log("created Oura page", title, uid);
  }
  try {
    await runtime.extensionAPI?.settings?.set("ouraPageUid", uid);
  } catch (e) {
    warn("could not persist ouraPageUid", e);
  }
  return uid;
}

function pageTitleByUid(uid) {
  return q(`
    [:find ?t .
     :in $ ?uid
     :where
       [?p :block/uid ?uid]
       [?p :node/title ?t]]
  `, uid) || null;
}

async function writeDayBlock(ouraPageUid, dayISO, dayMarkdown, dayIndex) {
  const root = parseMarkdownTree(dayMarkdown)[0];
  if (!root) return null;

  const matches = dayIndex?.get(dayISO) || findDayBlocksOnOuraPage(ouraPageUid, dayISO);
  const existing = matches[matches.length - 1];
  if (matches.length > 1) {
    warn(`found ${matches.length} Oura blocks for ${dayISO}; updating the latest and leaving older blocks untouched`);
  }

  if (!existing) {
    const uid = await createNodeRecursive(ouraPageUid, root, "last");
    if (dayIndex) dayIndex.set(dayISO, [{ ...root, uid, order: Number.MAX_SAFE_INTEGER }]);
    return uid;
  }

  await reconcileNode(existing, root, dayISO, false);
  await collapseManagedDetailSections(existing.uid, dayISO);
  return existing.uid;
}

function findManagedChildUid(parentUid, key, dayISO) {
  const child = getBasicTreeByParentUid(parentUid)
    .find((node) => managedRootKey(node.text, dayISO) === key);
  return child?.uid || null;
}

const WEEKLY_TABLE_METRIC_GROUPS = [
  {
    label: "Sleep",
    rows: [
      ["Sleep", "Sleep Score", "oura-canon-sleep-score"],
      ["Total sleep", "Total sleep", "oura-canon-total-sleep"],
      ["Time in bed", "Time in bed", "oura-canon-time-in-bed"],
    ],
  },
  {
    label: "Readiness",
    rows: [
      ["Readiness", "Readiness Score", "oura-canon-readiness-score"],
      ["HRV", "HRV", "oura-canon-hrv"],
      ["RHR", "Resting HR", "oura-canon-resting-hr"],
    ],
  },
  {
    label: "Activity",
    rows: [
      ["Activity", "Activity Score", "oura-canon-activity-score"],
      ["Steps", "Steps", "oura-canon-steps"],
    ],
  },
  {
    label: "Vitals",
    rows: [
      ["Avg HR", "Avg HR", "oura-canon-avg-hr"],
      ["SpO2", "SpO2 average", "oura-canon-spo2-average"],
      ["Stress", "Day stress", "oura-canon-day-stress"],
    ],
  },
];

// Roam Daily Notes convention is newest-first, so make [[Oura Ring]] read
// the same way: "This week" pinned at top, then day roots descending by
// `oura-date::`. Uses Roam's bulk reorder primitive
// (`data.block.reorderBlocks`) — one mutation regardless of how many
// children moved. Idempotent: skips the write when the existing order
// already matches.
async function reorderOuraPageLatestFirst(ouraPageUid) {
  const reorder = window.roamAlphaAPI?.data?.block?.reorderBlocks;
  if (typeof reorder !== "function") return;
  const children = getBasicTreeByParentUid(ouraPageUid);
  if (children.length < 2) return;
  let thisWeek = null;
  const dayRoots = [];
  const others = [];
  for (const child of children) {
    if (stripDotClassTags(child.text || "") === "This week") {
      thisWeek = child;
      continue;
    }
    const dayISO = child.children?.map((c) => dayISOFromOuraDateMarker(c.text)).find(Boolean);
    if (dayISO) dayRoots.push({ uid: child.uid, dayISO });
    else others.push(child);
  }
  dayRoots.sort((a, b) => b.dayISO.localeCompare(a.dayISO));
  const desired = [
    ...(thisWeek ? [thisWeek.uid] : []),
    ...dayRoots.map((d) => d.uid),
    ...others.map((o) => o.uid),
  ];
  const current = children.map((c) => c.uid);
  if (desired.length !== current.length) return;
  if (desired.every((uid, i) => uid === current[i])) return;
  await mutateRoam(() => reorder({
    location: { "parent-uid": ouraPageUid },
    blocks: desired,
  }));
}

async function ensureWeeklySurface(ouraPageUid, byDay, baselinesByDay) {
  const md = buildWeeklySurfaceMarkdown(byDay, baselinesByDay, { days: 7 });
  if (!md) return;
  const desired = parseMarkdownTree(md)[0];
  if (!desired) return;
  const existing = getBasicTreeByParentUid(ouraPageUid).find(
    (node) => stripDotClassTags(node.text || "") === "This week",
  );
  let weeklyUid;
  if (existing) {
    await reconcileNode(existing, desired, null, true);
    await moveBlock(existing.uid, ouraPageUid, 0);
    await updateBlockOpenState(existing.uid, true);
    weeklyUid = existing.uid;
  } else {
    weeklyUid = await createNodeRecursive(ouraPageUid, desired, 0);
  }
  if (weeklyUid) await ensureWeeklyTable(weeklyUid, ouraPageUid, byDay);
}

async function ensureWeeklyTable(weeklyUid, ouraPageUid, byDay) {
  const dates = Object.keys(byDay).sort().slice(-7);
  if (dates.length < 2) return;
  const dayIndex = indexDayBlocksOnOuraPage(ouraPageUid);
  const metricRefs = {};
  for (const dayISO of dates) {
    const roots = dayIndex.get(dayISO) || [];
    const root = roots[roots.length - 1];
    if (!root) continue;
    const nodes = flattenTree(getBasicTreeByParentUid(root.uid));
    metricRefs[dayISO] = {};
    const weeklyRows = WEEKLY_TABLE_METRIC_GROUPS.flatMap((group) => group.rows);
    for (const [, key, canonClass] of weeklyRows) {
      const ref = findMetricRef(nodes, key, canonClass);
      if (ref) metricRefs[dayISO][key] = ref;
    }
  }

  const dateLabels = dates.map((d) => formatWeeklyDateLabel(d));
  const lines = ["- Weekly metrics"];
  for (const group of WEEKLY_TABLE_METRIC_GROUPS) {
    const rows = group.rows.filter(([, key]) => dates.some((dayISO) => metricRefs[dayISO]?.[key]));
    if (rows.length === 0) continue;
    lines.push(`  - ${group.label}`);
    lines.push("    - {{[[table]]}}");
    let prefix = "      - Metric";
    lines.push(prefix);
    for (const dateLabel of dateLabels) {
      prefix = " ".repeat(prefix.indexOf("-") + 4) + "- " + dateLabel;
      lines.push(prefix);
    }
    for (const [label, key] of rows) {
      let rowPrefix = "      - " + label;
      lines.push(rowPrefix);
      for (const dayISO of dates) {
        const entry = metricRefs[dayISO]?.[key];
        const cell = entry ? cellForMetricRef(entry) : "—";
        rowPrefix = " ".repeat(rowPrefix.indexOf("-") + 4) + "- " + cell;
        lines.push(rowPrefix);
      }
    }
  }
  if (lines.length === 1) return;
  const tableMd = lines.join("\n");
  const desiredTable = parseMarkdownTree(tableMd)[0];
  if (!desiredTable) return;
  const existingTable = getBasicTreeByParentUid(weeklyUid).find(
    (n) => stripDotClassTags(n.text || "") === "Weekly metrics",
  );
  if (existingTable) {
    await reconcileNode(existingTable, desiredTable, null, true);
    await updateBlockOpenState(existingTable.uid, false);
    await collapseTableSurfaceChildren(existingTable.uid, true);
  } else {
    const tableUid = await createNodeRecursive(weeklyUid, desiredTable, "last");
    await updateBlockOpenState(tableUid, false);
    await collapseTableSurfaceChildren(tableUid, true);
  }
}

function formatWeeklyDateLabel(dayISO) {
  const d = dateFromISODate(dayISO);
  if (!d) return dayISO;
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

async function ensureDayViews(dayRootUid, dayISO) {
  const desiredRoot = parseMarkdownTree(buildDayViewsMarkdown(dayRootUid))[0];
  if (!desiredRoot) return;

  const existing = getBasicTreeByParentUid(dayRootUid)
    .find((node) => managedRootKey(node.text, dayISO) === "Views");
  let viewsUid = existing?.uid;
  if (existing) {
    await reconcileNode(existing, desiredRoot, dayISO, true);
  } else {
    viewsUid = await createNodeRecursive(dayRootUid, desiredRoot, 2);
  }
  if (viewsUid) await updateBlockOpenState(viewsUid, false);
  if (viewsUid) await collapseTableSurfaceChildren(viewsUid);
}

function buildDayViewsMarkdown(dayRootUid) {
  const groups = dailyMetricTableGroups(dayRootUid);
  const lines = ["- Views #.oura-section #.oura-views"];
  if (groups.length === 0) return lines.join("\n");
  lines.push("  - Daily metrics");
  for (const group of groups) {
    lines.push(`    - ${group.label}`);
    lines.push("      - {{[[table]]}}");
    lines.push("        - Metric");
    lines.push("          - Value");
    for (const row of group.rows) {
      lines.push(`        - ${row.label}`);
      lines.push(`          - ${cellForMetricRef(row)}`);
    }
  }
  return lines.join("\n");
}

// Plain `((uid))` when the cell references a canonical (bare-value) block —
// the ref renders as the bare value, no alias text needed. Aliased ref for
// pre-canonical fallbacks where the source is the labeled attribute and we
// want the display to show the value rather than `Sleep Score:: 88`.
function cellForMetricRef(ref) {
  if (ref.kind === "canonical") return `((${ref.uid}))`;
  return roamAlias(ref.value, ref.uid);
}

function findMetricRef(nodes, attrKey, canonClass) {
  if (canonClass) {
    const canonNode = nodes.find((n) => canonClassTag(n.text) === canonClass);
    if (canonNode) return { kind: "canonical", uid: canonNode.uid, value: null };
  }
  const attr = nodes.find((node) => metricValueFromSource(node.text, attrKey) != null);
  if (!attr) return null;
  const rawValue = metricValueFromSource(attr.text, attrKey);
  // If the attribute already points at a canonical via block ref, unwrap to the
  // canonical UID so the table cell becomes a plain ref. This covers the brief
  // window during a reconciler pass where the attribute string is rewritten to
  // `Sleep Score:: ((canon-uid))` and we want the table to use the canonical.
  const refMatch = String(rawValue || "").match(/^\(\(([A-Za-z0-9_-]+)\)\)$/);
  if (refMatch) return { kind: "canonical", uid: refMatch[1], value: null };
  return { kind: "attribute", uid: attr.uid, value: tableDisplayValue(attrKey, rawValue) };
}

function dailyMetricTableGroups(dayRootUid) {
  const nodes = flattenTree(getBasicTreeByParentUid(dayRootUid));
  const groups = [];
  for (const group of DAILY_METRICS_TABLE_GROUPS) {
    const rows = [];
    for (const [label, key, canonClass] of group.rows) {
      const ref = findMetricRef(nodes, key, canonClass);
      if (!ref) continue;
      rows.push({ label, key, ...ref });
    }
    if (rows.length > 0) {
      groups.push({ label: group.label, rows });
    }
  }
  return groups;
}

function flattenTree(nodes, acc = []) {
  for (const node of nodes) {
    acc.push(node);
    flattenTree(node.children || [], acc);
  }
  return acc;
}

function metricValueFromSource(text, key) {
  const clean = stripDotClassTags(text);
  const escaped = escapeRegExp(key);
  const match = clean.match(new RegExp(`^${escaped}::\\s*(.+)$`))
    || clean.match(new RegExp(`^${escaped}:\\s*(.+)$`));
  return match?.[1]?.trim() || null;
}

function tableDisplayValue(key, value) {
  if (key === "HRV") {
    return unitDisplayValue(value, "ms");
  }
  if (key === "Resting HR" || key === "Avg HR") {
    return unitDisplayValue(value, "bpm");
  }
  if (key === "Steps") {
    const n = Number(String(value).replace(/,/g, ""));
    if (Number.isFinite(n)) return Math.round(n).toLocaleString("en-US");
  }
  return value;
}

function unitDisplayValue(value, unit) {
  const text = String(value).trim();
  if (!text || text.includes(unit)) return text;
  return `${text} ${unit}`;
}

function roamAlias(label, uid) {
  return `[${String(label).replace(/]/g, "\\]")}](((${uid})))`;
}

async function reconcileNode(existingNode, desiredNode, dayISO, deleteUnmatchedChildren) {
  if (existingNode.text !== desiredNode.text) {
    await updateBlockString(existingNode.uid, desiredNode.text);
  }
  const existingChildren = getBasicTreeByParentUid(existingNode.uid);
  const used = new Set();

  for (let i = 0; i < desiredNode.children.length; i += 1) {
    const desiredChild = desiredNode.children[i];
    const match = findMatchingChild(desiredChild, existingChildren, used, dayISO);
    const childDeleteUnmatched = deleteUnmatchedChildren;
    if (match) {
      used.add(match.uid);
      if (match.order !== i) {
        await moveBlock(match.uid, existingNode.uid, i);
      }
      await reconcileNode(match, desiredChild, dayISO, childDeleteUnmatched);
    } else {
      const newUid = await createNodeRecursive(existingNode.uid, desiredChild, i);
      used.add(newUid);
    }
  }

  for (const child of existingChildren) {
    if (used.has(child.uid)) continue;
    const key = managedRootKey(child.text, dayISO);
    if (deleteUnmatchedChildren || key || isGeneratedOuraLine(child.text, dayISO)) {
      await deleteBlockByUid(child.uid);
    }
  }
}

const GENERATED_OURA_LINE_KEYS = new Set([
  "Scores",
  "Physiology",
  "Baselines",
  "typical-ranges",
  "sleep-window",
  "activity-progress",
  "daily-drivers",
  "sleep-contributors",
  "readiness-contributors",
  "activity-contributors",
  "Sleep source",
  "bedtime",
  "sleep-phase-5-min",
  "Score",
  "Sleep Score",
  "Readiness Score",
  "Activity Score",
  "Sleep session",
  "Bedtime",
  "In bed at",
  "Out of bed at",
  "Total sleep",
  "Time in bed",
  "Type",
  "Sleep stages",
  "Deep sleep",
  "REM sleep",
  "Light sleep",
  "Awake",
  "Avg HR",
  "Resting HR",
  "HRV",
  "Avg breath",
  "Quality",
  "Efficiency",
  "Latency",
  "Restless periods",
  "Overnight trends",
  "Heart rate",
  "heart-rate-series",
  "hrv-series",
  "Additional sleep sessions",
  "Score contributors",
  "REM",
  "Deep",
  "Restfulness",
  "Timing",
  "Temperature",
  "Temperature deviation",
  "Temperature trend",
  "Activity balance",
  "Body temperature",
  "HRV balance",
  "Previous day activity",
  "Previous night",
  "Recovery index",
  "Sleep balance",
  "Sleep regularity",
  "Movement",
  "Steps",
  "Distance",
  "Active calories",
  "Total calories",
  "Target calories",
  "Activity load",
  "High activity",
  "Medium activity",
  "Low activity",
  "Sedentary",
  "Resting",
  "Non-wear",
  "Inactivity alerts",
  "Meet daily targets",
  "Move every hour",
  "Recovery time",
  "Stay active",
  "Training frequency",
  "Training volume",
  "Daytime heart rate",
  "Oxygen",
  "SpO2 average",
  "Breathing disturbance index",
  "Stress",
  "Day stress",
  "High stress",
  "High recovery",
  "Resilience",
  "Resilience contributors",
  "Sleep recovery",
  "Daytime recovery",
  "Cardio fitness",
  "Cardiovascular age",
  "VO2 max",
]);

function isGeneratedOuraLine(text, dayISO) {
  if (hasOuraDotClassTag(text)) return true;
  if (managedRootKey(text, dayISO)) return true;
  return GENERATED_OURA_LINE_KEYS.has(stableLineKey(text));
}

function hasOuraDotClassTag(text) {
  return /\s#\.oura-[A-Za-z][-\w]*/.test(String(text || ""));
}

function findMatchingChild(desiredNode, existingChildren, used, dayISO) {
  const desiredCanon = canonClassTag(desiredNode.text);
  if (desiredCanon) {
    const match = existingChildren.find((child) => (
      !used.has(child.uid) && canonClassTag(child.text) === desiredCanon
    ));
    if (match) return match;
  }
  const desiredKey = managedRootKey(desiredNode.text, dayISO) || stableLineKey(desiredNode.text);
  return existingChildren.find((child) => {
    if (used.has(child.uid)) return false;
    const childKey = managedRootKey(child.text, dayISO) || stableLineKey(child.text);
    return desiredKey && childKey === desiredKey;
  }) || null;
}

function stableLineKey(text) {
  const cleaned = stripDotClassTags(text);
  if (cleaned.includes("::")) return cleaned.split("::")[0].trim();
  if (cleaned.includes(":")) return cleaned.split(":")[0].trim();
  if (cleaned.startsWith("[[")) return cleaned;
  return cleaned;
}

function hasDotClassTag(text, tag) {
  return new RegExp(`(?:^|\\s)#\\.${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`).test(String(text));
}

async function createNodeRecursive(parentUid, node, order = "last") {
  const uid = node.uid || window.roamAlphaAPI.util.generateUID();
  const block = { string: node.text, uid };
  const open = defaultOpenStateForNewNode(node);
  if (typeof open === "boolean") block.open = open;
  await mutateRoam(() => window.roamAlphaAPI.data.block.create({
    location: { "parent-uid": parentUid, order },
    block,
  }));
  for (let i = 0; i < node.children.length; i += 1) {
    await createNodeRecursive(uid, node.children[i], i);
  }
  return uid;
}

function defaultOpenStateForNewNode(node) {
  if (!node.children?.length) return undefined;
  const key = managedRootKey(node.text, null) || stableLineKey(node.text);
  return DETAIL_SECTIONS_COLLAPSED_ON_CREATE.has(key) ? false : undefined;
}

async function updateBlockString(uid, string) {
  await mutateRoam(() => window.roamAlphaAPI.data.block.update({ block: { uid, string } }));
}

async function updateBlockOpenState(uid, open) {
  try {
    await mutateRoam(() => window.roamAlphaAPI.data.block.update({ block: { uid, open } }));
  } catch (e) {
    warn("could not update block open state", uid, e);
  }
}

async function collapseManagedDetailSections(dayRootUid, dayISO) {
  const children = getBasicTreeByParentUid(dayRootUid);
  for (const child of children) {
    const key = managedRootKey(child.text, dayISO) || stableLineKey(child.text);
    if (key === "Daily summary") {
      await updateBlockOpenState(child.uid, true);
      await openSummaryVisualAnchors(child.uid);
      continue;
    }
    if (DETAIL_SECTIONS_COLLAPSED_ON_CREATE.has(key)) {
      await updateBlockOpenState(child.uid, false);
      if (key === "Views") await collapseTableSurfaceChildren(child.uid);
    }
  }
}

async function collapseTableSurfaceChildren(parentUid, insideTableSurface = false) {
  return collapseTableSurfaceTree(parentUid, insideTableSurface);
}

async function collapseTableSurfaceTree(parentUid, insideTableSurface) {
  const children = getBasicTreeByParentUid(parentUid);
  for (const child of children) {
    const key = stableLineKey(child.text);
    const nextInsideTableSurface = insideTableSurface || key === "Daily metrics" || key === "Weekly metrics";
    if (child.children?.length && nextInsideTableSurface) {
      await updateBlockOpenState(child.uid, false);
    }
    if (child.children?.length) await collapseTableSurfaceTree(child.uid, nextInsideTableSurface);
  }
}

async function openSummaryVisualAnchors(summaryUid) {
  const children = getBasicTreeByParentUid(summaryUid);
  for (const child of children) {
    if (hasDotClassTag(child.text, "oura-viz-compact")) {
      await updateBlockOpenState(child.uid, true);
    }
  }
}

async function deleteBlockByUid(uid) {
  await mutateRoam(() => window.roamAlphaAPI.data.block.delete({ block: { uid } }));
}

async function moveBlock(uid, parentUid, order) {
  if (!window.roamAlphaAPI.data?.block?.move) return;
  await mutateRoam(() => window.roamAlphaAPI.data.block.move({
    location: { "parent-uid": parentUid, order },
    block: { uid },
  }));
}

function blockRefsOnPage(pageUid, targetUid) {
  return q(`
    [:find ?uid ?string
     :in $ ?pageUid ?target
     :where
       [?p :block/uid ?pageUid]
       [?b :block/page ?p]
       [?b :block/refs ?t]
       [?t :block/uid ?target]
       [?b :block/uid ?uid]
       [?b :block/string ?string]]
  `, pageUid, targetUid) || [];
}

function embedString(uid) {
  return `{{[[embed]]: ((${uid}))}}`;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isEmbedForUid(text, uid) {
  return new RegExp(`\\{\\{\\s*\\[\\[embed\\]\\]\\s*:\\s*\\(\\(${escapeRegExp(uid)}\\)\\)\\s*\\}\\}`, "i")
    .test(String(text || ""));
}

function isDailyEmbedText(text, embedTargetUid, legacyRootUid) {
  return isEmbedForUid(text, embedTargetUid) || Boolean(legacyRootUid && isEmbedForUid(text, legacyRootUid));
}

function needsPostEmbedCursorBlock(pageUid, embedTargetUid, legacyRootUid) {
  const topLevelBlocks = getBasicTreeByParentUid(pageUid);
  const embedOrders = topLevelBlocks
    .filter((block) => isDailyEmbedText(block.text, embedTargetUid, legacyRootUid))
    .map((block) => block.order);
  const lastEmbedOrder = embedOrders.length ? Math.max(...embedOrders) : -1;
  const hasBlankAfterEmbed = topLevelBlocks
    .some((block) => block.order > lastEmbedOrder && !String(block.text || "").trim());
  if (hasBlankAfterEmbed) return false;
  return !topLevelBlocks.some((block) => {
    const text = String(block.text || "");
    return text.trim() && !isDailyEmbedText(text, embedTargetUid, legacyRootUid);
  });
}

async function ensurePostEmbedCursorBlock(pageUid, embedTargetUid, legacyRootUid) {
  if (!needsPostEmbedCursorBlock(pageUid, embedTargetUid, legacyRootUid)) return;
  const uid = window.roamAlphaAPI.util.generateUID();
  await mutateRoam(() => window.roamAlphaAPI.data.block.create({
    location: { "parent-uid": pageUid, order: "last" },
    block: { string: " ", uid },
  }));
}

async function ensureEmbedOnDNP(dayISO, target, settings) {
  if (!settings.embedOnDaily) return;
  const embedTargetUid = typeof target === "string" ? target : target?.summaryUid;
  const legacyRootUid = typeof target === "string" ? null : target?.dayRootUid;
  if (!embedTargetUid) return;
  const dateToPageTitle = window.roamAlphaAPI?.util?.dateToPageTitle;
  const dnpTitle = roamPageTitleFromISO(dayISO, dateToPageTitle);
  const pageUid = getPageUidByTitle(dnpTitle);
  if (!pageUid) {
    if (settings.debugLogs) log("DNP does not exist; skipped embed", dayISO, dnpTitle);
    return;
  }
  const existingRef = blockRefsOnPage(pageUid, embedTargetUid)[0];
  if (existingRef) {
    await ensurePostEmbedCursorBlock(pageUid, embedTargetUid, legacyRootUid);
    return;
  }

  if (legacyRootUid && legacyRootUid !== embedTargetUid) {
    let migrated = false;
    for (const [uid, string] of blockRefsOnPage(pageUid, legacyRootUid)) {
      if (!isEmbedForUid(string, legacyRootUid)) continue;
      await updateBlockString(uid, embedString(embedTargetUid));
      migrated = true;
    }
    if (migrated) {
      await ensurePostEmbedCursorBlock(pageUid, embedTargetUid, legacyRootUid);
      return;
    }
  }

  const newUid = window.roamAlphaAPI.util.generateUID();
  await mutateRoam(() => window.roamAlphaAPI.data.block.create({
    location: { "parent-uid": pageUid, order: embedOrder(settings.embedPosition) },
    block: { string: embedString(embedTargetUid), uid: newUid },
  }));
  await ensurePostEmbedCursorBlock(pageUid, embedTargetUid, legacyRootUid);
}

function embedOrder(position) {
  if (position === "top") return 0;
  return "last";
}

function findSummaryUidForDayISO(dayISO, settings = readSettings(runtime.extensionAPI)) {
  if (!dayISO) return null;
  const ouraPageUid = getPageUidByTitle(settings.pageTitle);
  if (!ouraPageUid) return null;
  const roots = findDayBlocksOnOuraPage(ouraPageUid, dayISO);
  const root = roots[roots.length - 1];
  if (!root) return null;
  return findManagedChildUid(root.uid, "Daily summary", dayISO) || null;
}

function todayISO() {
  return formatLocalISODate(new Date());
}

function sleepSummarySlashText(extensionAPI) {
  const settings = readSettings(extensionAPI);
  const dayISO = todayISO();
  const summaryUid = findSummaryUidForDayISO(dayISO, settings);
  if (summaryUid) return embedString(summaryUid);
  void syncOura(extensionAPI, { silent: false, reason: "slash-sleep" });
  return "[[Oura Ring]] syncing sleep summary...";
}

async function syncOura(extensionAPI, options = {}) {
  if (runtime.syncInProgress) {
    showStatusMessage("Oura sync is already in progress.", "warning");
    return null;
  }
  const settings = readSettings(extensionAPI);
  if (!settings.token) {
    if (options.silent) return null;
    showStatusMessage("Set your Oura personal access token in extension settings first.", "warning");
    return null;
  }
  if (isBrowserOffline()) {
    if (!options.silent) showStatusMessage("Oura sync skipped because Roam is offline.", "warning");
    return null;
  }

  const storedLastSync = Date.parse(extensionAPI.settings.get("lastSync") || "");
  const daysForSync = clamp(
    options.daysOverride != null
      ? asNumber(options.daysOverride, settings.backfillDays)
      : (Number.isFinite(storedLastSync) ? settings.daysToSync : Math.max(settings.daysToSync, settings.backfillDays)),
    1,
    MAX_BACKFILL_DAYS,
  );
  const today = new Date();
  const end = formatLocalISODate(today);
  const startDate = new Date(today);
  startDate.setDate(today.getDate() - daysForSync + 1);
  const start = formatLocalISODate(startDate);

  runtime.syncInProgress = true;
  resetMutationPacing();
  await extensionAPI.settings.set("isSyncing", true);
  await extensionAPI.settings.set("syncHeartbeat", new Date().toISOString());
  if (!options.silent) showStatusMessage(`Syncing Oura data (${daysForSync} day${daysForSync === 1 ? "" : "s"})...`, "info");

  try {
    const byDay = await fetchOuraWindowChunked(settings.token, start, end, settings);
    const baselinesByDay = computeBaselinesForWindow(byDay, { window: 7 });
    const rangesByDay = computeRangesForWindow(byDay, { window: 90 });
    const ouraPageUid = await ensureOuraPage(settings.pageTitle);
    const dayIndex = indexDayBlocksOnOuraPage(ouraPageUid);
    const dates = Object.keys(byDay).sort();
    let written = 0;
    let failed = 0;
    for (const dayISO of dates) {
      try {
        const uidMap = resolveCanonicalUidMap(ouraPageUid, dayISO);
        const md = buildDayMarkdown(dayISO, byDay[dayISO], {
          dateToPageTitle: window.roamAlphaAPI?.util?.dateToPageTitle,
          baselines: baselinesByDay[dayISO] || null,
          ranges: rangesByDay[dayISO] || null,
          uidMap,
        });
        if (!md) continue;
        const dayBlockUid = await writeDayBlock(ouraPageUid, dayISO, md, dayIndex);
        if (!dayBlockUid) continue;
        await ensureDayViews(dayBlockUid, dayISO);
        const summaryUid = findManagedChildUid(dayBlockUid, "Daily summary", dayISO) || dayBlockUid;
        await ensureEmbedOnDNP(dayISO, { summaryUid, dayRootUid: dayBlockUid }, settings);
        written += 1;
      } catch (e) {
        failed += 1;
        err("day write failed", dayISO, e);
      }
    }
    try {
      await ensureWeeklySurface(ouraPageUid, byDay, baselinesByDay);
    } catch (e) {
      warn("weekly surface write failed", e);
    }
    try {
      await reorderOuraPageLatestFirst(ouraPageUid);
    } catch (e) {
      warn("page reorder failed", e);
    }
    const now = new Date();
    runtime.lastSyncAt = now;
    await extensionAPI.settings.set("lastSync", now.toISOString());
    await extensionAPI.settings.set("lastSyncDaysWritten", written);
    await extensionAPI.settings.set("lastSyncDaysRequested", daysForSync);
    if (daysForSync > settings.daysToSync) {
      await extensionAPI.settings.set("lastBackfill", now.toISOString());
    }
    if (!options.silent) {
      const suffix = failed ? ` (${failed} failed; see console)` : "";
      showStatusMessage(`Oura sync complete for ${written} day(s)${suffix}. See [[${settings.pageTitle}]].`, failed ? "warning" : "success");
    }
    return { written, dates };
  } catch (e) {
    err("sync failed:", e);
    if (!options.silent) showStatusMessage(`Oura sync failed: ${e.message}`, "error");
    return null;
  } finally {
    runtime.syncInProgress = false;
    await extensionAPI.settings.set("isSyncing", false);
  }
}

async function cleanupDuplicateDayRoots(extensionAPI) {
  const settings = readSettings(extensionAPI);
  const ouraPageUid = getPageUidByTitle(settings.pageTitle);
  if (!ouraPageUid) {
    showStatusMessage(`No [[${settings.pageTitle}]] page found.`, "warning");
    return { deleted: 0, days: [] };
  }
  const dayIndex = indexDayBlocksOnOuraPage(ouraPageUid);
  const toDelete = [];
  for (const [dayISO, roots] of dayIndex.entries()) {
    if (roots.length <= 1) continue;
    for (const root of roots.slice(0, -1)) toDelete.push({ dayISO, uid: root.uid });
  }
  if (toDelete.length === 0) {
    showStatusMessage("No duplicate Oura day roots found.", "success");
    return { deleted: 0, days: [] };
  }
  for (const item of toDelete) {
    await deleteBlockByUid(item.uid);
  }
  const days = [...new Set(toDelete.map((item) => item.dayISO))];
  showStatusMessage(`Deleted ${toDelete.length} older duplicate Oura day root block(s).`, "success");
  return { deleted: toDelete.length, days };
}

async function intervalCheck() {
  const extensionAPI = runtime.extensionAPI;
  if (!extensionAPI) return;
  const settings = readSettings(extensionAPI);
  const intervalMs = SYNC_INTERVAL_MS[settings.syncInterval] ?? 0;
  if (isBrowserOffline()) return;
  if (!settings.token || intervalMs <= 0) return;

  const lastSync = Date.parse(extensionAPI.settings.get("lastSync") || "");
  const heartbeat = Date.parse(extensionAPI.settings.get("syncHeartbeat") || "");
  const isSyncingSetting = asBool(extensionAPI.settings.get("isSyncing"), false);
  const heartbeatStale = isSyncingSetting && Number.isFinite(heartbeat) && Date.now() - heartbeat > HEARTBEAT_STALE_MS;
  const due = !Number.isFinite(lastSync) || Date.now() - lastSync >= intervalMs;
  if ((due || heartbeatStale) && !runtime.syncInProgress) {
    await syncOura(extensionAPI, { silent: false, reason: "interval" });
  }
}

function startDnpObserver(extensionAPI) {
  const observer = new MutationObserver(() => {
    if (runtime.dnpObserverTimer) window.clearTimeout(runtime.dnpObserverTimer);
    runtime.dnpObserverTimer = window.setTimeout(() => maybeSyncOnTodayDnp(extensionAPI), 250);
  });
  observer.observe(document.querySelector("#app") || document.body, { childList: true, subtree: true });
  runtime.observer = observer;
}

function startVisualizationObserver() {
  renderOuraVisualizations();
  const observer = new MutationObserver(() => {
    if (runtime.visualTimer) window.clearTimeout(runtime.visualTimer);
    runtime.visualTimer = window.setTimeout(renderOuraVisualizations, 200);
  });
  observer.observe(document.querySelector("#app") || document.body, { childList: true, subtree: true });
  runtime.visualObserver = observer;
}

function cleanupVisualizations() {
  if (runtime.visualTimer) window.clearTimeout(runtime.visualTimer);
  runtime.visualTimer = null;
  runtime.visualObserver?.disconnect();
  runtime.visualObserver = null;
  document.querySelectorAll(".oura-component").forEach((el) => {
    unmountVisualizationElement(el);
    el.remove();
  });
}

function renderOuraVisualizations() {
  renderSummaryVisualizations();
  renderSectionSummaryVisualizations();
  renderTrendVisualizations();
  renderHeartRateVisualizations();
  renderActivityLoadVisualizations();
  renderContributorVisualizations();
  renderStressVisualizations();
  renderTemperatureVisualizations();
  renderOxygenVisualizations();
  renderMyHealthVisualizations();
  renderWeeklySurfaceVisualizations();
}

const WEEKLY_VIZ_METRICS = [
  ["Sleep", "sleep_score", "#3a8f7a", "score"],
  ["Readiness", "readiness_score", "#27789d", "score"],
  ["Activity", "activity_score", "#c87a3d", "score"],
  ["HRV", "hrv", "#7e67c5", "ms"],
  ["RHR", "rhr", "#d46f2c", "bpm"],
  ["Steps", "steps", "#6aa695", "steps"],
];

const SUMMARY_NAV_TARGETS = {
  Sleep: "Sleep",
  Readiness: "Readiness",
  Activity: "Activity",
  Vitals: "Vitals",
  "My Health": "My Health",
  HRV: "Sleep",
  RHR: "Sleep",
  Steps: "Activity",
};
const SUMMARY_NAV_EVENT_CAPTURE = true;

const SUMMARY_DESCENDANT_VIZ_MARKERS = new Set(["oura-viz-sleep-stages", "oura-viz-trends", "oura-viz-contributors"]);

function isInsideSummaryVisualization(container) {
  const parentSummary = container.parentElement?.closest?.(".roam-block-container");
  let node = container.parentElement;
  while (node) {
    if (node !== container && node.classList?.contains("roam-block-container") && hasOuraMarker(node, "oura-viz-summary")) {
      return true;
    }
    node = node.parentElement;
  }
  return Boolean(parentSummary && parentSummary !== container && hasOuraMarker(parentSummary, "oura-viz-summary"));
}

function shouldSkipNestedSummaryViz(container, marker) {
  return SUMMARY_DESCENDANT_VIZ_MARKERS.has(marker) && isInsideSummaryVisualization(container);
}

function renderWeeklySurfaceVisualizations() {
  selectOuraBlocks("oura-week-summary").forEach((container) => {
    const text = blockText(container);
    const model = buildWeeklyReportModel(text);
    if (!model.sleepRows?.length && !Object.values(model.metrics).some(Boolean) && !model.drivers.length && !model.events.length) return;
    const signature = JSON.stringify(model);
    mountVisualization(container, "week-summary", signature, buildWeeklyReportView(model));
  });
}

function buildWeeklyReportModel(text) {
  const days = parseWeeklyDays(text);
  const windows = parseWeeklySleepWindows(text);
  const minutes = parseWeeklySleepMinutes(text);
  const sleepRows = windows.length > 0 ? windows.map((window, idx) => ({
    dayISO: days[idx] || null,
    label: days[idx] ? shortDateLabel(days[idx]) : `Day ${idx + 1}`,
    roamLabel: days[idx] ? dayAliasRoamString(days[idx], shortDateLabel(days[idx])) : null,
    window,
    asleepMinutes: window && Number.isFinite(minutes.asleep[idx]) ? minutes.asleep[idx] : null,
  })) : [];
  const sleepSummary = weeklySleepSummary(sleepRows);
  const metrics = Object.fromEntries(WEEKLY_VIZ_METRICS.map(([label, key, color, unit]) => [
    key,
    parseWeeklyMetric(text, label, key, color, unit),
  ]));
  const drivers = parseWeeklyDriverCounts(text).slice(0, 5).map(([label, count]) => ({
    label,
    roamLabel: pageLinkRoamString(label),
    count,
  }));
  const events = parseWeeklyContextEvents(text).slice(0, 5).map(([dayISO, labels]) => ({
    dayISO,
    label: shortDateLabel(dayISO),
    roamLabel: dayAliasRoamString(dayISO, shortDateLabel(dayISO)),
    labels: labels.map((label) => ({ label, roamLabel: pageLinkRoamString(label) })),
  }));
  return { sleepRows, sleepSummary, metrics, drivers, events };
}

function buildWeeklyReportView(model) {
  return reactView((React) => WeeklyReportComponent(React, model));
}

function WeeklyReportComponent(React, model) {
  const h = React.createElement;
  const sections = [
    WeeklyTrendsComponent(React, model),
    WeeklySleepTimingComponent(React, model),
    WeeklyContextComponent(React, model),
  ].filter(Boolean);
  if (sections.length === 0) return null;
  return h("div", { className: "oura-week-report" }, sections);
}

function WeeklySleepTimingComponent(React, { sleepRows, sleepSummary }) {
  const h = React.createElement;
  if (!sleepRows?.length) return null;
  return h("section", { className: "oura-week-section" }, [
    h("div", { className: "oura-week-title" }, "Sleep timing"),
    sleepRows?.length ? WeeklySleepPlotComponent(React, { rows: sleepRows, summary: sleepSummary }) : null,
    sleepRows?.length ? WeeklySleepSummaryComponent(React, { summary: sleepSummary }) : null,
  ].filter(Boolean));
}

function WeeklySleepPlotComponent(React, { rows, summary }) {
  const h = React.createElement;
  if (!rows?.length) return null;
  const ticks = weeklySleepScaleTicks();
  const style = { "--oura-week-day-count": String(rows.length) };
  const band = summary?.typicalWindow
    ? h("div", {
        className: "oura-week-sleep-typical-band",
        style: {
          top: `${summary.typicalWindow.top.toFixed(2)}%`,
          height: `${summary.typicalWindow.height.toFixed(2)}%`,
        },
        title: `Median in-bed window ${summary.typicalWindow.startLabel}-${summary.typicalWindow.endLabel}`,
      })
    : null;
  return h("div", {
    className: "oura-week-sleep-plot",
    style,
    role: "img",
    "aria-label": weeklySleepAriaLabel(rows, summary),
  }, [
    h("div", { className: "oura-week-sleep-axis", "aria-hidden": true }, ticks.map((tick) => (
      h("span", {
        key: tick.label,
        className: tick.midnight ? "oura-week-scale-midnight" : "",
        style: { top: `${tick.pct.toFixed(2)}%` },
      }, tick.label)
    ))),
    h("div", { className: "oura-week-sleep-chart" }, [
      h("div", { className: "oura-week-sleep-day-row" }, rows.map((row, idx) => (
        h("span", { key: row.dayISO || idx }, hText(React, row.roamLabel || row.label))
      ))),
      h("div", { className: "oura-week-sleep-body" }, [
        ...ticks.map((tick) => h("span", {
          key: `line-${tick.label}`,
          className: tick.midnight ? "oura-week-sleep-gridline oura-week-sleep-gridline-midnight" : "oura-week-sleep-gridline",
          style: { top: `${tick.pct.toFixed(2)}%` },
        })),
        band,
        ...rows.map((row, idx) => WeeklySleepColumnComponent(React, { row, key: row.dayISO || idx })),
      ].filter(Boolean)),
      h("div", { className: "oura-week-sleep-duration-row" }, rows.map((row, idx) => (
        h("span", { key: row.dayISO || idx }, row.window && Number.isFinite(row.asleepMinutes) ? fmtSecondsAsDuration(row.asleepMinutes * 60) : "—")
      ))),
    ]),
  ]);
}

function WeeklySleepColumnComponent(React, { row, key }) {
  const h = React.createElement;
  if (!row.window) {
    return h("div", { className: "oura-week-sleep-column oura-week-sleep-column-empty", key }, h("span", null, "—"));
  }
  return h("div", { className: "oura-week-sleep-column", key }, h("i", {
    style: { top: `${row.window.top.toFixed(2)}%`, height: `${row.window.height.toFixed(2)}%` },
    title: weeklySleepTooltip(row),
    "aria-label": weeklySleepTooltip(row),
  }));
}

function WeeklySleepSummaryComponent(React, { summary }) {
  const h = React.createElement;
  if (!summary) return null;
  const items = [
    summary.avgAsleep ? ["Avg asleep", summary.avgAsleep] : null,
    summary.bedRange ? ["Bed range", summary.bedRange] : null,
    summary.wakeRange ? ["Wake range", summary.wakeRange] : null,
  ].filter(Boolean);
  if (!items.length) return null;
  return h("div", { className: "oura-week-sleep-summary" }, items.map(([label, value]) => (
    h("span", { key: label }, [
      h("em", null, label),
      h("strong", null, value),
    ])
  )));
}

function WeeklyTrendsComponent(React, { metrics }) {
  const h = React.createElement;
  const rows = [metrics.sleep_score, metrics.readiness_score, metrics.activity_score, metrics.hrv, metrics.rhr].filter(Boolean);
  if (rows.length === 0) return null;
  return h("section", { className: "oura-week-section" }, [
    h("div", { className: "oura-week-title" }, "Weekly trends"),
    ...rows.map((metric) => WeeklyMetricComponent(React, { metric })),
  ]);
}

function WeeklyMetricComponent(React, { metric }) {
  const h = React.createElement;
  if (!metric) return null;
  const svg = buildWeeklyTrendSvg(metric, { width: 440, height: 58 });
  return h("div", { className: `oura-week-metric oura-week-metric-${metric.unit === "score" ? "score" : "measure"}`, key: metric.key }, [
    h("div", { className: "oura-week-metric-name" }, [
      h("span", null, hText(React, metric.label)),
      h("em", null, weeklyMetricUnitLabel(metric)),
    ]),
    h("div", { className: "oura-week-trend-chart" }, [
      RawHtmlComponent(React, "span", { className: "oura-raw-svg", "aria-hidden": true }, svg),
      h("div", { className: "oura-week-trend-labels" }, weeklyTrendLabels(metric).map((label) => (
        h("span", { key: label }, label)
      ))),
    ]),
    h("div", { className: "oura-week-metric-now" }, [
      h("strong", null, formatChartValue(metric.latest, metric.unit)),
      h("em", null, "latest"),
    ]),
    h("div", { className: "oura-week-metric-change" }, [
      h("strong", null, weeklyMetricDelta(metric)),
      h("em", null, `${metric.sampleCount}d`),
    ]),
  ]);
}

function weeklyMetricUnitLabel(metric) {
  if (metric.unit === "score") return "0-100 score";
  if (metric.unit === "steps") return "steps";
  return metric.unit;
}

function weeklyTrendLabels(metric) {
  return [
    `start ${formatChartValue(metric.first, metric.unit)}`,
    `avg ${formatChartValue(metric.avg, metric.unit)}`,
    `range ${formatChartValue(metric.min, metric.unit)}-${formatChartValue(metric.max, metric.unit)}`,
    `latest ${formatChartValue(metric.latest, metric.unit)}`,
  ];
}

function weeklyMetricDelta(metric) {
  return `${metric.arrow} ${formatChartValue(Math.abs(metric.diff), metric.unit)}`;
}

function weeklyTrendAriaLabel(metric) {
  return `${metric.label} weekly trend: ${weeklyTrendLabels(metric).join(", ")}, change ${weeklyMetricDelta(metric)} over ${metric.sampleCount} days`;
}

function weeklyTrendPath(points) {
  let open = false;
  return points.map((point) => {
    if (!point) {
      open = false;
      return "";
    }
    const command = open ? "L" : "M";
    open = true;
    return `${command}${point.x.toFixed(2)} ${point.y.toFixed(2)}`;
  }).filter(Boolean).join(" ");
}

function buildWeeklyTrendSvg(metric, { width = 440, height = 58 } = {}) {
  const values = metric?.values || [];
  const presentValues = metric?.presentValues || values.filter((n) => Number.isFinite(n));
  if (presentValues.length < 2) return "";
  const padX = 10;
  const padTop = 7;
  const padBottom = 9;
  const innerW = width - padX * 2;
  const innerH = height - padTop - padBottom;
  const slots = Math.max(values.length, presentValues.length, 2);
  const span = metric.max - metric.min;
  const domainPad = metric.unit === "score" ? 0 : Math.max(span * 0.22, metric.unit === "ms" ? 2 : 1);
  const domainMin = metric.unit === "score" ? 0 : Math.max(0, metric.min - domainPad);
  const domainMax = metric.unit === "score" ? 100 : metric.max + domainPad;
  const domainSpan = domainMax - domainMin || 1;
  const xFor = (idx) => padX + (idx / (slots - 1)) * innerW;
  const yFor = (value) => padTop + (1 - ((clamp(value, domainMin, domainMax) - domainMin) / domainSpan)) * innerH;
  const points = values.map((value, idx) => Number.isFinite(value)
    ? { x: xFor(idx), y: yFor(value), value, idx }
    : null);
  const finitePoints = points.filter(Boolean);
  const lastPoint = finitePoints[finitePoints.length - 1];
  const path = weeklyTrendPath(points);
  const vGrid = Array.from({ length: slots }, (_, idx) => (
    `<line x1="${xFor(idx).toFixed(2)}" y1="${padTop}" x2="${xFor(idx).toFixed(2)}" y2="${height - padBottom}" class="oura-week-trend-grid-v"></line>`
  )).join("");
  const hGridValues = metric.unit === "score"
    ? [85, 70, 60]
    : [domainMax, metric.avg, domainMin];
  const hGrid = hGridValues.map((value) => (
    `<line x1="${padX}" y1="${yFor(value).toFixed(2)}" x2="${width - padX}" y2="${yFor(value).toFixed(2)}" class="oura-week-trend-grid-h"></line>`
  )).join("");
  const band = (top, bottom, cls) => {
    const y = yFor(top);
    const h = Math.max(1, yFor(bottom) - y);
    return `<rect x="${padX}" y="${y.toFixed(2)}" width="${innerW}" height="${h.toFixed(2)}" class="${cls}"></rect>`;
  };
  const bands = metric.unit === "score"
    ? [
        band(100, 85, "oura-week-score-band-optimal"),
        band(85, 70, "oura-week-score-band-good"),
        band(70, 60, "oura-week-score-band-fair"),
        band(60, 0, "oura-week-score-band-low"),
      ].join("")
    : "";
  const avgLine = metric.unit === "score" ? "" : `<line x1="${padX}" y1="${yFor(metric.avg).toFixed(2)}" x2="${width - padX}" y2="${yFor(metric.avg).toFixed(2)}" class="oura-week-trend-avg-line"></line>`;
  const markers = finitePoints.map((point) => (
    `<circle cx="${point.x.toFixed(2)}" cy="${point.y.toFixed(2)}" r="${point === lastPoint ? "3.1" : "2.1"}" class="${point === lastPoint ? "oura-week-trend-dot-latest" : "oura-week-trend-dot"}"></circle>`
  )).join("");
  return `<svg class="oura-week-trend-svg${metric.unit === "score" ? " oura-week-score-trend-svg" : ""}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(weeklyTrendAriaLabel(metric))}" style="--oura-trend-color:${escapeHtml(metric.color)}">${bands}${vGrid}${hGrid}${avgLine}<path d="${path}" class="oura-week-trend-line"></path>${markers}</svg>`;
}

function WeeklyContextComponent(React, { drivers, events }) {
  const h = React.createElement;
  if (!drivers?.length && !events?.length) return null;
  const driverRows = drivers?.length
    ? h("div", { className: "oura-week-chip-row" }, drivers.map((driver) => (
        h("span", { key: driver.label }, [
          hText(React, driver.roamLabel || driver.label),
          " ",
          h("strong", null, driver.count),
        ])
      )))
    : null;
  const eventRows = events?.length
    ? h("div", { className: "oura-week-events" }, events.map((event) => (
        h("span", { key: event.dayISO }, [
          h("em", null, hText(React, event.roamLabel || event.label)),
          ...event.labels.flatMap((item, idx) => [
            idx > 0 ? " / " : "",
            hText(React, item.roamLabel || item.label),
          ]),
        ])
      )))
    : null;
  const title = drivers?.length ? "Most frequent low contributors" : "Context";
  return h("section", { className: "oura-week-section" }, [
    h("div", { className: "oura-week-title" }, title),
    driverRows,
    drivers?.length && eventRows ? h("div", { className: "oura-week-title oura-week-subtitle" }, "Context") : null,
    eventRows,
  ].filter(Boolean));
}

function parseWeeklyMetric(text, label, key, color, unit) {
  const line = text.match(new RegExp(`${key}-trend::?\\s*([^\\n]+)`, "i"));
  if (!line) return null;
  const values = line[1]
    .replace(/\s+#\.[A-Za-z][-\w]*.*$/, "")
    .split(",")
    .map((s) => s.trim())
    .map((s) => (s === "" ? null : Number(s)));
  const presentValues = values.filter((n) => Number.isFinite(n));
  if (presentValues.length < 2) return null;
  const min = Math.min(...presentValues);
  const max = Math.max(...presentValues);
  const latest = presentValues[presentValues.length - 1];
  const first = presentValues[0];
  const avg = presentValues.reduce((sum, n) => sum + n, 0) / presentValues.length;
  const diff = latest - first;
  return {
    label,
    key,
    color,
    unit,
    values,
    presentValues,
    sampleCount: presentValues.length,
    slotCount: values.length,
    min,
    max,
    avg,
    latest,
    first,
    diff,
    arrow: diff > 0 ? "↑" : diff < 0 ? "↓" : "→",
  };
}

function dayAliasRoamString(dayISO, label = shortDateLabel(dayISO)) {
  const title = roamPageTitleFromISO(dayISO, window.roamAlphaAPI?.util?.dateToPageTitle);
  return `[${label}]([[${title}]])`;
}

function pageLinkRoamString(label) {
  const clean = String(label || "").replace(/[\[\]]/g, "").trim();
  return clean ? `[[${clean}]]` : "";
}

function parseWeeklyDays(text) {
  const line = text.match(/days::?\s*([0-9,\-\s]+)/i)?.[1] || "";
  return line.split(",").map((s) => s.trim()).filter(Boolean);
}

function parseWeeklySleepWindows(text) {
  const raw = text.match(/sleep-window-trend::?\s*([^\n]+)/i)?.[1]?.replace(/\s+#\.[A-Za-z][-\w]*.*$/, "") || "";
  if (!raw) return [];
  return raw.split(",").map((token) => {
    const m = token.trim().match(/^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/);
    if (!m) return null;
    return sleepWindowLayout(m[1], m[2]);
  });
}

function sleepWindowLayout(startLabel, endLabel) {
  let start = clockMinutes(startLabel);
  let end = clockMinutes(endLabel);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start < WEEKLY_SLEEP_AXIS_START_MIN) start += 24 * 60;
  if (end <= start) end += 24 * 60;
  const top = sleepAxisPctFromMinutes(start);
  const bottom = sleepAxisPctFromMinutes(end);
  const height = Math.max(2, bottom - top);
  return { startLabel, endLabel, left: top, width: height, top, height, startMinutes: start, endMinutes: end };
}

function weeklySleepScaleTicks() {
  return [
    { label: "18:00" },
    { label: "22:00" },
    { label: "00:00", midnight: true },
    { label: "02:00" },
    { label: "06:00" },
    { label: "10:00" },
  ].map((tick) => ({ ...tick, pct: sleepAxisPct(tick.label) }));
}

function sleepAxisPct(label) {
  let minutes = clockMinutes(label);
  if (!Number.isFinite(minutes)) return 0;
  if (minutes < WEEKLY_SLEEP_AXIS_START_MIN) minutes += 24 * 60;
  return sleepAxisPctFromMinutes(minutes);
}

function sleepAxisPctFromMinutes(minutes) {
  return clamp(((minutes - WEEKLY_SLEEP_AXIS_START_MIN) / (WEEKLY_SLEEP_AXIS_END_MIN - WEEKLY_SLEEP_AXIS_START_MIN)) * 100, 0, 100);
}

function weeklySleepSummary(rows) {
  const valid = (rows || []).filter((row) => row.window);
  if (!valid.length) return null;
  const starts = valid.map((row) => row.window.startMinutes).filter(Number.isFinite);
  const ends = valid.map((row) => row.window.endMinutes).filter(Number.isFinite);
  const asleep = valid.map((row) => row.asleepMinutes).filter(Number.isFinite);
  const startMedian = medianNumber(starts);
  const endMedian = medianNumber(ends);
  const typicalWindow = Number.isFinite(startMedian) && Number.isFinite(endMedian)
    ? axisWindowFromMinutes(startMedian, endMedian)
    : null;
  const avgAsleep = asleep.length
    ? fmtSecondsAsDuration(Math.round(asleep.reduce((sum, n) => sum + n, 0) / asleep.length) * 60)
    : null;
  return {
    typicalWindow,
    avgAsleep,
    bedRange: formatClockRangeFromMinutes(Math.min(...starts), Math.max(...starts)),
    wakeRange: formatClockRangeFromMinutes(Math.min(...ends), Math.max(...ends)),
  };
}

function axisWindowFromMinutes(start, end) {
  const top = sleepAxisPctFromMinutes(start);
  const bottom = sleepAxisPctFromMinutes(end);
  return {
    startLabel: formatClockFromAxisMinutes(start),
    endLabel: formatClockFromAxisMinutes(end),
    top,
    height: Math.max(2, bottom - top),
  };
}

function formatClockRangeFromMinutes(start, end) {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return `${formatClockFromAxisMinutes(start)}-${formatClockFromAxisMinutes(end)}`;
}

function formatClockFromAxisMinutes(value) {
  const minutes = ((Math.round(value) % (24 * 60)) + (24 * 60)) % (24 * 60);
  const hh = Math.floor(minutes / 60);
  const mm = minutes % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function medianNumber(values) {
  const nums = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

function weeklySleepTooltip(row) {
  const parts = [row.label, `${row.window.startLabel}-${row.window.endLabel}`];
  if (Number.isFinite(row.asleepMinutes)) parts.push(`${fmtSecondsAsDuration(row.asleepMinutes * 60)} asleep`);
  return parts.join(" · ");
}

function weeklySleepAriaLabel(rows, summary) {
  const intro = summary?.avgAsleep ? `Weekly sleep timing. Average asleep ${summary.avgAsleep}.` : "Weekly sleep timing.";
  const entries = (rows || []).map((row) => row.window ? weeklySleepTooltip(row) : `${row.label} no sleep window`).join("; ");
  return `${intro} ${entries}`.trim();
}

function clockMinutes(label) {
  const m = String(label).match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function parseWeeklySleepMinutes(text) {
  const raw = text.match(/sleep-minutes-trend::?\s*([^\n]+)/i)?.[1]?.replace(/\s+#\.[A-Za-z][-\w]*.*$/, "") || "";
  const parseList = (name) => {
    const m = raw.match(new RegExp(`${name}=([0-9,]*)`, "i"));
    return (m?.[1] || "").split(",").map((s) => {
      const token = s.trim();
      if (!token) return null;
      const n = Number(token);
      return Number.isFinite(n) ? n : null;
    });
  };
  return { asleep: parseList("asleep"), inBed: parseList("in_bed") };
}

function parseWeeklyDriverCounts(text) {
  const raw = text.match(/driver-counts::?\s*([^\n]+)/i)?.[1]?.replace(/\s+#\.[A-Za-z][-\w]*.*$/, "") || "";
  return raw.split(",").map((token) => {
    const [label, count] = token.split("=");
    const n = Number(count);
    return [label?.trim(), n];
  }).filter(([label, count]) => label && Number.isFinite(count));
}

function parseWeeklyContextEvents(text) {
  const raw = text.match(/context-events::?\s*([^\n]+)/i)?.[1]?.replace(/\s+#\.[A-Za-z][-\w]*.*$/, "") || "";
  return raw.split(",").map((token) => {
    const [day, labels] = token.split(":");
    return [day?.trim(), labels ? labels.split("|").map((s) => s.trim()).filter(Boolean) : []];
  }).filter(([day, labels]) => day && labels.length > 0);
}

function shortDateLabel(dayISO) {
  const d = dateFromISODate(dayISO);
  if (!d) return dayISO;
  return d.toLocaleDateString(undefined, { weekday: "short" });
}


function renderSummaryVisualizations() {
  selectOuraBlocks("oura-viz-summary").forEach((container) => {
    const text = blockText(container);
    const showPending = isOnTodayDnp();
    const model = buildDailyReportModel(text, showPending);
    if (!model.hasData) return;
    const pending = model.pendingLabels;
    const lastSyncDisplay = showPending && runtime.lastSyncAt ? formatSyncedAt(runtime.lastSyncAt) : null;
    const footerParts = [
      lastSyncDisplay ? `Synced ${lastSyncDisplay}` : null,
      model.sleepEdited ? "Bedtime edited" : null,
      pending.length > 0 ? `${pending.length} pending: ${pending.join(", ")}` : null,
    ].filter(Boolean);
    const dayISO = findDayISOForRenderedBlock(container) || findDayISOBySummarySourceText(text);
    const signature = JSON.stringify({ model, footerParts, dayISO });
    mountVisualization(container, "summary", signature, buildDailyReportView(model, footerParts, dayISO), { dayISO });
  });
}

export function buildDailyReportModel(text, showPending) {
  const baselines = parseSummaryBaselines(text);
  const contribs = parseHiddenContributors(text);
  const availability = parseDataAvailability(text);
  const sleepState = parseSleepState(text);
  const scores = parseSummaryScores(text, baselines, contribs).map((score) => ({
    ...score,
    emptyState: scoreEmptyState(score, availability, sleepState, showPending),
  }));
  const stats = parseSummaryStats(text, baselines);
  const scoreByLabel = Object.fromEntries(scores.map((s) => [s.label, s]));
  const statByLabel = Object.fromEntries(stats.map((s) => [s.label, s]));
  const sleepWindow = normalizeSleepWindow(parseSleepWindow(text));
  const phase = parseSummaryPhase(text);
  const ranges = parseSummaryRanges(text);
  const drivers = parseDailyDrivers(text);
  const activity = parseActivityProgress(text);
  const sleepEmptyState = sleepSnapshotEmptyState(scoreByLabel.Sleep, availability, sleepState, showPending);
  const visibleScores = scores.filter((s) => s.present || s.emptyState?.visible);
  const visibleStats = stats.filter((s) => s.present || showPending);
  const hasData = visibleScores.length > 0
    || visibleStats.length > 0
    || sleepEmptyState?.visible
    || Boolean(phase || sleepWindow || drivers.length || activity);
  return {
    hasData,
    showPending,
    availability,
    sleepState,
    sleepEmptyState,
    sleepEdited: sleepState.reason === "bedtime_edit",
    readiness: scoreByLabel.Readiness,
    sleepScore: scoreByLabel.Sleep,
    activityScore: scoreByLabel.Activity,
    hrv: statByLabel.HRV,
    rhr: statByLabel.RHR,
    steps: statByLabel.Steps,
    sleepWindow,
    phase,
    readinessRange: ranges.Readiness || null,
    drivers,
    activity,
    pendingLabels: [
      ...visibleScores.filter((c) => c.emptyState?.kind === "pending"),
      ...visibleStats.filter((c) => !c.present && showPending),
    ].map((c) => c.label),
  };
}

function hasAvailabilityValue(availability, key) {
  return availability && Object.prototype.hasOwnProperty.call(availability, key);
}

function isSleepTooShortState(sleepState) {
  return sleepState?.type === "deleted" || sleepState?.durationsNull;
}

function scoreEmptyState(score, availability, sleepState, showPending) {
  if (score?.present) return null;
  const label = score?.label;
  const availabilityKey = { Sleep: "sleep", Readiness: "readiness", Activity: "activity" }[label];
  const known = hasAvailabilityValue(availability, availabilityKey);
  if (label === "Sleep") {
    if (sleepState?.type === "rest") return { visible: true, kind: "rest", label: "Rest mode" };
    if (isSleepTooShortState(sleepState)) return { visible: true, kind: "missing", label: "Too short" };
    if (showPending && (known || !Object.keys(availability || {}).length)) return { visible: true, kind: "pending", label: "Pending" };
    if (known) return { visible: true, kind: "missing", label: "No data" };
    return null;
  }
  if (label === "Readiness" || label === "Activity") {
    if (showPending && (known || !Object.keys(availability || {}).length)) return { visible: true, kind: "pending", label: "Pending" };
    if (known) return { visible: true, kind: "missing", label: "No score" };
  }
  return null;
}

function sleepSnapshotEmptyState(sleepScore, availability, sleepState, showPending) {
  if (sleepScore?.present) return null;
  const knownSleep = hasAvailabilityValue(availability, "sleep");
  if (sleepState?.type === "rest") return { visible: true, kind: "rest", message: "Rest mode" };
  if (isSleepTooShortState(sleepState)) return { visible: true, kind: "missing", message: "Sleep too short to score" };
  if (showPending && (knownSleep || !Object.keys(availability || {}).length)) {
    return { visible: true, kind: "pending", message: "Last night not synced yet" };
  }
  if (knownSleep) return { visible: true, kind: "missing", message: "No sleep recorded" };
  return null;
}

function normalizeSleepWindow(row) {
  if (!row) return null;
  const out = { ...row };
  if (out.efficiency != null) {
    const n = Number(out.efficiency);
    out.efficiency = Number.isFinite(n) ? Math.round(n) : null;
  }
  return out;
}

function buildDailyReportView(model, footerParts, dayISO) {
  return reactView((React) => DailyReportComponent(React, { model, footerParts, dayISO }));
}

function readExpandedState(dayISO) {
  if (!dayISO || typeof window === "undefined") return false;
  try {
    return window.localStorage?.getItem(`oura.summary.expanded.${dayISO}`) === "1";
  } catch {
    return false;
  }
}

function writeExpandedState(dayISO, value) {
  if (!dayISO || typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(`oura.summary.expanded.${dayISO}`, value ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function toggleDailyReportExpanded(rootEl, dayISO) {
  if (!rootEl) return;
  const next = rootEl.dataset.mode !== "expanded";
  rootEl.dataset.mode = next ? "expanded" : "compact";
  writeExpandedState(dayISO, next);
  const trigger = rootEl.querySelector(".oura-sleep-snapshot");
  if (trigger) trigger.setAttribute("aria-expanded", next ? "true" : "false");
  const arrow = rootEl.querySelector(".oura-snapshot-disclosure i");
  if (arrow) arrow.textContent = next ? "⌃" : "⌄";
  const label = rootEl.querySelector(".oura-snapshot-disclosure em");
  if (label) label.textContent = next ? "Hide stages" : "Show stages";
}

function DailyReportComponent(React, { model, footerParts, dayISO }) {
  const h = React.createElement;
  const expanded = readExpandedState(dayISO);
  const handleToggle = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const root = event.currentTarget.closest(".oura-daily-report");
    toggleDailyReportExpanded(root, dayISO);
  };
  return h("div", {
    className: "oura-daily-report",
    "data-mode": expanded ? "expanded" : "compact",
  }, [
    ScoreStripComponent(React, { model, statusParts: footerParts, key: "scores" }),
    SleepSnapshotComponent(React, { model, expanded, onToggle: handleToggle, key: "snapshot" }),
    h("hr", { className: "oura-region-divider", key: "divider" }),
    SleepArchitectureComponent(React, { model, key: "architecture" }),
    h("div", { className: "oura-bottom-band", key: "band" }, [
      OutlookComponent(React, { model, key: "outlook" }),
      ActivityFooterComponent(React, { model, key: "activity" }),
    ].filter(Boolean)),
  ].filter(Boolean));
}

function summaryNavData(target) {
  return {
    "data-oura-summary-target": target,
    title: `Open ${target} section`,
  };
}

function ScoreStripComponent(React, { model, statusParts }) {
  const h = React.createElement;
  const items = [
    SummaryScoreItemComponent(React, { label: "Sleep", score: model.sleepScore, key: "sleep" }),
    SummaryScoreItemComponent(React, { label: "Readiness", score: model.readiness, key: "readiness" }),
    SummaryScoreItemComponent(React, { label: "Activity", score: model.activityScore, key: "activity" }),
  ].filter(Boolean);
  if (items.length === 0) return null;
  const status = (statusParts || []).filter(Boolean).join(" · ");
  return h("section", { className: "oura-score-strip" }, [
    h("div", { className: "oura-score-strip-items", key: "items" }, items),
    status ? h("span", { className: "oura-score-strip-status", key: "status" }, status) : null,
  ].filter(Boolean));
}

function SummaryScoreItemComponent(React, { label, score }) {
  const h = React.createElement;
  if (!score?.present) {
    const state = score?.emptyState;
    if (!state?.visible) return null;
    const stateClass = state.kind === "pending" ? "oura-score-strip-pending" : "oura-score-strip-empty";
    return h("button", {
      type: "button",
      className: `oura-score-strip-item oura-stat-tile ${stateClass} oura-summary-nav`,
      ...summaryNavData(label),
    }, [
      h("em", { className: "oura-tile-label" }, hText(React, label)),
      h("div", { className: "oura-tile-value" }, [
        h("strong", null, "--"),
        h("small", null, state.label),
      ]),
    ]);
  }
  const tier = score.tier || scoreTier(score.value);
  return h("button", {
    type: "button",
    className: `oura-score-strip-item oura-stat-tile oura-score-strip-${tier} oura-summary-nav`,
    ...summaryNavData(label),
  }, [
    h("em", { className: "oura-tile-label" }, hText(React, label)),
    h("div", { className: "oura-tile-value" }, [
      h("strong", null, score.value),
      h("small", null, tierLabel(tier)),
    ]),
  ]);
}

function ScoreRangeComponent(React, { value, range, className }) {
  if (!range || !Number.isFinite(value)) return null;
  const h = React.createElement;
  const low = clamp(range.low, 0, 100);
  const high = clamp(range.high, 0, 100);
  const marker = clamp(value, 0, 100);
  const fillLeft = Math.min(low, high);
  const fillWidth = Math.max(2, Math.abs(high - low));
  const content = h("div", { className: "oura-score-range-wrap" }, [
    h("div", {
      className: "oura-score-range",
      "aria-label": `${rangeKindLabel(range)} ${range.low} to ${range.high}; current ${value}`,
    }, [
      h("span", { className: "oura-score-range-band", style: { left: `${fillLeft}%`, width: `${fillWidth}%` } }),
      h("span", { className: "oura-score-range-median", style: { left: `${clamp(range.median ?? value, 0, 100)}%` } }),
      h("span", { className: "oura-score-range-marker", style: { left: `${marker}%` } }),
    ]),
    h("div", { className: "oura-score-range-labels" }, [
      h("span", null, String(range.low)),
      h("span", null, String(range.high)),
    ]),
  ]);
  return className ? h("div", { className }, content) : content;
}

function sleepSnapshotParts(model) {
  const phase = model.phase;
  const sleepWindow = model.sleepWindow || {};
  const phaseAsleep = phase ? asleepDurationFromPhase(phase) : null;
  const asleep = sleepWindow.asleep || phaseAsleep || null;
  const start = sleepWindow.start || null;
  const end = sleepWindow.end || null;
  return { asleep, start, end };
}

function SleepSnapshotComponent(React, { model, expanded, onToggle }) {
  const h = React.createElement;
  const { asleep, start, end } = sleepSnapshotParts(model);
  const range = start && end;
  const emptyState = model.sleepEmptyState;
  if (!asleep && !range && !emptyState?.visible && !model.showPending) return null;
  const arrow = expanded ? "⌃" : "⌄";
  const detailLabel = expanded ? "Hide stages" : "Show stages";
  const hasData = Boolean(asleep || range);
  const isToday = model.showPending;
  let emptyMessage;
  if (emptyState?.message) {
    emptyMessage = emptyState.message;
  } else if (model.sleepScore?.present) {
    emptyMessage = "Sleep stages unavailable";
  } else if (isToday) {
    emptyMessage = "Last night not synced yet";
  } else {
    emptyMessage = "No sleep recorded";
  }
  const rangeContent = range
    ? [
        start,
        h("span", { className: "oura-snapshot-arrow", "aria-hidden": true, key: "arrow" }, " → "),
        end,
      ]
    : ["—"];
  const body = hasData
    ? [
        h("div", { className: "oura-snapshot-window oura-stat-tile", key: "window" }, [
          h("em", { className: "oura-tile-label" }, "Slept"),
          h("strong", { className: "oura-snapshot-window-value" }, rangeContent),
        ]),
        h("div", { className: "oura-snapshot-asleep oura-stat-tile", "data-empty": asleep ? "false" : "true", key: "asleep" }, [
          h("em", { className: "oura-tile-label" }, "Asleep"),
          h("strong", null, asleep || "—"),
        ]),
      ].filter(Boolean)
    : [h("span", { className: "oura-snapshot-empty", key: "empty" }, emptyMessage)];
  return h("button", {
    type: "button",
    className: "oura-sleep-snapshot",
    "aria-expanded": expanded ? "true" : "false",
    title: detailLabel,
    onClick: onToggle,
  }, [
    ...body,
    h("span", { className: "oura-snapshot-disclosure", "aria-hidden": true, key: "disclosure" }, [
      h("em", null, detailLabel),
      h("i", null, arrow),
    ]),
  ].filter(Boolean));
}

function SleepArchitectureComponent(React, { model }) {
  const h = React.createElement;
  const phase = model.phase;
  const sleepWindow = model.sleepWindow || {};
  const inBed = sleepWindow.in_bed || null;
  const efficiency = Number.isFinite(Number(sleepWindow.efficiency)) ? Math.round(Number(sleepWindow.efficiency)) : null;
  const subtitleParts = [
    inBed ? `${inBed} in bed` : null,
    efficiency != null ? `${efficiency}% efficient` : null,
  ].filter(Boolean);
  const sleepTimeline = phase
    ? SleepTimelineComponent(React, { phase, start: sleepWindow.start, end: sleepWindow.end, className: "oura-sleep-chart", width: 640, height: 32, includeTotals: true })
    : null;
  const physiologyStats = [model.hrv, model.rhr].filter((s) => s?.present);
  const physiologyRow = physiologyStats.length
    ? h("div", { className: "oura-architecture-physiology" }, physiologyStats.map((stat) => {
        const { number, unit } = splitNumericValue(stat.value);
        const delta = stat.delta && stat.delta.diff !== 0
          ? h("small", { title: "vs 7-day average" }, formatPlainDelta(stat.delta))
          : null;
        return h("div", { className: "oura-stat-tile", key: stat.label }, [
          h("em", { className: "oura-tile-label" }, stat.label),
          h("div", { className: "oura-tile-value" }, [
            h("strong", null, number),
            unit ? h("span", { className: "oura-tile-unit" }, unit) : null,
            delta,
          ].filter(Boolean)),
        ]);
      }))
    : null;
  if (!sleepTimeline && subtitleParts.length === 0 && !physiologyRow && !model.showPending) return null;
  return h("section", {
    className: "oura-sleep-architecture oura-summary-nav-surface",
    role: "button",
    tabIndex: 0,
    ...summaryNavData("Sleep"),
  }, [
    subtitleParts.length
      ? h("div", { className: "oura-architecture-subtitle" }, subtitleParts.join(" · "))
      : null,
    sleepTimeline || h("div", { className: "oura-empty-chart" }, model.sleepScore?.present ? "Waiting for sleep stages" : "Waiting for sleep data"),
    physiologyRow,
  ].filter(Boolean));
}

function RawHtmlComponent(React, tag, props, html) {
  return React.createElement(tag, { ...props, dangerouslySetInnerHTML: { __html: html } });
}

function SleepTimelineComponent(React, { phase, start, end, className, width, height, includeTotals = false }) {
  if (!phase) return null;
  const h = React.createElement;
  const chartClass = className || "oura-sleep-chart";
  const markers = sleepPhaseDerivedMarkers(phase);
  const chart = h("div", { className: chartClass }, [
    RawHtmlComponent(React, "span", { className: "oura-raw-svg", "aria-hidden": true }, buildSleepStageSvg(phase, { width: width || 640, height: height || 32 })),
    TimeAnchorsComponent(React, { start, end }),
    markers.length ? h("div", { className: "oura-stage-derived-markers", "aria-hidden": true }, markers.map((marker) => (
      h("span", {
        key: marker.label,
        className: `oura-stage-derived-marker oura-stage-derived-marker-${marker.kind}`,
        style: { left: `${marker.pct.toFixed(2)}%` },
        title: marker.label,
      })
    ))) : null,
  ]);
  return h(React.Fragment, null, [
    chart,
    includeTotals ? StageTotalsComponent(React, { phase }) : null,
  ]);
}

function TimeAnchorsComponent(React, { start, end }) {
  if (!start || !end) return null;
  const h = React.createElement;
  return h("div", { className: "oura-stage-anchors", "aria-label": `In-bed window ${start} to ${end}` }, [
    h("span", { title: "In bed" }, start),
    h("span", { title: "Out of bed" }, end),
  ]);
}

function StageTotalsComponent(React, { phase }) {
  const h = React.createElement;
  const items = sleepStageTotalItems(phase);
  if (items.length === 0) return null;
  return h("div", { className: "oura-stage-totals" }, items.map(({ label, className, duration }) => (
    h("span", { key: label }, [
      h("i", { className: `oura-stage-dot ${className}` }),
      `${label} ${duration}`,
    ])
  )));
}

function RecoveryPhysiologyComponent(React, { model }) {
  const h = React.createElement;
  const stats = [model.hrv, model.rhr].filter((s) => s?.present || model.showPending);
  if (stats.length === 0) return null;
  return h("div", {
    className: "oura-recovery-line oura-summary-nav-surface",
    role: "button",
    tabIndex: 0,
    ...summaryNavData("Readiness"),
  }, [
    h("span", { className: "oura-kicker" }, "Recovery physiology"),
    h("div", { className: "oura-recovery-stats" }, stats.map((stat) => {
      if (!stat.present) {
        return h("span", { className: "oura-recovery-stat oura-metric-pending", key: stat.label }, [
          h("em", null, hText(React, stat.label)),
          h("strong", null, "—"),
        ]);
      }
      const { number, unit } = splitNumericValue(stat.value);
      const delta = stat.delta && stat.delta.diff !== 0
        ? h("small", { title: "vs 7-day average" }, formatPlainDelta(stat.delta))
        : null;
      return h("span", { className: "oura-recovery-stat", key: stat.label }, [
        h("em", null, hText(React, stat.label)),
        h("strong", null, number),
        unit ? h("span", { className: "oura-recovery-unit" }, unit) : null,
        delta,
      ].filter(Boolean));
    })),
  ]);
}

function OutlookComponent(React, { model }) {
  const h = React.createElement;
  const r = model.readiness;
  const emptyState = r?.emptyState;
  if (!r?.present && !emptyState?.visible) return null;
  const tier = r?.present ? (r.tier || scoreTier(r.value)) : null;
  const range = model.readinessRange;
  const limiting = pickLimitingDrivers(model.drivers, "Readiness", tier);
  const rangeNode = r?.present
    ? ScoreRangeComponent(React, { value: r.value, range, className: "oura-outlook-range" })
    : null;
  const rangeMeta = range
    ? h("span", { className: "oura-outlook-range-meta" }, `${rangeKindLabel(range)} ${range.low}–${range.high}`)
    : (r?.present && r.delta && r.delta.diff !== 0
      ? h("span", { className: "oura-outlook-range-meta", title: "vs 7-day average" }, formatPlainDelta(r.delta))
      : null);
  return h("section", {
    className: "oura-outlook oura-stat-tile oura-summary-nav-surface",
    role: "button",
    tabIndex: 0,
    ...summaryNavData("Readiness"),
  }, [
    h("em", { className: "oura-tile-label" }, "Outlook"),
    h("div", { className: "oura-tile-value" }, [
      r?.present
        ? h("strong", { className: "oura-outlook-number" }, String(r.value))
        : h("strong", { className: "oura-outlook-number" }, "—"),
      tier
        ? h("span", { className: `oura-outlook-tier oura-tier-${tier}` }, tierLabel(tier))
        : (r?.present ? null : h("span", { className: `oura-outlook-tier oura-tier-${emptyState?.kind || "pending"}` }, emptyState?.label || "Pending")),
      rangeMeta,
    ].filter(Boolean)),
    rangeNode,
    limiting.length
      ? h("div", { className: "oura-outlook-limiters", title: "Lowest Oura contributor scores for the day" }, [
          h("em", null, "Limited by"),
          h("span", null, limiting.map((d) => d.label).join(" · ")),
        ])
      : null,
  ].filter(Boolean));
}

function ActivityFooterComponent(React, { model }) {
  const h = React.createElement;
  const activity = model.activity || {};
  const stepsRaw = activity.steps ?? model.steps?.raw;
  const active = activity.active_kcal;
  const target = activity.target_kcal;
  if (![stepsRaw, active, target].some((v) => v != null) && !model.showPending) return null;
  const stepsNumber = Number.isFinite(Number(stepsRaw))
    ? formatStepsCompact(Number(stepsRaw))
    : null;
  const hasProgress = Number.isFinite(Number(active)) && Number.isFinite(Number(target)) && Number(target) > 0;
  const pct = hasProgress ? clamp((Number(active) / Number(target)) * 100, 0, 100) : null;
  return h("button", {
    type: "button",
    className: "oura-activity-footer oura-stat-tile oura-summary-nav",
    ...summaryNavData("Activity"),
  }, [
    h("em", { className: "oura-tile-label" }, "Activity"),
    h("div", { className: "oura-tile-value" }, [
      stepsNumber
        ? h("strong", null, stepsNumber)
        : h("strong", null, "—"),
      h("span", { className: "oura-tile-unit" }, "steps"),
      hasProgress ? h("span", { className: "oura-activity-kcal" }, `${Math.round(Number(active))}/${Math.round(Number(target))} kcal`) : null,
    ].filter(Boolean)),
    hasProgress
      ? h("div", { className: "oura-activity-progress-row" }, [
          h("div", { className: "oura-activity-progress", "aria-hidden": true }, h("span", { style: { width: `${pct.toFixed(1)}%` } })),
          h("span", { className: "oura-activity-pct" }, `${Math.round(pct)}%`),
        ])
      : null,
  ].filter(Boolean));
}

function CardFooterComponent(React, { footerParts }) {
  const h = React.createElement;
  const status = (footerParts || []).filter(Boolean).join(" · ");
  if (!status) return null;
  return h("div", { className: "oura-card-footer" }, status);
}

function formatStepsCompact(value) {
  if (!Number.isFinite(value)) return "—";
  try {
    const compact = new Intl.NumberFormat("en-US", {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(value);
    return compact.toLowerCase().replace(/\.0(?=[a-z])/, "");
  } catch {
    return Math.round(value).toLocaleString("en-US");
  }
}

function splitNumericValue(value) {
  if (value == null) return { number: "—", unit: null };
  const str = String(value).trim();
  const match = str.match(/^(-?[0-9.,]+)\s+(.+)$/);
  if (match) return { number: match[1], unit: match[2] };
  return { number: str, unit: null };
}

function pickLimitingDrivers(drivers, group, tier) {
  if (!Array.isArray(drivers) || drivers.length === 0) return [];
  if (tier !== "fair" && tier !== "pay-attention") return [];
  const seen = new Set();
  const picks = [];
  for (const d of drivers) {
    if (!d || d.group !== group) continue;
    if (seen.has(d.label)) continue;
    seen.add(d.label);
    picks.push(d);
    if (picks.length >= 2) break;
  }
  return picks;
}

function sleepPhaseDerivedMarkers(phase) {
  const chars = String(phase || "").trim().split("");
  if (chars.length < 2) return [];
  const firstSleep = chars.findIndex((code) => code && code !== "4");
  let lastSleep = -1;
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    if (chars[i] && chars[i] !== "4") {
      lastSleep = i;
      break;
    }
  }
  const markers = [];
  if (firstSleep > 0) {
    markers.push({ kind: "sleep", label: "First sleep", pct: clamp((firstSleep / chars.length) * 100, 0, 100) });
  }
  const finalWakePct = clamp(((lastSleep + 1) / chars.length) * 100, 0, 100);
  if (lastSleep >= 0 && finalWakePct < 99) {
    markers.push({ kind: "wake", label: "Final wake", pct: finalWakePct });
  }
  return markers;
}

function renderSectionSummaryVisualizations() {
  renderSleepSectionSummaries();
  renderReadinessSectionSummaries();
  renderActivitySectionSummaries();
  renderVitalsSectionSummaries();
}

function renderSleepSectionSummaries() {
  selectOuraBlocks("oura-viz-sleep-section").forEach((container) => {
    const text = blockText(container);
    const phase = text.match(/sleep-phase-5-min::?\s*([1-4]+)/)?.[1] || "";
    const bedtime = parseTextValue(text, "Bedtime");
    const [start, end] = splitTimeRange(bedtime);
    const stats = [
      sectionStat("Total", parseTextValue(text, "Total sleep")),
      sectionStat("In bed", parseTextValue(text, "Time in bed")),
      sectionStat("HRV", addUnitIfNumeric(parseTextValue(text, "HRV"), "ms")),
      sectionStat("RHR", addUnitIfNumeric(parseTextValue(text, "Resting HR"), "bpm")),
    ].filter(Boolean);
    const score = parseTextValue(text, "Sleep Score");
    const quality = [
      sectionStat("Efficiency", parseTextValue(text, "Efficiency")),
      sectionStat("Latency", parseTextValue(text, "Latency")),
      sectionStat("Restless", parseTextValue(text, "Restless periods")),
    ].filter(Boolean);
    if (!score && stats.length === 0 && !phase) return;
    const view = buildSectionCardView({
      kind: "sleep",
      title: "Sleep",
      score,
      parts: [
        { type: "sleepTimeline", phase, start, end, className: "oura-sleep-chart oura-sleep-chart-section", width: 640, height: 32, includeTotals: true },
        { type: "stats", stats },
        { type: "stats", stats: quality, className: "oura-section-stats-secondary" },
      ],
    });
    mountVisualization(container, "sleep-section", `${score}|${bedtime}|${stats.map((s) => s.value).join("|")}|${phase}`, view);
  });
}

function renderReadinessSectionSummaries() {
  selectOuraBlocks("oura-viz-readiness-section").forEach((container) => {
    const text = blockText(container);
    const score = parseTextValue(text, "Readiness Score");
    const stats = [
      sectionStat("Temp", parseTextValue(text, "Temperature deviation")),
      sectionStat("Trend", parseTextValue(text, "Temperature trend")),
    ].filter(Boolean);
    const drivers = parseContributorScores(text)
      .filter(([label]) => !/score$/i.test(label))
      .sort((a, b) => a[1] - b[1])
      .slice(0, 3);
    if (!score && stats.length === 0 && drivers.length === 0) return;
    const view = buildSectionCardView({
      kind: "readiness",
      title: "Readiness",
      score,
      parts: [
        { type: "stats", stats },
        { type: "drivers", rows: drivers },
      ],
    });
    mountVisualization(container, "readiness-section", `${score}|${stats.map((s) => s.value).join("|")}|${JSON.stringify(drivers)}`, view);
  });
}

function renderActivitySectionSummaries() {
  selectOuraBlocks("oura-viz-activity-section").forEach((container) => {
    const text = blockText(container);
    const score = parseTextValue(text, "Activity Score");
    const steps = parseTextValue(text, "Steps");
    const active = firstNumber(parseTextValue(text, "Active calories"));
    const target = firstNumber(parseTextValue(text, "Target calories"));
    const distance = parseTextValue(text, "Distance");
    const stats = [
      sectionStat("Steps", formatIntegerValue(steps)),
      sectionStat("Distance", distance),
      sectionStat("Active", Number.isFinite(active) ? `${active} kcal` : null),
    ].filter(Boolean);
    const progress = Number.isFinite(active) && Number.isFinite(target) && target > 0
      ? `<div class="oura-section-progress"><span style="width:${clamp((active / target) * 100, 0, 100).toFixed(1)}%"></span></div><div class="oura-section-progress-label">${active}/${target} kcal target</div>`
      : "";
    const loadRows = activityStackRows(text);
    const hasLoad = durationStackParts(loadRows).length > 0;
    if (!score && stats.length === 0 && !progress && !hasLoad) return;
    const view = buildSectionCardView({
      kind: "activity",
      title: "Activity",
      score,
      parts: [
        { type: "stats", stats },
        { type: "progress", active, target, label: "kcal target" },
        { type: "durationStack", rows: loadRows },
      ],
    });
    mountVisualization(container, "activity-section", `${score}|${stats.map((s) => s.value).join("|")}|${active}|${target}|${hasLoad}`, view);
  });
}

function renderVitalsSectionSummaries() {
  selectOuraBlocks("oura-viz-vitals-section").forEach((container) => {
    const text = blockText(container);
    const hr = parseMetricSummary(text, "Heart rate");
    const hrSeries = parseSeriesBlock(text, "heart-rate-series");
    const spo2 = parseTextValue(text, "SpO2 average");
    const bdi = parseTextValue(text, "Breathing disturbance index");
    const stress = parseTextValue(text, "Day stress");
    const chartRows = hrSeries.length >= 2
      ? [seriesRowData("Day HR", hrSeries, "bpm", "#d46f2c")]
      : (hr ? [rangeRowData("Day HR", hr, "bpm", "#d46f2c")] : []);
    const stats = [
      sectionStat("Day HR", hr ? `${Math.round(hr.avg)} bpm avg` : null),
      sectionStat("SpO2", spo2),
      sectionStat("BDI", bdi),
      sectionStat("Stress", stress),
    ].filter(Boolean);
    const loadRows = stressStackRows(text);
    const hasLoad = durationStackParts(loadRows).length > 0;
    if (stats.length === 0 && !hasLoad && chartRows.length === 0) return;
    const view = buildSectionCardView({
      kind: "vitals",
      title: "Vitals",
      score: null,
      parts: [
        { type: "chartRows", rows: chartRows },
        { type: "stats", stats },
        { type: "durationStack", rows: loadRows },
      ],
    });
    mountVisualization(container, "vitals-section", `${JSON.stringify(stats)}|${JSON.stringify(chartRows)}|${hasLoad}`, view);
  });
}

function sectionStat(label, value) {
  if (value == null || value === "") return null;
  return { label, value: String(value) };
}

function buildSectionCardView(config) {
  return reactView((React) => SectionCardComponent(React, config));
}

function SectionCardComponent(React, { kind, title, score, parts = [] }) {
  const h = React.createElement;
  const renderedParts = parts.map((part) => SectionPartComponent(React, part)).filter(Boolean);
  if (!score && renderedParts.length === 0) return null;
  return h("section", { className: `oura-section-card oura-section-card-${kind}` }, [
    SectionHeaderComponent(React, { title, score }),
    ...renderedParts,
  ]);
}

function SectionHeaderComponent(React, { title, score }) {
  const h = React.createElement;
  const numeric = firstNumber(score);
  const scoreNode = Number.isFinite(numeric)
    ? h("div", { className: "oura-section-score" }, [
        h("strong", null, numeric),
        h("span", null, tierLabel(scoreTier(numeric))),
      ])
    : null;
  return h("div", { className: "oura-section-card-head" }, [
    h("span", { className: "oura-section-title" }, hText(React, title)),
    scoreNode,
  ]);
}

function SectionPartComponent(React, part) {
  if (part.type === "sleepTimeline") {
    return SleepTimelineComponent(React, part);
  }
  if (part.type === "stats") {
    return SectionStatsComponent(React, part);
  }
  if (part.type === "drivers") {
    return SectionDriversComponent(React, part);
  }
  if (part.type === "progress") {
    return SectionProgressComponent(React, part);
  }
  if (part.type === "durationStack") {
    return DurationStackComponent(React, part);
  }
  if (part.type === "chartRows") {
    return ChartRowsComponent(React, { rows: part.rows || [] });
  }
  return null;
}

function SectionStatsComponent(React, { stats, className = "" }) {
  if (!stats?.length) return null;
  const h = React.createElement;
  const cls = className ? `oura-section-stats ${className}` : "oura-section-stats";
  return h("div", { className: cls }, stats.map((stat) => (
    h("span", { key: stat.label }, [
      h("em", null, hText(React, stat.label)),
      h("strong", null, hText(React, stat.value)),
    ])
  )));
}

function SectionDriversComponent(React, { rows }) {
  if (!rows?.length) return null;
  const h = React.createElement;
  return h("div", { className: "oura-section-drivers" }, rows.map(([label, score]) => (
    h("div", { key: label }, [
      h("span", null, hText(React, label)),
      h("i", null, h("b", { style: { width: `${clamp(score, 0, 100)}%` } })),
      h("em", null, score),
    ])
  )));
}

function SectionProgressComponent(React, { active, target, label }) {
  if (!Number.isFinite(active) || !Number.isFinite(target) || target <= 0) return null;
  const h = React.createElement;
  return h(React.Fragment, null, [
    h("div", { className: "oura-section-progress" }, h("span", { style: { width: `${clamp((active / target) * 100, 0, 100).toFixed(1)}%` } })),
    h("div", { className: "oura-section-progress-label" }, `${active}/${target} ${label}`),
  ]);
}

function DurationStackComponent(React, { rows }) {
  const parts = durationStackParts(rows);
  if (!parts.length) return null;
  const h = React.createElement;
  return h(React.Fragment, null, [
    h("div", { className: "oura-section-stack" }, parts.map((part) => (
      h("span", {
        key: part.label,
        title: part.label,
        style: { width: `${part.pct.toFixed(2)}%`, background: part.color },
      })
    ))),
    h("div", { className: "oura-section-stack-legend" }, parts.map((part) => (
      h("em", { key: part.label }, [
        h("i", { style: { background: part.color } }),
        `${part.label} ${formatComponentDuration(part.seconds)}`,
      ])
    ))),
  ]);
}

function splitTimeRange(value) {
  const match = String(value || "").match(/(\d{1,2}:\d{2})\s*(?:-|->|to)\s*(\d{1,2}:\d{2})/i);
  return match ? [match[1], match[2]] : [null, null];
}

function firstNumber(value) {
  const match = String(value || "").replace(/,/g, "").match(/-?[0-9]+(?:\.[0-9]+)?/);
  const n = match ? Number(match[0]) : NaN;
  return Number.isFinite(n) ? n : NaN;
}

function addUnitIfNumeric(value, unit) {
  if (!value) return null;
  return new RegExp(`\\b${escapeRegExp(unit)}\\b`, "i").test(value) ? value : `${value} ${unit}`;
}

function formatIntegerValue(value) {
  const n = firstNumber(value);
  return Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : value;
}

function activityStackRows(text) {
  return [
    ["High", parseDurationLine(text, "High activity"), "#c65c39"],
    ["Medium", parseDurationLine(text, "Medium activity"), "#df9a3d"],
    ["Low", parseDurationLine(text, "Low activity"), "#6cae75"],
    ["Sedentary", parseDurationLine(text, "Sedentary"), "#9ca3af"],
    ["Resting", parseDurationLine(text, "Resting"), "#7aa7c7"],
  ];
}

function stressStackRows(text) {
  return [
    ["High stress", parseDurationLine(text, "High stress"), "#8b7db8"],
    ["High recovery", parseDurationLine(text, "High recovery"), "#6aa695"],
  ];
}

function durationStackParts(rows) {
  const parts = rows.filter(([, seconds]) => seconds > 0);
  const total = parts.reduce((sum, [, seconds]) => sum + seconds, 0);
  if (!total) return [];
  return parts.map(([label, seconds, color]) => ({
    label,
    seconds,
    color,
    pct: (seconds / total) * 100,
  }));
}

function StackLegendView(rows, options = {}) {
  return reactView((React) => StackLegendComponent(React, { rows, ...options }));
}

function StackLegendComponent(React, { rows, stackClass = "oura-stack", legendClass = "oura-component-legend", segmentClass = "oura-stack-segment", legendUsesEm = false }) {
  const parts = durationStackParts(rows);
  if (!parts.length) return null;
  const h = React.createElement;
  const LegendTag = legendUsesEm ? "em" : "span";
  return h(React.Fragment, null, [
    h("div", { className: stackClass }, parts.map((part) => (
      h("span", {
        key: part.label,
        className: segmentClass,
        title: part.label,
        style: { width: `${part.pct.toFixed(2)}%`, background: part.color },
      })
    ))),
    h("div", { className: legendClass }, parts.map((part) => (
      h(LegendTag, { key: part.label }, [
        h("i", { style: { background: part.color } }),
        `${part.label} ${formatComponentDuration(part.seconds)}`,
      ])
    ))),
  ]);
}

function ContributorListView(rows) {
  return reactView((React) => ContributorListComponent(React, { rows }));
}

function ContributorListComponent(React, { rows }) {
  if (!rows?.length) return null;
  const h = React.createElement;
  return h("div", { className: "oura-contrib-list" }, rows.map(([label, score]) => (
    h("div", { className: "oura-contrib-item", key: label }, [
      h("div", { className: "oura-contrib-label" }, hText(React, label)),
      h("div", { className: "oura-contrib-track", "aria-hidden": true }, h("span", { className: "oura-contrib-fill", style: { width: `${clamp(score, 0, 100)}%` } })),
      h("div", { className: "oura-contrib-score" }, score),
    ])
  )));
}

function StressView(model) {
  return reactView((React) => StressComponent(React, model));
}

function StressComponent(React, { state, rows }) {
  const h = React.createElement;
  return h(React.Fragment, null, [
    state ? h("div", { className: "oura-state-chip" }, hText(React, state)) : null,
    StackLegendComponent(React, { rows, stackClass: "oura-stack oura-stress-stack", legendClass: "oura-component-legend" }),
  ].filter(Boolean));
}

function TemperatureView(model) {
  return reactView((React) => TemperatureComponent(React, model));
}

function TemperatureComponent(React, { deviation, trend, marker }) {
  const h = React.createElement;
  return h("div", { className: "oura-temp-viz" }, [
    h("div", { className: "oura-temp-track" }, [
      h("i", { className: "oura-temp-zero" }),
      h("span", { style: { left: `${marker.toFixed(1)}%` } }),
    ]),
    h("div", { className: "oura-temp-labels" }, [
      h("span", null, "-1.5°C"),
      h("strong", null, Number.isFinite(deviation) ? `${formatSignedNumber(deviation, 2)}°C` : "—"),
      h("span", null, "+1.5°C"),
      Number.isFinite(trend) ? h("span", null, `trend ${formatSignedNumber(trend, 2)}°C`) : null,
    ].filter(Boolean)),
  ]);
}

function OxygenView(model) {
  return reactView((React) => OxygenComponent(React, model));
}

function OxygenComponent(React, { spo2, bdi, status }) {
  const h = React.createElement;
  return h("div", { className: "oura-oxygen-viz" }, [
    h("span", null, [
      h("em", null, "SpO2"),
      h("strong", null, Number.isFinite(spo2) ? `${spo2.toFixed(spo2 % 1 === 0 ? 0 : 1)}%` : "—"),
    ]),
    h("span", null, [
      h("em", null, "Breathing disturbances"),
      h("strong", null, Number.isFinite(bdi) ? bdi : "—"),
    ]),
    h("b", null, hText(React, status)),
  ]);
}

function HealthChipsView(chips) {
  const data = Array.isArray(chips) ? { chips, contributors: [] } : chips;
  return reactView((React) => HealthChipsComponent(React, data));
}

function HealthChipsComponent(React, { chips, contributors = [] }) {
  if (!chips?.length && !contributors?.length) return null;
  const h = React.createElement;
  return h("div", { className: "oura-health-panel" }, [
    chips?.length ? h("div", { className: "oura-health-chips" }, chips.map(([label, value]) => (
      h("span", { className: "oura-health-chip", key: label }, [
        h("span", null, hText(React, label)),
        h("strong", null, hText(React, value)),
      ])
    ))) : null,
    contributors?.length ? h("div", { className: "oura-health-contributors" }, [
      h("div", { className: "oura-health-contributors-title" }, "Resilience contributors"),
      ContributorListComponent(React, { rows: contributors }),
    ]) : null,
  ].filter(Boolean));
}

function tierLabel(tier) {
  const labels = { optimal: "Optimal", good: "Good", fair: "Fair", "pay-attention": "Pay attention" };
  return labels[tier] || "Recorded";
}

function rangeKindLabel(range) {
  return range?.kind === "recent" ? "recent range" : "typical range";
}

function formatPlainDelta(delta) {
  if (!delta) return "";
  return `${delta.arrow}${Math.abs(delta.diff)}`;
}

function asleepDurationFromPhase(phase) {
  const { totals } = parseSleepPhaseString(phase);
  const seconds = (totals.Deep || 0) + (totals.Light || 0) + (totals.REM || 0);
  return seconds > 0 ? fmtSecondsAsDuration(seconds) : null;
}

function isOnTodayDnp() {
  const mainTitle = document.querySelector(".roam-article .rm-title-display")?.textContent?.trim();
  const fallback = document.querySelector(".rm-title-display")?.textContent?.trim();
  const title = mainTitle || fallback;
  if (!title) return false;
  const todayTitle = window.roamAlphaAPI?.util?.dateToPageTitle?.(new Date());
  return Boolean(todayTitle && title === todayTitle);
}

function formatSyncedAt(date) {
  const sameDay = new Date();
  sameDay.setHours(0, 0, 0, 0);
  const compare = new Date(date);
  compare.setHours(0, 0, 0, 0);
  if (sameDay.getTime() === compare.getTime()) {
    return new Date(date).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  const diffHours = (Date.now() - date.getTime()) / 3_600_000;
  if (diffHours < 24) return `${Math.round(diffHours)}h ago`;
  if (diffHours < 24 * 7) return `${Math.round(diffHours / 24)}d ago`;
  return new Date(date).toLocaleDateString();
}

function sleepStageTotalItems(phase) {
  if (!phase) return [];
  const { totals } = parseSleepPhaseString(phase);
  return [
    ["Deep", "deep"],
    ["REM", "rem"],
    ["Light", "light"],
    ["Awake", "awake"],
  ]
    .filter(([label]) => totals[label] > 0)
    .map(([label, className]) => ({
      label,
      className,
      duration: fmtSecondsAsDuration(totals[label]) || "",
    }));
}

function renderTrendVisualizations() {
  selectOuraBlocks("oura-viz-trends").forEach((container) => {
    if (shouldSkipNestedSummaryViz(container, "oura-viz-trends")) return;
    const text = blockText(container);
    const rows = [];
    const hrSeries = parseSeriesBlock(text, "heart-rate-series");
    const hrvSeries = parseSeriesBlock(text, "hrv-series");
    if (hrSeries.length >= 2) rows.push(seriesRowData("Overnight HR", hrSeries, "bpm", "#27789d"));
    else {
      const summary = parseMetricSummary(text, "Heart rate");
      if (summary) rows.push(rangeRowData("Overnight HR", summary, "bpm", "#27789d"));
    }
    if (hrvSeries.length >= 2) rows.push(seriesRowData("HRV", hrvSeries, "ms", "#7e67c5"));
    else {
      const summary = parseMetricSummary(text, "HRV");
      if (summary) rows.push(rangeRowData("HRV", summary, "ms", "#7e67c5"));
    }
    if (rows.length > 0) mountVisualization(container, "trends", JSON.stringify(rows), chartRowsView(rows));
  });
}

function renderHeartRateVisualizations() {
  selectOuraBlocks("oura-viz-heart-rate").forEach((container) => {
    const text = blockText(container);
    const series = parseSeriesBlock(text, "heart-rate-series");
    const summary = parseMetricSummary(text, "Heart rate");
    if (series.length >= 2) {
      const row = seriesRowData("Day HR", series, "bpm", "#d46f2c");
      mountVisualization(container, "heart-rate", JSON.stringify(row), chartRowsView([row]));
    } else if (summary) {
      const row = rangeRowData("Day HR", summary, "bpm", "#d46f2c");
      mountVisualization(container, "heart-rate", JSON.stringify(row), chartRowsView([row]));
    }
  });
}

function renderActivityLoadVisualizations() {
  selectOuraBlocks("oura-data-activity").forEach((container) => {
    const text = blockText(container);
    const rows = activityStackRows(text);
    const parts = durationStackParts(rows);
    if (!parts.length) return;
    mountVisualization(container, "activity-load", JSON.stringify(parts), StackLegendView(rows));
  });
}

function renderContributorVisualizations() {
  selectOuraBlocks("oura-viz-contributors").forEach((container) => {
    if (shouldSkipNestedSummaryViz(container, "oura-viz-contributors")) return;
    const rows = parseContributorScores(blockText(container));
    if (rows.length === 0) return;
    mountVisualization(container, "contributors", JSON.stringify(rows), ContributorListView(rows));
  });
}

function renderStressVisualizations() {
  selectOuraBlocks("oura-viz-stress").forEach((container) => {
    const text = blockText(container);
    const state = text.match(/Day stress::?\s*([A-Za-z]+)/i)?.[1]?.trim()
      || text.match(/Stress state::?\s*([A-Za-z]+)/i)?.[1]?.trim()
      || null;
    const rows = stressStackRows(text);
    const parts = durationStackParts(rows);
    if (!state && parts.length === 0) return;
    mountVisualization(container, "stress", JSON.stringify({ state, parts }), StressView({ state, rows }));
  });
}

function renderTemperatureVisualizations() {
  selectOuraBlocks("oura-viz-temperature").forEach((container) => {
    const text = blockText(container);
    const deviation = parseSignedTemperature(text, "Temperature deviation");
    const trend = parseSignedTemperature(text, "Temperature trend");
    if (!Number.isFinite(deviation) && !Number.isFinite(trend)) return;
    const marker = Number.isFinite(deviation) ? clamp(((deviation + 1.5) / 3) * 100, 0, 100) : 50;
    mountVisualization(container, "temperature", JSON.stringify({ deviation, trend }), TemperatureView({ deviation, trend, marker }));
  });
}

function renderOxygenVisualizations() {
  selectOuraBlocks("oura-viz-oxygen").forEach((container) => {
    const text = blockText(container);
    const spo2 = Number(findMetricLine(text, "SpO2 average").match(/([0-9.]+)/)?.[1]);
    const bdi = Number(findMetricLine(text, "Breathing disturbance index").match(/([0-9.]+)/)?.[1]);
    if (!Number.isFinite(spo2) && !Number.isFinite(bdi)) return;
    const status = Number.isFinite(bdi) ? oxygenStatus(bdi) : "Recorded";
    mountVisualization(container, "oxygen", JSON.stringify({ spo2, bdi, status }), OxygenView({ spo2, bdi, status }));
  });
}

function parseSignedTemperature(text, label) {
  const line = findMetricLine(text, label);
  const match = line.match(/([+-]?[0-9.]+)\s*°?C/i);
  return match ? Number(match[1]) : null;
}

function formatSignedNumber(value, digits = 1) {
  if (!Number.isFinite(value)) return "";
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;
}

function oxygenStatus(bdi) {
  if (!Number.isFinite(bdi)) return "Recorded";
  if (bdi <= 4) return "Low disturbance";
  if (bdi <= 15) return "Some disturbance";
  return "High disturbance";
}

function renderMyHealthVisualizations() {
  const containers = uniqueElements([
    ...selectOuraBlocks("oura-viz-my-health"),
    ...selectOuraBlocks("oura-data-my-health"),
    ...selectRenderedManagedBlocks("My Health"),
    ...selectVisibleMyHealthBlocks(),
  ]);
  containers.forEach((container) => {
    const text = myHealthBlockText(container);
    const chips = [
      ["Resilience", parseTextValue(text, "Resilience")],
      ["Cardio age", parseTextValue(text, "Cardiovascular age")],
      ["VO2 max", parseTextValue(text, "VO2 max")],
    ].filter(([, value]) => value);
    const contributors = [
      ["Sleep recovery", firstNumber(parseTextValue(text, "Sleep recovery"))],
      ["Daytime recovery", firstNumber(parseTextValue(text, "Daytime recovery"))],
      ["Stress", firstNumber(parseTextValue(text, "Stress"))],
    ].filter(([, value]) => Number.isFinite(value));
    if (chips.length === 0 && contributors.length === 0) return;
    const model = { chips, contributors };
    mountVisualization(container, "my-health", JSON.stringify(model), HealthChipsView(model));
  });
}

function selectOuraBlocks(marker) {
  const selectors = [
    `.roam-block-container.${marker}`,
    `.roam-block-container[data-page-links*='"${marker}"']`,
  ];
  const direct = Array.from(document.querySelectorAll(selectors.join(",")))
    .filter((container) => hasOuraMarker(container, marker));
  if (direct.length > 0) return direct;
  return renderedBlockContainers()
    .filter((container) => hasOuraMarker(container, marker));
}

function uniqueElements(elements) {
  return Array.from(new Set(elements.filter(Boolean)));
}

function selectRenderedManagedBlocks(sectionKey) {
  return renderedBlockContainers()
    .filter((container) => {
      const line = blockLineText(container);
      return managedRootKey(line, null) === sectionKey
        || stripDotClassTags(line).startsWith(`${sectionKey} `);
    });
}

function selectVisibleMyHealthBlocks() {
  return renderedBlockContainers()
    .filter((container) => {
      const line = stripDotClassTags(blockLineText(container));
      return line.startsWith("My Health");
    });
}

function renderedBlockContainers() {
  const containers = new Set(document.querySelectorAll(".roam-block-container"));
  document.querySelectorAll(".rm-block-main").forEach((main) => {
    if (main.parentElement) containers.add(main.parentElement);
  });
  return Array.from(containers);
}

function myHealthBlockText(container) {
  const focusedText = currentFocusedBlockTreeText("My Health");
  if (focusedText) return focusedText;
  const line = stripDotClassTags(blockLineText(container));
  const dataText = dataTreeTextForRenderedSectionLine(line, "My Health");
  if (dataText) return dataText;
  const domText = blockText(container);
  if (hasMyHealthMetrics(domText)) return domText;
  return [domText, myHealthRollupProperties(line)].filter(Boolean).join("\n");
}

function hasMyHealthMetrics(text) {
  return /(?:^|\n|\s)Resilience::?\s/i.test(text)
    || /(?:^|\n|\s)Cardiovascular age::?\s/i.test(text)
    || /(?:^|\n|\s)Sleep recovery::?\s/i.test(text)
    || /(?:^|\n|\s)Daytime recovery::?\s/i.test(text);
}

function currentFocusedBlockTreeText(sectionKey) {
  const uid = currentRoamPageUid();
  if (!uid) return "";
  const node = getBlockNodeByUid(uid);
  if (!node || managedRootKey(node.text, null) !== sectionKey) return "";
  return treeText(node);
}

function dataTreeTextForRenderedSectionLine(renderedLine, sectionKey) {
  if (!renderedLine) return "";
  const pageUid = configuredOuraPageUid();
  if (!pageUid) return "";
  const roots = getBasicTreeByParentUid(pageUid);
  const match = flattenTree(roots).find((node) => (
    managedRootKey(node.text, null) === sectionKey
    && stripDotClassTags(node.text) === renderedLine
  ));
  return match ? treeText(match) : "";
}

function getBlockNodeByUid(uid) {
  const text = q(`
    [:find ?string .
     :in $ ?uid
     :where
       [?b :block/uid ?uid]
       [?b :block/string ?string]]
  `, uid);
  return typeof text === "string"
    ? { text, uid, children: getBasicTreeByParentUid(uid) }
    : null;
}

function currentRoamPageUid() {
  const match = String(window.location.hash || "").match(/\/page\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

function myHealthRollupProperties(line) {
  const clean = stripDotClassTags(line);
  if (!clean.startsWith("My Health")) return "";
  const parts = clean.split("·").map((part) => part.trim()).filter(Boolean).slice(1);
  return parts.map((part) => {
    const resilience = part.match(/^Resilience\s+(.+)$/i);
    if (resilience) return `Resilience:: ${resilience[1].trim()}`;
    const cardio = part.match(/^Cardio age\s+(.+)$/i);
    if (cardio) return `Cardiovascular age:: ${cardio[1].trim()}`;
    const vo2 = part.match(/^VO2 max\s+(.+)$/i);
    if (vo2) return `VO2 max:: ${vo2[1].trim()}`;
    return "";
  }).filter(Boolean).join("\n");
}

function hasOuraMarker(container, marker) {
  if (container.classList?.contains(marker)) return true;
  return hasDotClassTag(blockLineText(container), marker);
}

function blockText(container) {
  const blocks = [container, ...container.querySelectorAll(".roam-block-container")];
  return blocks.map(blockLineText).filter(Boolean).join("\n");
}

function blockLineText(container) {
  const clone = container.cloneNode(true);
  clone.querySelectorAll(".oura-component").forEach((el) => el.remove());
  clone.querySelectorAll(".roam-block-container").forEach((el) => el.remove());
  const main = clone.querySelector(".rm-block-main") || clone;
  main.querySelectorAll("button, .bp3-button, .rm-block__controls").forEach((el) => el.remove());
  return (main.innerText || main.textContent || "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseSeriesBlock(text, key) {
  const line = findMetricLine(text, key);
  const match = line?.match(new RegExp(`${escapeRegExp(key)}::?\\s*([0-9][0-9., ]*)`, "i"));
  return parseNumericSeries(match?.[1] || "");
}

function parseMetricSummary(text, label) {
  const line = findMetricLine(text, label);
  const pattern = new RegExp(`${escapeRegExp(label)}:\\s*([0-9.]+)\\s*[^/\\n]*avg\\s*/\\s*min\\s*([0-9.]+)\\s*/\\s*max\\s*([0-9.]+)(?:\\s*\\(([0-9]+) samples\\))?`, "i");
  const match = line?.match(pattern);
  if (!match) return null;
  return {
    avg: Number(match[1]),
    min: Number(match[2]),
    max: Number(match[3]),
    count: match[4] ? Number(match[4]) : null,
  };
}

function parseDurationLine(text, label) {
  const line = findMetricLine(text, label);
  if (!line) return 0;
  const value = line.replace(new RegExp(`^\\s*${escapeRegExp(label)}:\\s*`, "i"), "");
  const hours = Number(value.match(/([0-9.]+)\s*h/)?.[1] || 0);
  const minutes = Number(value.match(/([0-9.]+)\s*m/)?.[1] || 0);
  return Math.round(hours * 3600 + minutes * 60);
}

function findMetricLine(text, label) {
  const pattern = new RegExp(`^\\s*${escapeRegExp(label)}::?\\s*`, "i");
  return String(text).split(/\n+/).find((line) => pattern.test(line)) || "";
}

export function parseSummaryScores(text, baselines = {}, contribs = {}) {
  const scoresLine = text.split("\n").find((l) => /^\s*Scores:/i.test(l)) || "";
  return ["Sleep", "Readiness", "Activity"].map((label) => {
    const match = scoresLine.match(new RegExp(`\\b${label}\\s+([0-9]{1,3})\\b`, "i"));
    const value = match ? Number(match[1]) : null;
    const baselineKey = CHIP_BASELINE_KEYS[label];
    const baseline = baselines[baselineKey] ?? null;
    const delta = computeDelta(value, baseline, baselineKey);
    const present = Number.isFinite(value);
    const tier = present ? scoreTier(value) : null;
    const shouldSurfaceWorst = present && (tier === "fair" || tier === "pay-attention");
    return {
      label,
      value: present ? value : null,
      tier,
      delta,
      worst: shouldSurfaceWorst ? worstContributors(contribs[label] || [], 2) : [],
      present,
    };
  });
}

function parseSummaryStats(text, baselines = {}) {
  const physLine = text.split("\n").find((l) => /^\s*Physiology:/i.test(l)) || "";
  const hrv = physLine.match(/\bHRV\s+([0-9.]+)\s*ms/i)?.[1];
  const rhr = physLine.match(/\bRHR\s+([0-9.]+)\s*bpm/i)?.[1];
  const steps = physLine.match(/\bSteps\s+([0-9,]+)/i)?.[1];
  const make = (label, raw, formatted) => {
    const value = raw != null ? Number(String(raw).replace(/,/g, "")) : null;
    const present = Number.isFinite(value);
    const baselineKey = CHIP_BASELINE_KEYS[label];
    const baseline = baselines[baselineKey] ?? null;
    const delta = computeDelta(value, baseline, baselineKey);
    return { label, value: present ? formatted : null, raw: present ? value : null, delta, present };
  };
  return [
    make("HRV", hrv, hrv ? `${hrv} ms` : null),
    make("RHR", rhr, rhr ? `${rhr} bpm` : null),
    make("Steps", steps, steps),
  ];
}

function parseSummaryBaselines(text) {
  const line = text.split("\n").find((l) => /^\s*Baselines:/i.test(l));
  if (!line) return {};
  const tokens = line.replace(/^\s*Baselines:\s*/i, "").split(/\s*·\s*/);
  const map = {};
  const keyByLabel = { Sleep: "sleep_score", Readiness: "readiness_score", Activity: "activity_score", HRV: "hrv", RHR: "rhr", Steps: "steps" };
  for (const tok of tokens) {
    const m = tok.match(/^(\w+)\s+([0-9.]+)/);
    if (!m) continue;
    const key = keyByLabel[m[1]];
    if (!key) continue;
    map[key] = Number(m[2]);
  }
  return map;
}

function parseDataAvailability(text) {
  return parseKeyValueRow(text, "data-availability");
}

function parseSleepState(text) {
  const raw = parseKeyValueRow(text, "sleep-state");
  const scoreNull = String(raw.score_null || "").toLowerCase() === "true";
  const durationsNull = String(raw.durations_null || "").toLowerCase() === "true";
  return {
    type: raw.type || "missing",
    reason: raw.reason && raw.reason !== "none" ? raw.reason : null,
    scoreNull,
    durationsNull,
  };
}

function parseSummaryRanges(text) {
  const line = text.split("\n").find((l) => /^\s*typical-ranges::?/i.test(l));
  if (!line) return {};
  const raw = line.replace(/^\s*typical-ranges::?\s*/i, "").replace(/\s+#\.[A-Za-z][-\w]*.*$/, "");
  const result = {};
  for (const item of raw.split(",")) {
    const [labelRaw, rest] = item.split("=");
    const label = labelRaw?.trim();
    if (!label || !rest) continue;
    const rangeMatch = rest.match(/(-?[0-9.]+)\.\.(-?[0-9.]+)/);
    const median = Number(rest.match(/median=(-?[0-9.]+)/)?.[1]);
    const count = Number(rest.match(/count=([0-9]+)/)?.[1]);
    const windowDays = Number(rest.match(/window=([0-9]+)d/)?.[1]);
    const kind = rest.match(/kind=([A-Za-z]+)/)?.[1] || "typical";
    if (!rangeMatch) continue;
    result[label] = {
      low: Number(rangeMatch[1]),
      high: Number(rangeMatch[2]),
      median: Number.isFinite(median) ? median : null,
      count: Number.isFinite(count) ? count : null,
      window: Number.isFinite(windowDays) ? windowDays : null,
      kind,
    };
  }
  return result;
}

function parseKeyValueRow(text, key) {
  const line = text.split("\n").find((l) => new RegExp(`^\\s*${escapeRegExp(key)}::?`, "i").test(l));
  if (!line) return {};
  const raw = line.replace(new RegExp(`^\\s*${escapeRegExp(key)}::?\\s*`, "i"), "").replace(/\s+#\.[A-Za-z][-\w]*.*$/, "");
  const result = {};
  for (const token of raw.split(",")) {
    const [k, ...valueParts] = token.split("=");
    const v = valueParts.join("=").trim();
    if (k?.trim() && v) result[k.trim()] = v;
  }
  return result;
}

function parseSleepWindow(text) {
  const row = parseKeyValueRow(text, "sleep-window");
  if (Object.keys(row).length) return row;
  const bedtimeMatch = text.match(/bedtime::?\s*(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/i);
  return bedtimeMatch ? { start: bedtimeMatch[1], end: bedtimeMatch[2] } : null;
}

function parseActivityProgress(text) {
  const row = parseKeyValueRow(text, "activity-progress");
  if (!Object.keys(row).length) return null;
  return Object.fromEntries(Object.entries(row).map(([key, value]) => {
    const numeric = Number(String(value).replace(/,/g, ""));
    return [key, Number.isFinite(numeric) ? numeric : value];
  }));
}

function parseDailyDrivers(text) {
  const line = text.split("\n").find((l) => /^\s*daily-drivers::?/i.test(l));
  if (!line) return [];
  const raw = line.replace(/^\s*daily-drivers::?\s*/i, "").replace(/\s+#\.[A-Za-z][-\w]*.*$/, "");
  const rows = [];
  for (const groupPart of raw.split(",")) {
    const [group, list] = groupPart.split("=");
    if (!group?.trim() || !list) continue;
    for (const item of list.split("|")) {
      const idx = item.lastIndexOf(":");
      if (idx < 0) continue;
      const label = item.slice(0, idx).trim();
      const score = Number(item.slice(idx + 1).trim());
      if (label && Number.isFinite(score)) rows.push({ group: group.trim(), label, score });
    }
  }
  return rows.sort((a, b) => a.score - b.score);
}

function parseSummaryPhase(text) {
  return text.match(/sleep-phase-5-min::?\s*([1-4]+)/)?.[1] || null;
}

function parseHiddenContributors(text) {
  const grab = (name) => text.match(new RegExp(`${name}-contributors::?\\s*([^\\n]+?)(?=\\s*#\\.|\\s*$)`, "i"))?.[1];
  const parse = (s) => s
    ? s.split(",").map((p) => {
        const [label, score] = p.split("=");
        return [label?.trim(), Number(score)];
      }).filter(([l, n]) => l && Number.isFinite(n))
    : [];
  return {
    Sleep: parse(grab("sleep")),
    Readiness: parse(grab("readiness")),
    Activity: parse(grab("activity")),
  };
}

function worstContributors(rows, n = 2) {
  return [...rows].sort((a, b) => a[1] - b[1]).slice(0, n);
}

function computeDelta(value, baseline, baselineKey) {
  if (!Number.isFinite(value) || !Number.isFinite(baseline)) return null;
  const diff = value - baseline;
  const threshold = BASELINE_DELTA_THRESHOLDS[baselineKey] ?? 0;
  return {
    diff: Number(diff.toFixed(diff % 1 === 0 ? 0 : 1)),
    arrow: diff > 0 ? "↑" : diff < 0 ? "↓" : "→",
    significant: Math.abs(diff) >= threshold,
  };
}

function parseContributorScores(text) {
  const rows = [];
  const seen = new Set();
  const pattern = /(?:^|\n)\s*([A-Za-z][A-Za-z /-]{1,40}?)::?\s*([0-9]{1,3})(?=\s*(?:\n|$))/g;
  for (const match of text.matchAll(pattern)) {
    const label = match[1].trim();
    const score = Number(match[2]);
    if (!Number.isFinite(score) || score < 0 || score > 100 || seen.has(label)) continue;
    rows.push([label, score]);
    seen.add(label);
  }
  return rows;
}

function parseTextValue(text, label) {
  const escaped = escapeRegExp(label);
  const line = text.split(/\n+/).find((l) => new RegExp(`(?:^|\\s)${escaped}::?\\s`, "i").test(l));
  if (!line) return null;
  const match = line.match(new RegExp(`${escaped}::?\\s*(.+?)(?=\\s+(?:[A-Z][\\w ]{2,30}::|#\\.)|$)`, "i"));
  if (!match) return null;
  return match[1].trim().replace(/\s+#\.[A-Za-z][-\w]*/g, "") || null;
}

function buildScoreSparklineSvg(values, { width = 420, height = 54, stroke = "#27789d" } = {}) {
  const nums = values.filter((n) => Number.isFinite(n));
  if (nums.length < 2) return "";
  const pad = 5;
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const yFor = (value) => pad + (1 - (clamp(value, 0, 100) / 100)) * innerH;
  const points = nums.map((n, i) => {
    const x = pad + (i / (nums.length - 1)) * innerW;
    return [x, yFor(n)];
  });
  const line = points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  const [startX, startY] = points[0];
  const [endX, endY] = points[points.length - 1];
  const band = (top, bottom, color) => {
    const y = yFor(top);
    const h = Math.max(1, yFor(bottom) - yFor(top));
    return `<rect x="${pad}" y="${y.toFixed(2)}" width="${innerW}" height="${h.toFixed(2)}" rx="2" fill="${color}"></rect>`;
  };
  const bands = [
    band(100, 85, "rgba(58, 143, 122, 0.09)"),
    band(85, 70, "rgba(39, 120, 157, 0.08)"),
    band(70, 60, "rgba(199, 143, 46, 0.10)"),
    band(60, 0, "rgba(190, 91, 77, 0.08)"),
  ].join("");
  return `<svg class="oura-sparkline-svg oura-score-sparkline-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Score trend">${bands}<polyline points="${line}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></polyline><circle cx="${startX.toFixed(2)}" cy="${startY.toFixed(2)}" r="2.4" fill="#fff" stroke="${stroke}" stroke-width="1.5"></circle><circle cx="${endX.toFixed(2)}" cy="${endY.toFixed(2)}" r="2.8" fill="${stroke}"></circle></svg>`;
}

function ChartWithValueLabelsComponent(React, { svg, labels }) {
  if (!svg) return null;
  const h = React.createElement;
  const [left, center, right] = labels.map((label) => String(label || ""));
  return h("div", { className: "oura-chart-with-labels" }, [
    RawHtmlComponent(React, "span", { className: "oura-raw-svg", "aria-hidden": true }, svg),
    h("div", { className: "oura-chart-labels" }, [
      h("span", null, left),
      h("span", null, center),
      h("span", null, right),
    ]),
  ]);
}

function formatChartValue(value, unit = "") {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const decimals = Math.abs(n % 1) > 0.05 ? 1 : 0;
  const text = n.toFixed(decimals);
  return unit && unit !== "score" ? `${text} ${unit}` : text;
}

function chartRowsView(rows) {
  return reactView((React) => ChartRowsComponent(React, { rows }));
}

function ChartRowsComponent(React, { rows }) {
  return React.createElement(React.Fragment, null, rows.map((row) => ChartRowComponent(React, { row })));
}

function ChartRowComponent(React, { row }) {
  const h = React.createElement;
  const svg = row.type === "series"
    ? (row.unit === "score"
        ? buildScoreSparklineSvg(row.values, { width: 520, height: 48, stroke: row.color })
        : buildSparklineSvg(row.values, { width: 520, height: 48, stroke: row.color, fill: `${row.color}1a` }))
    : buildRangeBarSvg(row.summary, { width: 520, height: 28, stroke: row.color });
  const labels = row.type === "series"
    ? [
        `start ${formatChartValue(row.values[0], row.unit)}`,
        `range ${formatChartValue(row.min, row.unit)}-${formatChartValue(row.max, row.unit)}`,
        `latest ${formatChartValue(row.latest, row.unit)}`,
      ]
    : [
        `min ${formatChartValue(row.summary.min, row.unit)}`,
        `avg ${formatChartValue(row.summary.avg, row.unit)}`,
        `max ${formatChartValue(row.summary.max, row.unit)}`,
      ];
  const stat = row.type === "series"
    ? h("div", { className: "oura-component-stat" }, [
        `${row.avg.toFixed(1)} ${row.unit} avg`,
        h("br"),
        h("span", null, `${formatChartValue(row.min, row.unit)}-${formatChartValue(row.max, row.unit)}`),
      ])
    : h("div", { className: "oura-component-stat" }, [
        `${row.summary.avg.toFixed(1)} ${row.unit} avg`,
        h("br"),
        h("span", null, `${formatChartValue(row.summary.min, row.unit)}-${formatChartValue(row.summary.max, row.unit)}`),
      ]);
  return h("div", { className: "oura-component-row", key: `${row.label}-${row.type}` }, [
    h("div", { className: "oura-component-label" }, hText(React, row.label)),
    h("div", { className: "oura-component-chart" }, ChartWithValueLabelsComponent(React, { svg, labels })),
    stat,
  ]);
}

function seriesRowData(label, values, unit, color) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const avg = values.reduce((sum, n) => sum + n, 0) / values.length;
  const latest = values[values.length - 1];
  return { type: "series", label, values, unit, color, min, max, avg, latest };
}

function rangeRowData(label, summary, unit, color) {
  return { type: "range", label, summary, unit, color };
}

function formatComponentDuration(seconds) {
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}

function mountVisualization(container, kind, signature, view, options = {}) {
  const existing = Array.from(container.children)
    .find((child) => child.classList?.contains("oura-component") && child.dataset.ouraKind === kind);
  if (existing?.dataset.ouraSignature === signature) {
    applyVisualizationMetadata(existing, options);
    if (kind === "summary") {
      markSummaryEmbedHost(container);
      wireSummaryNavigation(existing);
    }
    return;
  }
  if (existing) {
    unmountVisualizationElement(existing);
    existing.remove();
  }
  const main = Array.from(container.children).find((child) => child.classList?.contains("rm-block-main"))
    || container.querySelector(".rm-block-main");
  if (!main) return;
  const el = document.createElement("div");
  el.className = `oura-component oura-component-${kind}`;
  el.dataset.ouraKind = kind;
  el.dataset.ouraSignature = signature;
  applyVisualizationMetadata(el, options);
  if (!renderReactView(el, view)) el.innerHTML = VISUALIZATION_LOADING_FALLBACK;
  main.insertAdjacentElement("afterend", el);
  if (kind === "summary") {
    markSummaryEmbedHost(container);
    wireSummaryNavigation(el);
  }
}

function applyVisualizationMetadata(el, options = {}) {
  if (options.dayISO) {
    el.dataset.ouraDayIso = options.dayISO;
  }
}

function markSummaryEmbedHost(container) {
  if (!container) return;
  let node = container.parentElement;
  let insideEmbed = false;
  while (node && node !== document.body) {
    if (
      node.classList?.contains("rm-embed-container")
      || node.classList?.contains("rm-embed-inner-block-hide")
      || node.classList?.contains("rm-embed-margin-action")
    ) {
      node.classList.add("oura-summary-embed-host");
      insideEmbed = true;
    }
    node = node.parentElement;
  }
  if (insideEmbed) container.classList.add("oura-summary-embed-source");
}

function wireSummaryNavigation(component) {
  if (!component || component.dataset.ouraNavBound === "true") return;
  component.dataset.ouraNavBound = "true";
  component.addEventListener("click", (event) => {
    const trigger = event.target?.closest?.("[data-oura-summary-target]");
    if (!trigger || !component.contains(trigger)) return;
    event.preventDefault();
    event.stopPropagation();
    navigateFromSummaryTrigger(trigger).catch((e) => {
      warn("summary navigation failed", e);
      showStatusMessage("Could not open that Oura section.", "warning");
    });
  }, true);
  component.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const trigger = event.target?.closest?.("[data-oura-summary-target]");
    if (!trigger || !component.contains(trigger)) return;
    event.preventDefault();
    event.stopPropagation();
    navigateFromSummaryTrigger(trigger).catch((e) => {
      warn("summary keyboard navigation failed", e);
      showStatusMessage("Could not open that Oura section.", "warning");
    });
  }, true);
}

function startSummaryNavigation() {
  if (runtime.summaryNavClickHandler) return;
  runtime.summaryNavClickHandler = (event) => {
    const trigger = event.target?.closest?.("[data-oura-summary-target]");
    if (!trigger || !trigger.closest?.(".oura-component-summary")) return;
    event.preventDefault();
    event.stopPropagation();
    navigateFromSummaryTrigger(trigger).catch((e) => {
      warn("summary navigation failed", e);
      showStatusMessage("Could not open that Oura section.", "warning");
    });
  };
  runtime.summaryNavKeyHandler = (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const trigger = event.target?.closest?.("[data-oura-summary-target]");
    if (!trigger || !trigger.closest?.(".oura-component-summary")) return;
    event.preventDefault();
    event.stopPropagation();
    navigateFromSummaryTrigger(trigger).catch((e) => {
      warn("summary keyboard navigation failed", e);
      showStatusMessage("Could not open that Oura section.", "warning");
    });
  };
  document.addEventListener("click", runtime.summaryNavClickHandler, SUMMARY_NAV_EVENT_CAPTURE);
  document.addEventListener("keydown", runtime.summaryNavKeyHandler, SUMMARY_NAV_EVENT_CAPTURE);
}

function stopSummaryNavigation() {
  if (runtime.summaryNavClickHandler) {
    document.removeEventListener("click", runtime.summaryNavClickHandler, SUMMARY_NAV_EVENT_CAPTURE);
    runtime.summaryNavClickHandler = null;
  }
  if (runtime.summaryNavKeyHandler) {
    document.removeEventListener("keydown", runtime.summaryNavKeyHandler, SUMMARY_NAV_EVENT_CAPTURE);
    runtime.summaryNavKeyHandler = null;
  }
}

async function navigateFromSummaryTrigger(trigger) {
  const rawTarget = trigger.dataset.ouraSummaryTarget || "";
  const sectionKey = SUMMARY_NAV_TARGETS[rawTarget] || rawTarget;
  if (!sectionKey) return;
  const component = trigger.closest(".oura-component-summary");
  const summaryContainer = trigger.closest(".roam-block-container");
  const dayISO = component?.dataset.ouraDayIso || findDayISOForRenderedBlock(summaryContainer);
  if (!dayISO) {
    showStatusMessage("Could not identify this Oura day.", "warning");
    return;
  }

  const sectionUid = findSectionUidForDayISO(dayISO, sectionKey);
  if (sectionUid) {
    await updateBlockOpenState(sectionUid, true);
    await openImmediateVisualizationChildren(sectionUid);
  }

  const scrollTarget = findRenderedSectionForSummary(summaryContainer, dayISO, sectionKey);
  if (scrollTarget) {
    window.setTimeout(() => {
      renderOuraVisualizations();
      scrollTarget.scrollIntoView({ behavior: "smooth", block: "center" });
      highlightNavigationTarget(scrollTarget);
    }, 120);
    return;
  }

  if (sectionUid && await openBlockInRoam(sectionUid)) return;
  showStatusMessage(`${sectionKey} section is not visible in this view.`, "warning");
}

function findDayISOForRenderedBlock(container) {
  let node = container;
  while (node) {
    if (node.classList?.contains("roam-block-container")) {
      const match = blockText(node).match(/oura-date::?\s*(\d{4}-\d{2}-\d{2})/i);
      if (match) return match[1];
    }
    node = node.parentElement?.closest?.(".roam-block-container") || null;
  }
  return findDayISOBySummarySourceText(blockText(container));
}

function findSectionUidForDayISO(dayISO, sectionKey) {
  const pageUid = configuredOuraPageUid();
  if (!pageUid) return null;
  const roots = findDayBlocksOnOuraPage(pageUid, dayISO);
  const root = roots[roots.length - 1];
  if (!root) return null;
  return findManagedChildUid(root.uid, sectionKey, dayISO);
}

function findDayISOBySummarySourceText(text) {
  const pageUid = configuredOuraPageUid();
  if (!pageUid) return null;
  const sourceFingerprint = summarySourceFingerprint(text);
  if (sourceFingerprint.length === 0) return null;
  const roots = getBasicTreeByParentUid(pageUid);
  for (let i = roots.length - 1; i >= 0; i -= 1) {
    const root = roots[i];
    const dayISO = root.children
      ?.map((child) => dayISOFromOuraDateMarker(child.text))
      .find(Boolean);
    if (!dayISO) continue;
    const summary = root.children?.find((child) => managedRootKey(child.text, dayISO) === "Daily summary");
    if (!summary) continue;
    const candidateFingerprint = summarySourceFingerprint(treeText(summary));
    if (sourceFingerprint.every((part) => candidateFingerprint.includes(part))) return dayISO;
  }
  return null;
}

function treeText(node) {
  if (!node) return "";
  return [node.text || "", ...(node.children || []).map(treeText)].filter(Boolean).join("\n");
}

function summarySourceFingerprint(text) {
  const source = String(text || "");
  return [
    source.match(/Scores:\s*([^#\n]+)/i)?.[1],
    source.match(/Physiology:\s*([^#\n]+)/i)?.[1],
    source.match(/typical-ranges::?\s*([^#\n]+)/i)?.[1],
    source.match(/sleep-window::?\s*([^#\n]+)/i)?.[1],
    source.match(/activity-progress::?\s*([^#\n]+)/i)?.[1],
    source.match(/daily-drivers::?\s*([^#\n]+)/i)?.[1],
  ]
    .map(normalizeSummarySourceFragment)
    .filter(Boolean);
}

function normalizeSummarySourceFragment(value) {
  return stripDotClassTags(String(value || ""))
    .replace(/\s+/g, " ")
    .trim();
}

async function openImmediateVisualizationChildren(parentUid) {
  const children = getBasicTreeByParentUid(parentUid);
  for (const child of children) {
    if (hasDotClassTag(child.text, "oura-viz-sleep-stages")
      || hasDotClassTag(child.text, "oura-viz-trends")
      || hasDotClassTag(child.text, "oura-viz-contributors")
      || hasDotClassTag(child.text, "oura-viz-activity-load")
      || hasDotClassTag(child.text, "oura-viz-heart-rate")
      || hasDotClassTag(child.text, "oura-viz-stress")
      || hasDotClassTag(child.text, "oura-viz-temperature")
      || hasDotClassTag(child.text, "oura-viz-oxygen")) {
      await updateBlockOpenState(child.uid, true);
    }
  }
}

function findRenderedSectionForSummary(summaryContainer, dayISO, sectionKey) {
  const dayContainer = findRenderedDayContainer(summaryContainer, dayISO);
  const root = dayContainer || document;
  return Array.from(root.querySelectorAll(".roam-block-container"))
    .find((container) => managedRootKey(blockLineText(container), dayISO) === sectionKey) || null;
}

function findRenderedDayContainer(container, dayISO) {
  let node = container;
  while (node) {
    if (node.classList?.contains("roam-block-container") && blockText(node).match(new RegExp(`oura-date::?\\s*${escapeRegExp(dayISO)}`, "i"))) {
      return node;
    }
    node = node.parentElement?.closest?.(".roam-block-container") || null;
  }
  return null;
}

function highlightNavigationTarget(container) {
  container.classList.add("oura-nav-highlight");
  window.setTimeout(() => container.classList.remove("oura-nav-highlight"), 1200);
}

async function openBlockInRoam(uid) {
  const openBlock = window.roamAlphaAPI?.ui?.mainWindow?.openBlock;
  if (typeof openBlock !== "function") return false;
  await openBlock({ block: { uid } });
  return true;
}

function maybeSyncOnTodayDnp(extensionAPI) {
  runtime.dnpObserverTimer = null;
  const settings = readSettings(extensionAPI);
  if (!settings.syncOnOpenToday || !settings.token || runtime.syncInProgress) return;
  const title = document.querySelector(".rm-title-display")?.textContent?.trim();
  const todayTitle = window.roamAlphaAPI?.util?.dateToPageTitle?.(new Date());
  if (!title || !todayTitle || title !== todayTitle) return;
  const now = Date.now();
  if (now - runtime.lastDnpAutoSyncAt < 60_000) return;
  const lastSync = Date.parse(extensionAPI.settings.get("lastSync") || "");
  const staleMs = settings.staleThresholdMin * 60 * 1000;
  if (Number.isFinite(lastSync) && now - lastSync < staleMs) return;
  runtime.lastDnpAutoSyncAt = now;
  void syncOura(extensionAPI, { silent: true, reason: "dnp-open" });
}

function registerSlashCommands(extensionAPI) {
  if (!window.roamAlphaAPI?.ui?.slashCommand?.addCommand) return;
  const add = (label, callback) => {
    window.roamAlphaAPI.ui.slashCommand.addCommand({ label, callback });
    runtime.slashLabels.push(label);
  };
  add("oura today", () => {
    void syncOura(extensionAPI, { silent: false, reason: "slash-today" });
    return "[[Oura Ring]] syncing today...";
  });
  add("oura yesterday", () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const title = window.roamAlphaAPI?.util?.dateToPageTitle?.(yesterday);
    return title ? `[[${title}]] [[Oura Ring]]` : "[[Oura Ring]] yesterday";
  });
  add("oura sleep", () => sleepSummarySlashText(extensionAPI));
  add("oura callout", () => "[!oura] ");
}

function unregisterSlashCommands() {
  for (const label of runtime.slashLabels) {
    window.roamAlphaAPI?.ui?.slashCommand?.removeCommand?.({ label });
  }
  runtime.slashLabels = [];
}

function registerCalloutIfNeeded(settings) {
  if (!settings.registerCalloutType || runtime.registeredCallout) return;
  window.roamAlphaAPI?.ui?.callout?.addType?.({ type: "oura" });
  runtime.registeredCallout = true;
}

function unregisterCallout() {
  if (!runtime.registeredCallout) return;
  window.roamAlphaAPI?.ui?.callout?.removeType?.({ type: "oura" });
  runtime.registeredCallout = false;
}

function createSettingsPanel(extensionAPI) {
  extensionAPI.settings.panel.create({
    tabTitle: "Oura Ring",
    settings: [
      {
        id: "token",
        name: "Oura Personal Access Token",
        description: "Generate at https://cloud.ouraring.com/personal-access-tokens.",
        action: { type: "input", placeholder: "paste token" },
      },
      {
        id: "syncNow",
        name: "Sync now",
        description: "Fetch recent Oura data and update the configured Oura page.",
        action: {
          type: "button",
          content: "Sync now",
          onClick: () => syncOura(extensionAPI),
        },
      },
      {
        id: "clearToken",
        name: "Clear token",
        description: "Removes the saved personal access token from this graph's extension settings.",
        action: {
          type: "button",
          content: "Clear token",
          onClick: () => extensionAPI.settings.set("token", ""),
        },
      },
      {
        id: "ouraPageTitle",
        name: "Oura page title",
        description: "Canonical Roam page for synced Oura data.",
        action: { type: "input", placeholder: DEFAULT_OURA_PAGE },
      },
      {
        id: "syncInterval",
        name: "Sync interval",
        description: "Automatic sync while Roam is open.",
        action: { type: "select", items: ["Manual", "30m", "1h", "12h", "24h"] },
      },
      {
        id: "daysToSync",
        name: "Recent sync window",
        description: "Days fetched during normal sync. Max 90.",
        action: { type: "input", placeholder: String(DEFAULT_DAYS_TO_SYNC) },
      },
      {
        id: "backfillDays",
        name: "First sync / backfill window",
        description: "Days fetched before the first successful sync or when Backfill now is clicked. Default 365; max 3650.",
        action: { type: "input", placeholder: String(DEFAULT_BACKFILL_DAYS) },
      },
      {
        id: "backfillNow",
        name: "Backfill now",
        description: "Run a one-time historical import using the backfill window; recurring sync remains small.",
        action: {
          type: "button",
          content: "Backfill now",
          onClick: () => {
            const current = readSettings(extensionAPI);
            return syncOura(extensionAPI, { daysOverride: current.backfillDays, reason: "backfill" });
          },
        },
      },
      {
        id: "embedOnDaily",
        name: "Daily Note summary embeds",
        description: "Adds a block embed only when the Daily Note already exists.",
        action: { type: "switch" },
      },
      {
        id: "embedPosition",
        name: "Daily Note summary position",
        description: "Where to place the embed when a Daily Note exists.",
        action: { type: "select", items: ["bottom", "top"] },
      },
      {
        id: "syncOnOpenToday",
        name: "Refresh today's Daily Note on open",
        description: "Checks for stale data when today's Daily Note opens. Useful with Manual, 12h, or 24h sync.",
        action: { type: "switch" },
      },
      {
        id: "registerCalloutType",
        name: "Register [!oura] callout",
        description: "Adds Oura to Roam's callout type picker.",
        action: { type: "switch" },
      },
      {
        id: "includeHeartRate",
        name: "Extra data: daytime heart rate",
        action: { type: "switch" },
      },
      {
        id: "includeSpo2",
        name: "Extra data: SpO2",
        action: { type: "switch" },
      },
      {
        id: "includeStress",
        name: "Extra data: stress",
        action: { type: "switch" },
      },
      {
        id: "includeResilience",
        name: "Extra data: resilience",
        action: { type: "switch" },
      },
      {
        id: "includeCardiovascularAge",
        name: "Extra data: cardiovascular age",
        action: { type: "switch" },
      },
      {
        id: "includeVo2Max",
        name: "Extra data: VO2 max",
        action: { type: "switch" },
      },
      {
        id: "staleThresholdMin",
        name: "Refresh threshold",
        description: "Minutes before today's Daily Note open can trigger another background sync.",
        action: { type: "input", placeholder: "60" },
      },
      {
        id: "debugLogs",
        name: "Debug logs",
        action: { type: "switch" },
      },
    ],
  });
}

function backfillFromDate(extensionAPI) {
  const raw = window.prompt?.("Backfill Oura from date (YYYY-MM-DD)");
  if (raw == null) return null;
  const parsed = backfillDaysFromDateInput(raw);
  if (!parsed.ok) {
    const message = parsed.reason === "future"
      ? "Choose today or an earlier date for Oura backfill."
      : "Enter an Oura backfill date as YYYY-MM-DD.";
    showStatusMessage(message, "warning");
    return null;
  }
  if (parsed.clamped) {
    showStatusMessage(`Backfill is limited to ${MAX_BACKFILL_DAYS} days.`, "warning");
  }
  return syncOura(extensionAPI, { daysOverride: parsed.days, reason: "backfill-from-date" });
}

const onload = async ({ extensionAPI }) => {
  runtime.extensionAPI = extensionAPI;
  createSettingsPanel(extensionAPI);
  const settings = readSettings(extensionAPI);
  registerCalloutIfNeeded(settings);
  const storedLastSync = Date.parse(extensionAPI.settings.get("lastSync") || "");
  if (Number.isFinite(storedLastSync)) runtime.lastSyncAt = new Date(storedLastSync);

  extensionAPI.ui.commandPalette.addCommand({
    label: "Oura: Sync now",
    callback: () => syncOura(extensionAPI),
  });
  extensionAPI.ui.commandPalette.addCommand({
    label: "Oura: Backfill from date",
    callback: () => backfillFromDate(extensionAPI),
  });
  extensionAPI.ui.commandPalette.addCommand({
    label: "Oura: Open Oura page",
    callback: () => {
      const pageTitle = readSettings(extensionAPI).pageTitle;
      window.roamAlphaAPI?.ui?.mainWindow?.openPage?.({ page: { title: pageTitle } });
    },
  });

  registerSlashCommands(extensionAPI);
  startSummaryNavigation();
  startDnpObserver(extensionAPI);
  startVisualizationObserver();
  runtime.intervalId = window.setInterval(intervalCheck, SYNC_TICK_MS);
  runtime.initialTimerId = window.setTimeout(intervalCheck, 5000);
  window.__ouraRoamExtension = {
    syncOura: () => syncOura(extensionAPI),
    cleanupDuplicateDayRoots: () => cleanupDuplicateDayRoots(extensionAPI),
    renderOuraVisualizations,
  };
  log("loaded");
};

const onunload = () => {
  if (runtime.intervalId) window.clearInterval(runtime.intervalId);
  if (runtime.initialTimerId) window.clearTimeout(runtime.initialTimerId);
  if (runtime.dnpObserverTimer) window.clearTimeout(runtime.dnpObserverTimer);
  runtime.observer?.disconnect();
  cleanupVisualizations();
  stopSummaryNavigation();
  unregisterSlashCommands();
  unregisterCallout();
  delete window.__ouraRoamExtension;
  runtime.extensionAPI = null;
  runtime.syncInProgress = false;
  log("unloaded");
};

export default { onload, onunload };
