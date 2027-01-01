/**
 * The API for training data: runs, plans, races, shoes, courses, saved workouts and VDOT.
 *
 * Two hosts answer it. The server mounts these routes in Express (`server/index.ts`), and the
 * iPhone app runs them on the phone itself when no server is connected (`server/phone/engine.ts`).
 * So nothing here may use Express, Node or the coach: what only a server does goes in `TrainingHost`.
 */
import type {
  DataSourceMode,
  RaceEvent,
  RunNote,
  SavedWorkoutsResponse,
  ThemeMode,
  WeeklyReportRecord,
} from '../shared/types.js';
import { parseCourseFields } from '../shared/courses.js';
import { isDataSourceMode, isHealthDataSource } from '../shared/dataSources.js';
import { isThemeColorId } from '../shared/pwaIcons.js';
import { parsePlanDayChanges, PlanEditError } from '../shared/planEditing.js';
import { findWorkout } from '../shared/doubles.js';
import { parseFinishTime } from '../shared/races.js';
import {
  buildManualRunCorrection,
  getBaseRunValues,
  stripRunCorrection,
} from '../shared/runCorrections.js';
import { withoutZoneRanges } from '../shared/targetZones.js';
import { parseVdotDraft } from '../shared/vdot.js';
import type { WorkoutComparisonResponse } from '../shared/workoutComparison.js';
import {
  adHocPlannedWorkout,
  MAX_SAVED_WORKOUTS,
  parseWorkoutTemplate,
} from '../shared/workoutTemplates.js';
import { getLocalDateIso, isValidIsoDate } from '../shared/workoutUtils.js';
import {
  deleteAllAppleHealthData,
  deleteCourse,
  deleteRace,
  deleteRunCorrection,
  deleteRunNote,
  deleteSavedWorkout,
  deleteShoe,
  deleteWeeklyReport,
  getAppleHealthStatus,
  getAppSettings,
  getAthleteProfile,
  getCourseById,
  getCurrentVdot,
  getDataSource,
  getDefaultWorkoutTimes,
  getGarminStatus,
  getLiveRunsCache,
  getRaceById,
  getRunCorrectionByRunId,
  getRunNoteById,
  getScheduleConfig,
  getShoeById,
  getSyncedRunById,
  getWeeklyReportById,
  listCourses,
  listRaces,
  listRunCorrections,
  listRunNotes,
  listSavedWorkouts,
  listShoesWithStats,
  listSyncedRuns,
  listUnread,
  listVdotHistory,
  listWeeklyReports,
  markRead,
  reorderShoes,
  REPORT_LIST_LIMIT,
  saveAppleHealthUploader,
  saveAthleteProfile,
  saveCourse,
  saveCurrentVdot,
  saveDataSource,
  saveDefaultWorkoutTimes,
  saveLiveRunsCache,
  saveOnboardingCompleted,
  savePushNotificationConfig,
  saveRace,
  saveRunCorrection,
  saveRunNote,
  saveSavedWorkout,
  saveScheduleConfig,
  saveShoe,
  saveThemeColor,
  saveThemeMode,
  setRunShoe,
  setShoeImageMeta,
  updateWorkoutCompletion,
} from './db.js';
import {
  AppleHealthOtherDeviceError,
  AppleHealthValidationError,
  ingestAppleHealthSync,
  listAdHocStrength,
  otherHealthUploader,
  parseAppleHealthSyncRequest,
  refreshHealthRuns,
} from './services/appleHealth.js';
import {
  DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE,
  isDemoDataAvailable,
} from './services/demoData.js';
import { buildFitness } from './services/fitness.js';
import { buildIcsForReport } from './services/icsExport.js';
import { changePlanDays } from './services/planEdits.js';
import {
  getLiveRunsWithCorrections,
  syncLiveRuns,
  syncMatchedRunsToReports,
} from './services/runSync.js';
import { compareWorkout } from './services/workoutComparison.js';

/** What only some hosts do. The phone leaves all of it out. */
export interface TrainingHost {
  newId(): string;
  /** Runs changed: the coach may have to amend the last review. */
  runsChanged?(input?: { dataSource: DataSourceMode; rawRecentRuns: LiveRuns }): Promise<{ triggered: boolean }>;
  scheduleChanged?(): void;
  dataSourceChanged?(): void;
  remindersChanged?(): void;
  /** Photos sent inside a shoe's JSON, as the web app does. `read` throws when it isn't a photo. */
  shoePhotos?: {
    read(dataUrl: string): unknown;
    save(shoeId: string, photo: unknown): void;
  };
  shoePhotoRemoved?(shoeId: string): void;
}

type LiveRuns = Awaited<ReturnType<typeof syncLiveRuns>>['runs'];

export interface TrainingRequest {
  params: Record<string, string>;
  query: Record<string, unknown>;
  body: unknown;
  /** The signed-in session, where the host has them. */
  sessionId?: string;
}

/** JSON, unless `contentType` says that `body` is text. */
export interface TrainingResponse {
  status?: number;
  body: unknown;
  contentType?: string;
  headers?: Record<string, string>;
}

export interface TrainingRoute {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** In Express's form, such as `/api/races/:id`. */
  path: string;
  handle(req: TrainingRequest): TrainingResponse | Promise<TrainingResponse>;
}

/** A request that can't be done, with the status and message to answer. */
export class TrainingRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string
  ) {
    super(message);
  }
}

const bad = (message: string) => new TrainingRequestError(400, message);
const missing = (message: string) => new TrainingRequestError(404, message);

function required<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw missing(message);
  return value;
}

/** Runs what checks its own input: a failure in it is the request's fault. */
function checked<T>(work: () => T): T {
  try {
    return work();
  } catch (err) {
    if (err instanceof TrainingRequestError) throw err;
    throw bad(err instanceof Error ? err.message : String(err));
  }
}

function fields(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const isoDateParam = (value: unknown): string | undefined =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;

/** What the clients replace after a change to runs. */
function runHistory() {
  return {
    liveSync: getLiveRunsWithCorrections(),
    runs: listSyncedRuns({ applyCorrections: true }),
  };
}

function findRawRunForCorrection(runId: string) {
  const currentSource = getDataSource();
  const sources: DataSourceMode[] = [
    currentSource,
    ...(['apple_health', 'garmin', 'demo'] as DataSourceMode[]).filter((s) => s !== currentSource),
  ];
  for (const source of sources) {
    const found = getSyncedRunById(runId, source, false);
    if (found) return stripRunCorrection(found);
  }
  const cached = getLiveRunsCache()?.runs.find((r) => r.id === runId);
  return cached ? stripRunCorrection(cached) : null;
}

/**
 * Reads the result fields of a race body onto `race`. A client that leaves them out (older
 * native apps) keeps the stored result; `null` or `""` clears it.
 */
function applyRaceResult(race: RaceEvent, body: Record<string, unknown>): void {
  if (body.finishTime !== undefined) {
    const raw = text(body.finishTime);
    race.finishTime = undefined;
    race.finishRunId = undefined;
    if (raw) {
      const parsed = parseFinishTime(raw, race.distance);
      if (!parsed.ok) throw bad(parsed.error);
      race.finishTime = parsed.finishTime;
      race.finishRunId = text(body.finishRunId) || undefined;
    }
  } else if (race.finishTime) {
    const parsed = parseFinishTime(race.finishTime, race.distance);
    if (!parsed.ok) throw bad(parsed.error);
  }
  const todayIso = getLocalDateIso(new Date(), getScheduleConfig().timezone);
  if (race.finishTime && race.date > todayIso) {
    throw bad("A race that hasn't been run yet can't have a finish time.");
  }
}

function checkRaceDay(date: string, distance: string): void {
  if (!isValidIsoDate(date)) throw bad('Valid race date (YYYY-MM-DD) is required.');
  if (!distance) throw bad('Race distance is required.');
}

/** `undefined` keeps the value and `null` or `""` clears it. */
function optionalText(value: unknown, current: string | undefined): string | undefined {
  if (value === undefined) return current;
  return value === null ? undefined : String(value).trim() || undefined;
}

/**
 * Saves the settings that have nothing to do with the coach's AI, and returns the plans that
 * changed with them. Throws with a message for the athlete.
 */
export function applyTrainingSettings(
  body: Record<string, unknown>,
  host: TrainingHost
): WeeklyReportRecord[] {
  if (body.schedule && typeof body.schedule === 'object') {
    saveScheduleConfig(body.schedule);
    host.scheduleChanged?.();
  }
  if (isDataSourceMode(body.dataSource)) {
    if (body.dataSource === 'demo' && !isDemoDataAvailable()) {
      throw new Error(DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE);
    }
    if (body.dataSource !== getDataSource()) {
      if (body.dataSource === 'apple_health' && !getAppleHealthStatus().hasData) {
        throw new Error('Sync Apple Health from the SlopMiles iOS app first.');
      }
      if (body.dataSource === 'garmin') {
        const garmin = getGarminStatus();
        if (!garmin.connected && !garmin.hasData) {
          throw new Error('Connect your Garmin account in Settings → Connection first.');
        }
      }
      saveLiveRunsCache(null);
      saveDataSource(body.dataSource);
      host.dataSourceChanged?.();
    }
  }
  if (isThemeColorId(body.themeColor)) saveThemeColor(body.themeColor);
  if (typeof body.themeMode === 'string' && ['system', 'light', 'dark'].includes(body.themeMode)) {
    saveThemeMode(body.themeMode as ThemeMode);
  }
  if (body.athlete && typeof body.athlete === 'object') {
    const { maxHeartRate } = getAthleteProfile();
    if (saveAthleteProfile(body.athlete).maxHeartRate !== maxHeartRate) refreshHealthRuns();
  }
  if (typeof body.onboardingCompleted === 'boolean') {
    saveOnboardingCompleted(body.onboardingCompleted);
  }
  let updatedReports: WeeklyReportRecord[] = [];
  if (body.defaultWorkoutTimes && typeof body.defaultWorkoutTimes === 'object') {
    updatedReports = saveDefaultWorkoutTimes(body.defaultWorkoutTimes).updatedReports;
  }
  if (body.notifications && typeof body.notifications === 'object') {
    savePushNotificationConfig(body.notifications);
    host.remindersChanged?.();
  }
  return updatedReports;
}

/** Stops using Apple Health by switching to Garmin (if connected/synced) or demo data. */
function disableAppleHealthSource(host: TrainingHost): void {
  if (getDataSource() !== 'apple_health') return;
  const garmin = getGarminStatus();
  if (garmin.connected || garmin.hasData) {
    saveDataSource('garmin');
    saveLiveRunsCache(null);
    host.dataSourceChanged?.();
    return;
  }
  if (!isDemoDataAvailable()) return;
  saveDataSource('demo');
  saveLiveRunsCache(null);
}

/** `/api/shoes/order` comes before `/api/shoes/:id`, so "order" isn't taken for a shoe ID. */
export function trainingRoutes(host: TrainingHost): TrainingRoute[] {
  const routes: TrainingRoute[] = [];
  const add =
    (method: TrainingRoute['method']) => (path: string, handle: TrainingRoute['handle']) => {
      routes.push({ method, path, handle });
    };
  const get = add('get');
  const post = add('post');
  const put = add('put');
  const patch = add('patch');
  const del = add('delete');

  const runsChanged = async (input?: Parameters<NonNullable<TrainingHost['runsChanged']>>[0]) =>
    (await host.runsChanged?.(input))?.triggered ? { autoAmendmentStarted: true } : {};

  // MARK: Runs

  // From cache: re-read from the data source only when there's no cache yet, or with force=true
  get('/api/runs/live', async ({ query }) => {
    const state = await syncLiveRuns({
      force: query.force === 'true' || query.force === '1',
      lookbackDaysOverride: query.days ? Number(query.days) : undefined,
    }).catch((err: unknown) => {
      throw bad(err instanceof Error ? err.message : String(err));
    });
    const amended = state.fromCache
      ? {}
      : await runsChanged({ dataSource: state.source, rawRecentRuns: state.runs });
    return { body: { ...state, ...amended } };
  });

  // Persisted run history (all synced runs across past weeks)
  get('/api/runs', ({ query }) => {
    if (query.source === 'demo' && !isDemoDataAvailable()) {
      throw bad(DEMO_UNAVAILABLE_IN_PRODUCTION_MESSAGE);
    }
    const source = isDataSourceMode(query.source) ? query.source : getDataSource();
    const startDate = isoDateParam(query.startDate);
    const endDate = isoDateParam(query.endDate);
    const limitParam = query.limit ? Number(query.limit) : NaN;
    const limit =
      Number.isFinite(limitParam) && limitParam > 0
        ? Math.min(2000, Math.floor(limitParam))
        : undefined;
    const runs = listSyncedRuns({ source, startDate, endDate, limit, applyCorrections: true });
    // Include the cached sync state so the sync indicator is accurate on any page
    const cachedLiveSync = getLiveRunsWithCorrections();
    const liveSync = cachedLiveSync?.source === source ? cachedLiveSync : null;
    // Strength started as a workout of its own is on no plan, so the days it was done on need it here.
    const adHocStrength = isHealthDataSource(source)
      ? listAdHocStrength(source, { startDate, endDate })
      : [];
    return { body: { source, runs, totalCount: runs.length, liveSync, adHocStrength } };
  });

  // The steps of a workout started by itself next to what was run for each
  get('/api/runs/:runId/comparison', ({ params }) => {
    // The watch app records to Apple Health, whichever source is chosen now.
    const run = getSyncedRunById(params.runId, 'apple_health');
    const workout = run && adHocPlannedWorkout(run, run.startDate.slice(0, 10));
    if (!run || !workout) {
      throw missing('Run not found, or it was not started as a workout of its own');
    }
    const body: WorkoutComparisonResponse = { comparison: compareWorkout(workout, run.source, [run]) };
    return { body };
  });

  // MARK: Apple Health (pushed by the iOS app; see MOBILE_API.md)

  get('/api/apple-health/status', () => ({ body: { status: getAppleHealthStatus() } }));

  post('/api/apple-health/sync', async ({ body, sessionId }) => {
    try {
      const parsed = parseAppleHealthSyncRequest(body);
      const result = ingestAppleHealthSync(parsed, sessionId);
      if (parsed.enable && getDataSource() !== 'apple_health') {
        saveDataSource('apple_health');
        saveLiveRunsCache(null);
        host.dataSourceChanged?.();
      }
      const updatedReports = new Map(result.updatedReports.map((report) => [report.id, report]));
      let amended = {};
      if (parsed.final && getDataSource() === 'apple_health') {
        // Rebuild the synced-runs cache from what was uploaded, match runs to plans, and amend
        // last week's review if its runs changed.
        const state = await syncLiveRuns({ force: true });
        for (const report of state.updatedReports ?? []) updatedReports.set(report.id, report);
        amended = await runsChanged({ dataSource: state.source, rawRecentRuns: state.runs });
      }
      return {
        body: {
          ok: true,
          status: getAppleHealthStatus(),
          settings: getAppSettings(),
          upserted: result.upserted,
          deleted: result.deleted,
          ...(result.rejectedWorkouts > 0 ? { rejectedWorkouts: result.rejectedWorkouts } : {}),
          ...(updatedReports.size ? { updatedReports: [...updatedReports.values()] } : {}),
          ...amended,
        },
      };
    } catch (err) {
      if (err instanceof AppleHealthOtherDeviceError) {
        throw new TrainingRequestError(409, err.message, err.code);
      }
      if (err instanceof AppleHealthValidationError) throw bad(err.message);
      console.error('[apple-health] Sync failed:', err);
      throw err;
    }
  });

  post('/api/apple-health/disable', ({ body, sessionId }) => {
    const deviceId = text(fields(body).deviceId) || undefined;
    // A device that lost its place to another one has nothing to turn off.
    if (!(deviceId || sessionId) || !otherHealthUploader({ deviceId, sessionId })) {
      disableAppleHealthSource(host);
      saveAppleHealthUploader(null);
    }
    return { body: { ok: true, status: getAppleHealthStatus(), settings: getAppSettings() } };
  });

  del('/api/apple-health/data', () => {
    disableAppleHealthSource(host);
    const deleted = deleteAllAppleHealthData();
    return {
      body: { ok: true, deleted, status: getAppleHealthStatus(), settings: getAppSettings() },
    };
  });

  // MARK: Run corrections (non-destructive overlays keeping the original Health data)

  get('/api/run-corrections', () => ({ body: { corrections: listRunCorrections() } }));

  const afterCorrection = async () => {
    const history = runHistory();
    const updatedReports = syncMatchedRunsToReports({
      dataSource: history.liveSync?.source ?? getDataSource(),
      runs: history.runs.length > 0 ? history.runs : history.liveSync?.runs,
    });
    return {
      corrections: listRunCorrections(),
      ...history,
      ...(updatedReports.length > 0 ? { updatedReports } : {}),
      ...(await runsChanged()),
    };
  };

  put('/api/run-corrections/:runId', async ({ params, body }) => {
    const runId = params.runId.trim();
    if (!runId) throw bad('Run ID is required.');
    if (!body || typeof body !== 'object') throw bad('Request body must be a JSON object.');
    const existing = getRunCorrectionByRunId(runId);
    const rawRun = findRawRunForCorrection(runId);
    const original = rawRun ? getBaseRunValues(rawRun) : existing?.originalSnapshot;
    const built = buildManualRunCorrection({
      runId,
      body: fields(body),
      original: required(original, 'Run not found'),
      existing,
      nowIso: new Date().toISOString(),
    });
    if (!built.ok) throw bad(built.error);
    const correction = saveRunCorrection(built.correction);
    return { body: { ok: true, correction, ...(await afterCorrection()) } };
  });

  del('/api/run-corrections/:runId', async ({ params }) => {
    if (!deleteRunCorrection(params.runId)) throw missing('Run correction not found');
    return { body: { ok: true, ...(await afterCorrection()) } };
  });

  // MARK: Run notes

  get('/api/run-notes', ({ query }) => ({
    body: { notes: listRunNotes(text(query.runId) || undefined) },
  }));

  const noteContent = (body: unknown): string => {
    const content = text(fields(body).content);
    if (!content) throw bad('Note content is required.');
    return content;
  };

  post('/api/runs/:runId/notes', ({ params, body }) => {
    const runId = params.runId.trim();
    if (!runId) throw bad('Run ID is required.');
    const nowIso = new Date().toISOString();
    const note: RunNote = saveRunNote({
      id: host.newId(),
      runId,
      content: noteContent(body),
      source: 'manual',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return { status: 201, body: { note, notes: listRunNotes(runId), ...runHistory() } };
  });

  put('/api/run-notes/:id', ({ params, body }) => {
    const existing = required(getRunNoteById(params.id), 'Run note not found');
    const note = saveRunNote({
      ...existing,
      content: noteContent(body),
      updatedAt: new Date().toISOString(),
    });
    return { body: { note, notes: listRunNotes(note.runId), ...runHistory() } };
  });

  del('/api/run-notes/:id', ({ params }) => {
    const existing = required(getRunNoteById(params.id), 'Run note not found');
    deleteRunNote(existing.id);
    return { body: { ok: true, notes: listRunNotes(existing.runId), ...runHistory() } };
  });

  // MARK: Shoes and the mileage on them

  const shoeResponse = (id: string) => {
    const shoes = listShoesWithStats();
    return { shoe: shoes.find((s) => s.id === id) ?? getShoeById(id), shoes };
  };
  const maxDistance = (value: unknown): number | null | undefined =>
    value === undefined ? undefined : value === null || value === '' ? null : Number(value);
  const shoePhoto = (body: Record<string, unknown>): unknown =>
    host.shoePhotos && text(body.imageDataUrl)
      ? host.shoePhotos.read(String(body.imageDataUrl))
      : null;

  get('/api/shoes', () => ({ body: { shoes: listShoesWithStats() } }));

  post('/api/shoes', ({ body: raw }) =>
    checked(() => {
      const body = fields(raw);
      const photo = shoePhoto(body);
      const created = saveShoe({
        name: text(body.name),
        brand: typeof body.brand === 'string' ? body.brand : undefined,
        initialDistanceMeters:
          body.initialDistanceMeters !== undefined ? Number(body.initialDistanceMeters) : 0,
        maxDistanceMeters: maxDistance(body.maxDistanceMeters),
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        accentColor: typeof body.accentColor === 'string' ? body.accentColor : undefined,
      });
      if (photo) {
        try {
          host.shoePhotos?.save(created.id, photo);
        } catch (err) {
          deleteShoe(created.id);
          throw err;
        }
      }
      return { status: 201, body: shoeResponse(created.id) };
    })
  );

  put('/api/shoes/order', ({ body }) => {
    const { shoeIds } = fields(body);
    if (!Array.isArray(shoeIds) || shoeIds.some((id) => typeof id !== 'string')) {
      throw bad('shoeIds must be an array of shoe IDs.');
    }
    reorderShoes(shoeIds as string[]);
    return { body: { shoes: listShoesWithStats() } };
  });

  put('/api/shoes/:id', ({ params, body: raw }) => {
    const { id } = required(getShoeById(params.id.trim()), 'Shoe not found');
    return checked(() => {
      const body = fields(raw);
      const photo = shoePhoto(body);
      const nullableText = (value: unknown) =>
        value === undefined ? undefined : value === null ? null : String(value);
      saveShoe({
        id,
        name: typeof body.name === 'string' ? body.name.trim() : undefined,
        brand: nullableText(body.brand),
        initialDistanceMeters:
          body.initialDistanceMeters !== undefined ? Number(body.initialDistanceMeters) : undefined,
        maxDistanceMeters: maxDistance(body.maxDistanceMeters),
        retired: typeof body.retired === 'boolean' ? body.retired : undefined,
        notes: nullableText(body.notes),
        accentColor: nullableText(body.accentColor),
      });
      if (photo) {
        host.shoePhotos?.save(id, photo);
      } else if (body.removeImage === true) {
        host.shoePhotoRemoved?.(id);
        setShoeImageMeta(id, null);
      }
      return { body: shoeResponse(id) };
    });
  });

  del('/api/shoes/:id', ({ params }) => {
    const id = params.id.trim();
    if (!deleteShoe(id)) throw missing('Shoe not found');
    host.shoePhotoRemoved?.(id);
    return { body: { ok: true, shoes: listShoesWithStats(), ...runHistory() } };
  });

  del('/api/shoes/:id/image', ({ params }) => {
    const { id } = required(getShoeById(params.id.trim()), 'Shoe not found');
    host.shoePhotoRemoved?.(id);
    setShoeImageMeta(id, null);
    return { body: { ok: true, ...shoeResponse(id) } };
  });

  // Assign or clear the shoe worn on a specific run
  put('/api/runs/:runId/shoe', ({ params, body }) => {
    const runId = params.runId.trim();
    if (!runId) throw bad('Run ID is required.');
    const shoeId = text(fields(body).shoeId) || null;
    if (shoeId && !getShoeById(shoeId)) throw missing('Shoe not found.');
    checked(() => setRunShoe(runId, shoeId));
    return { body: { ok: true, runId, shoeId, shoes: listShoesWithStats(), ...runHistory() } };
  });

  del('/api/runs/:runId/shoe', ({ params }) => {
    const runId = params.runId.trim();
    if (!runId) throw bad('Run ID is required.');
    setRunShoe(runId, null);
    return {
      body: { ok: true, runId, shoeId: null, shoes: listShoesWithStats(), ...runHistory() },
    };
  });

  // MARK: Fitness, races and VDOT

  // Fitness trends, predicted race times, and what they say about each race
  get('/api/fitness', () => ({ body: buildFitness() }));

  get('/api/races', () => ({ body: { races: listRaces() } }));

  post('/api/races', ({ body: raw }) => {
    const body = fields(raw);
    const date = text(body.date);
    const distance = text(body.distance);
    checkRaceDay(date, distance);
    const race: RaceEvent = {
      id: host.newId(),
      name: text(body.name) || distance,
      date,
      distance,
      goalTime: text(body.goalTime) || undefined,
      notes: text(body.notes) || undefined,
      createdAt: new Date().toISOString(),
    };
    applyRaceResult(race, body);
    saveRace(race);
    return { status: 201, body: { race, races: listRaces() } };
  });

  put('/api/races/:id', ({ params, body: raw }) => {
    const existing = required(getRaceById(params.id), 'Race not found');
    const body = fields(raw);
    const date = typeof body.date === 'string' ? body.date.trim() : existing.date;
    const distance = typeof body.distance === 'string' ? body.distance.trim() : existing.distance;
    checkRaceDay(date, distance);
    const race: RaceEvent = {
      ...existing,
      name: body.name !== undefined ? text(body.name) || distance : existing.name,
      date,
      distance,
      goalTime: optionalText(body.goalTime, existing.goalTime),
      notes: optionalText(body.notes, existing.notes),
      updatedAt: new Date().toISOString(),
    };
    applyRaceResult(race, body);
    saveRace(race);
    return { body: { race, races: listRaces() } };
  });

  del('/api/races/:id', ({ params }) => {
    if (!deleteRace(params.id)) throw missing('Race not found');
    return { body: { ok: true, races: listRaces() } };
  });

  // Current VDOT (the coach can also set this on its own from chat, reviews, and assessments)
  get('/api/vdot', () => ({
    body: { currentVdot: getCurrentVdot(), history: listVdotHistory() },
  }));

  put('/api/vdot', ({ body: raw }) => {
    const body = fields(raw);
    const todayIso = getLocalDateIso(new Date(), getScheduleConfig().timezone);
    const parsed = parseVdotDraft(
      {
        value: typeof body.value === 'number' ? body.value : Number(body.value),
        source: body.source ?? 'manual',
        detail: typeof body.detail === 'string' && body.detail.trim() ? body.detail : 'Entered by hand',
        effortDate:
          typeof body.effortDate === 'string' && body.effortDate.trim() ? body.effortDate : todayIso,
        ...(typeof body.runId === 'string' ? { runId: body.runId } : {}),
      },
      { todayIso }
    );
    if (!parsed.ok || !parsed.draft) {
      throw bad(parsed.ok ? 'VDOT value is required.' : `Invalid VDOT: ${parsed.error}`);
    }
    const currentVdot = saveCurrentVdot(parsed.draft, { setBy: 'athlete' });
    return { body: { currentVdot, history: listVdotHistory() } };
  });

  del('/api/vdot', () => {
    saveCurrentVdot(null, { setBy: 'athlete' });
    return { body: { currentVdot: null, history: listVdotHistory() } };
  });

  // MARK: Measured courses

  get('/api/courses', () => ({ body: { courses: listCourses() } }));

  post('/api/courses', ({ body }) => {
    const parsed = parseCourseFields(fields(body));
    if (!parsed.ok) throw bad(parsed.error);
    const nowIso = new Date().toISOString();
    const course = saveCourse({
      id: host.newId(),
      ...parsed.course,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return { status: 201, body: { course, courses: listCourses() } };
  });

  put('/api/courses/:id', ({ params, body: raw }) => {
    const existing = required(getCourseById(params.id), 'Course not found');
    const body = fields(raw);
    if (typeof body.track === 'boolean' && body.track !== Boolean(existing.track)) {
      throw bad(
        existing.track
          ? 'A track cannot be changed into a course.'
          : 'A course cannot be changed into a track.'
      );
    }
    // Fields left out keep their value. A course doesn't turn into a track, or a track into a course.
    const parsed = parseCourseFields({ ...existing, ...body, track: existing.track });
    if (!parsed.ok) throw bad(parsed.error);
    const course = saveCourse({
      id: existing.id,
      ...parsed.course,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    });
    return { body: { course, courses: listCourses() } };
  });

  del('/api/courses/:id', ({ params }) => {
    if (!deleteCourse(params.id)) throw missing('Course not found');
    return { body: { ok: true, courses: listCourses() } };
  });

  // MARK: Workouts the athlete saved to start again

  const savedWorkouts = (): TrainingResponse => {
    const body: SavedWorkoutsResponse = { workouts: listSavedWorkouts() };
    return { body };
  };

  get('/api/saved-workouts', savedWorkouts);

  // The client makes the ID, so sending the same workout twice saves it once.
  put('/api/saved-workouts/:id', ({ params, body: raw }) => {
    const id = params.id.trim();
    const body = fields(raw);
    if (!id) throw bad('Workout ID is required.');
    if (id.length > 100) throw bad('The workout ID is too long.');
    const parsed = parseWorkoutTemplate(body.workout);
    if (!parsed.ok) throw bad(parsed.error);
    const existing = listSavedWorkouts();
    if (existing.length >= MAX_SAVED_WORKOUTS && !existing.some((saved) => saved.id === id)) {
      throw bad(`You can save up to ${MAX_SAVED_WORKOUTS} workouts.`);
    }
    const nowIso = new Date().toISOString();
    const lastUsed = typeof body.lastUsedAt === 'string' ? Date.parse(body.lastUsedAt) : NaN;
    saveSavedWorkout({
      id,
      // A zone is kept by name, and stands for the athlete's own paces or heart rates when it's planned.
      workout: withoutZoneRanges(parsed.workout),
      createdAt: nowIso,
      updatedAt: nowIso,
      ...(Number.isFinite(lastUsed) ? { lastUsedAt: new Date(lastUsed).toISOString() } : {}),
    });
    return savedWorkouts();
  });

  // Deleting one that is already gone is fine, so a client can retry.
  del('/api/saved-workouts/:id', ({ params }) => {
    deleteSavedWorkout(params.id);
    return savedWorkouts();
  });

  // MARK: Plans

  // What the coach wrote that hasn't been seen yet, for the clients' dots.
  get('/api/unread', () => ({ body: listUnread() }));

  post('/api/reports/:id/read', ({ params }) => {
    if (!markRead('weekly_reports', params.id)) throw missing('Report not found');
    return { body: listUnread() };
  });

  get('/api/reports', () => ({ body: { reports: listWeeklyReports(REPORT_LIST_LIMIT) } }));

  get('/api/reports/:id', ({ params }) => ({
    body: { report: required(getWeeklyReportById(params.id), 'Report not found') },
  }));

  del('/api/reports/:id', ({ params }) => {
    if (!deleteWeeklyReport(params.id)) throw missing('Report not found');
    return { body: { ok: true } };
  });

  // Plan by hand: put workouts on days, move and clear them (shared/planEditing.ts)
  put('/api/plan-days', ({ body }) => {
    try {
      const todayIso = getLocalDateIso(new Date(), getScheduleConfig().timezone);
      changePlanDays(parsePlanDayChanges(fields(body).days, todayIso), host.newId);
    } catch (err) {
      if (err instanceof PlanEditError) throw bad(err.message);
      throw err;
    }
    return { body: { reports: listWeeklyReports(REPORT_LIST_LIMIT) } };
  });

  // Toggle workout / strength completion / notes / scheduled time
  patch('/api/reports/:reportId/workouts/:workoutId', ({ params, body: raw }) => {
    const { completed, strengthCompleted, athleteNotes, scheduledTime, skip: rawSkip } = fields(raw);
    const skip = Object.fromEntries(
      Object.entries(rawSkip && typeof rawSkip === 'object' ? rawSkip : {}).filter(
        ([part, value]) => ['main', 'strength', 'warmup', 'cooldown'].includes(part) && typeof value === 'boolean'
      )
    );
    const change = {
      ...(typeof completed === 'boolean' ? { completed } : {}),
      ...(typeof strengthCompleted === 'boolean' ? { strengthCompleted } : {}),
      ...(typeof athleteNotes === 'string' ? { athleteNotes } : {}),
      ...(scheduledTime === null || typeof scheduledTime === 'string' ? { scheduledTime } : {}),
      ...(Object.keys(skip).length > 0 ? { skip } : {}),
    };
    if (Object.keys(change).length === 0) {
      throw bad('Provide completed, strengthCompleted, athleteNotes, scheduledTime, or skip.');
    }
    const report = checked(() => updateWorkoutCompletion(params.reportId, params.workoutId, change));
    // A skipped workout leaves its runs to the day's others, and planned again it gets them back.
    if (report && Object.keys(skip).length > 0) {
      syncMatchedRunsToReports({ dataSource: getDataSource(), timezone: getScheduleConfig().timezone });
      return { body: { report: required(getWeeklyReportById(params.reportId), 'Report or workout not found') } };
    }
    return { body: { report: required(report, 'Report or workout not found') } };
  });

  // A structured workout's planned steps next to what was run for each
  get('/api/reports/:reportId/workouts/:workoutId/comparison', ({ params }) => {
    const report = getWeeklyReportById(params.reportId);
    const workout = report && findWorkout(report.analysis.plan, params.workoutId);
    if (!report || !workout) throw missing('Report or workout not found');
    const body: WorkoutComparisonResponse = {
      comparison: compareWorkout(workout, report.dataSource),
    };
    return { body };
  });

  get('/api/reports/:id/export.ics', ({ params }) => {
    const report = getWeeklyReportById(params.id);
    if (!report) return { status: 404, body: 'Report not found', contentType: 'text/html; charset=utf-8' };
    return {
      contentType: 'text/calendar; charset=utf-8',
      headers: {
        'Content-Disposition': `attachment; filename="slopmiles-plan-${report.planStartDate}.ics"`,
      },
      body: buildIcsForReport(
        report,
        getDefaultWorkoutTimes(),
        getAthleteProfile().units,
        getScheduleConfig().timezone || 'UTC'
      ),
    };
  });

  return routes;
}

