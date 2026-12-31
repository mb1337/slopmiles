/**
 * Runs the real weekly review (prompt, workspace, coach CLI, output reading) on each case and
 * grades the plan. See README.md.
 *
 *   npm run eval:weekly-review -- --out evals/runs/base --provider claude --case steady-build
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { AiProviderMode, WeeklyReportRecord, WeeklyReviewAnalysis } from '../../shared/types.js';
import { CASES, PLAN_DATES, REVIEW_NOW, REVIEW_WEEK, TIMEZONE, type WeeklyReviewCase } from './cases.js';
import { gradeReview, type CheckResult } from './grade.js';

const PROVIDERS: Record<string, AiProviderMode> = {
  codex: 'codex_cli',
  claude: 'claude_cli',
  agy: 'antigravity_cli',
  pi: 'pi_cli',
};

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    provider: { type: 'string', default: 'codex' },
    model: { type: 'string' },
    effort: { type: 'string' },
    case: { type: 'string', multiple: true },
    samples: { type: 'string', default: '1' },
    baseline: { type: 'string' },
  },
});

if (!values.out) {
  console.error('Usage: npm run eval:weekly-review -- --out <dir> [--provider codex|claude|agy|pi] [--model id] [--effort level] [--case id ...] [--samples n] [--baseline <results.json>]');
  process.exit(2);
}
const provider = PROVIDERS[values.provider ?? 'codex'];
if (!provider) {
  console.error(`Unknown provider "${values.provider}". Pick from: ${Object.keys(PROVIDERS).join(', ')}`);
  process.exit(2);
}
const samples = Math.max(1, Number.parseInt(values.samples ?? '1', 10) || 1);
const selected = values.case?.length ? CASES.filter((c) => values.case!.includes(c.id)) : CASES;
if (selected.length === 0) {
  console.error(`No case matches. Cases: ${CASES.map((c) => c.id).join(', ')}`);
  process.exit(2);
}

const outDir = path.resolve(values.out);
fs.mkdirSync(outDir, { recursive: true });
// The eval keeps its own database, so it never reads or writes the real one.
process.env.DATA_DIR = path.join(outDir, 'data');
process.env.NODE_ENV ??= 'development';

const db = await import('../../server/db.js');
const { generateWeeklyCoachingReview } = await import('../../server/services/weeklyCoach.js');
const { describeStepResults } = await import('../../server/services/workoutComparison.js');

function configureCoach(): void {
  db.saveCoachEnabled(true);
  db.saveAiProvider(provider);
  db.saveDataSource('demo');
  db.saveScheduleConfig({ timezone: TIMEZONE, dayOfWeek: 1 });
  const model = values.model?.trim() ?? '';
  const effort = values.effort?.trim() ?? '';
  switch (provider) {
    case 'codex_cli':
      db.saveCodexModel(model);
      db.saveCodexReasoningEffort(effort);
      break;
    case 'claude_cli':
      db.saveClaudeModel(model);
      db.saveClaudeEffort(effort);
      break;
    case 'antigravity_cli':
      db.saveAgyModel(model);
      db.saveAgyReasoningEffort(effort);
      break;
    case 'pi_cli':
      db.savePiModel(model);
      db.savePiThinkingLevel(effort);
      break;
  }
}

interface ResultRow {
  case: string;
  sample: number;
  passed: boolean;
  checks: CheckResult[];
  durationSeconds: number;
  modelUsed?: string;
  error?: string;
  review?: string;
  plan?: WeeklyReviewAnalysis['plan'];
}

/** Last week as the athlete planned it by hand, the way the server stores it. */
function handBuiltWeek(testCase: WeeklyReviewCase): WeeklyReportRecord {
  return {
    id: 'hand-built-week',
    createdAt: `${REVIEW_WEEK.start}T12:00:00Z`,
    weekStartDate: '2026-11-30',
    weekEndDate: '2026-12-06',
    planStartDate: REVIEW_WEEK.start,
    planEndDate: REVIEW_WEEK.end,
    dataSource: 'demo',
    generatorMode: 'manual',
    modelUsed: '',
    triggerType: 'manual',
    runsCount: 0,
    totalDistanceKm: 0,
    totalMovingSeconds: 0,
    totalElevationMeters: 0,
    avgHeartrate: null,
    runsSnapshot: [],
    analysis: { reviewMarkdown: '', plan: testCase.previousPlan },
  };
}

async function runCase(testCase: WeeklyReviewCase, sample: number): Promise<ResultRow> {
  db.deleteAllUserData();
  configureCoach();
  db.saveAthleteProfile(testCase.athlete);
  for (const race of testCase.races ?? []) db.saveRace(race);
  for (const memory of testCase.memories ?? []) db.saveCoachMemory(memory);
  for (const course of testCase.courses ?? []) db.saveCourse(course);

  const startedAt = Date.now();
  try {
    const result = await generateWeeklyCoachingReview(testCase.runs, testCase.athlete, testCase.plannedByAthlete ? [handBuiltWeek(testCase)] : [], testCase.races ?? [], {
      isInitialReview: false,
      lookbackDays: 7,
      schedule: db.getScheduleConfig(),
      planDates: PLAN_DATES,
      previousPlanWorkouts: testCase.previousPlan,
      stepResults: describeStepResults([], 'demo', testCase.athlete.units, testCase.runs),
      hasPlannedPreviousWeek: true,
      windowStartDate: REVIEW_WEEK.start,
      windowEndDate: REVIEW_WEEK.end,
      recentRuns: testCase.runs,
      memories: testCase.memories ?? [],
      now: REVIEW_NOW,
    });
    const checks = gradeReview(
      result.analysis,
      testCase,
      (result.retiredNotes ?? []).map((note) => note.id)
    );
    return {
      case: testCase.id,
      sample,
      passed: checks.every((c) => c.passed),
      checks,
      durationSeconds: (Date.now() - startedAt) / 1000,
      modelUsed: result.modelUsed,
      review: result.analysis.reviewMarkdown,
      plan: result.analysis.plan,
    };
  } catch (err) {
    return {
      case: testCase.id,
      sample,
      passed: false,
      checks: [],
      durationSeconds: (Date.now() - startedAt) / 1000,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const rows: ResultRow[] = [];
for (const testCase of selected) {
  for (let sample = 1; sample <= samples; sample++) {
    console.log(`[eval] ${testCase.id} #${sample} with ${values.provider}${values.model ? ` (${values.model})` : ''}...`);
    const row = await runCase(testCase, sample);
    rows.push(row);
    const failedChecks = row.checks.filter((c) => !c.passed).map((c) => `${c.id}: ${c.detail}`);
    console.log(
      `[eval]   ${row.passed ? 'pass' : 'FAIL'} in ${row.durationSeconds.toFixed(0)}s` +
        (row.error ? ` — ${row.error}` : failedChecks.length ? ` — ${failedChecks.join('; ')}` : '')
    );
  }
}

/** A case fails when half or more of its samples fail. */
function caseVerdicts(results: ResultRow[]): Map<string, { passed: number; total: number; ok: boolean }> {
  const verdicts = new Map<string, { passed: number; total: number; ok: boolean }>();
  for (const row of results) {
    const v = verdicts.get(row.case) ?? { passed: 0, total: 0, ok: false };
    v.total += 1;
    if (row.passed) v.passed += 1;
    v.ok = v.passed > v.total / 2;
    verdicts.set(row.case, v);
  }
  return verdicts;
}

const verdicts = caseVerdicts(rows);
const baseline = values.baseline
  ? caseVerdicts(JSON.parse(fs.readFileSync(path.resolve(values.baseline), 'utf8')).rows as ResultRow[])
  : null;

const lines = [
  `# Weekly review eval`,
  '',
  `Provider: ${values.provider}${values.model ? `, model ${values.model}` : ''}${values.effort ? `, effort ${values.effort}` : ''}. Samples per case: ${samples}.`,
  '',
  `| Case | Passed | Verdict |${baseline ? ' Baseline |' : ''}`,
  `| --- | --- | --- |${baseline ? ' --- |' : ''}`,
  ...[...verdicts].map(([id, v]) => {
    const base = baseline?.get(id);
    const control = CASES.find((c) => c.id === id)?.control ? ' (control)' : '';
    return `| ${id}${control} | ${v.passed}/${v.total} | ${v.ok ? 'pass' : 'FAIL'} |${baseline ? ` ${base ? `${base.passed}/${base.total}` : '—'} |` : ''}`;
  }),
  '',
  '## Failed checks',
  '',
  ...rows
    .filter((r) => !r.passed)
    .map((r) => `- ${r.case} #${r.sample}: ${r.error ?? r.checks.filter((c) => !c.passed).map((c) => `${c.id} (${c.detail})`).join('; ')}`),
];

fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ provider: values.provider, model: values.model ?? null, effort: values.effort ?? null, samples, rows }, null, 2));
fs.writeFileSync(path.join(outDir, 'summary.md'), `${lines.join('\n')}\n`);
db.closeDb();
console.log(`\n${lines.join('\n')}\n\n[eval] Wrote ${path.relative(process.cwd(), outDir)}/results.json and summary.md`);
process.exit([...verdicts.values()].every((v) => v.ok) ? 0 : 1);
