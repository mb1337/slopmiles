/**
 * SlopMiles without a server: the training API running inside the iPhone app, on a database of its
 * own with the same tables. `npm run engine:ios` bundles it into ios/SlopMiles/Engine/engine.js, and
 * `TrainingEngine.swift` runs that in JavaScriptCore, off the main thread.
 */
import './prelude.js';
import {
  deleteAllUserData,
  getAppSettings,
  getScheduleConfig,
  getShoeImageMeta,
  savePushNotificationConfig,
  setShoeImageMeta,
} from '../db.js';
import { getLocalDateAndMinuteOfDay } from '../../shared/workoutUtils.js';
import { syncMatchedRunsToReports } from '../services/runSync.js';
import { listUpcomingReminders } from '../services/workoutReminders.js';
import {
  applyTrainingSettings,
  type TrainingHost,
  TrainingRequestError,
  type TrainingResponse,
  type TrainingRoute,
  trainingRoutes,
} from '../trainingRoutes.js';

const host: TrainingHost = {
  newId: () => slopmilesNative.uuid(),
  shoePhotos: {
    read: (dataUrl) => dataUrl,
    save: (shoeId, dataUrl) => {
      const [filename, mime] = slopmilesNative.saveShoePhoto(shoeId, String(dataUrl));
      setShoeImageMeta(shoeId, { filename, mime, updatedAt: new Date().toISOString() });
    },
  },
};

/** The coach needs a server. */
const settings = () => ({ ...getAppSettings(), coachEnabled: false });

/** The parts of the API that the server answers in its own way. */
const phoneRoutes: TrainingRoute[] = [
  { method: 'get', path: '/api/settings', handle: () => ({ body: settings() }) },
  {
    method: 'put',
    path: '/api/settings',
    handle: ({ body }) => {
      try {
        const updatedReports = applyTrainingSettings((body ?? {}) as Record<string, unknown>, host);
        return {
          body: { settings: settings(), ...(updatedReports.length ? { updatedReports } : {}) },
        };
      } catch (err) {
        throw new TrainingRequestError(400, err instanceof Error ? err.message : String(err));
      }
    },
  },
  {
    method: 'delete',
    path: '/api/data',
    handle: () => ({ body: { ok: true, deleted: deleteAllUserData(), settings: settings() } }),
  },
  {
    method: 'put',
    path: '/api/push/config',
    handle: ({ body }) => {
      const { workoutsEnabled, workoutLeadMinutes } = (body ?? {}) as Record<string, unknown>;
      const config = savePushNotificationConfig({
        ...(typeof workoutsEnabled === 'boolean' ? { workoutsEnabled } : {}),
        ...(workoutLeadMinutes !== undefined ? { workoutLeadMinutes: Number(workoutLeadMinutes) } : {}),
      });
      return { body: { config, settings: settings() } };
    },
  },
  // iOS shows them.
  {
    method: 'get',
    path: '/api/reminders',
    handle: () => {
      const { dateIso } = getLocalDateAndMinuteOfDay(new Date(), getScheduleConfig().timezone);
      return { body: { reminders: listUpcomingReminders(dateIso) } };
    },
  },
  // Only the coach writes these.
  { method: 'get', path: '/api/roadmaps', handle: () => ({ body: { assessments: [], roadmaps: [] } }) },
  // The app has the photo itself, under this name.
  {
    method: 'get',
    path: '/api/shoes/:id/photo-file',
    handle: ({ params }) => ({ body: { filename: getShoeImageMeta(params.id)?.filename ?? null } }),
  },
];

const routes = [...phoneRoutes, ...trainingRoutes(host)].map((route) => ({
  route,
  method: route.method.toUpperCase(),
  parts: route.path.split('/'),
}));

function find(method: string, path: string) {
  const parts = path.split('/').map(decodeURIComponent);
  for (const candidate of routes) {
    if (candidate.method !== method || candidate.parts.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const matches = candidate.parts.every((part, index) => {
      if (!part.startsWith(':')) return part === parts[index];
      params[part.slice(1)] = parts[index];
      return parts[index] !== '';
    });
    if (matches) return { route: candidate.route, params };
  }
  return null;
}

type Answer = (status: number, isText: boolean, body: string) => void;

/**
 * Answers one request. Nothing in the engine waits for anything but its own promises, so `answer`
 * is called before the app gets control back.
 */
export function handle(method: string, path: string, query: string, body: string | null, answer: Answer): void {
  void (async (): Promise<TrainingResponse> => {
    const found = find(method, path);
    if (!found) throw new TrainingRequestError(404, 'This needs a SlopMiles server.');
    return found.route.handle({
      params: found.params,
      query: JSON.parse(query) as Record<string, string>,
      body: !body ? undefined : JSON.parse(body),
    });
  })()
    .catch((err: unknown): TrainingResponse => {
      const known = err instanceof TrainingRequestError ? err : null;
      if (!known) console.error(`${method} ${path}`, err);
      return {
        status: known?.status ?? 500,
        body: {
          error: err instanceof Error ? err.message : String(err),
          ...(known?.code ? { code: known.code } : {}),
        },
      };
    })
    .then(({ status = 200, contentType, body: result }) =>
      answer(status, Boolean(contentType), contentType ? String(result) : JSON.stringify(result))
    );
}

// As the server does when it starts: older plans know only one run per workout.
// Preserve historical strength completions when health.db starts empty (e.g. after backup restore).
syncMatchedRunsToReports({ reportLimit: -1, reconcileHealthStrength: false });
