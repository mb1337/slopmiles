import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AthleteProfile,
  CoachMemory,
  CoachMemoryCategory,
  LoadStatus,
  PlannedWorkout,
  ProposedNoteRemoval,
  ProposedRaceAddition,
  ProposedRaceRemoval,
  ProposedWorkoutChange,
  ProposedWorkoutPatch,
  RaceEvent,
  RaceUpdateSummary,
  StravaRun,
  WeeklyReportRecord,
  WeeklyReviewAnalysis,
  WorkoutType,
} from '../../shared/types.js';
import { normalizeStrengthAddon } from '../../shared/workoutUtils.js';

export const VALID_WORKOUT_TYPES: readonly WorkoutType[] = [
  'easy',
  'recovery',
  'tempo',
  'intervals',
  'long',
  'hills',
  'race',
  'strength',
  'cross',
  'rest',
];

export const VALID_LOAD_STATUSES: readonly LoadStatus[] = [
  'undertrained',
  'optimal',
  'building',
  'fatigued',
  'overreaching',
];

export const VALID_MEMORY_CATEGORIES: readonly CoachMemoryCategory[] = [
  'injury',
  'schedule',
  'preference',
  'goal',
  'general',
];

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export interface WorkoutMarkdownSections {
  warmup: string;
  mainSet: string;
  cooldown: string;
  strengthAddon: string;
}

export function serializeWorkoutMarkdown(sections: Partial<WorkoutMarkdownSections>): string {
  const warmup = (sections.warmup ?? '').trim();
  const mainSet = (sections.mainSet ?? '').trim();
  const cooldown = (sections.cooldown ?? '').trim();
  const strength = normalizeStrengthAddon(sections.strengthAddon) ?? '';

  return [
    '## Warm-up',
    warmup,
    '',
    '## Main Set',
    mainSet,
    '',
    '## Cool-down',
    cooldown,
    '',
    '## Strength Add-on',
    strength,
    '',
  ].join('\n');
}

export function parseWorkoutMarkdown(markdown: string): WorkoutMarkdownSections {
  const result: WorkoutMarkdownSections = {
    warmup: '',
    mainSet: '',
    cooldown: '',
    strengthAddon: '',
  };

  let currentKey: keyof WorkoutMarkdownSections | null = null;
  const buffers: Record<keyof WorkoutMarkdownSections, string[]> = {
    warmup: [],
    mainSet: [],
    cooldown: [],
    strengthAddon: [],
  };

  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const headingMatch = line.match(/^##\s+(.+?)\s*$/);
    if (headingMatch) {
      const normalized = headingMatch[1].toLowerCase().replace(/[^a-z]/g, '');
      if (normalized === 'warmup') {
        currentKey = 'warmup';
        continue;
      } else if (normalized === 'mainset' || normalized === 'main') {
        currentKey = 'mainSet';
        continue;
      } else if (normalized === 'cooldown') {
        currentKey = 'cooldown';
        continue;
      } else if (
        normalized === 'strengthaddon' ||
        normalized === 'strength' ||
        normalized === 'strengthstability'
      ) {
        currentKey = 'strengthAddon';
        continue;
      }
      // Unrecognized ## heading inside a workout section: preserve as content
    }
    if (currentKey) {
      buffers[currentKey].push(line);
    }
  }

  result.warmup = buffers.warmup.join('\n').trim();
  result.mainSet = buffers.mainSet.join('\n').trim();
  result.cooldown = buffers.cooldown.join('\n').trim();
  result.strengthAddon = normalizeStrengthAddon(buffers.strengthAddon.join('\n').trim()) ?? '';
  return result;
}

interface WorkspaceScheduleEntry {
  date: string;
  dayOfWeek: string;
  readOnly?: boolean;
  status?: 'completed' | 'past' | 'editable';
  title: string;
  workoutType: WorkoutType;
  targetDurationMinutes: number;
  targetDistanceKm: number;
  targetPaceDescription: string;
  targetHrZone: string;
  rationale: string;
  workoutFile?: string;
}

interface WorkspaceRaceEntry {
  id?: string;
  name: string;
  date: string;
  distance: string;
  goalTime?: string;
  notes?: string;
}

interface WorkspaceNoteEntry {
  id?: string;
  category: CoachMemoryCategory;
  content: string;
  updatedAt?: string;
}

interface ContextRunEntry extends StravaRun {
  inReviewWindow: boolean;
}

function getWorkspacesRoot(): string {
  const root = path.join(os.tmpdir(), 'slopmiles-workspaces');
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  }
  return root;
}

export function cleanupStaleWorkspaces(): void {
  const rootsToClean = [
    path.join(os.tmpdir(), 'slopmiles-workspaces'),
    path.join(path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data')), 'workspaces'),
  ];
  for (const root of rootsToClean) {
    if (!fs.existsSync(root)) continue;
    try {
      for (const entry of fs.readdirSync(root)) {
        if (entry.startsWith('chat-') || entry.startsWith('review-')) {
          fs.rmSync(path.join(root, entry), { recursive: true, force: true });
        }
      }
      // Remove legacy DATA_DIR/workspaces if now empty
      if (root.endsWith(path.join('data', 'workspaces')) || root !== rootsToClean[0]) {
        if (fs.readdirSync(root).length === 0) {
          fs.rmdirSync(root);
        }
      }
    } catch (err) {
      console.warn(`[coach-workspace] Failed to clean stale workspaces in ${root}:`, err);
    }
  }
}

function buildContextRuns(
  primaryRuns: StravaRun[],
  reports: WeeklyReportRecord[]
): ContextRunEntry[] {
  const byId = new Map<string, ContextRunEntry>();
  for (const run of primaryRuns) {
    byId.set(run.id, { ...run, inReviewWindow: true });
  }
  for (const report of reports) {
    for (const run of report.runsSnapshot ?? []) {
      if (!byId.has(run.id)) {
        byId.set(run.id, { ...run, inReviewWindow: false });
      }
    }
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.startDate).getTime() - new Date(a.startDate).getTime()
  );
}

function buildContextReports(reports: WeeklyReportRecord[]) {
  return reports.slice(0, 8).map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    weekStartDate: r.weekStartDate,
    weekEndDate: r.weekEndDate,
    planStartDate: r.planStartDate,
    planEndDate: r.planEndDate,
    runsCount: r.runsCount,
    totalDistanceKm: r.totalDistanceKm,
    totalMovingMinutes: Math.round(r.totalMovingSeconds / 60),
    totalElevationMeters: r.totalElevationMeters,
    avgHeartrate: r.avgHeartrate,
    headline: r.analysis.headline,
    executiveSummary: r.analysis.executiveSummary,
    readinessScore: r.analysis.readinessScore,
    loadStatus: r.analysis.loadStatus,
    weeklyVolumeAssessment: r.analysis.weeklyVolumeAssessment,
    intensityDistribution: r.analysis.intensityDistribution,
    highlights: r.analysis.highlights,
    watchouts: r.analysis.watchouts,
    recoveryRecommendations: r.analysis.recoveryRecommendations,
    nextWeekFocus: r.analysis.nextWeekFocus,
    nextWeekTargetMinutes: r.analysis.nextWeekTargetMinutes,
    nextWeekTargetDistanceKm: r.analysis.nextWeekTargetDistanceKm,
    planSummary: r.analysis.plan.map((w) => ({
      date: w.date,
      dayOfWeek: w.dayOfWeek,
      title: w.title,
      workoutType: w.workoutType,
      targetDurationMinutes: w.targetDurationMinutes,
      completed: Boolean(w.completed),
    })),
  }));
}

function writeCommonTools(workspaceDir: string, mode: 'chat' | 'review'): void {
  const toolsDir = path.join(workspaceDir, 'tools');
  fs.mkdirSync(toolsDir, { recursive: true });

  const runsTool = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = JSON.parse(fs.readFileSync(path.join(root, 'profile.json'), 'utf8'));
const runs = JSON.parse(fs.readFileSync(path.join(root, 'context', 'runs.json'), 'utf8'));
const units = profile.units === 'km' ? 'km' : 'mi';

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getOpt = (f) => {
  const idx = args.indexOf(f);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
};

function fmtPace(mps) {
  if (!mps || mps <= 0) return 'N/A';
  const sec = units === 'mi' ? 1609.344 / mps : 1000 / mps;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s === 60 ? \`\${m + 1}:00/\${units}\` : \`\${m}:\${String(s).padStart(2, '0')}/\${units}\`;
}

function fmtDist(meters) {
  return units === 'mi'
    ? \`\${(meters / 1609.344).toFixed(2)} mi\`
    : \`\${(meters / 1000).toFixed(2)} km\`;
}

let filtered = runs;
if (hasFlag('--window')) {
  filtered = filtered.filter((r) => r.inReviewWindow);
}
const daysOpt = getOpt('--days');
if (daysOpt) {
  const days = Number(daysOpt);
  if (Number.isFinite(days) && days > 0) {
    const cutoff = Date.now() - days * 86400_000;
    filtered = filtered.filter((r) => new Date(r.startDate).getTime() >= cutoff);
  }
}
const searchOpt = getOpt('--search');
if (searchOpt) {
  const q = searchOpt.toLowerCase();
  filtered = filtered.filter(
    (r) =>
      (r.name || '').toLowerCase().includes(q) ||
      (r.description || '').toLowerCase().includes(q) ||
      (r.sportType || '').toLowerCase().includes(q)
  );
}
const idOpt = getOpt('--id');
if (idOpt) {
  filtered = filtered.filter((r) => r.id === idOpt);
}

if (hasFlag('--summary')) {
  const totalMin = Math.round(filtered.reduce((a, r) => a + r.movingTimeSeconds, 0) / 60);
  const totalMeters = filtered.reduce((a, r) => a + r.distanceMeters, 0);
  const totalElev = Math.round(filtered.reduce((a, r) => a + r.totalElevationGainMeters, 0));
  const hrRuns = filtered.filter((r) => typeof r.averageHeartrate === 'number');
  const avgHr = hrRuns.length
    ? Math.round(hrRuns.reduce((a, r) => a + r.averageHeartrate, 0) / hrRuns.length)
    : null;
  console.log(
    \`Runs: \${filtered.length} | Time: \${totalMin}m | Distance: \${fmtDist(totalMeters)} | Elev: +\${totalElev}m\${avgHr ? \` | Avg HR: \${avgHr} bpm\` : ''}\`
  );
  const byWeek = new Map();
  for (const r of filtered) {
    const d = new Date(r.startDate);
    const day = (d.getUTCDay() + 6) % 7;
    const mon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
    const key = mon.toISOString().slice(0, 10);
    const cur = byWeek.get(key) || { count: 0, sec: 0, meters: 0 };
    cur.count += 1;
    cur.sec += r.movingTimeSeconds;
    cur.meters += r.distanceMeters;
    byWeek.set(key, cur);
  }
  for (const [wk, st] of Array.from(byWeek.entries()).sort((a, b) => b[0].localeCompare(a[0]))) {
    console.log(\`- Week of \${wk}: \${st.count} runs, \${Math.round(st.sec / 60)}m, \${fmtDist(st.meters)}\`);
  }
  process.exit(0);
}

const limit = Number(getOpt('--limit')) || (idOpt ? 1 : 20);
const showSplits = hasFlag('--splits') || Boolean(idOpt);
const slice = filtered.slice(0, limit);

if (slice.length === 0) {
  console.log('No matching runs found.');
  process.exit(0);
}

for (const r of slice) {
  const min = Math.round(r.movingTimeSeconds / 60);
  const hr = r.averageHeartrate
    ? \` | HR \${Math.round(r.averageHeartrate)}\${r.maxHeartrate ? \`/\${Math.round(r.maxHeartrate)}\` : ''}\`
    : '';
  const cadence = r.averageCadence ? \` | Cadence \${Math.round(r.averageCadence * 2)} spm\` : '';
  const suffer = r.sufferScore ? \` | Suffer \${r.sufferScore}\` : '';
  console.log(
    \`[\${r.startDate.slice(0, 10)}] (id=\${r.id}\${r.inReviewWindow ? ', window' : ''}) "\${r.name}" (\${r.sportType}) \${min}m, \${fmtDist(r.distanceMeters)} @ \${fmtPace(r.averageSpeedMps)}, +\${Math.round(r.totalElevationGainMeters)}m\${hr}\${cadence}\${suffer}\`
  );
  if (r.description) {
    console.log(\`  Notes: \${r.description}\`);
  }
  if (showSplits && Array.isArray(r.splits) && r.splits.length > 0) {
    const parts = r.splits.map(
      (s) => \`#\${s.splitNumber}:\${fmtPace(s.averageSpeedMps)}\${s.averageHeartrate ? \`@\${Math.round(s.averageHeartrate)}\` : ''}\${typeof s.elevationDiffMeters === 'number' ? \`(\${s.elevationDiffMeters >= 0 ? '+' : ''}\${Math.round(s.elevationDiffMeters)}m)\` : ''}\`
    );
    console.log(\`  Splits: \${parts.join(', ')}\`);
  }
}
`;

  const reportsTool = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reports = JSON.parse(fs.readFileSync(path.join(root, 'context', 'reports.json'), 'utf8'));

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getOpt = (f) => {
  const idx = args.indexOf(f);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
};

let filtered = reports;
const idOpt = getOpt('--id');
if (idOpt) filtered = filtered.filter((r) => r.id === idOpt);

const limit = Number(getOpt('--limit')) || 4;
const full = hasFlag('--full') || Boolean(idOpt);
const slice = filtered.slice(0, limit);

if (slice.length === 0) {
  console.log('No prior weekly reports found.');
  process.exit(0);
}

for (const r of slice) {
  console.log(
    \`[\${r.weekStartDate}..\${r.weekEndDate}] (id=\${r.id}) "\${r.headline}" | \${r.runsCount} runs, \${r.totalMovingMinutes}m, \${r.totalDistanceKm.toFixed(1)}km | Readiness \${r.readinessScore}/100 (\${r.loadStatus}) | Target \${r.nextWeekTargetMinutes ?? '?'}m\`
  );
  console.log(\`  Focus: \${r.nextWeekFocus}\`);
  if (full) {
    console.log(\`  Summary: \${r.executiveSummary}\`);
    console.log(\`  Volume: \${r.weeklyVolumeAssessment}\`);
    console.log(\`  Intensity: \${r.intensityDistribution}\`);
    if (r.highlights?.length) console.log(\`  Highlights: \${r.highlights.join(' ; ')}\`);
    if (r.watchouts?.length) console.log(\`  Watchouts: \${r.watchouts.join(' ; ')}\`);
    if (r.recoveryRecommendations?.length) {
      console.log(\`  Recovery: \${r.recoveryRecommendations.join(' ; ')}\`);
    }
    if (r.planSummary?.length) {
      console.log(
        \`  Plan: \${r.planSummary.map((w) => \`\${w.dayOfWeek.slice(0, 3)} \${w.title}(\${w.workoutType},\${w.targetDurationMinutes}m\${w.completed ? ',done' : ''})\`).join(' | ')}\`
      );
    }
  }
}
`;

  const validateTool =
    mode === 'chat'
      ? `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VALID_TYPES = new Set(['easy','recovery','tempo','intervals','long','hills','race','strength','cross','rest']);
const VALID_CATS = new Set(['injury','schedule','preference','goal','general']);
const ISO_RE = /^\\d{4}-\\d{2}-\\d{2}$/;
const errors = [];

function readJson(rel) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  } catch (err) {
    errors.push(\`\${rel}: invalid JSON (\${err.message})\`);
    return null;
  }
}

const notes = readJson('notes.json');
if (notes !== null) {
  if (!Array.isArray(notes)) errors.push('notes.json: must be an array');
  else {
    notes.forEach((n, i) => {
      if (!n || typeof n.content !== 'string' || !n.content.trim()) {
        errors.push(\`notes.json[\${i}]: content is required\`);
      }
      if (!VALID_CATS.has(n?.category)) {
        errors.push(\`notes.json[\${i}]: invalid category "\${n?.category}"\`);
      }
    });
  }
}

const races = readJson('races.json');
if (races !== null) {
  if (!Array.isArray(races)) errors.push('races.json: must be an array');
  else {
    races.forEach((r, i) => {
      if (!r || typeof r.date !== 'string' || !ISO_RE.test(r.date)) {
        errors.push(\`races.json[\${i}]: date must be YYYY-MM-DD\`);
      }
      if (!r || typeof r.distance !== 'string' || !r.distance.trim()) {
        errors.push(\`races.json[\${i}]: distance is required\`);
      }
    });
  }
}

const schedPath = path.join(root, 'plan', 'schedule.json');
if (fs.existsSync(schedPath)) {
  const schedule = readJson('plan/schedule.json');
  if (schedule !== null) {
    if (!Array.isArray(schedule)) errors.push('plan/schedule.json: must be an array');
    else {
      schedule.forEach((w, i) => {
        if (!w || typeof w.date !== 'string') errors.push(\`plan/schedule.json[\${i}]: missing date\`);
        if (!VALID_TYPES.has(w?.workoutType)) {
          errors.push(\`plan/schedule.json[\${i}] (\${w?.date}): invalid workoutType "\${w?.workoutType}"\`);
        }
        if (typeof w?.targetDurationMinutes !== 'number' || w.targetDurationMinutes < 0) {
          errors.push(\`plan/schedule.json[\${i}] (\${w?.date}): targetDurationMinutes must be >= 0\`);
        }
        if (!w?.readOnly && w?.workoutFile) {
          const mdPath = path.join(root, 'plan', w.workoutFile);
          if (!fs.existsSync(mdPath)) {
            errors.push(\`plan/\${w.workoutFile}: file missing\`);
          }
        }
      });
    }
  }
}

if (errors.length > 0) {
  console.error('VALIDATION FAILED:\\n- ' + errors.join('\\n- '));
  process.exit(1);
}
console.log('VALIDATION OK');
`
      : `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VALID_TYPES = new Set(['easy','recovery','tempo','intervals','long','hills','race','strength','cross','rest']);
const VALID_LOAD = new Set(['undertrained','optimal','building','fatigued','overreaching']);
const errors = [];

function readJson(rel) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  } catch (err) {
    errors.push(\`\${rel}: invalid JSON (\${err.message})\`);
    return null;
  }
}

const review = readJson('output/review.json');
if (review) {
  for (const field of ['headline','executiveSummary','weeklyVolumeAssessment','intensityDistribution','nextWeekFocus','coachSignoff']) {
    if (typeof review[field] !== 'string' || !review[field].trim()) {
      errors.push(\`output/review.json: \${field} must be a non-empty string\`);
    }
  }
  if (typeof review.readinessScore !== 'number' || !Number.isInteger(review.readinessScore) || review.readinessScore < 0 || review.readinessScore > 100) {
    errors.push('output/review.json: readinessScore must be an integer 0..100');
  }
  if (typeof review.loadStatus !== 'string' || !VALID_LOAD.has(review.loadStatus)) {
    errors.push(\`output/review.json: invalid loadStatus "\${review.loadStatus}"\`);
  }
  for (const arrField of ['highlights','watchouts','recoveryRecommendations']) {
    if (!Array.isArray(review[arrField]) || review[arrField].length === 0) {
      errors.push(\`output/review.json: \${arrField} must be a non-empty string array\`);
    }
  }
}

const schedule = readJson('output/schedule.json');
if (schedule) {
  if (!Array.isArray(schedule) || schedule.length !== 7) {
    errors.push('output/schedule.json: must contain exactly 7 daily entries');
  } else {
    let runMinutes = 0;
    for (const [i, w] of schedule.entries()) {
      if (!w || typeof w.title !== 'string' || !w.title.trim()) {
        errors.push(\`output/schedule.json[\${i}]: title is required\`);
      }
      if (!VALID_TYPES.has(w?.workoutType)) {
        errors.push(\`output/schedule.json[\${i}] (\${w?.date}): invalid workoutType "\${w?.workoutType}"\`);
      }
      if (typeof w?.targetDurationMinutes !== 'number' || w.targetDurationMinutes < 0) {
        errors.push(\`output/schedule.json[\${i}] (\${w?.date}): targetDurationMinutes must be >= 0\`);
      } else if (!['rest','cross','strength'].includes(w.workoutType)) {
        runMinutes += Math.round(w.targetDurationMinutes);
      }
      if (typeof w?.targetDistanceKm !== 'number' || w.targetDistanceKm < 0) {
        errors.push(\`output/schedule.json[\${i}] (\${w?.date}): targetDistanceKm must be >= 0\`);
      }
      const mdPath = path.join(root, 'output', w?.workoutFile || \`workouts/\${w?.date}.md\`);
      if (!fs.existsSync(mdPath)) {
        errors.push(\`Missing workout markdown: \${path.relative(root, mdPath)}\`);
      } else {
        const md = fs.readFileSync(mdPath, 'utf8');
        if (!/^##\\s+Main Set/im.test(md)) {
          errors.push(\`\${path.relative(root, mdPath)}: missing "## Main Set" heading\`);
        }
      }
    }
    if (review && typeof review.nextWeekTargetMinutes === 'number' && Math.round(review.nextWeekTargetMinutes) !== runMinutes) {
      errors.push(\`output/review.json: nextWeekTargetMinutes (\${review.nextWeekTargetMinutes}) does not match sum of running days (\${runMinutes})\`);
    }
  }
}

if (errors.length > 0) {
  console.error('VALIDATION FAILED:\\n- ' + errors.join('\\n- '));
  process.exit(1);
}
console.log('VALIDATION OK');
`;

  fs.writeFileSync(path.join(toolsDir, 'runs.mjs'), runsTool, 'utf8');
  fs.writeFileSync(path.join(toolsDir, 'reports.mjs'), reportsTool, 'utf8');
  fs.writeFileSync(path.join(toolsDir, 'validate.mjs'), validateTool, 'utf8');
}

function buildRaceChangeSummary(existing: RaceEvent, updated: RaceEvent): string {
  const changes: string[] = [];
  if (existing.name !== updated.name) changes.push(`renamed to "${updated.name}"`);
  if (existing.date !== updated.date) changes.push(`date ${existing.date} → ${updated.date}`);
  if (existing.distance !== updated.distance) {
    changes.push(`distance ${existing.distance} → ${updated.distance}`);
  }
  if (existing.goalTime !== updated.goalTime) {
    changes.push(
      updated.goalTime ? `goal time set to ${updated.goalTime}` : 'cleared goal time'
    );
  }
  if (existing.notes !== updated.notes) {
    changes.push(updated.notes ? 'updated race notes' : 'cleared race notes');
  }
  if (changes.length === 0) return `Updated ${updated.name}`;
  const joined = changes.join(', ');
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

function buildWorkoutChangeSummary(prev: PlannedWorkout, next: PlannedWorkout): string {
  const parts: string[] = [];
  if (prev.title !== next.title) {
    parts.push(`${prev.title} → ${next.title}`);
  } else if (prev.workoutType !== next.workoutType) {
    parts.push(`type ${prev.workoutType} → ${next.workoutType}`);
  }
  if (prev.targetDurationMinutes !== next.targetDurationMinutes) {
    parts.push(`${prev.targetDurationMinutes}m → ${next.targetDurationMinutes}m`);
  }
  if (parts.length > 0) return parts.join(' · ');
  if (prev.strengthAddon !== next.strengthAddon) return 'Updated strength add-on';
  if (prev.mainSet !== next.mainSet) return 'Updated main set details';
  return `Updated ${next.title}`;
}

function normalizeTextField(value?: string | null): string {
  return (value ?? '').replace(/\r\n/g, '\n').trim();
}

export function workoutToComparablePatch(w: PlannedWorkout): ProposedWorkoutPatch {
  return {
    title: normalizeTextField(w.title),
    workoutType: w.workoutType,
    targetDistanceKm: Math.round((Number(w.targetDistanceKm) || 0) * 10) / 10,
    targetDurationMinutes: Math.round(Number(w.targetDurationMinutes) || 0),
    targetPaceDescription: normalizeTextField(w.targetPaceDescription),
    targetHrZone: normalizeTextField(w.targetHrZone),
    warmup: normalizeTextField(w.warmup),
    mainSet: normalizeTextField(w.mainSet),
    cooldown: normalizeTextField(w.cooldown),
    strengthAddon: normalizeStrengthAddon(w.strengthAddon) ?? '',
    rationale: normalizeTextField(w.rationale),
  };
}

export function workoutPatchesDiffer(a: ProposedWorkoutPatch, b: ProposedWorkoutPatch): boolean {
  return (
    normalizeTextField(a.title) !== normalizeTextField(b.title) ||
    a.workoutType !== b.workoutType ||
    Math.round((Number(a.targetDistanceKm) || 0) * 10) / 10 !==
      Math.round((Number(b.targetDistanceKm) || 0) * 10) / 10 ||
    Math.round(Number(a.targetDurationMinutes) || 0) !==
      Math.round(Number(b.targetDurationMinutes) || 0) ||
    normalizeTextField(a.targetPaceDescription) !== normalizeTextField(b.targetPaceDescription) ||
    normalizeTextField(a.targetHrZone) !== normalizeTextField(b.targetHrZone) ||
    normalizeTextField(a.warmup) !== normalizeTextField(b.warmup) ||
    normalizeTextField(a.mainSet) !== normalizeTextField(b.mainSet) ||
    normalizeTextField(a.cooldown) !== normalizeTextField(b.cooldown) ||
    (normalizeStrengthAddon(a.strengthAddon) ?? '') !==
      (normalizeStrengthAddon(b.strengthAddon) ?? '') ||
    normalizeTextField(a.rationale) !== normalizeTextField(b.rationale)
  );
}

export interface ChatWorkspaceChanges {
  workouts: ProposedWorkoutChange[];
  racesAdded: ProposedRaceAddition[];
  racesUpdated: RaceUpdateSummary[];
  racesRemoved: ProposedRaceRemoval[];
  notesAdded: Array<{ category: CoachMemoryCategory; content: string }>;
  notesUpdated: Array<{ id: string; category: CoachMemoryCategory; content: string }>;
  notesRemoved: ProposedNoteRemoval[];
}

export function createChatWorkspace(params: {
  todayIso: string;
  athlete: AthleteProfile;
  activeReport: WeeklyReportRecord | null;
  allReports: WeeklyReportRecord[];
  liveRuns: StravaRun[];
  races: RaceEvent[];
  memories: CoachMemory[];
  historyMarkdown?: string;
}): {
  dir: string;
  cleanup: () => void;
  readChanges: () => ChatWorkspaceChanges;
} {
  const dir = path.join(getWorkspacesRoot(), `chat-${crypto.randomUUID()}`);
  fs.mkdirSync(path.join(dir, 'context'), { recursive: true, mode: 0o700 });

  fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify(params.athlete, null, 2), 'utf8');
  if (params.historyMarkdown?.trim()) {
    fs.writeFileSync(path.join(dir, 'context', 'history.md'), params.historyMarkdown, 'utf8');
  }

  const initialNotes: WorkspaceNoteEntry[] = params.memories.map((m) => ({
    id: m.id,
    category: m.category,
    content: m.content,
    updatedAt: m.updatedAt.slice(0, 10),
  }));
  fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify(initialNotes, null, 2), 'utf8');

  const initialRaces: WorkspaceRaceEntry[] = params.races.map((r) => ({
    id: r.id,
    name: r.name,
    date: r.date,
    distance: r.distance,
    goalTime: r.goalTime ?? '',
    notes: r.notes ?? '',
  }));
  fs.writeFileSync(path.join(dir, 'races.json'), JSON.stringify(initialRaces, null, 2), 'utf8');

  const editableByDate = new Map<
    string,
    { original: PlannedWorkout; baselinePatch: ProposedWorkoutPatch }
  >();
  if (params.activeReport) {
    const planDir = path.join(dir, 'plan');
    const workoutsDir = path.join(planDir, 'workouts');
    fs.mkdirSync(workoutsDir, { recursive: true });

    fs.writeFileSync(
      path.join(planDir, 'summary.json'),
      JSON.stringify(
        {
          reportId: params.activeReport.id,
          planStartDate: params.activeReport.planStartDate,
          planEndDate: params.activeReport.planEndDate,
          headline: params.activeReport.analysis.headline,
          readinessScore: params.activeReport.analysis.readinessScore,
          loadStatus: params.activeReport.analysis.loadStatus,
          nextWeekFocus: params.activeReport.analysis.nextWeekFocus,
          nextWeekTargetMinutes: params.activeReport.analysis.nextWeekTargetMinutes,
        },
        null,
        2
      ),
      'utf8'
    );

    const scheduleEntries: WorkspaceScheduleEntry[] = params.activeReport.analysis.plan.map((w) => {
      const isEditable = !w.completed && w.date >= params.todayIso;
      if (isEditable) {
        const serializedMd = serializeWorkoutMarkdown({
          warmup: w.warmup,
          mainSet: w.mainSet,
          cooldown: w.cooldown,
          strengthAddon: w.strengthAddon,
        });
        const roundTrippedMd = parseWorkoutMarkdown(serializedMd);
        const baselinePatch: ProposedWorkoutPatch = {
          ...workoutToComparablePatch(w),
          warmup: roundTrippedMd.warmup,
          mainSet: roundTrippedMd.mainSet,
          cooldown: roundTrippedMd.cooldown,
          strengthAddon: roundTrippedMd.strengthAddon,
        };
        editableByDate.set(w.date, { original: w, baselinePatch });
        const relFile = `workouts/${w.date}.md`;
        fs.writeFileSync(path.join(planDir, relFile), serializedMd, 'utf8');
        return {
          date: w.date,
          dayOfWeek: w.dayOfWeek,
          readOnly: false,
          status: 'editable',
          title: w.title,
          workoutType: w.workoutType,
          targetDurationMinutes: w.targetDurationMinutes,
          targetDistanceKm: w.targetDistanceKm,
          targetPaceDescription: w.targetPaceDescription,
          targetHrZone: w.targetHrZone,
          rationale: w.rationale,
          workoutFile: relFile,
        };
      }
      return {
        date: w.date,
        dayOfWeek: w.dayOfWeek,
        readOnly: true,
        status: w.completed ? 'completed' : 'past',
        title: w.title,
        workoutType: w.workoutType,
        targetDurationMinutes: w.targetDurationMinutes,
        targetDistanceKm: w.targetDistanceKm,
        targetPaceDescription: w.targetPaceDescription,
        targetHrZone: w.targetHrZone,
        rationale: w.rationale,
      };
    });

    fs.writeFileSync(
      path.join(planDir, 'schedule.json'),
      JSON.stringify(scheduleEntries, null, 2),
      'utf8'
    );
  }

  const contextRuns = buildContextRuns(params.liveRuns, params.allReports);
  fs.writeFileSync(
    path.join(dir, 'context', 'runs.json'),
    JSON.stringify(contextRuns, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'reports.json'),
    JSON.stringify(buildContextReports(params.allReports), null, 2),
    'utf8'
  );

  writeCommonTools(dir, 'chat');

  const instructions = `# Coach Chat Workspace

Today: ${params.todayIso}
Units: ${params.athlete.units} (use ${params.athlete.units} in text/paces; keep numeric \`targetDistanceKm\` in km)

## Lookup Tools (read-only)
Run these with Node only when you need deeper history:
- \`node tools/runs.mjs [--days N] [--limit N] [--splits] [--search TEXT] [--id ID] [--summary]\`
- \`node tools/reports.mjs [--limit N] [--id ID] [--full]\`
- \`node tools/validate.mjs\` — run after editing any file to verify format

## Workspace Files
- \`profile.json\` (read-only): athlete settings and \`coachingPhilosophy\`.
- \`context/history.md\` (read-only, present when prior messages exist): full transcript of this chat session.
- \`notes.json\` (editable): Field Notes array \`[{ id?, category, content }]\`. Categories: \`injury | schedule | preference | goal | general\`. Adding or editing notes is **auto-applied**; removing notes is **staged for user approval**. Always keep every existing note's \`id\`; omit \`id\` only for brand-new notes. Include date \`${params.todayIso}\` for injuries/niggles.
- \`races.json\` (editable, **staged for user approval**): Race Calendar array \`[{ id?, name, date, distance, goalTime, notes }]\`. Add only when given a concrete \`YYYY-MM-DD\` date and distance (never invent dates); omit \`id\` for new races. Always preserve all existing races and their \`id\`s unless the athlete asked to remove one.
- \`plan/schedule.json\` & \`plan/workouts/<date>.md\` (editable, **staged for user approval**):
  - Only edit days where \`readOnly: false\`. Never modify \`readOnly: true\` days.
  - Edit metadata (\`title\`, \`workoutType\`, \`targetDurationMinutes\`, \`targetDistanceKm\`, \`targetPaceDescription\`, \`targetHrZone\`, \`rationale\`) in \`plan/schedule.json\`.
  - Valid \`workoutType\`: \`easy | recovery | tempo | intervals | long | hills | race | strength | cross | rest\`. Set distance & duration to \`0\` for \`rest\`.
  - Edit Markdown workout details in \`plan/workouts/<date>.md\` keeping the four \`##\` headings: \`## Warm-up\`, \`## Main Set\`, \`## Cool-down\`, \`## Strength Add-on\` (leave \`## Strength Add-on\` empty if none; use only equipment listed in \`profile.json\`).

## Behavior
- Follow \`coachingPhilosophy\` in \`profile.json\` for tone and coaching decisions.
- Plan edits, race edits, and note removals you make in this workspace are shown to the user as a proposal to **Apply** or **Discard**; new and updated Field Notes are saved automatically.
- Your final plain-text response is sent directly to the athlete in chat—mention any proposed plan/race/note changes or saved notes clearly.
`;

  fs.writeFileSync(path.join(dir, 'INSTRUCTIONS.md'), instructions, 'utf8');

  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  };

  const readChanges = (): ChatWorkspaceChanges => {
    const workouts: ProposedWorkoutChange[] = [];
    const racesAdded: ProposedRaceAddition[] = [];
    const racesUpdated: RaceUpdateSummary[] = [];
    const racesRemoved: ProposedRaceRemoval[] = [];
    const notesAdded: Array<{ category: CoachMemoryCategory; content: string }> = [];
    const notesUpdated: Array<{ id: string; category: CoachMemoryCategory; content: string }> = [];
    const notesRemoved: ProposedNoteRemoval[] = [];

    // 1. Diff plan changes (only editable dates)
    const schedPath = path.join(dir, 'plan', 'schedule.json');
    if (params.activeReport && fs.existsSync(schedPath)) {
      try {
        const editedSchedule = JSON.parse(fs.readFileSync(schedPath, 'utf8')) as unknown;
        if (Array.isArray(editedSchedule)) {
          for (const raw of editedSchedule) {
            if (!raw || typeof raw !== 'object') continue;
            const entry = raw as Partial<WorkspaceScheduleEntry>;
            if (typeof entry.date !== 'string') continue;
            const record = editableByDate.get(entry.date);
            if (!record) continue; // ignore locked/past/unknown dates
            const { original, baselinePatch } = record;

            const mdPath = path.join(dir, 'plan', 'workouts', `${entry.date}.md`);
            const mdSections = fs.existsSync(mdPath)
              ? parseWorkoutMarkdown(fs.readFileSync(mdPath, 'utf8'))
              : {
                  warmup: baselinePatch.warmup,
                  mainSet: baselinePatch.mainSet,
                  cooldown: baselinePatch.cooldown,
                  strengthAddon: baselinePatch.strengthAddon,
                };

            const nextType: WorkoutType = VALID_WORKOUT_TYPES.includes(
              entry.workoutType as WorkoutType
            )
              ? (entry.workoutType as WorkoutType)
              : original.workoutType;
            const nextDuration =
              nextType === 'rest'
                ? 0
                : Math.max(
                    0,
                    Math.round(
                      typeof entry.targetDurationMinutes === 'number' &&
                        Number.isFinite(entry.targetDurationMinutes)
                        ? entry.targetDurationMinutes
                        : original.targetDurationMinutes
                    )
                  );
            const nextDistKm = ['rest', 'strength', 'cross'].includes(nextType)
              ? 0
              : Math.max(
                  0,
                  Math.round(
                    (typeof entry.targetDistanceKm === 'number' &&
                    Number.isFinite(entry.targetDistanceKm)
                      ? entry.targetDistanceKm
                      : original.targetDistanceKm) * 10
                  ) / 10
                );

            const nextPatch: ProposedWorkoutPatch = {
              title:
                typeof entry.title === 'string' && entry.title.trim()
                  ? normalizeTextField(entry.title)
                  : baselinePatch.title,
              workoutType: nextType,
              targetDistanceKm: nextDistKm,
              targetDurationMinutes: nextDuration,
              targetPaceDescription:
                typeof entry.targetPaceDescription === 'string'
                  ? normalizeTextField(entry.targetPaceDescription)
                  : baselinePatch.targetPaceDescription,
              targetHrZone:
                typeof entry.targetHrZone === 'string'
                  ? normalizeTextField(entry.targetHrZone)
                  : baselinePatch.targetHrZone,
              warmup: mdSections.warmup,
              mainSet: mdSections.mainSet,
              cooldown: mdSections.cooldown,
              strengthAddon: normalizeStrengthAddon(mdSections.strengthAddon) ?? '',
              rationale:
                typeof entry.rationale === 'string'
                  ? normalizeTextField(entry.rationale)
                  : baselinePatch.rationale,
            };

            if (workoutPatchesDiffer(baselinePatch, nextPatch)) {
              const nextWorkout: PlannedWorkout = {
                ...original,
                ...nextPatch,
              };
              workouts.push({
                date: original.date,
                dayOfWeek: original.dayOfWeek,
                previousTitle: original.title,
                newTitle: nextWorkout.title,
                previousType: original.workoutType,
                newType: nextWorkout.workoutType,
                previousDurationMinutes: original.targetDurationMinutes,
                newDurationMinutes: nextWorkout.targetDurationMinutes,
                changeSummary: buildWorkoutChangeSummary(original, nextWorkout),
                patch: nextPatch,
                expectedPrevious: workoutToComparablePatch(original),
              });
            }
          }
        }
      } catch (err) {
        console.warn('[coach-workspace] Failed to parse edited plan/schedule.json:', err);
      }
    }

    // 2. Diff races.json (reconcile dropped ids so omitted ids don't trigger remove + re-add)
    const racesPath = path.join(dir, 'races.json');
    if (fs.existsSync(racesPath)) {
      try {
        const editedRaces = JSON.parse(fs.readFileSync(racesPath, 'utf8')) as unknown;
        if (Array.isArray(editedRaces)) {
          const existingById = new Map(params.races.map((r) => [r.id, r]));
          const seenIds = new Set<string>();
          const unmatchedEntries: Array<Partial<WorkspaceRaceEntry>> = [];

          const recordMatchedRace = (existing: RaceEvent, r: Partial<WorkspaceRaceEntry>) => {
            seenIds.add(existing.id);
            const date = typeof r.date === 'string' ? r.date.trim() : '';
            const distance = typeof r.distance === 'string' ? r.distance.trim() : '';
            const nextDate = isValidIsoDate(date) ? date : existing.date;
            const nextDistance = distance || existing.distance;
            const nextName =
              (typeof r.name === 'string' && r.name.trim()) ||
              (nextDistance !== existing.distance ? nextDistance : existing.name);
            const nextGoalTime =
              typeof r.goalTime === 'string' ? r.goalTime.trim() || undefined : existing.goalTime;
            const nextNotes =
              typeof r.notes === 'string' ? r.notes.trim() || undefined : existing.notes;

            const changed =
              nextName !== existing.name ||
              nextDate !== existing.date ||
              nextDistance !== existing.distance ||
              nextGoalTime !== existing.goalTime ||
              nextNotes !== existing.notes;

            if (changed) {
              const updated: RaceEvent = {
                ...existing,
                name: nextName,
                date: nextDate,
                distance: nextDistance,
                goalTime: nextGoalTime,
                notes: nextNotes,
              };
              racesUpdated.push({
                id: updated.id,
                name: updated.name,
                date: updated.date,
                distance: updated.distance,
                goalTime: updated.goalTime,
                notes: updated.notes,
                previousName: existing.name,
                previousDate: existing.date,
                previousDistance: existing.distance,
                previousGoalTime: existing.goalTime,
                previousNotes: existing.notes,
                changeSummary: buildRaceChangeSummary(existing, updated),
              });
            }
          };

          // Pass 1: match entries with an existing id
          for (const raw of editedRaces) {
            if (!raw || typeof raw !== 'object') continue;
            const r = raw as Partial<WorkspaceRaceEntry>;
            const id = typeof r.id === 'string' ? r.id.trim() : '';
            if (id && existingById.has(id) && !seenIds.has(id)) {
              recordMatchedRace(existingById.get(id)!, r);
            } else {
              unmatchedEntries.push(r);
            }
          }

          // Pass 2: reconcile entries whose id was dropped against remaining existing races
          for (const r of unmatchedEntries) {
            const date = typeof r.date === 'string' ? r.date.trim() : '';
            const distance = typeof r.distance === 'string' ? r.distance.trim() : '';
            if (!isValidIsoDate(date) || !distance) continue;
            const name = (typeof r.name === 'string' && r.name.trim()) || distance;

            const remaining = params.races.filter((ex) => !seenIds.has(ex.id));
            const exactMatch = remaining.find(
              (ex) =>
                ex.date === date &&
                ex.name.trim().toLowerCase() === name.toLowerCase() &&
                ex.distance.trim().toLowerCase() === distance.toLowerCase()
            );
            const dateDistMatches = remaining.filter(
              (ex) =>
                ex.date === date &&
                ex.distance.trim().toLowerCase() === distance.toLowerCase()
            );
            const reconciled =
              exactMatch ?? (dateDistMatches.length === 1 ? dateDistMatches[0] : undefined);

            if (reconciled) {
              recordMatchedRace(reconciled, r);
            } else {
              const goalTime =
                typeof r.goalTime === 'string' ? r.goalTime.trim() || undefined : undefined;
              const notes = typeof r.notes === 'string' ? r.notes.trim() || undefined : undefined;
              racesAdded.push({
                tempId: crypto.randomUUID(),
                name,
                date,
                distance,
                goalTime,
                notes,
              });
            }
          }

          for (const existing of params.races) {
            if (!seenIds.has(existing.id)) {
              racesRemoved.push({
                id: existing.id,
                name: existing.name,
                date: existing.date,
                distance: existing.distance,
              });
            }
          }
        }
      } catch (err) {
        console.warn('[coach-workspace] Failed to parse edited races.json:', err);
      }
    }

    // 3. Diff notes.json (additions/updates auto-applied; removals staged; reconcile dropped ids)
    const notesPath = path.join(dir, 'notes.json');
    if (fs.existsSync(notesPath)) {
      try {
        const editedNotes = JSON.parse(fs.readFileSync(notesPath, 'utf8')) as unknown;
        if (Array.isArray(editedNotes)) {
          const existingById = new Map(params.memories.map((m) => [m.id, m]));
          const seenIds = new Set<string>();
          const unmatchedNotes: Array<{ category: CoachMemoryCategory; content: string }> = [];

          // Pass 1: match entries with an existing id
          for (const raw of editedNotes) {
            if (!raw || typeof raw !== 'object') continue;
            const n = raw as Partial<WorkspaceNoteEntry>;
            const content = typeof n.content === 'string' ? n.content.trim() : '';
            if (!content) continue;
            const category: CoachMemoryCategory = VALID_MEMORY_CATEGORIES.includes(
              n.category as CoachMemoryCategory
            )
              ? (n.category as CoachMemoryCategory)
              : 'general';
            const id = typeof n.id === 'string' ? n.id.trim() : '';

            if (id && existingById.has(id) && !seenIds.has(id)) {
              seenIds.add(id);
              const existing = existingById.get(id)!;
              if (existing.content.trim() !== content || existing.category !== category) {
                notesUpdated.push({ id, category, content });
              }
            } else {
              unmatchedNotes.push({ category, content });
            }
          }

          // Pass 2: reconcile entries whose id was dropped by normalized content
          for (const entry of unmatchedNotes) {
            const norm = entry.content.toLowerCase();
            const reconciled = params.memories.find(
              (ex) => !seenIds.has(ex.id) && ex.content.trim().toLowerCase() === norm
            );
            if (reconciled) {
              seenIds.add(reconciled.id);
              if (reconciled.category !== entry.category) {
                notesUpdated.push({
                  id: reconciled.id,
                  category: entry.category,
                  content: entry.content,
                });
              }
            } else {
              notesAdded.push(entry);
            }
          }

          for (const existing of params.memories) {
            if (!seenIds.has(existing.id)) {
              notesRemoved.push({
                id: existing.id,
                content: existing.content,
                category: existing.category,
              });
            }
          }
        }
      } catch (err) {
        console.warn('[coach-workspace] Failed to parse edited notes.json:', err);
      }
    }

    return {
      workouts,
      racesAdded,
      racesUpdated,
      racesRemoved,
      notesAdded,
      notesUpdated,
      notesRemoved,
    };
  };

  return { dir, cleanup, readChanges };
}

export function createWeeklyReviewWorkspace(params: {
  todayIso: string;
  lookbackDays: number;
  isInitialReview: boolean;
  athlete: AthleteProfile;
  runs: StravaRun[];
  previousReports: WeeklyReportRecord[];
  races: RaceEvent[];
  memories: CoachMemory[];
  nextSevenDays: Array<{ dayOfWeek: string; date: string }>;
}): {
  dir: string;
  cleanup: () => void;
  readAnalysis: () => WeeklyReviewAnalysis;
} {
  const dir = path.join(getWorkspacesRoot(), `review-${crypto.randomUUID()}`);
  fs.mkdirSync(path.join(dir, 'context'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dir, 'output', 'workouts'), { recursive: true, mode: 0o700 });

  fs.writeFileSync(path.join(dir, 'profile.json'), JSON.stringify(params.athlete, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'races.json'),
    JSON.stringify(
      params.races.map((r) => ({
        id: r.id,
        name: r.name,
        date: r.date,
        distance: r.distance,
        goalTime: r.goalTime ?? '',
        notes: r.notes ?? '',
      })),
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'notes.json'),
    JSON.stringify(
      params.memories.map((m) => ({
        category: m.category,
        content: m.content,
        updatedAt: m.updatedAt.slice(0, 10),
      })),
      null,
      2
    ),
    'utf8'
  );

  const contextRuns = buildContextRuns(params.runs, params.previousReports);
  fs.writeFileSync(
    path.join(dir, 'context', 'runs.json'),
    JSON.stringify(contextRuns, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'context', 'reports.json'),
    JSON.stringify(buildContextReports(params.previousReports), null, 2),
    'utf8'
  );

  // Pre-seed output templates (leave required fields unset so validation catches unfilled output)
  const reviewTemplate = {
    headline: '',
    executiveSummary: '',
    readinessScore: null as number | null,
    loadStatus: '',
    weeklyVolumeAssessment: '',
    intensityDistribution: '',
    highlights: [],
    watchouts: [],
    recoveryRecommendations: [],
    nextWeekFocus: '',
    nextWeekTargetMinutes: 0,
    nextWeekTargetDistanceKm: 0,
    coachSignoff: '',
  };
  fs.writeFileSync(
    path.join(dir, 'output', 'review.json'),
    JSON.stringify(reviewTemplate, null, 2),
    'utf8'
  );

  const scheduleTemplate: WorkspaceScheduleEntry[] = params.nextSevenDays.map((d) => ({
    date: d.date,
    dayOfWeek: d.dayOfWeek,
    title: '',
    workoutType: 'easy',
    targetDurationMinutes: 0,
    targetDistanceKm: 0,
    targetPaceDescription: '',
    targetHrZone: '',
    rationale: '',
    workoutFile: `workouts/${d.date}.md`,
  }));
  fs.writeFileSync(
    path.join(dir, 'output', 'schedule.json'),
    JSON.stringify(scheduleTemplate, null, 2),
    'utf8'
  );

  for (const d of params.nextSevenDays) {
    fs.writeFileSync(
      path.join(dir, 'output', 'workouts', `${d.date}.md`),
      serializeWorkoutMarkdown({}),
      'utf8'
    );
  }

  writeCommonTools(dir, 'review');

  const strengthRule =
    params.athlete.strengthDaysPerWeek > 0
      ? `Include ${params.athlete.strengthDaysPerWeek} strength sessions using only equipment in \`profile.json\` (as dedicated \`strength\` days or in \`## Strength Add-on\`).`
      : 'Do not schedule strength sessions; leave `## Strength Add-on` empty.';

  const instructions = `# Weekly Coaching Review Workspace

Today: ${params.todayIso}
Review Window: last ${params.lookbackDays} days${params.isInitialReview ? ' (initial baseline review)' : ''}
Units: ${params.athlete.units} (use ${params.athlete.units} in text/paces; keep numeric \`targetDistanceKm\` and \`nextWeekTargetDistanceKm\` in km)

## Lookup Tools
- \`node tools/runs.mjs --window --splits\` — all runs in this review window with splits, HR, and notes
- \`node tools/runs.mjs --summary\` — weekly volume breakdown across all available history
- \`node tools/runs.mjs --days 42 --splits\` — inspect older runs if needed
- \`node tools/reports.mjs --limit 4 --full\` — inspect prior weekly reviews
- \`node tools/validate.mjs\` — validate all output files before finishing

## Read-Only Input Files
- \`profile.json\` — athlete config & \`coachingPhilosophy\`
- \`races.json\` — Race Calendar
- \`notes.json\` — Coach's Notebook (Field Notes)

## Output Files to Fill
1. \`output/review.json\`:
   - \`headline\` (5–10 words), \`executiveSummary\` (2–3 sentences), \`readinessScore\` (0–100 int), \`loadStatus\` (\`undertrained | optimal | building | fatigued | overreaching\`), \`weeklyVolumeAssessment\`, \`intensityDistribution\`, \`highlights\` (2–4 items), \`watchouts\` (1–3 items), \`recoveryRecommendations\` (2–3 items), \`nextWeekFocus\`, \`nextWeekTargetMinutes\` (must equal sum of \`targetDurationMinutes\` across running days), \`nextWeekTargetDistanceKm\`, \`coachSignoff\` (1 sentence).
2. \`output/schedule.json\`:
   - Keep the exact 7 dates & \`dayOfWeek\` entries in order.
   - Valid \`workoutType\`: \`easy | recovery | tempo | intervals | long | hills | race | strength | cross | rest\`. Set distance & duration to \`0\` for \`rest\`, and \`targetDistanceKm: 0\` for \`strength\`/\`cross\`.
   - If a race in \`races.json\` falls on one of the 7 dates, set \`workoutType: "race"\` on that date.
3. \`output/workouts/<date>.md\`:
   - Fill all 7 pre-seeded Markdown files keeping the four \`##\` headings: \`## Warm-up\`, \`## Main Set\`, \`## Cool-down\`, \`## Strength Add-on\`.
   - Use concise Markdown (\`- \` bullets, \`**bold**\`; for strength routines: bold header + exercise bullets). Leave \`## Strength Add-on\` empty when unused (including on dedicated \`strength\` days).

## Requirements
- Follow \`coachingPhilosophy\` in \`profile.json\` for tone and training design. Respect all constraints, injuries, races, and Field Notes.
- ${strengthRule}
- Ground the review in the logged runs.
- Run \`node tools/validate.mjs\` before finishing and fix any reported issues.
`;

  fs.writeFileSync(path.join(dir, 'INSTRUCTIONS.md'), instructions, 'utf8');

  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  };

  const readAnalysis = (): WeeklyReviewAnalysis => {
    const reviewRaw = JSON.parse(
      fs.readFileSync(path.join(dir, 'output', 'review.json'), 'utf8')
    ) as Partial<WeeklyReviewAnalysis>;

    const scheduleRaw = JSON.parse(
      fs.readFileSync(path.join(dir, 'output', 'schedule.json'), 'utf8')
    ) as WorkspaceScheduleEntry[];

    if (!Array.isArray(scheduleRaw) || scheduleRaw.length !== 7) {
      throw new Error('Coach output/schedule.json did not contain 7 daily plan entries.');
    }

    const plan: PlannedWorkout[] = params.nextSevenDays.map((day, idx) => {
      const entry = scheduleRaw.find((s) => s?.date === day.date) ?? scheduleRaw[idx];
      if (!entry || !entry.title?.trim()) {
        throw new Error(`Coach output/schedule.json is missing a valid entry for ${day.date}.`);
      }

      const mdPath = path.join(dir, 'output', 'workouts', `${day.date}.md`);
      const mdSections = fs.existsSync(mdPath)
        ? parseWorkoutMarkdown(fs.readFileSync(mdPath, 'utf8'))
        : { warmup: '', mainSet: '', cooldown: '', strengthAddon: '' };

      const workoutType: WorkoutType = VALID_WORKOUT_TYPES.includes(entry.workoutType)
        ? entry.workoutType
        : 'easy';
      const targetDurationMinutes =
        workoutType === 'rest'
          ? 0
          : Math.max(0, Math.round(Number(entry.targetDurationMinutes) || 0));
      const targetDistanceKm = ['rest', 'strength', 'cross'].includes(workoutType)
        ? 0
        : Math.max(0, Math.round((Number(entry.targetDistanceKm) || 0) * 10) / 10);

      return {
        id: crypto.randomUUID(),
        dayOfWeek: day.dayOfWeek,
        date: day.date,
        title: entry.title.trim(),
        workoutType,
        targetDistanceKm,
        targetDurationMinutes,
        targetPaceDescription: (entry.targetPaceDescription ?? '').trim(),
        targetHrZone: (entry.targetHrZone ?? '').trim(),
        warmup: mdSections.warmup,
        mainSet: mdSections.mainSet,
        cooldown: mdSections.cooldown,
        strengthAddon: normalizeStrengthAddon(mdSections.strengthAddon) ?? '',
        rationale: (entry.rationale ?? '').trim(),
        completed: false,
      };
    });

    const headline = (reviewRaw.headline ?? '').trim();
    const executiveSummary = (reviewRaw.executiveSummary ?? '').trim();
    const weeklyVolumeAssessment = (reviewRaw.weeklyVolumeAssessment ?? '').trim();
    const intensityDistribution = (reviewRaw.intensityDistribution ?? '').trim();
    const nextWeekFocus = (reviewRaw.nextWeekFocus ?? '').trim();
    const coachSignoff = (reviewRaw.coachSignoff ?? '').trim();
    if (!headline || !executiveSummary) {
      throw new Error('Coach output/review.json is missing required review summary fields.');
    }
    if (!weeklyVolumeAssessment || !intensityDistribution || !nextWeekFocus || !coachSignoff) {
      throw new Error(
        'Coach output/review.json is missing required coaching narrative fields (volume, intensity, focus, or signoff).'
      );
    }

    if (
      typeof reviewRaw.readinessScore !== 'number' ||
      !Number.isFinite(reviewRaw.readinessScore) ||
      reviewRaw.readinessScore < 0 ||
      reviewRaw.readinessScore > 100
    ) {
      throw new Error(
        'Coach output/review.json has a missing or invalid readinessScore (expected integer 0..100).'
      );
    }
    const readinessScore = Math.max(0, Math.min(100, Math.round(reviewRaw.readinessScore)));

    if (
      typeof reviewRaw.loadStatus !== 'string' ||
      !VALID_LOAD_STATUSES.includes(reviewRaw.loadStatus as LoadStatus)
    ) {
      throw new Error(
        `Coach output/review.json has a missing or invalid loadStatus ("${String(reviewRaw.loadStatus ?? '')}").`
      );
    }
    const loadStatus = reviewRaw.loadStatus as LoadStatus;

    const computedRunMinutes = plan
      .filter((p) => !['rest', 'cross', 'strength'].includes(p.workoutType))
      .reduce((acc, p) => acc + p.targetDurationMinutes, 0);
    const computedDistKm =
      Math.round(plan.reduce((acc, p) => acc + p.targetDistanceKm, 0) * 10) / 10;

    return {
      headline,
      executiveSummary,
      readinessScore,
      loadStatus,
      weeklyVolumeAssessment,
      intensityDistribution,
      highlights: Array.isArray(reviewRaw.highlights)
        ? reviewRaw.highlights.map(String).filter(Boolean)
        : [],
      watchouts: Array.isArray(reviewRaw.watchouts)
        ? reviewRaw.watchouts.map(String).filter(Boolean)
        : [],
      recoveryRecommendations: Array.isArray(reviewRaw.recoveryRecommendations)
        ? reviewRaw.recoveryRecommendations.map(String).filter(Boolean)
        : [],
      nextWeekFocus,
      nextWeekTargetMinutes: computedRunMinutes,
      nextWeekTargetDistanceKm:
        typeof reviewRaw.nextWeekTargetDistanceKm === 'number' &&
        reviewRaw.nextWeekTargetDistanceKm > 0
          ? Math.round(reviewRaw.nextWeekTargetDistanceKm * 10) / 10
          : computedDistKm,
      coachSignoff,
      plan,
    };
  };

  return { dir, cleanup, readAnalysis };
}
