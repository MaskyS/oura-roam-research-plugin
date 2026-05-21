export const DEFAULT_OURA_PAGE = "Oura Ring";
const HIDDEN_SOURCE_TAGS = "#.rm-hide #.oura-source-hidden";
const SUMMARY_SOURCE_TAGS = "#.oura-summary-source #.oura-source-hidden";

export const SCORE_BANDS = {
  optimal: { min: 85, label: "Optimal" },
  good: { min: 70, label: "Good" },
  fair: { min: 60, label: "Fair" },
  "pay-attention": { min: 0, label: "Pay attention" },
};

export const MANAGED_DAY_CHILDREN = new Set([
  "oura-date",
  "Daily summary",
  "Views",
  "Sleep",
  "Readiness",
  "Activity",
  "Vitals",
  "My Health",
  "Heart rate",
  "Workouts",
  "Tags",
]);

const SECTION_ROLLUP_DELIMITER = " · ";

const SLEEP_CONTRIB_LABELS = {
  total_sleep: "Total sleep", efficiency: "Efficiency", restfulness: "Restfulness",
  rem_sleep: "REM", deep_sleep: "Deep", latency: "Latency", timing: "Timing",
};
const READINESS_CONTRIB_LABELS = {
  previous_night: "Previous night", sleep_balance: "Sleep balance",
  previous_day_activity: "Previous day activity", activity_balance: "Activity balance",
  body_temperature: "Body temp", resting_heart_rate: "Resting HR",
  hrv_balance: "HRV balance", recovery_index: "Recovery", sleep_regularity: "Sleep regularity",
};
const ACTIVITY_CONTRIB_LABELS = {
  stay_active: "Stay active", move_every_hour: "Move every hour",
  meet_daily_targets: "Daily targets", training_frequency: "Training freq",
  training_volume: "Training vol", recovery_time: "Recovery time",
};

export const SYNC_INTERVAL_MS = {
  Manual: 0,
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "12h": 12 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
};

const STAGE_META = {
  "1": { label: "Deep", className: "deep" },
  "2": { label: "Light", className: "light" },
  "3": { label: "REM", className: "rem" },
  "4": { label: "Awake", className: "awake" },
};

export function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

export function fmtSecondsAsDuration(s) {
  if (!isFiniteNumber(s)) return null;
  const totalMin = Math.round(s / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

export function fmtTimeHM(iso) {
  if (!iso) return null;
  const wallClock = String(iso).match(/T(\d{2}):(\d{2})/);
  if (wallClock) return `${wallClock[1]}:${wallClock[2]}`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function fmtSignedDeg(v) {
  if (!isFiniteNumber(v)) return null;
  const sign = v >= 0 ? "+" : "";
  return `${sign}${v.toFixed(2)}°C`;
}

export function fmtKm(meters) {
  if (!isFiniteNumber(meters)) return null;
  return `${(meters / 1000).toFixed(2)} km`;
}

export function fmtNumber(v, digits = 1) {
  if (!isFiniteNumber(v)) return null;
  return Number.isInteger(v) ? String(v) : v.toFixed(digits);
}

export function fmtInteger(v) {
  if (!isFiniteNumber(v)) return null;
  return Math.round(v).toLocaleString("en-US");
}

export function scoreTier(score) {
  if (!isFiniteNumber(score)) return null;
  if (score >= SCORE_BANDS.optimal.min) return "optimal";
  if (score >= SCORE_BANDS.good.min) return "good";
  if (score >= SCORE_BANDS.fair.min) return "fair";
  return "pay-attention";
}

export function scoreLine(label, score) {
  if (!isFiniteNumber(score)) return null;
  const tier = scoreTier(score);
  return `${label}:: ${score} #.oura-score-${tier}`;
}

export function attrLine(label, value) {
  if (value == null || value === "") return null;
  return `${label}:: ${value}`;
}

const PASSTHROUGH_UID_MAP = {
  get() { return null; },
  has() { return false; },
  snapshot() { return new Map(); },
};

function uidFromMap(uidMap, canonKey) {
  if (!uidMap || !canonKey) return null;
  return uidMap.get(canonKey) || null;
}

// Emits a canonical primitive block (carrying `#.oura-canon-X` for stable identity)
// + a labeled attribute block that block-refs the canonical. The attribute lets
// `Sleep Score::` queries still aggregate; the canonical is the single place the
// value lives, so rollups / table cells / summary rows can all ref it.
//
// Returns either two markdown lines indented under `indent` spaces, or null when
// `value` is missing.
function canonAndAttr(uidMap, canonKey, attrLabel, value, { indent = 0, attrSuffix = "" } = {}) {
  if (value == null || value === "") return null;
  const uid = uidFromMap(uidMap, canonKey);
  if (!uid) {
    // No uidMap (tests / fallback): emit the legacy `Label:: value` form. The
    // reconciler still treats this as a managed line via `stableLineKey`.
    return `${" ".repeat(indent)}- ${attrLabel}:: ${value}${attrSuffix}`;
  }
  const pad = " ".repeat(indent);
  // Canonical primitive: bare value + stable identity class. It stays tucked
  // under collapsed generated groups while remaining referenceable by
  // attributes, rollups, and tables.
  const canonical = `${pad}- ${value} #.${canonKey} <roam-uid="${uid}"/>`;
  const attribute = `${pad}- ${attrLabel}:: ((${uid}))${attrSuffix}`;
  return `${canonical}\n${attribute}`;
}

function canonRef(uidMap, canonKey, fallback) {
  const uid = uidFromMap(uidMap, canonKey);
  return uid ? `((${uid}))` : fallback;
}

export function dateFromISODate(dayISO) {
  if (!dayISO) return null;
  const [year, month, day] = String(dayISO).split("-").map((n) => parseInt(n, 10));
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day, 12, 0, 0);
}

export function formatLocalISODate(date) {
  const y = date.getFullYear();
  const m = `${date.getMonth() + 1}`.padStart(2, "0");
  const d = `${date.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatLocalDateTimeWithOffset(date) {
  const ymd = formatLocalISODate(date);
  const hh = `${date.getHours()}`.padStart(2, "0");
  const mm = `${date.getMinutes()}`.padStart(2, "0");
  const ss = `${date.getSeconds()}`.padStart(2, "0");
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const oh = `${Math.floor(abs / 60)}`.padStart(2, "0");
  const om = `${abs % 60}`.padStart(2, "0");
  return `${ymd}T${hh}:${mm}:${ss}${sign}${oh}:${om}`;
}

export function dateRangeToOuraDateTimeParams(startISO, endISO) {
  const start = dateFromISODate(startISO);
  const endExclusive = dateFromISODate(endISO);
  if (!start || !endExclusive) return null;
  start.setHours(0, 0, 0, 0);
  endExclusive.setDate(endExclusive.getDate() + 1);
  endExclusive.setHours(0, 0, 0, 0);
  return {
    start_datetime: formatLocalDateTimeWithOffset(start),
    end_datetime: formatLocalDateTimeWithOffset(endExclusive),
  };
}

export function fallbackRoamPageTitle(dayISO) {
  const date = dateFromISODate(dayISO);
  if (!date) return dayISO;
  const y = date.getFullYear();
  const day = date.getDate();
  const monthName = date.toLocaleString("en", { month: "long" });
  const last2 = day % 100;
  const last1 = day % 10;
  const ord =
    last2 >= 11 && last2 <= 13 ? "th" :
    last1 === 1 ? "st" :
    last1 === 2 ? "nd" :
    last1 === 3 ? "rd" : "th";
  return `${monthName} ${day}${ord}, ${y}`;
}

export function roamPageTitleFromISO(dayISO, dateToPageTitle) {
  const date = dateFromISODate(dayISO);
  if (!date) return dayISO;
  return typeof dateToPageTitle === "function" ? dateToPageTitle(date) : fallbackRoamPageTitle(dayISO);
}

export function selectPrimarySleep(sessions) {
  if (!sessions || sessions.length === 0) return null;
  const contributing = sessions.filter((s) => !["deleted", "rest"].includes(s.type));
  const candidates = contributing.length > 0 ? contributing : sessions;
  const ranked = [...candidates].sort((a, b) => {
    const typeRank = (s) => s.type === "long_sleep" ? 2 : s.type === "sleep" ? 1 : 0;
    const byType = typeRank(b) - typeRank(a);
    if (byType !== 0) return byType;
    return (b.total_sleep_duration || 0) - (a.total_sleep_duration || 0);
  });
  return ranked[0] || null;
}

export function summarizeValues(values) {
  const nums = values.filter(isFiniteNumber);
  if (nums.length === 0) return null;
  const total = nums.reduce((sum, n) => sum + n, 0);
  return {
    count: nums.length,
    min: Math.min(...nums),
    max: Math.max(...nums),
    avg: total / nums.length,
  };
}

export function summarizeSeries(series, key = "bpm") {
  if (!Array.isArray(series)) return null;
  return summarizeValues(series.map((item) => item?.[key]));
}

export function summarizeTimeseriesObject(series) {
  if (!series || !Array.isArray(series.items)) return null;
  return summarizeValues(series.items);
}

export function numericSeriesValues(series, key) {
  const items = Array.isArray(series) ? series : series?.items;
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => key ? item?.[key] : item)
    .filter(isFiniteNumber);
}

export function downsampleNumericSeries(values, maxPoints = 48) {
  const nums = values.filter(isFiniteNumber);
  if (nums.length <= maxPoints) return nums;
  const bucketSize = nums.length / maxPoints;
  const result = [];
  for (let i = 0; i < maxPoints; i += 1) {
    const start = Math.floor(i * bucketSize);
    const end = Math.max(start + 1, Math.floor((i + 1) * bucketSize));
    const bucket = nums.slice(start, end);
    const avg = bucket.reduce((sum, n) => sum + n, 0) / bucket.length;
    result.push(Number(avg.toFixed(1)));
  }
  return result;
}

export function formatNumericSeries(values, maxPoints = 48) {
  return downsampleNumericSeries(values, maxPoints)
    .map((n) => Number.isInteger(n) ? String(n) : n.toFixed(1))
    .join(",");
}

export function parseNumericSeries(value) {
  if (!value) return [];
  return String(value)
    .split(/[, ]+/)
    .filter((part) => part.trim().length > 0)
    .map((part) => Number(part.trim()))
    .filter(isFiniteNumber);
}

export function buildSparklineSvg(values, { width = 420, height = 54, stroke = "#27789d", fill = "rgba(39, 120, 157, 0.10)" } = {}) {
  const nums = values.filter(isFiniteNumber);
  if (nums.length < 2) return "";
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const pad = 5;
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const points = nums.map((n, i) => {
    const x = pad + (i / (nums.length - 1)) * innerW;
    const y = pad + (1 - ((n - min) / span)) * innerH;
    return [x, y];
  });
  const line = points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  const area = `${pad},${height - pad} ${line} ${width - pad},${height - pad}`;
  const [startX, startY] = points[0];
  const [endX, endY] = points[points.length - 1];
  const endpoints = `<circle cx="${startX.toFixed(2)}" cy="${startY.toFixed(2)}" r="2.4" fill="#fff" stroke="${stroke}" stroke-width="1.5"></circle><circle cx="${endX.toFixed(2)}" cy="${endY.toFixed(2)}" r="2.8" fill="${stroke}"></circle>`;
  return `<svg class="oura-sparkline-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Metric sparkline"><polygon points="${area}" fill="${fill}"></polygon><polyline points="${line}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></polyline>${endpoints}</svg>`;
}

export function buildRangeBarSvg({ min, avg, max }, { width = 420, height = 24, stroke = "#27789d" } = {}) {
  if (![min, avg, max].every(isFiniteNumber)) return "";
  const span = max - min || 1;
  const pad = 10;
  const xAvg = pad + ((avg - min) / span) * (width - pad * 2);
  const y = height / 2;
  return `<svg class="oura-range-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Metric range"><line x1="${pad}" y1="${y}" x2="${width - pad}" y2="${y}" stroke="${stroke}" stroke-width="4" stroke-linecap="round" opacity="0.25"></line><circle cx="${xAvg.toFixed(2)}" cy="${y}" r="5" fill="${stroke}"></circle></svg>`;
}

export function timestampToLocalISODate(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return formatLocalISODate(date);
}

export function groupHeartrateByDay(samples) {
  const grouped = {};
  for (const sample of samples || []) {
    const day = timestampToLocalISODate(sample.timestamp);
    if (!day) continue;
    grouped[day] ||= [];
    grouped[day].push(sample);
  }
  const summaries = {};
  for (const [day, daySamples] of Object.entries(grouped)) {
    summaries[day] = summarizeSeries(daySamples, "bpm");
  }
  return summaries;
}

export function parseSleepPhaseString(value, intervalSeconds = 5 * 60) {
  if (!value) return { segments: [], totals: {}, intervalSeconds };
  const chars = String(value).trim().split("");
  const segments = [];
  const totals = {};
  for (const ch of chars) {
    const meta = STAGE_META[ch] || { label: "Unknown", className: "unknown" };
    totals[meta.label] = (totals[meta.label] || 0) + intervalSeconds;
    const last = segments[segments.length - 1];
    if (last && last.code === ch) {
      last.count += 1;
      last.durationSeconds += intervalSeconds;
    } else {
      segments.push({
        code: ch,
        label: meta.label,
        className: meta.className,
        count: 1,
        durationSeconds: intervalSeconds,
      });
    }
  }
  return { segments, totals, intervalSeconds };
}

export function sleepPhaseSummaryLines(phaseString) {
  const { totals } = parseSleepPhaseString(phaseString);
  return ["Awake", "Light", "Deep", "REM"]
    .filter((label) => totals[label] != null)
    .map((label) => `${label}: ${fmtSecondsAsDuration(totals[label])}`);
}

export function buildSleepStageSvg(phaseString, { width = 420, height = 42 } = {}) {
  const { segments } = parseSleepPhaseString(phaseString);
  if (segments.length === 0) return "";
  const total = segments.reduce((sum, s) => sum + s.count, 0);
  const laneByCode = { "4": 0, "3": 1, "2": 2, "1": 3 };
  const laneHeight = height / 4;
  const barHeight = Math.max(3, Math.min(8, laneHeight * 0.7));
  const colorByCode = { "4": "#9ca3af", "2": "#7aa7c7", "1": "#3f6f8f", "3": "#9b87d9" };
  let x = 0;
  const rects = segments.map((segment) => {
    const w = Math.max(1, (segment.count / total) * width);
    const lane = laneByCode[segment.code] ?? 2;
    const y = lane * laneHeight + ((laneHeight - barHeight) / 2);
    const color = colorByCode[segment.code] || "#cbd5e1";
    const rect = `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${barHeight.toFixed(2)}" rx="2" fill="${color}"><title>${segment.label} ${fmtSecondsAsDuration(segment.durationSeconds)}</title></rect>`;
    x += w;
    return rect;
  }).join("");
  return `<svg class="oura-sleep-stage-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Sleep stage timeline">${rects}</svg>`;
}

const BASELINE_METRIC_EXTRACTORS = {
  sleep_score: (day) => day?.daily_sleep?.score,
  readiness_score: (day) => day?.daily_readiness?.score,
  activity_score: (day) => day?.daily_activity?.score,
  hrv: (day) => day?.sleep?.average_hrv,
  rhr: (day) => day?.sleep?.lowest_heart_rate,
  steps: (day) => day?.daily_activity?.steps,
  temperature_deviation: (day) => day?.daily_readiness?.temperature_deviation,
};

export function extractDayMetric(dayData, metric) {
  const fn = BASELINE_METRIC_EXTRACTORS[metric];
  return fn ? fn(dayData) : null;
}

export function computeRollingBaseline(daysByISO, metric, { window = 7, focusISO = null, minSamples = 3 } = {}) {
  if (!daysByISO) return null;
  const dates = Object.keys(daysByISO).sort();
  if (dates.length === 0) return null;
  const focusIdx = focusISO ? dates.indexOf(focusISO) : dates.length - 1;
  if (focusIdx < 0) return null;
  const start = Math.max(0, focusIdx - window);
  const subsetDates = dates.slice(start, focusIdx);
  const values = subsetDates
    .map((d) => extractDayMetric(daysByISO[d], metric))
    .filter(isFiniteNumber);
  if (values.length < minSamples) return null;
  return summarizeValues(values);
}

export function computeBaselinesForWindow(daysByISO, { window = 7 } = {}) {
  if (!daysByISO) return {};
  const metrics = Object.keys(BASELINE_METRIC_EXTRACTORS);
  const dates = Object.keys(daysByISO).sort();
  const result = {};
  for (const dayISO of dates) {
    const baseline = {};
    for (const metric of metrics) {
      const summary = computeRollingBaseline(daysByISO, metric, { window, focusISO: dayISO });
      if (summary?.avg != null) baseline[metric] = Number(summary.avg.toFixed(2));
    }
    if (Object.keys(baseline).length > 0) result[dayISO] = baseline;
  }
  return result;
}

function percentile(sortedValues, p) {
  if (!sortedValues.length) return null;
  const idx = (sortedValues.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedValues[lo];
  const weight = idx - lo;
  return sortedValues[lo] * (1 - weight) + sortedValues[hi] * weight;
}

export function computeRollingRange(
  daysByISO,
  metric,
  { window = 90, focusISO = null, minRecentSamples = 14, minTypicalSamples = 30 } = {},
) {
  if (!daysByISO) return null;
  const dates = Object.keys(daysByISO).sort();
  if (dates.length === 0) return null;
  const focusIdx = focusISO ? dates.indexOf(focusISO) : dates.length - 1;
  if (focusIdx < 0) return null;
  const start = Math.max(0, focusIdx - window);
  const values = dates.slice(start, focusIdx)
    .map((d) => extractDayMetric(daysByISO[d], metric))
    .filter(isFiniteNumber)
    .sort((a, b) => a - b);
  if (values.length < minRecentSamples) return null;
  const decimals = metric === "steps" ? 0 : (metric.includes("score") || metric === "rhr" ? 0 : 1);
  const round = (n) => Number(n.toFixed(decimals));
  return {
    low: round(percentile(values, 0.10)),
    high: round(percentile(values, 0.90)),
    median: round(percentile(values, 0.50)),
    count: values.length,
    window,
    method: "central-80%",
    kind: values.length >= minTypicalSamples ? "typical" : "recent",
  };
}

export function computeRangesForWindow(daysByISO, { window = 90 } = {}) {
  if (!daysByISO) return {};
  const metrics = ["sleep_score", "readiness_score", "activity_score", "hrv", "rhr"];
  const dates = Object.keys(daysByISO).sort();
  const result = {};
  for (const dayISO of dates) {
    const ranges = {};
    for (const metric of metrics) {
      const range = computeRollingRange(daysByISO, metric, { window, focusISO: dayISO });
      if (range) ranges[metric] = range;
    }
    if (Object.keys(ranges).length > 0) result[dayISO] = ranges;
  }
  return result;
}

export const WEEKLY_METRIC_KEYS = ["sleep_score", "readiness_score", "activity_score", "hrv", "rhr", "steps"];

const WEEKLY_METRIC_LABELS = {
  sleep_score: "Sleep",
  readiness_score: "Readiness",
  activity_score: "Activity",
  hrv: "HRV",
  rhr: "RHR",
  steps: "Steps",
};

export function buildWeeklySurfaceMarkdown(daysByISO, baselinesByDay, { days = 7 } = {}) {
  if (!daysByISO) return null;
  const dates = Object.keys(daysByISO).sort().slice(-days);
  if (dates.length === 0) return null;
  const lines = ["- This week #.oura-week-summary"];
  lines.push(`  - days:: ${dates.join(",")} ${HIDDEN_SOURCE_TAGS}`);

  const sleepWindowTrend = dates
    .map((d) => formatWeeklySleepWindow(daysByISO[d]?.sleep))
    .join(",");
  if (sleepWindowTrend.replace(/,/g, "").trim()) {
    lines.push(`  - sleep-window-trend:: ${sleepWindowTrend} ${HIDDEN_SOURCE_TAGS}`);
  }

  const asleepMinutes = dates
    .map((d) => durationMinutes(daysByISO[d]?.sleep?.total_sleep_duration))
    .map((v) => (isFiniteNumber(v) ? String(v) : ""))
    .join(",");
  const inBedMinutes = dates
    .map((d) => durationMinutes(daysByISO[d]?.sleep?.time_in_bed))
    .map((v) => (isFiniteNumber(v) ? String(v) : ""))
    .join(",");
  if ((asleepMinutes + inBedMinutes).replace(/,/g, "").trim()) {
    lines.push(`  - sleep-minutes-trend:: asleep=${asleepMinutes};in_bed=${inBedMinutes} ${HIDDEN_SOURCE_TAGS}`);
  }

  for (const metric of WEEKLY_METRIC_KEYS) {
    const values = dates.map((d) => extractDayMetric(daysByISO[d], metric));
    const present = values.filter(isFiniteNumber);
    if (present.length === 0) continue;
    const compact = values.map((v) => (isFiniteNumber(v) ? Number(v).toFixed(0) : "")).join(",");
    lines.push(`  - ${metric}-trend:: ${compact} ${HIDDEN_SOURCE_TAGS}`);
  }
  const latest = dates[dates.length - 1];
  const latestBaseline = baselinesByDay?.[latest];
  if (latestBaseline) {
    const baselineParts = WEEKLY_METRIC_KEYS
      .map((m) => (latestBaseline[m] != null ? `${WEEKLY_METRIC_LABELS[m]}=${latestBaseline[m]}` : null))
      .filter(Boolean);
    if (baselineParts.length > 0) {
      lines.push(`  - baselines:: ${baselineParts.join(",")} ${HIDDEN_SOURCE_TAGS}`);
    }
  }

  const driverCounts = formatWeeklyDriverCounts(dates.map((d) => daysByISO[d]));
  if (driverCounts) lines.push(`  - driver-counts:: ${driverCounts} ${HIDDEN_SOURCE_TAGS}`);

  const contextEvents = formatWeeklyContextEvents(dates, daysByISO);
  if (contextEvents) lines.push(`  - context-events:: ${contextEvents} ${HIDDEN_SOURCE_TAGS}`);

  return lines.join("\n");
}

function durationMinutes(seconds) {
  return isFiniteNumber(seconds) ? Math.round(seconds / 60) : null;
}

function formatWeeklySleepWindow(sleep) {
  if (!sleep?.bedtime_start || !sleep?.bedtime_end) return "";
  return `${fmtTimeHM(sleep.bedtime_start)}-${fmtTimeHM(sleep.bedtime_end)}`;
}

function incrementDriverCounts(counts, rows) {
  for (const [label] of rows) {
    counts.set(label, (counts.get(label) || 0) + 1);
  }
}

function formatWeeklyDriverCounts(dayRows) {
  const counts = new Map();
  for (const data of dayRows) {
    if (!data) continue;
    incrementDriverCounts(counts, lowestContributors(
      data.daily_sleep?.contributors,
      SLEEP_CONTRIB_LABELS,
      ["total_sleep", "efficiency", "restfulness", "rem_sleep", "deep_sleep", "latency", "timing"],
      { limit: 20 },
    ));
    incrementDriverCounts(counts, lowestContributors(
      data.daily_readiness?.contributors,
      READINESS_CONTRIB_LABELS,
      ["previous_night", "sleep_balance", "previous_day_activity", "activity_balance", "body_temperature", "resting_heart_rate", "hrv_balance", "recovery_index", "sleep_regularity"],
      { limit: 20 },
    ));
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([label, count]) => `${label}=${count}`)
    .join(",");
}

function sourceEventLabel(value) {
  return titleCase(String(value || "Event").replace(/^tag_(generic_)?/, ""))
    .replace(/[,|]/g, "/")
    .replace(/\s+/g, " ")
    .trim();
}

function formatWeeklyContextEvents(dates, daysByISO) {
  const rows = [];
  for (const dayISO of dates) {
    const data = daysByISO[dayISO];
    if (!data) continue;
    const labels = [
      ...(data.tags || []).map((t) => sourceEventLabel(t.custom_name || t.tags?.[0] || t.tag_type_code || t.text || "Tag")),
      ...(data.workouts || []).map((w) => sourceEventLabel(w.activity || w.label || "Workout")),
    ].filter(Boolean);
    if (labels.length > 0) rows.push(`${dayISO}:${[...new Set(labels)].join("|")}`);
  }
  return rows.join(",");
}

export function buildOuraByDay({
  dailySleep = [],
  dailyReadiness = [],
  dailyActivity = [],
  sleepDetail = [],
  workouts = [],
  tags = [],
  heartrate = [],
  dailySpo2 = [],
  dailyStress = [],
  dailyResilience = [],
  dailyCardiovascularAge = [],
  vo2Max = [],
} = {}) {
  const byDay = {};
  const upsert = (day) => {
    byDay[day] ||= {
      day,
      daily_sleep: null,
      daily_readiness: null,
      daily_activity: null,
      sleep: null,
      sleep_sessions: [],
      secondary_sleeps: [],
      workouts: [],
      tags: [],
      heartrate_summary: null,
      heartrate_series: [],
      daily_spo2: null,
      daily_stress: null,
      daily_resilience: null,
      daily_cardiovascular_age: null,
      vo2_max: null,
    };
    return byDay[day];
  };
  for (const x of dailySleep) if (x?.day) upsert(x.day).daily_sleep = x;
  for (const x of dailyReadiness) if (x?.day) upsert(x.day).daily_readiness = x;
  for (const x of dailyActivity) if (x?.day) upsert(x.day).daily_activity = x;
  for (const x of sleepDetail) if (x?.day) upsert(x.day).sleep_sessions.push(x);
  for (const x of workouts) if (x?.day) upsert(x.day).workouts.push(x);
  for (const x of tags) {
    const day = x?.start_day || x?.day;
    if (day) upsert(day).tags.push(x);
  }
  for (const [day, summary] of Object.entries(groupHeartrateByDay(heartrate))) {
    upsert(day).heartrate_summary = summary;
  }
  for (const sample of heartrate || []) {
    const day = timestampToLocalISODate(sample.timestamp);
    if (day && isFiniteNumber(sample.bpm)) upsert(day).heartrate_series.push(sample.bpm);
  }
  for (const x of dailySpo2) if (x?.day) upsert(x.day).daily_spo2 = x;
  for (const x of dailyStress) if (x?.day) upsert(x.day).daily_stress = x;
  for (const x of dailyResilience) if (x?.day) upsert(x.day).daily_resilience = x;
  for (const x of dailyCardiovascularAge) if (x?.day) upsert(x.day).daily_cardiovascular_age = x;
  for (const x of vo2Max) if (x?.day) upsert(x.day).vo2_max = x;

  for (const entry of Object.values(byDay)) {
    entry.sleep = selectPrimarySleep(entry.sleep_sessions);
    entry.secondary_sleeps = entry.sleep_sessions.filter((s) => s !== entry.sleep);
  }
  return byDay;
}

function pushIf(lines, value) {
  if (value != null && value !== "") lines.push(value);
}

function joinParts(parts) {
  return parts.filter(Boolean).join(" · ");
}

function buildSectionTitle(label, parts, tagsString) {
  const rollup = joinParts(parts);
  const head = rollup ? `${label}${SECTION_ROLLUP_DELIMITER}${rollup}` : label;
  return tagsString ? `- ${head} ${tagsString}` : `- ${head}`;
}

function formatContributorCompact(contribs, labelMap, order) {
  if (!contribs) return null;
  const parts = [];
  for (const k of order) {
    const v = contribs[k];
    if (isFiniteNumber(v)) parts.push(`${labelMap[k]}=${v}`);
  }
  return parts.length ? parts.join(",") : null;
}

const RANGE_LABELS = {
  sleep_score: "Sleep",
  readiness_score: "Readiness",
  activity_score: "Activity",
  hrv: "HRV",
  rhr: "RHR",
};

function formatRangeCompact(ranges) {
  if (!ranges) return null;
  const parts = [];
  for (const [metric, label] of Object.entries(RANGE_LABELS)) {
    const r = ranges[metric];
    if (!r || ![r.low, r.high, r.median, r.count].every(isFiniteNumber)) continue;
    parts.push(`${label}=${r.low}..${r.high}/median=${r.median}/count=${r.count}/window=${r.window}d/method=${r.method}/kind=${r.kind}`);
  }
  return parts.length ? parts.join(",") : null;
}

function formatSleepWindowCompact(sleep) {
  if (!sleep) return null;
  const start = sleep.bedtime_start ? fmtTimeHM(sleep.bedtime_start) : null;
  const end = sleep.bedtime_end ? fmtTimeHM(sleep.bedtime_end) : null;
  const efficiency = isFiniteNumber(sleep.efficiency) ? Math.round(sleep.efficiency) : null;
  const parts = [
    start ? `start=${start}` : null,
    end ? `end=${end}` : null,
    sleep.total_sleep_duration != null ? `asleep=${fmtSecondsAsDuration(sleep.total_sleep_duration)}` : null,
    sleep.time_in_bed != null ? `in_bed=${fmtSecondsAsDuration(sleep.time_in_bed)}` : null,
    sleep.total_sleep_duration != null ? `asleep_min=${Math.round(sleep.total_sleep_duration / 60)}` : null,
    sleep.time_in_bed != null ? `in_bed_min=${Math.round(sleep.time_in_bed / 60)}` : null,
    efficiency != null ? `efficiency=${efficiency}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(",") : null;
}

function formatActivityProgressCompact(activity) {
  if (!activity) return null;
  const parts = [
    activity.steps != null ? `steps=${activity.steps}` : null,
    activity.score != null ? `score=${activity.score}` : null,
    activity.active_calories != null ? `active_kcal=${activity.active_calories}` : null,
    activity.target_calories != null ? `target_kcal=${activity.target_calories}` : null,
    activity.equivalent_walking_distance != null ? `distance_m=${Math.round(activity.equivalent_walking_distance)}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(",") : null;
}

function lowestContributors(contribs, labelMap, order, { limit = 2, threshold = 70 } = {}) {
  if (!contribs) return [];
  return order
    .map((key) => [labelMap[key], contribs[key]])
    .filter(([label, score]) => label && isFiniteNumber(score) && score < threshold)
    .sort((a, b) => a[1] - b[1])
    .slice(0, limit);
}

function formatDriverGroup(label, rows) {
  if (!rows.length) return null;
  return `${label}=${rows.map(([name, score]) => `${name}:${score}`).join("|")}`;
}

function formatDailyDrivers(data) {
  const sleepRows = lowestContributors(
    data.daily_sleep?.contributors,
    SLEEP_CONTRIB_LABELS,
    ["total_sleep", "efficiency", "restfulness", "rem_sleep", "deep_sleep", "latency", "timing"],
  );
  const readinessRows = lowestContributors(
    data.daily_readiness?.contributors,
    READINESS_CONTRIB_LABELS,
    ["previous_night", "sleep_balance", "previous_day_activity", "activity_balance", "body_temperature", "resting_heart_rate", "hrv_balance", "recovery_index", "sleep_regularity"],
  );
  const parts = [
    formatDriverGroup("Sleep", sleepRows),
    formatDriverGroup("Readiness", readinessRows),
  ].filter(Boolean);
  return parts.length ? parts.join(",") : null;
}

function summaryLine(label, summary, unit = "") {
  if (!summary) return null;
  const avg = fmtNumber(summary.avg);
  const suffix = unit ? ` ${unit}` : "";
  return `${label}: ${avg}${suffix} avg / min ${fmtNumber(summary.min)} / max ${fmtNumber(summary.max)} (${summary.count} samples)`;
}

function phaseStringForSleep(sleep) {
  return sleep?.app_sleep_phase_5_min || sleep?.sleep_phase_5_min || null;
}

function hasPositiveDuration(value) {
  return isFiniteNumber(value) && value > 0;
}

function hasAnySleepDuration(sleep) {
  if (!sleep) return false;
  return [
    sleep.total_sleep_duration,
    sleep.time_in_bed,
    sleep.deep_sleep_duration,
    sleep.rem_sleep_duration,
    sleep.light_sleep_duration,
    sleep.awake_time,
  ].some(hasPositiveDuration);
}

function scoreSummaryPart(label, score) {
  return isFiniteNumber(score) ? `${label} ${score}` : null;
}

export function buildSummarySection(data, { baselines = null, ranges = null, uidMap = PASSTHROUGH_UID_MAP } = {}) {
  if (!data) return null;
  const lines = ["- Daily summary #.oura-summary #.oura-viz-summary"];
  const hasHeartRate = data.sleep?.average_hrv != null
    || data.sleep?.lowest_heart_rate != null
    || data.heartrate_summary?.count > 0
    || (Array.isArray(data.heartrate_series) && data.heartrate_series.length > 0);
  const availabilityParts = [
    `sleep=${data.daily_sleep || data.sleep ? "present" : "missing"}`,
    `readiness=${data.daily_readiness ? "present" : "missing"}`,
    `activity=${data.daily_activity ? "present" : "missing"}`,
    `heart_rate=${hasHeartRate ? "present" : "missing"}`,
  ];
  lines.push(`  - data-availability:: ${availabilityParts.join(",")} ${SUMMARY_SOURCE_TAGS}`);
  const sleepStateParts = [
    `type=${data.sleep?.type || "missing"}`,
    `reason=${data.sleep?.sleep_analysis_reason || "none"}`,
    `score_null=${isFiniteNumber(data.daily_sleep?.score) ? "false" : "true"}`,
    `durations_null=${data.sleep && !hasAnySleepDuration(data.sleep) ? "true" : "false"}`,
  ];
  lines.push(`  - sleep-state:: ${sleepStateParts.join(",")} ${SUMMARY_SOURCE_TAGS}`);

  const scoreSummaryRef = (label, canonKey, score) => {
    if (!isFiniteNumber(score)) return null;
    return `${label} ${canonRef(uidMap, canonKey, `${score}`)}`;
  };
  const scoreParts = [
    scoreSummaryRef("Sleep", "oura-canon-sleep-score", data.daily_sleep?.score),
    scoreSummaryRef("Readiness", "oura-canon-readiness-score", data.daily_readiness?.score),
    scoreSummaryRef("Activity", "oura-canon-activity-score", data.daily_activity?.score),
  ].filter(Boolean);
  if (scoreParts.length > 0) lines.push(`  - Scores: ${scoreParts.join(" · ")} ${SUMMARY_SOURCE_TAGS}`);

  const physiologyParts = [
    data.sleep?.average_hrv != null ? `HRV ${canonRef(uidMap, "oura-canon-hrv", fmtNumber(data.sleep.average_hrv))} ms` : null,
    data.sleep?.lowest_heart_rate != null ? `RHR ${canonRef(uidMap, "oura-canon-resting-hr", fmtNumber(data.sleep.lowest_heart_rate))} bpm` : null,
    data.daily_activity?.steps != null ? `Steps ${canonRef(uidMap, "oura-canon-steps", fmtInteger(data.daily_activity.steps))}` : null,
  ].filter(Boolean);
  if (physiologyParts.length > 0) lines.push(`  - Physiology: ${physiologyParts.join(" · ")} ${SUMMARY_SOURCE_TAGS}`);

  if (baselines) {
    const baselineParts = [
      baselines.sleep_score != null ? `Sleep ${fmtNumber(baselines.sleep_score)}` : null,
      baselines.readiness_score != null ? `Readiness ${fmtNumber(baselines.readiness_score)}` : null,
      baselines.activity_score != null ? `Activity ${fmtNumber(baselines.activity_score)}` : null,
      baselines.hrv != null ? `HRV ${fmtNumber(baselines.hrv)}` : null,
      baselines.rhr != null ? `RHR ${fmtNumber(baselines.rhr)}` : null,
      baselines.steps != null ? `Steps ${fmtNumber(baselines.steps)}` : null,
    ].filter(Boolean);
    if (baselineParts.length > 0) lines.push(`  - Baselines: ${baselineParts.join(" · ")} ${SUMMARY_SOURCE_TAGS}`);
  }

  const rangeCompact = formatRangeCompact(ranges);
  if (rangeCompact) lines.push(`  - typical-ranges:: ${rangeCompact} ${SUMMARY_SOURCE_TAGS}`);

  const sleepWindowCompact = formatSleepWindowCompact(data.sleep);
  if (sleepWindowCompact) lines.push(`  - sleep-window:: ${sleepWindowCompact} ${SUMMARY_SOURCE_TAGS}`);

  const activityProgressCompact = formatActivityProgressCompact(data.daily_activity);
  if (activityProgressCompact) lines.push(`  - activity-progress:: ${activityProgressCompact} ${SUMMARY_SOURCE_TAGS}`);

  const dailyDrivers = formatDailyDrivers(data);
  if (dailyDrivers) lines.push(`  - daily-drivers:: ${dailyDrivers} ${SUMMARY_SOURCE_TAGS}`);

  const sleepContribCompact = formatContributorCompact(
    data.daily_sleep?.contributors, SLEEP_CONTRIB_LABELS,
    ["total_sleep", "efficiency", "restfulness", "rem_sleep", "deep_sleep", "latency", "timing"],
  );
  if (sleepContribCompact) lines.push(`  - sleep-contributors:: ${sleepContribCompact} ${SUMMARY_SOURCE_TAGS}`);
  const readinessContribCompact = formatContributorCompact(
    data.daily_readiness?.contributors, READINESS_CONTRIB_LABELS,
    ["previous_night", "sleep_balance", "previous_day_activity", "activity_balance", "body_temperature", "resting_heart_rate", "hrv_balance", "recovery_index", "sleep_regularity"],
  );
  if (readinessContribCompact) lines.push(`  - readiness-contributors:: ${readinessContribCompact} ${SUMMARY_SOURCE_TAGS}`);
  const activityContribCompact = formatContributorCompact(
    data.daily_activity?.contributors, ACTIVITY_CONTRIB_LABELS,
    ["stay_active", "move_every_hour", "meet_daily_targets", "training_frequency", "training_volume", "recovery_time"],
  );
  if (activityContribCompact) lines.push(`  - activity-contributors:: ${activityContribCompact} ${SUMMARY_SOURCE_TAGS}`);

  const phaseString = phaseStringForSleep(data.sleep);
  if (phaseString) {
    lines.push("  - Sleep source #.oura-summary-source #.oura-source-hidden");
    if (data.sleep?.bedtime_start && data.sleep?.bedtime_end) {
      lines.push(`    - bedtime:: ${fmtTimeHM(data.sleep.bedtime_start)} - ${fmtTimeHM(data.sleep.bedtime_end)} ${SUMMARY_SOURCE_TAGS}`);
    }
    pushIf(lines, phaseString ? `    - sleep-phase-5-min:: ${phaseString} ${HIDDEN_SOURCE_TAGS}` : null);
  }

  return lines.join("\n");
}

export function buildViewsSection() {
  return "- Views #.oura-section #.oura-views";
}

export function buildSleepSection(daily, sleep, secondarySleeps = [], { uidMap = PASSTHROUGH_UID_MAP } = {}) {
  if (!daily && !sleep && secondarySleeps.length === 0) return null;
  const sleepScoreVal = daily?.score != null ? `${daily.score}` : null;
  const totalSleepVal = sleep?.total_sleep_duration != null ? fmtSecondsAsDuration(sleep.total_sleep_duration) : null;
  const timeInBedVal = sleep?.time_in_bed != null ? fmtSecondsAsDuration(sleep.time_in_bed) : null;
  const hrvVal = sleep?.average_hrv != null ? fmtNumber(sleep.average_hrv) : null;
  const rhrVal = sleep?.lowest_heart_rate != null ? `${sleep.lowest_heart_rate}` : null;

  const rollupParts = [
    sleepScoreVal != null ? canonRef(uidMap, "oura-canon-sleep-score", sleepScoreVal) : null,
    totalSleepVal != null ? canonRef(uidMap, "oura-canon-total-sleep", totalSleepVal) : null,
    hrvVal != null ? `HRV ${canonRef(uidMap, "oura-canon-hrv", hrvVal)} ms` : null,
    rhrVal != null ? `RHR ${canonRef(uidMap, "oura-canon-resting-hr", rhrVal)} bpm` : null,
  ];
  const lines = [buildSectionTitle("Sleep", rollupParts, "#.oura-section #.oura-data-sleep #.oura-viz-sleep-section")];

  if (daily?.score != null) {
    lines.push("  - Score");
    const tier = scoreTier(daily.score);
    const tierSuffix = tier ? ` #.oura-score-${tier}` : "";
    const pair = canonAndAttr(uidMap, "oura-canon-sleep-score", "Sleep Score", sleepScoreVal, { indent: 4, attrSuffix: tierSuffix });
    if (pair) lines.push(pair);
  }

  if (sleep?.bedtime_start || sleep?.bedtime_end || sleep?.total_sleep_duration != null || sleep?.time_in_bed != null || sleep?.type) {
    lines.push("  - Sleep session");
  }
  if (sleep?.bedtime_start && sleep?.bedtime_end) {
    lines.push(`    - Bedtime:: ${fmtTimeHM(sleep.bedtime_start)} - ${fmtTimeHM(sleep.bedtime_end)}`);
  }
  pushIf(lines, sleep?.bedtime_start ? `    - In bed at:: ${fmtTimeHM(sleep.bedtime_start)}` : null);
  pushIf(lines, sleep?.bedtime_end ? `    - Out of bed at:: ${fmtTimeHM(sleep.bedtime_end)}` : null);
  const dur = (s) => fmtSecondsAsDuration(s);
  pushIf(lines, canonAndAttr(uidMap, "oura-canon-total-sleep", "Total sleep", totalSleepVal, { indent: 4 }));
  pushIf(lines, canonAndAttr(uidMap, "oura-canon-time-in-bed", "Time in bed", timeInBedVal, { indent: 4 }));
  pushIf(lines, sleep?.type ? `    - Type:: ${titleCase(sleep.type)}` : null);

  const phaseString = phaseStringForSleep(sleep);
  if (phaseString || sleep?.deep_sleep_duration != null || sleep?.rem_sleep_duration != null || sleep?.light_sleep_duration != null || sleep?.awake_time != null) {
    lines.push("  - Sleep stages");
    pushIf(lines, sleep?.deep_sleep_duration != null ? `    - Deep sleep:: ${dur(sleep.deep_sleep_duration)}` : null);
    pushIf(lines, sleep?.rem_sleep_duration != null ? `    - REM sleep:: ${dur(sleep.rem_sleep_duration)}` : null);
    pushIf(lines, sleep?.light_sleep_duration != null ? `    - Light sleep:: ${dur(sleep.light_sleep_duration)}` : null);
    pushIf(lines, sleep?.awake_time != null ? `    - Awake:: ${dur(sleep.awake_time)}` : null);
    if (phaseString && !sleep?.deep_sleep_duration && !sleep?.rem_sleep_duration && !sleep?.light_sleep_duration && !sleep?.awake_time) {
      for (const line of sleepPhaseSummaryLines(phaseString)) {
        const [label, value] = line.split(": ");
        if (label && value) lines.push(`    - ${label}:: ${value}`);
      }
    }
    pushIf(lines, phaseString ? `    - sleep-phase-5-min:: ${phaseString} ${HIDDEN_SOURCE_TAGS}` : null);
  }

  if (sleep?.average_heart_rate != null || sleep?.lowest_heart_rate != null || sleep?.average_hrv != null || sleep?.average_breath != null) {
    lines.push("  - Physiology");
    // sleep.average_heart_rate is the overnight avg; Vitals owns the daytime
    // avg under a different canonical to avoid collision.
    pushIf(lines, sleep?.average_heart_rate != null ? `    - Avg HR:: ${fmtNumber(sleep.average_heart_rate)}` : null);
    pushIf(lines, canonAndAttr(uidMap, "oura-canon-resting-hr", "Resting HR", rhrVal, { indent: 4 }));
    pushIf(lines, canonAndAttr(uidMap, "oura-canon-hrv", "HRV", hrvVal, { indent: 4 }));
    pushIf(lines, sleep?.average_breath != null ? `    - Avg breath:: ${fmtNumber(sleep.average_breath)}/min` : null);
  }

  if (sleep?.efficiency != null || sleep?.latency != null || sleep?.restless_periods != null) {
    lines.push("  - Quality");
    pushIf(lines, sleep?.efficiency != null ? `    - Efficiency:: ${sleep.efficiency}%` : null);
    pushIf(lines, sleep?.latency != null ? `    - Latency:: ${dur(sleep.latency)}` : null);
    pushIf(lines, sleep?.restless_periods != null ? `    - Restless periods:: ${sleep.restless_periods}` : null);
  }

  const overnightHr = summarizeTimeseriesObject(sleep?.heart_rate);
  const overnightHrv = summarizeTimeseriesObject(sleep?.hrv);
  if (overnightHr || overnightHrv) {
    lines.push("  - Overnight trends #.oura-viz-trends");
    pushIf(lines, overnightHr ? `    - ${summaryLine("Heart rate", overnightHr, "bpm")}` : null);
    pushIf(lines, overnightHrv ? `    - ${summaryLine("HRV", overnightHrv, "ms")}` : null);
    const overnightHrSeries = formatNumericSeries(numericSeriesValues(sleep?.heart_rate));
    const overnightHrvSeries = formatNumericSeries(numericSeriesValues(sleep?.hrv));
    pushIf(lines, overnightHrSeries ? `    - heart-rate-series:: ${overnightHrSeries} ${HIDDEN_SOURCE_TAGS}` : null);
    pushIf(lines, overnightHrvSeries ? `    - hrv-series:: ${overnightHrvSeries} ${HIDDEN_SOURCE_TAGS}` : null);
  }

  if (secondarySleeps.length > 0) {
    lines.push("  - Additional sleep sessions");
    for (const s of secondarySleeps) {
      const time = s.bedtime_start && s.bedtime_end
        ? `${fmtTimeHM(s.bedtime_start)} - ${fmtTimeHM(s.bedtime_end)}`
        : null;
      const details = [
        s.type ? s.type.replace(/_/g, " ") : null,
        s.total_sleep_duration != null ? fmtSecondsAsDuration(s.total_sleep_duration) : null,
      ].filter(Boolean).join(", ");
      lines.push(`    - ${time || "Sleep"}${details ? ` (${details})` : ""}`);
    }
  }

  const c = daily?.contributors;
  if (c) {
    lines.push("  - Score contributors #.oura-viz-contributors");
    const order = ["deep_sleep", "efficiency", "latency", "rem_sleep", "restfulness", "timing", "total_sleep"];
    const labels = {
      deep_sleep: "Deep sleep", efficiency: "Efficiency", latency: "Latency",
      rem_sleep: "REM sleep", restfulness: "Restfulness", timing: "Timing", total_sleep: "Total sleep",
    };
    for (const k of order) {
      if (c[k] != null) lines.push(`    - ${labels[k]}:: ${c[k]}`);
    }
  }
  return lines.join("\n");
}

export function buildReadinessSection(d, { uidMap = PASSTHROUGH_UID_MAP } = {}) {
  if (!d) return null;
  const readinessScoreVal = d.score != null ? `${d.score}` : null;
  const rollupParts = [
    readinessScoreVal != null ? canonRef(uidMap, "oura-canon-readiness-score", readinessScoreVal) : null,
    d.temperature_deviation != null ? `Temp ${fmtSignedDeg(d.temperature_deviation)}` : null,
    d.temperature_trend_deviation != null ? `Trend ${fmtSignedDeg(d.temperature_trend_deviation)}` : null,
  ];
  const lines = [buildSectionTitle("Readiness", rollupParts, "#.oura-section #.oura-data-readiness #.oura-viz-readiness-section")];
  if (d.score != null) {
    lines.push("  - Score");
    const tier = scoreTier(d.score);
    const tierSuffix = tier ? ` #.oura-score-${tier}` : "";
    const pair = canonAndAttr(uidMap, "oura-canon-readiness-score", "Readiness Score", readinessScoreVal, { indent: 4, attrSuffix: tierSuffix });
    if (pair) lines.push(pair);
  }
  if (d.temperature_deviation != null || d.temperature_trend_deviation != null) {
    lines.push("  - Temperature #.oura-viz-temperature");
    pushIf(lines, d.temperature_deviation != null ? `    - Temperature deviation:: ${fmtSignedDeg(d.temperature_deviation)}` : null);
    pushIf(lines, d.temperature_trend_deviation != null ? `    - Temperature trend:: ${fmtSignedDeg(d.temperature_trend_deviation)}` : null);
  }
  const c = d.contributors;
  if (c) {
    lines.push("  - Score contributors #.oura-viz-contributors");
    const order = [
      "activity_balance", "body_temperature", "hrv_balance", "previous_day_activity",
      "previous_night", "recovery_index", "resting_heart_rate", "sleep_balance", "sleep_regularity",
    ];
    const labels = {
      activity_balance: "Activity balance",
      body_temperature: "Body temperature",
      hrv_balance: "HRV balance",
      previous_day_activity: "Previous day activity",
      previous_night: "Previous night",
      recovery_index: "Recovery index",
      resting_heart_rate: "Resting HR",
      sleep_balance: "Sleep balance",
      sleep_regularity: "Sleep regularity",
    };
    for (const k of order) {
      if (c[k] != null) lines.push(`    - ${labels[k]}:: ${c[k]}`);
    }
  }
  return lines.join("\n");
}

export function buildActivitySection(d, { uidMap = PASSTHROUGH_UID_MAP } = {}) {
  if (!d) return null;
  const activityScoreVal = d.score != null ? `${d.score}` : null;
  // Canonicals carry the full display value (units included where natural) so
  // every ref — section rollup, daily/weekly table cell, attribute — renders
  // the same formatted string. Templates that surround the ref must NOT also
  // append the same unit or the rendered text reads "542 kcal kcal active".
  const stepsVal = d.steps != null ? fmtInteger(d.steps) : null;        // "10,408"
  const activeKcalVal = d.active_calories != null ? `${d.active_calories} kcal` : null; // "542 kcal"
  const rollupParts = [
    activityScoreVal != null ? canonRef(uidMap, "oura-canon-activity-score", activityScoreVal) : null,
    d.steps != null ? `${canonRef(uidMap, "oura-canon-steps", stepsVal)} steps` : null,
    d.active_calories != null ? `${canonRef(uidMap, "oura-canon-active-calories", activeKcalVal)} active` : null,
  ];
  const lines = [buildSectionTitle("Activity", rollupParts, "#.oura-section #.oura-viz-activity-section")];
  if (d.score != null) {
    lines.push("  - Score");
    const tier = scoreTier(d.score);
    const tierSuffix = tier ? ` #.oura-score-${tier}` : "";
    const pair = canonAndAttr(uidMap, "oura-canon-activity-score", "Activity Score", activityScoreVal, { indent: 4, attrSuffix: tierSuffix });
    if (pair) lines.push(pair);
  }
  if (d.steps != null || d.equivalent_walking_distance != null || d.active_calories != null || d.total_calories != null || d.target_calories != null) {
    lines.push("  - Movement");
    pushIf(lines, canonAndAttr(uidMap, "oura-canon-steps", "Steps", stepsVal, { indent: 4 }));
    pushIf(lines, d.equivalent_walking_distance != null ? `    - Distance:: ${fmtKm(d.equivalent_walking_distance)}` : null);
    pushIf(lines, canonAndAttr(uidMap, "oura-canon-active-calories", "Active calories", activeKcalVal, { indent: 4 }));
    pushIf(lines, d.total_calories != null ? `    - Total calories:: ${d.total_calories} kcal` : null);
    pushIf(lines, d.target_calories != null ? `    - Target calories:: ${d.target_calories} kcal` : null);
  }
  if (
    d.high_activity_time != null || d.medium_activity_time != null || d.low_activity_time != null ||
    d.sedentary_time != null || d.resting_time != null || d.non_wear_time != null || d.inactivity_alerts != null
  ) {
    lines.push("  - Activity load #.oura-data-activity #.oura-viz-activity-load");
    pushIf(lines, d.high_activity_time != null ? `    - High activity:: ${fmtSecondsAsDuration(d.high_activity_time)}` : null);
    pushIf(lines, d.medium_activity_time != null ? `    - Medium activity:: ${fmtSecondsAsDuration(d.medium_activity_time)}` : null);
    pushIf(lines, d.low_activity_time != null ? `    - Low activity:: ${fmtSecondsAsDuration(d.low_activity_time)}` : null);
    pushIf(lines, d.sedentary_time != null ? `    - Sedentary:: ${fmtSecondsAsDuration(d.sedentary_time)}` : null);
    pushIf(lines, d.resting_time != null ? `    - Resting:: ${fmtSecondsAsDuration(d.resting_time)}` : null);
    pushIf(lines, d.non_wear_time != null ? `    - Non-wear:: ${fmtSecondsAsDuration(d.non_wear_time)}` : null);
    pushIf(lines, d.inactivity_alerts != null ? `    - Inactivity alerts:: ${d.inactivity_alerts}` : null);
  }
  const c = d.contributors;
  if (c) {
    lines.push("  - Score contributors #.oura-viz-contributors");
    const order = ["meet_daily_targets", "move_every_hour", "recovery_time", "stay_active", "training_frequency", "training_volume"];
    const labels = {
      meet_daily_targets: "Meet daily targets",
      move_every_hour: "Move every hour",
      recovery_time: "Recovery time",
      stay_active: "Stay active",
      training_frequency: "Training frequency",
      training_volume: "Training volume",
    };
    for (const k of order) {
      if (c[k] != null) lines.push(`    - ${labels[k]}:: ${c[k]}`);
    }
  }
  return lines.join("\n");
}

export function buildVitalsSection(data, { uidMap = PASSTHROUGH_UID_MAP } = {}) {
  // Canonical stores the formatted display value with units; rollup template
  // only appends contextual qualifiers (avg, etc.) — never the same unit.
  const avgHrVal = data.heartrate_summary ? `${fmtNumber(data.heartrate_summary.avg)} bpm` : null;
  const spo2Val = data.daily_spo2?.spo2_percentage?.average != null
    ? `${fmtNumber(data.daily_spo2.spo2_percentage.average)}%`
    : null;
  const dayStressVal = data.daily_stress?.day_summary ? titleCase(data.daily_stress.day_summary) : null;
  const rollupParts = [
    avgHrVal ? `${canonRef(uidMap, "oura-canon-avg-hr", avgHrVal)} avg` : null,
    spo2Val ? `SpO2 ${canonRef(uidMap, "oura-canon-spo2-average", spo2Val)}` : null,
    dayStressVal ? `Day stress ${canonRef(uidMap, "oura-canon-day-stress", dayStressVal)}` : null,
  ];
  const lines = [buildSectionTitle("Vitals", rollupParts, "#.oura-section #.oura-data-vitals #.oura-viz-vitals-section")];
  if (data.heartrate_summary) {
    lines.push("  - Daytime heart rate #.oura-viz-heart-rate");
    lines.push(`    - ${summaryLine("Heart rate", data.heartrate_summary, "bpm")}`);
    pushIf(lines, canonAndAttr(uidMap, "oura-canon-avg-hr", "Avg HR", avgHrVal, { indent: 4 }));
    const hrSeries = formatNumericSeries(data.heartrate_series || []);
    pushIf(lines, hrSeries ? `    - heart-rate-series:: ${hrSeries} ${HIDDEN_SOURCE_TAGS}` : null);
  }
  const spo2 = data.daily_spo2;
  if (spo2) {
    lines.push("  - Oxygen #.oura-viz-oxygen");
    pushIf(lines, canonAndAttr(uidMap, "oura-canon-spo2-average", "SpO2 average", spo2Val, { indent: 4 }));
    pushIf(lines, spo2.breathing_disturbance_index != null ? `    - Breathing disturbance index:: ${spo2.breathing_disturbance_index}` : null);
  }
  const stress = data.daily_stress;
  if (stress) {
    lines.push("  - Stress #.oura-viz-stress");
    pushIf(lines, canonAndAttr(uidMap, "oura-canon-day-stress", "Day stress", dayStressVal, { indent: 4 }));
    pushIf(lines, stress.stress_high != null ? `    - High stress:: ${fmtSecondsAsDuration(stress.stress_high)}` : null);
    pushIf(lines, stress.recovery_high != null ? `    - High recovery:: ${fmtSecondsAsDuration(stress.recovery_high)}` : null);
  }
  return lines.length > 1 ? lines.join("\n") : null;
}

export function buildMyHealthSection(data, { uidMap = PASSTHROUGH_UID_MAP } = {}) {
  const resilienceVal = data.daily_resilience?.level ? titleCase(data.daily_resilience.level) : null;
  const cardioAgeVal = data.daily_cardiovascular_age?.vascular_age != null ? `${data.daily_cardiovascular_age.vascular_age}` : null;
  const vo2Val = data.vo2_max?.vo2_max != null ? `${data.vo2_max.vo2_max}` : null;
  const rollupParts = [
    resilienceVal ? `Resilience ${canonRef(uidMap, "oura-canon-resilience", resilienceVal)}` : null,
    cardioAgeVal ? `Cardio age ${canonRef(uidMap, "oura-canon-cardiovascular-age", cardioAgeVal)}` : null,
    vo2Val ? `VO2 max ${canonRef(uidMap, "oura-canon-vo2-max", vo2Val)}` : null,
  ];
  const lines = [buildSectionTitle("My Health", rollupParts, "#.oura-section #.oura-data-my-health #.oura-viz-my-health")];
  const resilience = data.daily_resilience;
  if (resilience) {
    lines.push("  - Resilience");
    pushIf(lines, canonAndAttr(uidMap, "oura-canon-resilience", "Resilience", resilienceVal, { indent: 4 }));
    const c = resilience.contributors;
    if (c) {
      lines.push("    - Resilience contributors");
      pushIf(lines, c.sleep_recovery != null ? `      - Sleep recovery:: ${fmtNumber(c.sleep_recovery)}` : null);
      pushIf(lines, c.daytime_recovery != null ? `      - Daytime recovery:: ${fmtNumber(c.daytime_recovery)}` : null);
      pushIf(lines, c.stress != null ? `      - Stress:: ${fmtNumber(c.stress)}` : null);
    }
  }
  if (data.daily_cardiovascular_age?.vascular_age != null || data.vo2_max?.vo2_max != null) {
    lines.push("  - Cardio fitness");
    pushIf(lines, canonAndAttr(uidMap, "oura-canon-cardiovascular-age", "Cardiovascular age", cardioAgeVal, { indent: 4 }));
    pushIf(lines, canonAndAttr(uidMap, "oura-canon-vo2-max", "VO2 max", vo2Val, { indent: 4 }));
  }
  return lines.length > 1 ? lines.join("\n") : null;
}

export function buildWorkoutsSection(workouts) {
  if (!workouts || workouts.length === 0) return null;
  const lines = ["- Workouts #.oura-section #.oura-data-workouts"];
  for (const w of workouts) {
    const start = fmtTimeHM(w.start_datetime) || "?";
    const dur = w.start_datetime && w.end_datetime
      ? fmtSecondsAsDuration((Date.parse(w.end_datetime) - Date.parse(w.start_datetime)) / 1000)
      : null;
    const parts = [];
    if (dur) parts.push(dur);
    if (w.calories != null) parts.push(`${w.calories} kcal`);
    if (w.distance != null) parts.push(fmtKm(w.distance));
    if (w.intensity) parts.push(w.intensity);
    const activity = w.activity || w.label || "Workout";
    const niceActivity = titleCase(activity);
    const details = parts.length ? ` (${parts.join(", ")})` : "";
    lines.push(`  - ${start} - [[${niceActivity}]]${details}`);
  }
  return lines.join("\n");
}

export function buildTagsSection(tags) {
  if (!tags || tags.length === 0) return null;
  const lines = ["- Tags #.oura-section #.oura-data-tags"];
  for (const t of tags) {
    const time = t.start_time ? t.start_time.slice(0, 5) : (t.timestamp ? fmtTimeHM(t.timestamp) : "");
    const name = t.custom_name || (t.tags && t.tags[0]) || t.tag_type_code || t.text || "Tag";
    const niceName = titleCase(String(name).replace(/^tag_(generic_)?/, ""));
    const comment = t.comment ? ` - ${t.comment}` : "";
    lines.push(`  - ${time ? time + " - " : ""}[[${niceName}]]${comment}`);
  }
  return lines.join("\n");
}

export function buildDayMarkdown(dayISO, data, { dateToPageTitle, baselines = null, ranges = null, uidMap = PASSTHROUGH_UID_MAP } = {}) {
  const sections = [
    buildSummarySection(data, { baselines, ranges, uidMap }),
    buildViewsSection(data),
    buildSleepSection(data.daily_sleep, data.sleep, data.secondary_sleeps || [], { uidMap }),
    buildReadinessSection(data.daily_readiness, { uidMap }),
    buildActivitySection(data.daily_activity, { uidMap }),
    buildVitalsSection(data, { uidMap }),
    buildMyHealthSection(data, { uidMap }),
    buildWorkoutsSection(data.workouts),
    buildTagsSection(data.tags),
  ].filter(Boolean);
  if (sections.length === 0) return null;
  const pageTitle = roamPageTitleFromISO(dayISO, dateToPageTitle);
  const head = `- [[${pageTitle}]] #.oura-day\n  - oura-date:: ${dayISO} #.oura-source-hidden`;
  const indented = sections.map((s) => s.split("\n").map((line) => `  ${line}`).join("\n")).join("\n");
  return `${head}\n${indented}`;
}

const ROAM_UID_MARKER = /\s*<roam-uid="([A-Za-z0-9_-]+)"\/>\s*$/;

export function parseMarkdownTree(md) {
  const lines = md.split("\n").filter((l) => l.trim().length > 0);
  const root = { children: [], indent: -2 };
  const stack = [root];
  for (const rawLine of lines) {
    const m = rawLine.match(/^( *)-\s+(.*)$/);
    if (!m) continue;
    const indent = m[1].length;
    let text = m[2];
    let uid = null;
    const uidMatch = text.match(ROAM_UID_MARKER);
    if (uidMatch) {
      uid = uidMatch[1];
      text = text.slice(0, uidMatch.index).trimEnd();
    }
    const node = { text, children: [], indent };
    if (uid) node.uid = uid;
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  }
  return root.children;
}

export function canonClassTag(text) {
  return String(text || "").match(/#\.(oura-canon-[A-Za-z0-9-]+)/)?.[1] || null;
}

export function managedRootKey(text, dayISO) {
  if (text === `oura-date:: ${dayISO}` || text.startsWith("oura-date::")) return "oura-date";
  const base = stripDotClassTags(text);
  for (const name of MANAGED_DAY_CHILDREN) {
    if (base === name) return name;
    if (base.startsWith(`${name} ${SECTION_ROLLUP_DELIMITER.trim()}`)) return name;
  }
  return null;
}

export function stripDotClassTags(text) {
  return String(text).replace(/\s+#\.[A-Za-z][-\w]*/g, "").trim();
}

export function titleCase(value) {
  return String(value)
    .replace(/_/g, " ")
    .replace(/-/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
