import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDayMarkdown,
  buildOuraByDay,
  buildRangeBarSvg,
  buildSleepSection,
  buildSleepStageSvg,
  buildSparklineSvg,
  buildSummarySection,
  buildWeeklySurfaceMarkdown,
  canonClassTag,
  computeBaselinesForWindow,
  computeRangesForWindow,
  computeRollingBaseline,
  computeRollingRange,
  dateRangeToOuraDateTimeParams,
  fmtSecondsAsDuration,
  fmtTimeHM,
  managedRootKey,
  parseMarkdownTree,
  parseNumericSeries,
  parseSleepPhaseString,
  scoreTier,
  selectPrimarySleep,
  sleepPhaseSummaryLines,
  stripDotClassTags,
} from "../plugin/oura-core.js";
import {
  backfillDaysFromDateInput,
  buildDailyReportModel,
  parseSummaryScores,
} from "../plugin/extension.source.js";

test("formats durations, score tiers, and timestamp wall-clock times", () => {
  assert.equal(fmtSecondsAsDuration(3660), "1h 1m");
  assert.equal(fmtSecondsAsDuration(59), "1m");
  assert.equal(fmtTimeHM("2026-05-15T22:14:28.000-07:00"), "22:14");
  assert.equal(scoreTier(85), "optimal");
  assert.equal(scoreTier(70), "good");
  assert.equal(scoreTier(60), "fair");
  assert.equal(scoreTier(59), "pay-attention");
});

test("selects primary sleep by type before duration", () => {
  const nap = { type: "late_nap", total_sleep_duration: 960 };
  const sleep = { type: "sleep", total_sleep_duration: 10620 };
  assert.equal(selectPrimarySleep([nap, sleep]), sleep);

  const shortLongSleep = { type: "long_sleep", total_sleep_duration: 9000 };
  const longerSleep = { type: "sleep", total_sleep_duration: 12000 };
  assert.equal(selectPrimarySleep([longerSleep, shortLongSleep]), shortLongSleep);
});

test("groups Oura payloads by attribution day and summarizes heart rate", () => {
  const byDay = buildOuraByDay({
    dailySleep: [{ day: "2026-05-13", score: 41 }],
    sleepDetail: [
      { day: "2026-05-13", type: "late_nap", total_sleep_duration: 960 },
      { day: "2026-05-13", type: "sleep", total_sleep_duration: 10620 },
    ],
    heartrate: [
      { timestamp: "2026-05-13T12:00:00-07:00", bpm: 70 },
      { timestamp: "2026-05-13T12:05:00-07:00", bpm: 80 },
      { timestamp: "2026-05-13T12:10:00-07:00", bpm: 90 },
    ],
  });

  assert.equal(byDay["2026-05-13"].sleep.type, "sleep");
  assert.equal(byDay["2026-05-13"].secondary_sleeps.length, 1);
  assert.deepEqual(byDay["2026-05-13"].heartrate_summary, {
    count: 3,
    min: 70,
    max: 90,
    avg: 80,
  });
  assert.deepEqual(byDay["2026-05-13"].heartrate_series, [70, 80, 90]);
});

test("builds daily markdown with Oura-native vitals and visual source blocks", () => {
  const byDay = buildOuraByDay({
    dailySleep: [{
      day: "2026-05-13",
      score: 41,
      contributors: { deep_sleep: 20, efficiency: 51, latency: 86 },
    }],
    sleepDetail: [
      {
        day: "2026-05-13",
        type: "late_nap",
        total_sleep_duration: 960,
        bedtime_start: "2026-05-13T10:00:00-07:00",
        bedtime_end: "2026-05-13T10:16:00-07:00",
      },
      {
        day: "2026-05-13",
        type: "sleep",
        total_sleep_duration: 10620,
        time_in_bed: 14940,
        bedtime_start: "2026-05-13T00:58:00-07:00",
        bedtime_end: "2026-05-13T05:07:00-07:00",
        average_hrv: 86,
        lowest_heart_rate: 54,
        app_sleep_phase_5_min: "44221133",
        heart_rate: { items: [58, 60, 62] },
        hrv: { items: [80, 90, 100] },
      },
    ],
    dailyReadiness: [{ day: "2026-05-13", score: 60, contributors: { previous_night: 60 } }],
    dailyActivity: [{ day: "2026-05-13", score: 93, steps: 14247 }],
    dailySpo2: [{ day: "2026-05-13", spo2_percentage: { average: 97.5 }, breathing_disturbance_index: 4 }],
    dailyStress: [{ day: "2026-05-13", day_summary: "restored", stress_high: 600, recovery_high: 1200 }],
    dailyResilience: [{ day: "2026-05-13", level: "solid", contributors: { sleep_recovery: 80, daytime_recovery: 70, stress: 65 } }],
    dailyCardiovascularAge: [{ day: "2026-05-13", vascular_age: 39 }],
    vo2Max: [{ day: "2026-05-13", vo2_max: 42 }],
    heartrate: [
      { timestamp: "2026-05-13T12:00:00-07:00", bpm: 72 },
      { timestamp: "2026-05-13T12:05:00-07:00", bpm: 82 },
    ],
  });

  const md = buildDayMarkdown("2026-05-13", byDay["2026-05-13"]);
  assert.match(md, /\[\[May 13th, 2026\]\] #\.oura-day/);
  assert.match(md, /Daily summary #\.oura-summary #\.oura-viz-summary/);
  assert.match(md, /Scores: Sleep 41 · Readiness 60 · Activity 93 #\.oura-summary-source #\.oura-source-hidden/);
  assert.match(md, /Physiology: HRV 86 ms · RHR 54 bpm · Steps 14,247 #\.oura-summary-source #\.oura-source-hidden/);
  assert.match(md, /sleep-window:: start=00:58,end=05:07,asleep=2h 57m,in_bed=/);
  assert.match(md, /activity-progress:: steps=14247,score=93/);
  assert.match(md, /daily-drivers:: Sleep=Deep:20\|Efficiency:51,Readiness=Previous night:60/);
  assert.match(md, /sleep-contributors:: Efficiency=51,Deep=20,Latency=86/);
  assert.match(md, /Sleep · 41 · 2h 57m · HRV 86 ms · RHR 54 bpm #\.oura-section #\.oura-data-sleep #\.oura-viz-sleep-section/);
  assert.match(md, /Sleep Score:: 41 #\.oura-score-pay-attention/);
  assert.match(md, /In bed at:: 00:58/);
  assert.match(md, /Out of bed at:: 05:07/);
  assert.match(md, /Sleep stages/);
  assert.doesNotMatch(md, /Sleep stages #\.oura-viz-sleep-stages/);
  assert.match(md, /sleep-phase-5-min:: 44221133 #\.rm-hide/);
  assert.match(md, /Overnight trends #\.oura-viz-trends/);
  assert.match(md, /heart-rate-series:: 58,60,62 #\.rm-hide/);
  assert.match(md, /hrv-series:: 80,90,100 #\.rm-hide/);
  assert.match(md, /Additional sleep sessions/);
  assert.match(md, /Score contributors #\.oura-viz-contributors/);
  assert.match(md, /Readiness · 60 #\.oura-section #\.oura-data-readiness #\.oura-viz-readiness-section/);
  assert.match(md, /Activity · 93 · 14,247 steps #\.oura-section #\.oura-viz-activity-section/);
  assert.match(md, /Vitals · 77 bpm avg · SpO2 97\.5% · Day stress Restored #\.oura-section #\.oura-data-vitals #\.oura-viz-vitals-section/);
  assert.match(md, /Daytime heart rate #\.oura-viz-heart-rate/);
  assert.match(md, /Heart rate: 77 bpm avg \/ min 72 \/ max 82 \(2 samples\)/);
  assert.match(md, /heart-rate-series:: 72,82 #\.rm-hide/);
  assert.match(md, /Oxygen #\.oura-viz-oxygen/);
  assert.match(md, /SpO2 average:: 97.5%/);
  assert.match(md, /Stress #\.oura-viz-stress/);
  assert.match(md, /Day stress:: Restored/);
  assert.match(md, /My Health · Resilience Solid · Cardio age 39 · VO2 max 42 #\.oura-section #\.oura-data-my-health/);
  assert.match(md, /Cardiovascular age:: 39/);
  assert.match(md, /VO2 max:: 42/);

  const dayRoot = parseMarkdownTree(md)[0];
  assert.equal(dayRoot.children[0].text, "oura-date:: 2026-05-13 #.oura-source-hidden");
  assert.equal(dayRoot.children[1].text, "Daily summary #.oura-summary #.oura-viz-summary");
  assert.equal(dayRoot.children[2].text, "Views #.oura-section #.oura-views");
});

test("builds summary blocks without duplicate score attributes", () => {
  const summary = buildSummarySection({
    daily_sleep: { score: 85 },
    daily_readiness: { score: 78 },
    daily_activity: { score: 90, steps: 8543 },
    sleep: { average_hrv: 45, lowest_heart_rate: 48, total_sleep_duration: 300 * 60, time_in_bed: 330 * 60, app_sleep_phase_5_min: "1122" },
  });
  assert.match(summary, /Daily summary #\.oura-summary #\.oura-viz-summary/);
  assert.match(summary, /data-availability:: sleep=present,readiness=present,activity=present,heart_rate=present #\.oura-summary-source #\.oura-source-hidden/);
  assert.match(summary, /sleep-state:: type=missing,reason=none,score_null=false,durations_null=false #\.oura-summary-source #\.oura-source-hidden/);
  assert.match(summary, /Scores: Sleep 85 · Readiness 78 · Activity 90 #\.oura-summary-source #\.oura-source-hidden/);
  assert.match(summary, /Physiology: HRV 45 ms · RHR 48 bpm · Steps 8,543 #\.oura-summary-source #\.oura-source-hidden/);
  assert.match(summary, /sleep-window:: .*asleep_min=/);
  assert.match(summary, /activity-progress:: steps=8543,score=90/);
  assert.match(summary, /sleep-phase-5-min:: 1122 #\.rm-hide/);
  assert.doesNotMatch(summary, /Sleep Score::/);
  assert.doesNotMatch(summary, /Readiness Score::/);
  assert.doesNotMatch(summary, /Activity Score::/);
});

test("summary source marks partial-day score availability without using baselines as scores", () => {
  const summary = buildSummarySection({
    daily_sleep: { score: null },
    daily_readiness: { score: null },
    daily_activity: { score: 93, steps: 9639 },
    sleep: null,
  }, { baselines: { sleep_score: 72.8, readiness_score: 72, activity_score: 93, hrv: 60.8, rhr: 54.2, steps: 9639 } });

  assert.match(summary, /data-availability:: sleep=present,readiness=present,activity=present,heart_rate=missing/);
  assert.match(summary, /sleep-state:: type=missing,reason=none,score_null=true,durations_null=false/);
  assert.match(summary, /Scores: Activity 93/);
  assert.match(summary, /Baselines: Sleep 72.8 · Readiness 72 · Activity 93 · HRV 60.8 · RHR 54.2 · Steps 9639/);
});

test("summary score parser does not fall back to baseline text", () => {
  const text = [
    "Daily summary #.oura-summary #.oura-viz-summary",
    "Baselines: Sleep 72.8 · Readiness 72 · Activity 93 · HRV 60.8 · RHR 54.2 · Steps 9639 #.oura-summary-source #.oura-source-hidden",
  ].join("\n");
  const scores = parseSummaryScores(text);

  assert.deepEqual(scores.map((score) => [score.label, score.value, score.present]), [
    ["Sleep", null, false],
    ["Readiness", null, false],
    ["Activity", null, false],
  ]);
});

test("daily report model renders today's absent sleep scores as pending, not baseline values", () => {
  const text = [
    "Daily summary #.oura-summary #.oura-viz-summary",
    "data-availability:: sleep=present,readiness=present,activity=present,heart_rate=present #.oura-summary-source #.oura-source-hidden",
    "sleep-state:: type=missing,reason=none,score_null=true,durations_null=false #.oura-summary-source #.oura-source-hidden",
    "Baselines: Sleep 72.8 · Readiness 72 · Activity 93 · HRV 60.8 · RHR 54.2 · Steps 9639 #.oura-summary-source #.oura-source-hidden",
  ].join("\n");
  const model = buildDailyReportModel(text, true);

  assert.equal(model.sleepScore.present, false);
  assert.equal(model.sleepScore.value, null);
  assert.equal(model.sleepScore.emptyState.label, "Pending");
  assert.equal(model.readiness.emptyState.label, "Pending");
  assert.equal(model.activityScore.emptyState.label, "Pending");
  assert.equal(model.sleepEmptyState.message, "Last night not synced yet");
});

test("backfill date input parses ISO dates as an inclusive sync window", () => {
  const today = new Date(2026, 4, 21, 12, 0, 0);

  assert.deepEqual(backfillDaysFromDateInput("2026-05-21", today), { ok: true, days: 1, clamped: false });
  assert.deepEqual(backfillDaysFromDateInput("2026-05-20", today), { ok: true, days: 2, clamped: false });
  assert.deepEqual(backfillDaysFromDateInput("2026-02-30", today), { ok: false, reason: "invalid" });
  assert.deepEqual(backfillDaysFromDateInput("05/20/2026", today), { ok: false, reason: "format" });
  assert.deepEqual(backfillDaysFromDateInput("2026-05-22", today), { ok: false, reason: "future" });
  assert.deepEqual(backfillDaysFromDateInput("2010-01-01", today), { ok: true, days: 3650, clamped: true });
});

test("buildSummarySection emits hidden bedtime and contributor source rows", () => {
  const summary = buildSummarySection({
    daily_sleep: { score: 65, contributors: { rem_sleep: 49, total_sleep: 50, deep_sleep: 78, efficiency: 76, restfulness: 68, timing: 89, latency: 83 } },
    daily_readiness: { score: 59, contributors: { activity_balance: 42, hrv_balance: 71, resting_heart_rate: 88 } },
    daily_activity: { score: 95, steps: 10870, contributors: { stay_active: 90, meet_daily_targets: 88 } },
    sleep: {
      average_hrv: 50, lowest_heart_rate: 59, app_sleep_phase_5_min: "1234",
      bedtime_start: "2026-05-17T22:34:00-07:00",
      bedtime_end: "2026-05-18T05:12:00-07:00",
    },
  }, { baselines: { sleep_score: 78, readiness_score: 71, hrv: 58, rhr: 61 } });
  assert.match(summary, /Baselines: Sleep 78 · Readiness 71 · HRV 58 · RHR 61/);
  assert.match(summary, /sleep-contributors:: Total sleep=50,Efficiency=76,Restfulness=68,REM=49,Deep=78,Latency=83,Timing=89/);
  assert.match(summary, /readiness-contributors:: Activity balance=42,Resting HR=88,HRV balance=71/);
  assert.match(summary, /activity-contributors:: Stay active=90,Daily targets=88/);
  assert.match(summary, /bedtime:: 22:34 - 05:12 #\.oura-summary-source/);
});

test("buildSummarySection emits range, sleep-window, progress, and driver source rows", () => {
  const summary = buildSummarySection({
    daily_sleep: { score: 65, contributors: { timing: 61, restfulness: 64, total_sleep: 82 } },
    daily_readiness: { score: 72, contributors: { hrv_balance: 42, sleep_balance: 55 } },
    daily_activity: { score: 90, steps: 8543, active_calories: 410, target_calories: 500 },
    sleep: {
      total_sleep_duration: 451 * 60,
      time_in_bed: 490 * 60,
      average_hrv: 45,
      lowest_heart_rate: 48,
      app_sleep_phase_5_min: "11223344",
      bedtime_start: "2026-05-17T22:31:00-07:00",
      bedtime_end: "2026-05-18T06:41:00-07:00",
    },
  }, {
    ranges: {
      sleep_score: { low: 70, high: 86, median: 78, count: 66, window: 90, method: "central-80%", kind: "typical" },
      readiness_score: { low: 68, high: 84, median: 75, count: 66, window: 90, method: "central-80%", kind: "typical" },
    },
  });

  assert.match(summary, /typical-ranges:: Sleep=70\.\.86\/median=78\/count=66\/window=90d\/method=central-80%\/kind=typical,Readiness=68\.\.84/);
  assert.match(summary, /sleep-window:: start=22:31,end=06:41,asleep=7h 31m,in_bed=8h 10m,asleep_min=451,in_bed_min=490/);
  assert.match(summary, /activity-progress:: steps=8543,score=90,active_kcal=410,target_kcal=500/);
  assert.match(summary, /daily-drivers:: Sleep=Timing:61\|Restfulness:64,Readiness=HRV balance:42\|Sleep balance:55/);
  assert.match(summary, /Sleep source #\.oura-summary-source #\.oura-source-hidden/);
});

test("sleep-window source row carries efficiency when the API reports it", () => {
  const summary = buildSummarySection({
    daily_sleep: { score: 76 },
    daily_readiness: { score: 70 },
    daily_activity: { score: 80 },
    sleep: {
      total_sleep_duration: 7 * 3600 + 56 * 60,
      time_in_bed: 9 * 3600 + 7 * 60,
      efficiency: 87.4,
      bedtime_start: "2026-05-18T20:29:00-07:00",
      bedtime_end: "2026-05-19T05:36:00-07:00",
    },
  });
  assert.match(summary, /sleep-window:: .*,efficiency=87/);
});

test("detail sections expose truthful visualization anchors for temperature and oxygen", () => {
  const md = buildDayMarkdown("2026-05-13", {
    daily_readiness: { score: 80, temperature_deviation: 0.12, temperature_trend_deviation: -0.05 },
    daily_spo2: { spo2_percentage: { average: 97.5 }, breathing_disturbance_index: 4 },
  });
  assert.match(md, /Temperature #\.oura-viz-temperature/);
  assert.match(md, /Temperature deviation:: \+0.12°C/);
  assert.match(md, /Oxygen #\.oura-viz-oxygen/);
  assert.match(md, /Breathing disturbance index:: 4/);
});

test("computeRollingBaseline averages prior days within the window", () => {
  const byDay = {
    "2026-05-10": { daily_sleep: { score: 70 }, sleep: { average_hrv: 55 } },
    "2026-05-11": { daily_sleep: { score: 80 }, sleep: { average_hrv: 60 } },
    "2026-05-12": { daily_sleep: { score: 90 }, sleep: { average_hrv: 65 } },
    "2026-05-13": { daily_sleep: { score: 65 }, sleep: { average_hrv: 50 } },
  };
  const sleep = computeRollingBaseline(byDay, "sleep_score", { focusISO: "2026-05-13", window: 7, minSamples: 2 });
  assert.equal(sleep.count, 3);
  assert.equal(sleep.avg, 80);
  const hrv = computeRollingBaseline(byDay, "hrv", { focusISO: "2026-05-13", window: 7, minSamples: 2 });
  assert.equal(hrv.avg, 60);
  const baselines = computeBaselinesForWindow(byDay, { window: 7 });
  assert.equal(baselines["2026-05-13"].sleep_score, 80);
});

test("computeRollingRange excludes focus day and labels recent versus typical ranges", () => {
  const recentDays = {};
  for (let i = 1; i <= 14; i += 1) {
    recentDays[`2026-05-${String(i).padStart(2, "0")}`] = { daily_sleep: { score: 60 + i } };
  }
  recentDays["2026-05-15"] = { daily_sleep: { score: 99 } };
  const recent = computeRollingRange(recentDays, "sleep_score", { focusISO: "2026-05-15", window: 90 });
  assert.equal(recent.kind, "recent");
  assert.equal(recent.count, 14);
  assert.equal(recent.median, 68);
  assert.notEqual(recent.high, 99);

  const typicalDays = {};
  for (let i = 1; i <= 30; i += 1) {
    typicalDays[`2026-04-${String(i).padStart(2, "0")}`] = { daily_readiness: { score: 50 + i } };
  }
  typicalDays["2026-05-01"] = { daily_readiness: { score: 100 } };
  const typical = computeRollingRange(typicalDays, "readiness_score", { focusISO: "2026-05-01", window: 90 });
  assert.equal(typical.kind, "typical");
  assert.equal(typical.count, 30);
  assert.equal(typical.low, 54);
  assert.equal(typical.high, 77);

  const insufficient = computeRollingRange({ "2026-05-01": { daily_sleep: { score: 80 } } }, "sleep_score", { focusISO: "2026-05-01" });
  assert.equal(insufficient, null);

  const ranges = computeRangesForWindow(typicalDays, { window: 90 });
  assert.equal(ranges["2026-05-01"].readiness_score.kind, "typical");
});

test("buildSleepSection does not emit null sleep phase source rows", () => {
  const section = buildSleepSection(
    { score: 81 },
    {
      total_sleep_duration: 7 * 3600,
      deep_sleep_duration: 3600,
      rem_sleep_duration: 5400,
      light_sleep_duration: 4 * 3600,
      awake_time: 1800,
    },
  );
  assert.match(section, /Sleep stages/);
  assert.doesNotMatch(section, /Sleep stages #\.oura-viz-sleep-stages/);
  assert.doesNotMatch(section, /sleep-phase-5-min:: null/);
});

test("parses sleep phase strings and can render an SVG timeline", () => {
  const parsed = parseSleepPhaseString("11223444");
  assert.equal(parsed.totals.Deep, 10 * 60);
  assert.equal(parsed.totals.Light, 10 * 60);
  assert.equal(parsed.totals.REM, 5 * 60);
  assert.equal(parsed.totals.Awake, 15 * 60);
  assert.deepEqual(sleepPhaseSummaryLines("11223444"), [
    "Awake: 15m",
    "Light: 10m",
    "Deep: 10m",
    "REM: 5m",
  ]);
  const svg = buildSleepStageSvg("11223444");
  assert.match(svg, /<svg class="oura-sleep-stage-svg"/);
  assert.match(svg, /aria-label="Sleep stage timeline"/);

  const compactSvg = buildSleepStageSvg("1234", { width: 100, height: 26 });
  for (const match of compactSvg.matchAll(/y="([0-9.]+)".*?height="([0-9.]+)"/g)) {
    assert.ok(Number(match[1]) + Number(match[2]) <= 26);
  }
});

test("parses numeric visual series and renders SVG components", () => {
  assert.deepEqual(parseNumericSeries("58,60,62 64"), [58, 60, 62, 64]);
  assert.deepEqual(parseNumericSeries("58,60,62 "), [58, 60, 62]);
  const sparkline = buildSparklineSvg([58, 60, 62, 59]);
  assert.match(sparkline, /<svg class="oura-sparkline-svg"/);
  assert.match(sparkline, /aria-label="Metric sparkline"/);
  assert.match(sparkline, /<circle/);
  const range = buildRangeBarSvg({ avg: 60, min: 55, max: 70 });
  assert.match(range, /<svg class="oura-range-svg"/);
  assert.match(range, /aria-label="Metric range"/);
});

test("parses generated markdown as a nested Roam block tree", () => {
  const tree = parseMarkdownTree("- Root\n  - Child\n    - Grandchild");
  assert.equal(tree[0].text, "Root");
  assert.equal(tree[0].children[0].text, "Child");
  assert.equal(tree[0].children[0].children[0].text, "Grandchild");
});

test("managed keys ignore dot-class tags and survive parent-line rollup", () => {
  assert.equal(stripDotClassTags("Daily summary #.oura-summary #.oura-viz-summary #.rm-hide"), "Daily summary");
  assert.equal(managedRootKey("Daily summary #.oura-summary #.oura-viz-summary #.rm-hide", "2026-05-13"), "Daily summary");
  assert.equal(managedRootKey("Views #.oura-section #.oura-views", "2026-05-13"), "Views");
  assert.equal(managedRootKey("Sleep #.oura-section #.oura-data-sleep #.rm-hide", "2026-05-13"), "Sleep");
  assert.equal(managedRootKey("Sleep · 65 · 5h 27m · HRV 50 ms #.oura-section #.oura-data-sleep", "2026-05-13"), "Sleep");
  assert.equal(managedRootKey("Readiness · 78 · Temp +0.12°C #.oura-section #.oura-data-readiness", "2026-05-13"), "Readiness");
  assert.equal(managedRootKey("My Health · Resilience Solid · Cardio age 39 #.oura-section", "2026-05-13"), "My Health");
  assert.equal(managedRootKey("Activity · 95 · 10,870 steps #.oura-section", "2026-05-13"), "Activity");
  assert.equal(managedRootKey("oura-date:: 2026-05-13 #.rm-hide", "2026-05-13"), "oura-date");
  // Nested children that share a prefix with a managed name must NOT match the top-level set.
  assert.equal(managedRootKey("Sleep session", "2026-05-13"), null);
  assert.equal(managedRootKey("Sleep stages #.oura-viz-sleep-stages", "2026-05-13"), null);
  assert.equal(managedRootKey("Sleep Score:: 65 #.oura-score-fair", "2026-05-13"), null);
  assert.equal(managedRootKey("My Health is great", "2026-05-13"), null);
});

test("buildWeeklySurfaceMarkdown encodes partial-day gaps as empty slots", () => {
  const byDay = {
    "2026-05-12": { daily_sleep: { score: 80 }, daily_readiness: { score: 75 }, daily_activity: { score: 90, steps: 9000 }, sleep: { average_hrv: 60, lowest_heart_rate: 55, bedtime_start: "2026-05-11T22:30:00-07:00", bedtime_end: "2026-05-12T06:10:00-07:00", total_sleep_duration: 420 * 60, time_in_bed: 460 * 60 } },
    "2026-05-13": { daily_sleep: { score: 82 }, daily_readiness: { score: 78 }, daily_activity: { score: 91, steps: 10000 }, sleep: { average_hrv: 62, lowest_heart_rate: 54, bedtime_start: "2026-05-12T23:10:00-07:00", bedtime_end: "2026-05-13T06:30:00-07:00", total_sleep_duration: 400 * 60, time_in_bed: 440 * 60 } },
    "2026-05-14": { daily_sleep: { score: 70 }, daily_readiness: { score: 80 } },
  };
  const md = buildWeeklySurfaceMarkdown(byDay, {}, { days: 7 });
  assert.match(md, /This week #\.oura-week-summary/);
  assert.match(md, /sleep_score-trend:: 80,82,70/);
  assert.match(md, /sleep-window-trend::/);
  assert.match(md, /sleep-minutes-trend:: asleep=420,400,/);
  // For metrics missing on 2026-05-14, encoded as trailing empty slot so the renderer can detect gaps.
  assert.match(md, /activity_score-trend:: 90,91,/);
  assert.match(md, /hrv-trend:: 60,62,/);
});

test("builds heartrate datetime query window with local offsets", () => {
  const params = dateRangeToOuraDateTimeParams("2026-05-13", "2026-05-14");
  assert.match(params.start_datetime, /^2026-05-13T00:00:00[+-]\d{2}:\d{2}$/);
  assert.match(params.end_datetime, /^2026-05-15T00:00:00[+-]\d{2}:\d{2}$/);
});

test("parseMarkdownTree strips and exposes <roam-uid=...> markers", () => {
  const tree = parseMarkdownTree([
    "- Sleep",
    "  - Score",
    `    - 88 #.oura-canon-sleep-score <roam-uid="canon-abc"/>`,
    `    - Sleep Score:: ((canon-abc))`,
  ].join("\n"));
  const sleep = tree[0];
  assert.equal(sleep.text, "Sleep");
  assert.equal(sleep.uid, undefined);
  const score = sleep.children[0];
  const canon = score.children[0];
  const attr = score.children[1];
  assert.equal(canon.text, "88 #.oura-canon-sleep-score");
  assert.equal(canon.uid, "canon-abc");
  assert.equal(attr.text, "Sleep Score:: ((canon-abc))");
  assert.equal(attr.uid, undefined);
});

test("canonClassTag extracts canonical identity from block text", () => {
  assert.equal(canonClassTag("88 #.oura-canon-sleep-score"), "oura-canon-sleep-score");
  assert.equal(canonClassTag("8h 35m #.oura-canon-total-sleep"), "oura-canon-total-sleep");
  assert.equal(canonClassTag("Sleep Score:: 88 #.oura-score-optimal"), null);
  assert.equal(canonClassTag("plain text"), null);
});

test("buildDayMarkdown with uidMap emits canonical + attribute pairs and ref-based rollups", () => {
  // Stable counter-based generator so the snapshot is deterministic.
  let counter = 0;
  const map = new Map();
  const uidMap = {
    get(key) {
      if (!map.has(key)) map.set(key, `u-${++counter}`);
      return map.get(key);
    },
    has(key) { return map.has(key); },
    snapshot() { return new Map(map); },
  };
  const byDay = buildOuraByDay({
    dailySleep: [{ day: "2026-05-13", score: 88, contributors: {} }],
    dailyReadiness: [{ day: "2026-05-13", score: 83, contributors: {} }],
    dailyActivity: [{ day: "2026-05-13", score: 92, steps: 10408, active_calories: 542, contributors: {} }],
    sleepDetail: [{
      day: "2026-05-13",
      type: "sleep",
      total_sleep_duration: 8 * 3600 + 35 * 60,
      time_in_bed: 9 * 3600 + 13 * 60,
      bedtime_start: "2026-05-12T21:34:00-07:00",
      bedtime_end: "2026-05-13T06:47:00-07:00",
      average_hrv: 72,
      lowest_heart_rate: 53,
    }],
  });
  const md = buildDayMarkdown("2026-05-13", byDay["2026-05-13"], { uidMap });
  // Canonical primitives carry the canon class + uid marker.
  assert.match(md, /^\s*-\s+88 #\.oura-canon-sleep-score <roam-uid="u-\d+"\/>\s*$/m);
  assert.match(md, /^\s*-\s+8h 35m #\.oura-canon-total-sleep <roam-uid="u-\d+"\/>\s*$/m);
  // Attribute refs the canonical via block-ref syntax (tier suffix on score attributes).
  assert.match(md, /Sleep Score:: \(\(u-\d+\)\) #\.oura-score-optimal/);
  assert.match(md, /Readiness Score:: \(\(u-\d+\)\) #\.oura-score-good/);
  assert.match(md, /Total sleep:: \(\(u-\d+\)\)/);
  // Section header rollup uses refs, not raw values.
  assert.match(md, /Sleep · \(\(u-\d+\)\) · \(\(u-\d+\)\) · HRV \(\(u-\d+\)\) ms · RHR \(\(u-\d+\)\) bpm/);
  // Daily summary `Scores:` / `Physiology:` rows use refs too.
  assert.match(md, /Scores: Sleep \(\(u-\d+\)\) · Readiness \(\(u-\d+\)\) · Activity \(\(u-\d+\)\)/);
  assert.match(md, /Physiology: HRV \(\(u-\d+\)\) ms · RHR \(\(u-\d+\)\) bpm · Steps \(\(u-\d+\)\)/);
  // No legacy "Sleep Score:: 88" bare-value attribute should remain when uidMap is used.
  assert.doesNotMatch(md, /Sleep Score:: 88(?!\)\))/);
});

test("buildDayMarkdown without uidMap keeps legacy Label:: value attributes", () => {
  const byDay = buildOuraByDay({
    dailySleep: [{ day: "2026-05-13", score: 88, contributors: {} }],
    sleepDetail: [{
      day: "2026-05-13",
      type: "sleep",
      total_sleep_duration: 8 * 3600 + 35 * 60,
      bedtime_start: "2026-05-12T21:34:00-07:00",
      bedtime_end: "2026-05-13T06:47:00-07:00",
      average_hrv: 72,
      lowest_heart_rate: 53,
    }],
  });
  const md = buildDayMarkdown("2026-05-13", byDay["2026-05-13"]);
  assert.match(md, /Sleep Score:: 88 #\.oura-score-optimal/);
  assert.match(md, /Total sleep:: 8h 35m/);
  assert.doesNotMatch(md, /#\.oura-canon-/);
});
