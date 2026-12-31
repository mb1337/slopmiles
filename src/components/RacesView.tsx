import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import type {
  AppSettings,
  FitnessResponse,
  RaceEvent,
  RaceInsight,
  VdotRecord,
} from '../../shared/types';
import { formatClock } from '../../shared/format';
import { diffDaysIso } from '../../shared/trainingWeeks';
import { api, type RacePayload } from '../lib/api';
import { formatShortDate } from '../lib/format';
import { ConfirmDialog } from './ConfirmDialog';
import { FitnessCharts } from './FitnessCharts';
import { RaceFormDialog, type RaceFormTarget } from './RaceFormDialog';
import { VdotCard } from './VdotCard';

interface RacesViewProps {
  races: RaceEvent[];
  settings: AppSettings;
  todayIso: string;
  /** Changes when runs sync, so trends and suggested results follow. */
  runsVersion?: string;
  onRacesChange: (races: RaceEvent[]) => void;
  onVdotChange: (next: VdotRecord | null) => void;
}

const SECONDARY_BUTTON =
  'slop-btn inline-flex items-center gap-1 rounded-lg border border-black/[0.09] bg-slop-ground px-2.5 py-1.5 text-xs font-bold text-stone-700 hover:bg-slop-panel disabled:opacity-50 dark:border-white/[0.12] dark:text-stone-200';

function formatCountdown(days: number): string {
  if (days === 0) return 'Race Day';
  if (days === 1) return 'Tomorrow';
  if (days <= 14) return `in ${days}d`;
  const weeks = Math.floor(days / 7);
  const rem = days % 7;
  return rem === 0 ? `in ${weeks}w` : `in ${weeks}w ${rem}d`;
}

/** "2:10 under goal", "0:25 over goal" or "right on goal". */
function describeGoalGap(seconds: number, goalSeconds: number): string {
  const gap = seconds - goalSeconds;
  if (gap === 0) return 'right on goal';
  return `${formatClock(Math.abs(gap))} ${gap < 0 ? 'under' : 'over'} goal`;
}

/** VDOT, predicted times, races with their results, and training trends. */
export function RacesView({
  races,
  settings,
  todayIso,
  runsVersion,
  onRacesChange,
  onVdotChange,
}: RacesViewProps) {
  const racesHeadingId = useId();
  const [fitness, setFitness] = useState<FitnessResponse | null>(null);
  const [fitnessError, setFitnessError] = useState<string | null>(null);
  const [form, setForm] = useState<RaceFormTarget | null>(null);
  const [pendingDelete, setPendingDelete] = useState<RaceEvent | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentVdot = settings.currentVdot ?? null;
  const vdotVersion = currentVdot?.updatedAt ?? null;
  const onVdotChangeRef = useRef(onVdotChange);
  onVdotChangeRef.current = onVdotChange;
  const inputsRef = useRef({ races, runsVersion, vdotVersion });
  inputsRef.current = { races, runsVersion, vdotVersion };
  const loadedInputsRef = useRef<{
    races: RaceEvent[];
    runsVersion: string | undefined;
    vdotVersion: string | null;
  } | null>(null);

  const requestRef = useRef(0);
  const loadFitness = useCallback(async () => {
    const request = ++requestRef.current;
    const requested = inputsRef.current;
    try {
      const next = await api.getFitness();
      if (request !== requestRef.current) return;
      const nextVdotVersion = next.currentVdot?.updatedAt ?? null;
      loadedInputsRef.current = {
        races: requested.races,
        runsVersion: requested.runsVersion,
        vdotVersion: nextVdotVersion,
      };
      setFitness(next);
      setFitnessError(null);
      // The coach can set VDOT in the background.
      if (nextVdotVersion !== inputsRef.current.vdotVersion) {
        onVdotChangeRef.current(next.currentVdot);
      }
    } catch (err) {
      if (request !== requestRef.current) return;
      setFitnessError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    const loaded = loadedInputsRef.current;
    if (
      loaded &&
      loaded.races === races &&
      loaded.runsVersion === runsVersion &&
      loaded.vdotVersion === vdotVersion
    ) {
      return;
    }
    void loadFitness();
    return () => {
      requestRef.current++;
    };
  }, [loadFitness, races, runsVersion, vdotVersion]);

  const insights = useMemo(
    () => new Map((fitness?.races ?? []).map((insight) => [insight.raceId, insight])),
    [fitness]
  );
  const isOver = (race: RaceEvent) => race.date < todayIso || Boolean(race.finishTime);
  const upcoming = races.filter((race) => !isOver(race));
  const past = races.filter(isOver).toReversed();

  const run = async (raceId: string, action: () => Promise<unknown>) => {
    setBusyId(raceId);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const updateRace = async (id: string, payload: RacePayload) => {
    onRacesChange((await api.updateRace(id, payload)).races);
  };

  const rowProps = (race: RaceEvent) => ({
    race,
    insight: insights.get(race.id),
    todayIso,
    currentVdot,
    busy: busyId === race.id,
    onEdit: () => setForm({ race }),
    onAddResult: () => setForm({ race, focusResult: true }),
    onRemove: () => setPendingDelete(race),
    onUseSuggestion: (suggestion: NonNullable<RaceInsight['suggestedResult']>) =>
      void run(race.id, () =>
        updateRace(race.id, {
          finishTime: suggestion.finishTime,
          finishRunId: suggestion.runId,
        })
      ),
    onUpdateVdot: (suggestion: NonNullable<RaceInsight['vdotSuggestion']>) =>
      void run(race.id, async () => onVdotChange((await api.saveVdot(suggestion)).currentVdot)),
  });

  return (
    <div className="space-y-8">
      <h1 className="sr-only">Races</h1>

      {error && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-rose-200 border-l-3 border-l-rose-500 bg-rose-50/75 px-3.5 py-2.5 text-xs font-semibold text-rose-900 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200"
        >
          <span className="min-w-0 break-words">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss">
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <VdotCard
        currentVdot={currentVdot}
        history={fitness?.vdotHistory ?? []}
        predictions={fitness?.predictions ?? []}
        todayIso={todayIso}
        units={settings.athlete.units}
        onChange={onVdotChange}
        onError={setError}
      />

      {/* Side by side when wide, as on iPad. */}
      <div className="@container">
        <div className={past.length > 0 ? 'grid gap-x-10 gap-y-8 @3xl:grid-cols-2' : undefined}>
          <section
            aria-labelledby={racesHeadingId}
            className="min-w-0 border-t border-black/[0.08] pt-7 dark:border-white/[0.08]"
          >
            <div className="flex min-h-8 items-center justify-between gap-3">
              <h2 id={racesHeadingId} className="font-display text-lg font-bold text-slop-ink">
                Upcoming Races
              </h2>
              <button
                type="button"
                onClick={() => setForm({ race: null })}
                className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white"
              >
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                Add Race
              </button>
            </div>
            {upcoming.length === 0 ? (
              <p className="mt-3 text-sm text-stone-500 dark:text-stone-400">
                {settings.coachEnabled === false
                  ? 'No upcoming races.'
                  : 'No upcoming races. Add one and your coach will plan around it.'}
              </p>
            ) : (
              <div className="mt-1 divide-y divide-black/[0.07] dark:divide-white/[0.08]">
                {upcoming.map((race) => (
                  <RaceRow key={race.id} {...rowProps(race)} />
                ))}
              </div>
            )}
          </section>

          {past.length > 0 && (
            <section className="min-w-0 border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
              {/* As tall as the heading beside it, which has a button. */}
              <h2 className="font-display flex items-center text-lg font-bold text-slop-ink @3xl:min-h-8">
                Results
              </h2>
              <div className="mt-1 divide-y divide-black/[0.07] dark:divide-white/[0.08]">
                {past.map((race) => (
                  <RaceRow key={race.id} {...rowProps(race)} />
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      <section className="border-t border-black/[0.08] pt-7 dark:border-white/[0.08]">
        <h2 className="font-display text-lg font-bold text-slop-ink">Fitness Trends</h2>
        {fitness ? (
          <FitnessCharts
            fitness={fitness}
            themeColor={settings.themeColor}
            dataSource={settings.dataSource}
          />
        ) : fitnessError ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-stone-600 dark:text-stone-400">
            <span>Couldn&apos;t load your fitness data. {fitnessError}</span>
            <button type="button" onClick={() => void loadFitness()} className={SECONDARY_BUTTON}>
              Try Again
            </button>
          </div>
        ) : (
          <p role="status" className="mt-3 text-sm text-stone-500 dark:text-stone-400">
            Loading your fitness data...
          </p>
        )}
      </section>

      <RaceFormDialog
        target={form}
        races={races}
        todayIso={todayIso}
        suggestedResult={form?.race ? insights.get(form.race.id)?.suggestedResult : undefined}
        onClose={() => setForm(null)}
        onSubmit={async (payload) => {
          if (form?.race) await updateRace(form.race.id, payload);
          else onRacesChange((await api.createRace(payload)).races);
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        title="Remove this race?"
        actions={
          <>
            <button
              type="button"
              onClick={() => setPendingDelete(null)}
              className="slop-btn rounded-xl border border-black/[0.09] bg-slop-ground px-4 py-2 text-xs font-bold text-stone-700 hover:bg-slop-panel dark:border-white/[0.12] dark:text-stone-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                const race = pendingDelete;
                setPendingDelete(null);
                if (race) {
                  void run(race.id, async () => onRacesChange((await api.deleteRace(race.id)).races));
                }
              }}
              className="slop-btn rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700"
            >
              Remove Race
            </button>
          </>
        }
      >
        <p className="break-words text-sm leading-relaxed text-stone-600 dark:text-stone-300">
          {pendingDelete && (
            <>
              <strong className="font-semibold text-slop-ink">{pendingDelete.name}</strong> (
              {formatShortDate(pendingDelete.date)}, {pendingDelete.date.slice(0, 4)})
              {pendingDelete.finishTime ? ' and its result' : ''} will be deleted. This can&apos;t be
              undone.
            </>
          )}
        </p>
      </ConfirmDialog>
    </div>
  );
}

function RaceRow({
  race,
  insight,
  todayIso,
  currentVdot,
  busy,
  onEdit,
  onAddResult,
  onRemove,
  onUseSuggestion,
  onUpdateVdot,
}: {
  race: RaceEvent;
  insight?: RaceInsight;
  todayIso: string;
  currentVdot: VdotRecord | null;
  busy: boolean;
  onEdit: () => void;
  onAddResult: () => void;
  onRemove: () => void;
  onUseSuggestion: (suggestion: NonNullable<RaceInsight['suggestedResult']>) => void;
  onUpdateVdot: (suggestion: NonNullable<RaceInsight['vdotSuggestion']>) => void;
}) {
  const { goalSeconds, finishSeconds, predictedSeconds, resultVdot, suggestedResult, vdotSuggestion } =
    insight ?? {};
  const daysAway = diffDaysIso(race.date, todayIso);
  const canHaveResult = daysAway <= 0;

  // The headline time: the result, or what fitness predicts before the race.
  const time = race.finishTime ?? (predictedSeconds && formatClock(predictedSeconds));
  const comparedSeconds = finishSeconds ?? predictedSeconds;
  const gap =
    goalSeconds !== undefined && comparedSeconds !== undefined
      ? describeGoalGap(comparedSeconds, goalSeconds)
      : null;
  const metGoal =
    goalSeconds !== undefined && comparedSeconds !== undefined && comparedSeconds <= goalSeconds;

  return (
    <article className="py-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h3 className="font-display break-words text-base font-bold text-slop-ink sm:text-lg">
              {race.name}
            </h3>
            {race.distance !== race.name && (
              <span className="rounded-md bg-slop-soft-tint px-2 py-0.5 text-[11px] font-bold text-slop-accent">
                {race.distance}
              </span>
            )}
          </div>
          <div className="font-mono-num mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-stone-500 dark:text-stone-400">
            <span>
              {formatShortDate(race.date)}, {race.date.slice(0, 4)}
            </span>
            {!race.finishTime && daysAway >= 0 && (
              <span className="font-bold text-emerald-700 dark:text-emerald-400">
                {formatCountdown(daysAway)}
              </span>
            )}
            {race.goalTime && <span>Goal {race.goalTime}</span>}
            {resultVdot !== undefined && <span>VDOT {resultVdot.toFixed(1)}</span>}
          </div>
        </div>

        {time && (
          <div className="shrink-0 text-right">
            <div className="text-[0.6875rem] font-medium text-stone-500 dark:text-stone-400">
              {race.finishTime ? 'Finished' : 'Predicted'}
            </div>
            <div className="font-mono-num text-lg font-bold leading-tight text-slop-ink">{time}</div>
            {gap && (
              <div
                className={`font-mono-num text-xs font-bold ${
                  metGoal
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-stone-500 dark:text-stone-400'
                }`}
              >
                {gap}
              </div>
            )}
          </div>
        )}
      </div>

      {race.notes && (
        <p className="mt-2 max-w-2xl break-words border-l-2 border-black/[0.1] pl-3 text-xs leading-relaxed text-stone-600 dark:border-white/[0.12] dark:text-stone-400">
          {race.notes}
        </p>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {suggestedResult && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onUseSuggestion(suggestedResult)}
            title={`Elapsed time of ${suggestedResult.runName}. You can change it to your official time.`}
            className={SECONDARY_BUTTON}
          >
            Use {suggestedResult.finishTime} from your run
          </button>
        )}
        {canHaveResult && !race.finishTime && (
          <button type="button" onClick={onAddResult} className={SECONDARY_BUTTON}>
            {suggestedResult ? 'Enter Another Time' : 'Add Result'}
          </button>
        )}
        {vdotSuggestion && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onUpdateVdot(vdotSuggestion)}
            className={SECONDARY_BUTTON}
          >
            {currentVdot
              ? `Update VDOT to ${vdotSuggestion.value.toFixed(1)}`
              : `Set VDOT to ${vdotSuggestion.value.toFixed(1)}`}
          </button>
        )}
        <button
          type="button"
          onClick={onEdit}
          aria-label={`Edit ${race.name}`}
          className="slop-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold text-stone-600 first:-ml-2.5 hover:bg-slop-panel hover:text-slop-ink dark:text-stone-400"
        >
          <Pencil aria-hidden="true" className="h-3 w-3" />
          Edit
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onRemove}
          aria-label={`Remove ${race.name}`}
          className="slop-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold text-stone-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:text-stone-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
        >
          <Trash2 aria-hidden="true" className="h-3 w-3" />
          Remove
        </button>
      </div>
    </article>
  );
}
