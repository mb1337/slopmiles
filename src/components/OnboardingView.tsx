import { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Dumbbell,
  HeartPulse,
  RefreshCw,
  Sparkles,
  Terminal,
  Watch,
} from 'lucide-react';
import type {
  AiProviderMode,
  AppSettings,
  AthleteProfile,
  DataSourceMode,
  SchedulerStatus,
} from '../../shared/types';
import { api, AuthRequiredError } from '../lib/api';
import { DAYS_OF_WEEK } from '../lib/format';
import {
  getProviderCliName,
  getProviderDisplayName,
  isProviderCliAvailable,
} from '../lib/models';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { useCopyFeedback } from '../lib/useCopyFeedback';
import {
  getHarnessSignInCommand,
  getHarnessSignInHint,
  useHarnesses,
} from '../lib/useHarnesses';
import { ConfirmDialog } from './ConfirmDialog';
import { GarminSection } from './GarminSection';
import { MascotImage } from './MascotImage';
import { PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from './workouts/WorkoutDialog';

type StepId = 'about' | 'training' | 'coaching' | 'runs' | 'coach' | 'finish';

const ALL_STEPS: ReadonlyArray<{ id: StepId; label: string }> = [
  { id: 'about', label: 'About you' },
  { id: 'runs', label: 'Runs' },
  { id: 'coach', label: 'AI coach' },
  { id: 'training', label: 'Training' },
  { id: 'coaching', label: 'Coaching' },
  { id: 'finish', label: 'Finish' },
];
/** What only the coach needs to know. */
const COACH_STEPS: ReadonlySet<StepId> = new Set(['training', 'coaching']);

/** Survives a reload partway through setup. */
const STEP_STORAGE_KEY = 'slopmiles:onboarding-step';

const AI_PROVIDERS: AiProviderMode[] = ['antigravity_cli', 'codex_cli', 'pi_cli', 'claude_cli'];

/** Phrases the athlete can tap to add to their coaching style. Nothing is filled in for them. */
export const COACHING_STYLE_SUGGESTIONS = [
  'Polarized 80/20 with genuinely easy easy days',
  'Time-on-feet volume progression',
  'Consistency over hero workouts',
  'Direct and data-focused feedback',
  'Encouraging and upbeat tone',
  'Explain the why behind each workout',
  'Conservative mileage increases',
  'Race-specific workouts as goal races approach',
];

export const STRENGTH_EQUIPMENT_OPTIONS = [
  'Dumbbells',
  'Kettlebells',
  'Resistance Bands',
  'Barbell',
  'Pull-up Bar',
  'Slant Board',
  'Plyo Box',
  'Foam Roller',
  'Full Gym',
  'Bodyweight Only',
];

function readStoredStep(): StepId {
  try {
    const stored = window.sessionStorage.getItem(STEP_STORAGE_KEY);
    if (stored && ALL_STEPS.some((s) => s.id === stored)) return stored as StepId;
  } catch {
    // sessionStorage can be unavailable (private mode); start at the beginning.
  }
  return 'about';
}

function storeStep(step: StepId | null) {
  try {
    if (step) window.sessionStorage.setItem(STEP_STORAGE_KEY, step);
    else window.sessionStorage.removeItem(STEP_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

function formatScheduleTime(hour: number, minute: number): string {
  const date = new Date(2000, 0, 1, hour, minute);
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** Adds `phrase` to a comma-separated list unless it's already there. */
function appendPhrase(current: string, phrase: string, separator: string): string {
  const trimmed = current.trim();
  if (trimmed.toLowerCase().includes(phrase.toLowerCase())) return current;
  if (!trimmed) return phrase;
  return `${trimmed.replace(/[,.;]\s*$/, '')}${separator}${phrase}`;
}

function Chip({
  selected,
  onClick,
  children,
  label,
}: {
  selected: boolean;
  onClick: () => void;
  children: React.ReactNode;
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={label}
      onClick={onClick}
      className={`min-h-9 rounded-lg px-3 py-1 text-xs font-bold transition pointer-coarse:min-h-11 ${
        selected
          ? 'bg-slop-accent text-white'
          : 'border border-black/[0.08] bg-slop-panel text-stone-700 hover:bg-black/[0.05] dark:border-white/[0.1] dark:text-stone-300 dark:hover:bg-white/[0.08]'
      }`}
    >
      {children}
    </button>
  );
}

function FieldLabel({ htmlFor, children, hint }: { htmlFor?: string; children: React.ReactNode; hint?: string }) {
  const Tag = htmlFor ? 'label' : 'div';
  return (
    <div className="mb-1.5">
      <Tag
        {...(htmlFor ? { htmlFor } : {})}
        className="block text-xs font-bold text-stone-700 dark:text-stone-300"
      >
        {children}
      </Tag>
      {hint && <p className="mt-0.5 text-xs text-stone-600 dark:text-stone-400">{hint}</p>}
    </div>
  );
}

export interface OnboardingViewProps {
  settings: AppSettings;
  /** Workouts planned by hand from today on, so enabling the coach can offer to save them first. */
  handBuiltCount?: number;
  /** A notice from the app shell, such as a failed request. */
  notice?: { type: 'ok' | 'err'; text: string } | null;
  onSettingsUpdated: (next: AppSettings, scheduler?: SchedulerStatus) => void;
  /** Onboarding is done; `generatePlan` asks for the initial assessment and first plan now. */
  onFinished: (next: AppSettings, options: { generatePlan: boolean }) => void;
}

export function OnboardingView({
  settings,
  handBuiltCount = 0,
  notice,
  onSettingsUpdated,
  onFinished,
}: OnboardingViewProps) {
  const [rawStep, setStep] = useState<StepId>(readStoredStep);
  const [draft, setDraft] = useState<AthleteProfile>(settings.athlete);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isAskingCoachSwitch, setIsAskingCoachSwitch] = useState(false);
  const [keepsPlannedWorkouts, setKeepsPlannedWorkouts] = useState(true);
  const [coachSignInState, setCoachSignInState] = useState<{
    provider: AiProviderMode;
    signedIn: boolean;
    checking: boolean;
    detail?: string;
  } | null>(null);
  const { copied: copiedSignInCmd, copy: copySignInCmd } = useCopyFeedback(2500);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const isFirstRender = useRef(true);
  const resolvedMode = useResolvedThemeMode();
  const palette = getThemePalette(settings.themeColor, resolvedMode);

  const nameId = useId();
  const goalId = useId();
  const injuriesId = useId();
  const philosophyId = useId();
  const equipmentId = useId();
  const strengthNotesId = useId();

  const hasCoach = settings.coachEnabled !== false;
  const STEPS = ALL_STEPS.filter(({ id }) => hasCoach || !COACH_STEPS.has(id));
  // A reload can come back to a step that is gone by now.
  const stepIndex = Math.max(0, STEPS.findIndex((s) => s.id === rawStep));
  const step = STEPS[stepIndex].id;

  const harnessesState = useHarnesses({
    enabled: step === 'coach',
    onSettingsUpdated,
  });

  const checkSelectedCoachSignIn = async (provider: AiProviderMode) => {
    setCoachSignInState({ provider, signedIn: false, checking: true });
    try {
      const res = await api.listProviderModels(provider);
      setCoachSignInState({
        provider,
        signedIn: res.live,
        checking: false,
        detail: res.live ? undefined : res.error,
      });
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      setCoachSignInState({
        provider,
        signedIn: false,
        checking: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  useEffect(() => {
    if (step !== 'coach') return;
    if (!isProviderCliAvailable(settings, settings.aiProvider)) {
      setCoachSignInState(null);
      return;
    }
    let cancelled = false;
    setCoachSignInState({ provider: settings.aiProvider, signedIn: false, checking: true });
    void api
      .listProviderModels(settings.aiProvider)
      .then((res) => {
        if (cancelled) return;
        setCoachSignInState({
          provider: settings.aiProvider,
          signedIn: res.live,
          checking: false,
          detail: res.live ? undefined : res.error,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setCoachSignInState({ provider: settings.aiProvider, signedIn: false, checking: false });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    step,
    settings.aiProvider,
    settings.agyCliAvailable,
    settings.codexCliAvailable,
    settings.piCliAvailable,
    settings.claudeCliAvailable,
  ]);

  useEffect(() => {
    storeStep(step);
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    // Move focus to the new step's heading so keyboard and screen reader users follow along.
    headingRef.current?.focus();
    window.scrollTo({ top: 0 });
  }, [step]);

  useEffect(() => {
    document.title = 'Welcome | SlopMiles';
  }, []);

  const update = (patch: Partial<AthleteProfile>) => setDraft((prev) => ({ ...prev, ...patch }));

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      if (err instanceof AuthRequiredError) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const saveProfile = async () => {
    const athlete: AthleteProfile = { ...draft, name: draft.name.trim() };
    if (JSON.stringify(athlete) === JSON.stringify(settings.athlete)) return settings;
    const res = await api.updateSettings({ athlete });
    onSettingsUpdated(res.settings);
    return res.settings;
  };

  const goTo = (next: StepId) =>
    run(async () => {
      await saveProfile();
      setStep(next);
    });

  const goNext = () => {
    const next = STEPS[stepIndex + 1];
    if (next) void goTo(next.id);
  };

  const goBack = () => {
    const prev = STEPS[stepIndex - 1];
    if (prev) void goTo(prev.id);
  };

  const finish = (generatePlan: boolean) =>
    run(async () => {
      await saveProfile();
      const res = await api.updateSettings({ onboardingCompleted: true });
      storeStep(null);
      onFinished(res.settings, { generatePlan });
    });

  const selectDataSource = (next: DataSourceMode) => {
    if (next === settings.dataSource) return;
    void run(async () => {
      const res = await api.updateSettings({ dataSource: next });
      onSettingsUpdated(res.settings);
    });
  };

  const saveCoachEnabled = (coachEnabled: boolean, keepPlannedWorkouts = false) => {
    void run(async () => {
      try {
        const res = await api.updateSettings({ coachEnabled, keepPlannedWorkouts });
        onSettingsUpdated(res.settings, res.scheduler);
      } finally {
        setIsAskingCoachSwitch(false);
      }
    });
  };

  const setCoachEnabled = (coachEnabled: boolean) => {
    if (coachEnabled === hasCoach) return;
    if (coachEnabled && handBuiltCount > 0) {
      setIsAskingCoachSwitch(true);
      return;
    }
    saveCoachEnabled(coachEnabled);
  };

  const selectAiProvider = (next: AiProviderMode) =>
    run(async () => {
      const res = await api.updateSettings({ aiProvider: next });
      onSettingsUpdated(res.settings);
    });

  const installHarness = (provider: AiProviderMode) =>
    run(async () => {
      await harnessesState.install(provider, { select: true });
    });

  // The week start is stored as the review day (`schedule.dayOfWeek`), the night before.
  const [weekStartDow, setWeekStartDow] = useState(() => (settings.schedule.dayOfWeek + 1) % 7);
  useEffect(() => {
    setWeekStartDow((settings.schedule.dayOfWeek + 1) % 7);
  }, [settings.schedule.dayOfWeek]);

  const selectWeekStart = async (next: number) => {
    setWeekStartDow(next);
    setError(null);
    try {
      const res = await api.updateSettings({ schedule: { dayOfWeek: (next + 6) % 7 } });
      onSettingsUpdated(res.settings);
    } catch (err) {
      setWeekStartDow((settings.schedule.dayOfWeek + 1) % 7);
      if (err instanceof AuthRequiredError) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const useBrowserTimeZone = (timezone: string) =>
    run(async () => {
      const res = await api.updateSettings({ schedule: { timezone } });
      onSettingsUpdated(res.settings);
    });

  const hasRunSource =
    (settings.dataSource === 'apple_health' && Boolean(settings.appleHealth?.hasData)) ||
    (settings.dataSource === 'garmin' &&
      Boolean(settings.garmin?.connected || settings.garmin?.hasData)) ||
    settings.dataSource === 'demo';
  const providerAvailable = isProviderCliAvailable(settings, settings.aiProvider);

  const primaryButtonClass =
    'slop-btn bg-slop-accent inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold text-white disabled:opacity-60';
  const secondaryButtonClass =
    'slop-btn inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-black/[0.1] bg-slop-ground px-4 py-2.5 text-sm font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]';

  const stepHeading = (title: string, subtitle: string) => (
    <div className="mb-6">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="font-display text-2xl font-bold tracking-tight text-slop-ink focus:outline-none"
      >
        {title}
      </h1>
      <p className="mt-1.5 text-sm leading-relaxed text-stone-600 dark:text-stone-400">{subtitle}</p>
    </div>
  );

  const renderAbout = () => (
    <>
      {stepHeading(
        'Welcome to SlopMiles',
        'A few questions to set things up. Everything here can be changed later in Settings.'
      )}
      <div className="space-y-5">
        <div>
          <FieldLabel htmlFor={nameId}>What should we call you?</FieldLabel>
          <input
            id={nameId}
            type="text"
            autoComplete="given-name"
            value={draft.name}
            onChange={(e) => update({ name: e.target.value })}
            placeholder="Your name"
            className="slop-input w-full rounded-xl px-3.5 py-2.5 text-base font-medium sm:text-sm"
          />
        </div>
        <div>
          <FieldLabel>Units</FieldLabel>
          <div role="radiogroup" aria-label="Units" className="grid grid-cols-2 gap-2">
            {(
              [
                { id: 'mi', title: 'Miles', detail: 'mi & min/mi' },
                { id: 'km', title: 'Kilometers', detail: 'km & min/km' },
              ] as const
            ).map((opt) => {
              const selected = draft.units === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => update({ units: opt.id })}
                  className={`rounded-xl border p-3 text-left transition ${
                    selected
                      ? 'border-slop-accent bg-slop-soft-tint/65'
                      : 'border-black/[0.08] bg-slop-panel/60 hover:bg-slop-panel dark:border-white/[0.1]'
                  }`}
                >
                  <div className="font-display text-base font-bold text-slop-ink">{opt.title}</div>
                  <div className="text-xs text-stone-600 dark:text-stone-400">{opt.detail}</div>
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <FieldLabel htmlFor={goalId} hint="A race, a distance, or just how you want running to feel.">
            What are you training for?
          </FieldLabel>
          <input
            id={goalId}
            type="text"
            value={draft.goalEvent ?? ''}
            onChange={(e) => update({ goalEvent: e.target.value })}
            placeholder="Sub-1:45 half in the spring, build an aerobic base..."
            className="slop-input w-full rounded-xl px-3.5 py-2.5 text-base font-medium sm:text-sm"
          />
          <p className="mt-1.5 text-xs text-stone-600 dark:text-stone-400">
            Add specific races with dates on the Races tab once you're set up.
          </p>
        </div>
      </div>
    </>
  );

  const renderTraining = () => (
    <>
      {stepHeading('Your week', 'How running fits into your life right now.')}
      <div className="space-y-6">
        <div>
          <FieldLabel hint={`Your coach reviews the week ${DAYS_OF_WEEK[(weekStartDow + 6) % 7]} night and plans the next.`}>
            Week starts
          </FieldLabel>
          <div className="flex flex-wrap gap-1.5">
            {DAYS_OF_WEEK.map((day, idx) => (
              <Chip
                key={day}
                selected={weekStartDow === idx}
                onClick={() => void selectWeekStart(idx)}
                label={day}
              >
                {day.slice(0, 3)}
              </Chip>
            ))}
          </div>
        </div>
        <div>
          <FieldLabel>Run days per week</FieldLabel>
          <div className="flex flex-wrap gap-1.5">
            <Chip selected={draft.runDaysPerWeek == null} onClick={() => update({ runDaysPerWeek: null })}>
              Flexible
            </Chip>
            {[2, 3, 4, 5, 6, 7].map((n) => (
              <Chip
                key={n}
                selected={draft.runDaysPerWeek === n}
                onClick={() => update({ runDaysPerWeek: n })}
                label={`${n} days per week`}
              >
                {n}
              </Chip>
            ))}
          </div>
        </div>
        <div>
          <FieldLabel>Long run day</FieldLabel>
          <div className="flex flex-wrap gap-1.5">
            <Chip
              selected={!draft.preferredLongRunDay}
              onClick={() => update({ preferredLongRunDay: '' })}
            >
              No preference
            </Chip>
            {DAYS_OF_WEEK.map((day) => (
              <Chip
                key={day}
                selected={draft.preferredLongRunDay === day}
                onClick={() => update({ preferredLongRunDay: day })}
                label={day}
              >
                {day.slice(0, 3)}
              </Chip>
            ))}
          </div>
        </div>
        <div>
          <FieldLabel
            htmlFor={injuriesId}
            hint="Niggles, past injuries, time limits, days you can't run. Leave blank if none."
          >
            Injuries &amp; constraints
          </FieldLabel>
          <textarea
            id={injuriesId}
            rows={3}
            value={draft.injuriesOrConstraints}
            onChange={(e) => update({ injuriesOrConstraints: e.target.value })}
            placeholder="Achilles flares above 50 mi, no runs before 6 AM on weekdays..."
            className="slop-input max-h-72 w-full rounded-xl px-3.5 py-2.5 text-base [field-sizing:content] sm:text-sm"
          />
        </div>
      </div>
    </>
  );

  const strengthOptions = [0, 1, 2, 3, 4];
  if (!strengthOptions.includes(draft.strengthDaysPerWeek)) {
    strengthOptions.push(draft.strengthDaysPerWeek);
  }

  const renderCoaching = () => (
    <>
      {stepHeading(
        'Coaching style',
        'How you like to train and be coached. Write your own or tap to add ideas.'
      )}
      <div className="space-y-6">
        <div>
          <FieldLabel htmlFor={philosophyId}>Coaching style &amp; philosophy</FieldLabel>
          <textarea
            id={philosophyId}
            rows={4}
            value={draft.coachingPhilosophy}
            onChange={(e) => update({ coachingPhilosophy: e.target.value })}
            placeholder="Describe your training methodology and the tone you want from your coach..."
            className="slop-input max-h-72 w-full rounded-xl px-3.5 py-2.5 text-base [field-sizing:content] sm:text-sm"
          />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {COACHING_STYLE_SUGGESTIONS.map((phrase) => {
              const has = draft.coachingPhilosophy.toLowerCase().includes(phrase.toLowerCase());
              return (
                <Chip
                  key={phrase}
                  selected={has}
                  onClick={() => {
                    if (!has) {
                      update({ coachingPhilosophy: appendPhrase(draft.coachingPhilosophy, phrase, '. ') });
                    }
                  }}
                >
                  {has ? '✓ ' : '+ '}
                  {phrase}
                </Chip>
              );
            })}
          </div>
        </div>

        <div className="border-l-2 border-violet-500/70 pl-4">
          <div className="flex items-center gap-2 font-display text-base font-bold text-violet-950 dark:text-violet-200">
            <Dumbbell aria-hidden="true" className="h-4 w-4 shrink-0 text-violet-700 dark:text-violet-400" />
            Strength &amp; stability
          </div>
          <div className="mt-3">
            <FieldLabel>Sessions per week</FieldLabel>
            <div className="flex flex-wrap gap-1.5">
              {strengthOptions.map((n) => (
                <Chip
                  key={n}
                  selected={draft.strengthDaysPerWeek === n}
                  onClick={() => update({ strengthDaysPerWeek: n })}
                  label={n === 0 ? 'No strength sessions' : `${n} strength sessions per week`}
                >
                  {n === 0 ? 'None' : n}
                </Chip>
              ))}
            </div>
          </div>
          {draft.strengthDaysPerWeek > 0 && (
            <div className="mt-4 space-y-4">
              <div>
                <FieldLabel htmlFor={equipmentId}>Equipment</FieldLabel>
                <input
                  id={equipmentId}
                  type="text"
                  value={draft.strengthEquipment}
                  onChange={(e) => update({ strengthEquipment: e.target.value })}
                  placeholder="Dumbbells, kettlebell, bands..."
                  className="slop-input w-full rounded-xl px-3.5 py-2.5 text-base sm:text-sm"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {STRENGTH_EQUIPMENT_OPTIONS.map((item) => {
                    const has = draft.strengthEquipment.toLowerCase().includes(item.toLowerCase());
                    return (
                      <Chip
                        key={item}
                        selected={has}
                        onClick={() => {
                          if (!has) {
                            update({ strengthEquipment: appendPhrase(draft.strengthEquipment, item, ', ') });
                          }
                        }}
                      >
                        {has ? '✓ ' : '+ '}
                        {item}
                      </Chip>
                    );
                  })}
                </div>
              </div>
              <div>
                <FieldLabel htmlFor={strengthNotesId}>Strength notes</FieldLabel>
                <textarea
                  id={strengthNotesId}
                  rows={2}
                  value={draft.strengthNotes}
                  onChange={(e) => update({ strengthNotes: e.target.value })}
                  placeholder="20 min after easy runs, glutes and calves, nothing the day before a workout..."
                  className="slop-input max-h-72 w-full rounded-xl px-3.5 py-2.5 text-base [field-sizing:content] sm:text-sm"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );

  const renderRuns = () => {
    const showDemo = settings.demoDataAvailable ?? import.meta.env.DEV;
    const options: Array<{
      id: DataSourceMode;
      title: string;
      detail: string;
      icon: typeof HeartPulse;
      disabled?: boolean;
    }> = [
      {
        id: 'apple_health',
        title: 'Apple Health',
        detail: settings.appleHealth?.hasData
          ? 'Synced from the SlopMiles iOS app'
          : 'Turn it on in the SlopMiles iOS app',
        icon: HeartPulse,
        disabled: !settings.appleHealth?.hasData,
      },
      {
        id: 'garmin',
        title: 'Garmin',
        detail: settings.garmin?.connected
          ? settings.garmin.accountName
            ? `Connected as ${settings.garmin.accountName}`
            : 'Connected to Garmin Connect'
          : 'Connect with an API key below to sync runs and health metrics',
        icon: Watch,
        disabled: !settings.garmin?.connected && !settings.garmin?.hasData,
      },
      ...(showDemo
        ? [{ id: 'demo' as const, title: 'Demo runs', detail: 'Synthetic data to try things out', icon: Database }]
        : []),
    ];

    return (
      <>
        {stepHeading('Where are your runs?', 'Your runs show up next to your plan, with your fitness over time.')}
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-2.5">
            {options.map((opt) => {
              const Icon = opt.icon;
              const selected = settings.dataSource === opt.id && !opt.disabled;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={busy || opt.disabled}
                  onClick={() => selectDataSource(opt.id)}
                  className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition disabled:cursor-not-allowed disabled:opacity-55 ${
                    selected
                      ? 'border-slop-accent bg-slop-soft-tint/65'
                      : 'border-black/[0.08] bg-slop-panel/60 hover:bg-slop-panel dark:border-white/[0.1]'
                  }`}
                >
                  <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-slop-ink" />
                  <span className="min-w-0 flex-1">
                    <span className="font-display block text-base font-bold text-slop-ink">{opt.title}</span>
                    <span className="block text-xs text-stone-600 dark:text-stone-400">{opt.detail}</span>
                  </span>
                  {selected && (
                    <span className="bg-slop-accent shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold text-white">
                      Active
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <GarminSection
            compact
            status={settings.garmin}
            active={
              settings.dataSource === 'garmin' &&
              Boolean(settings.garmin?.connected || settings.garmin?.hasData)
            }
            onSettingsUpdated={(next) => onSettingsUpdated(next)}
          />

          {settings.appleHealth?.hasData ? (
            settings.dataSource === 'apple_health' && (
              <p className="text-xs text-stone-600 dark:text-stone-400">
                Your iPhone keeps uploading workouts, heart rate, sleep and recovery in the background.
              </p>
            )
          ) : (
            <p className="text-xs text-stone-600 dark:text-stone-400">
              Using Apple Watch instead? Pair the SlopMiles iOS app from Settings → Connection after
              setup and turn on Apple Health there.
            </p>
          )}
        </div>
      </>
    );
  };

  const renderCoach = () => {
    const tz = browserTimeZone();
    const schedule = settings.schedule;
    const anyInstalled = AI_PROVIDERS.some(
      (p) => harnessesState.getHarness(p)?.installed ?? isProviderCliAvailable(settings, p)
    );
    const activeHarness = harnessesState.getHarness(settings.aiProvider);
    const activeInstalled = activeHarness?.installed ?? providerAvailable;
    const signInCommand = getHarnessSignInCommand(settings.aiProvider, harnessesState.inDocker);
    const signInCheckedForActive =
      coachSignInState && coachSignInState.provider === settings.aiProvider ? coachSignInState : null;

    return (
      <>
        {stepHeading(
          'Do you want an AI coach?',
          'It reviews your training, plans your weeks and answers questions. Without it, you build workouts and plan weeks yourself, and nothing is sent to an AI.'
        )}
        <div role="group" aria-label="AI coach" className="mb-6 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {[
            { on: false, title: 'I plan myself', detail: 'Turn the coach on any time in Settings.' },
            { on: true, title: 'Use an AI coach', detail: 'Needs an AI CLI on your server.' },
          ].map(({ on, title, detail }) => (
            <button
              key={title}
              type="button"
              aria-pressed={hasCoach === on}
              disabled={busy}
              onClick={() => setCoachEnabled(on)}
              className={`rounded-xl border p-3.5 text-left transition disabled:opacity-60 ${
                hasCoach === on
                  ? 'border-slop-accent bg-slop-soft-tint/65'
                  : 'border-black/[0.08] bg-slop-panel/60 hover:bg-slop-panel dark:border-white/[0.1]'
              }`}
            >
              <span className="font-display block text-base font-bold text-slop-ink">{title}</span>
              <span className="mt-0.5 block text-xs text-stone-600 dark:text-stone-400">{detail}</span>
            </button>
          ))}
        </div>
        {hasCoach && (
        <div className="space-y-6">
          <p className="text-sm text-stone-600 dark:text-stone-400">
            {anyInstalled
              ? 'Choose an installed AI CLI on your server, or install another one right from here.'
              : 'Choose which AI coding CLI to install on your server.'}
          </p>
          <div className="grid grid-cols-1 gap-2.5">
            {AI_PROVIDERS.map((provider) => {
              const selected = settings.aiProvider === provider;
              const info = harnessesState.getHarness(provider);
              const available = info?.installed ?? isProviderCliAvailable(settings, provider);
              const job = info?.job ?? null;
              const isRunning = job?.status === 'running';
              const versionText = info?.version ? `v${info.version}` : null;
              const statusLine = isRunning
                ? job?.message || `Installing ${getProviderCliName(provider)}...`
                : available
                  ? [
                      getProviderCliName(provider),
                      versionText,
                      info?.source === 'managed' ? 'installed' : 'detected on server',
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : `${getProviderCliName(provider)} · not installed`;

              return (
                <div
                  key={provider}
                  className={`rounded-xl border transition ${
                    selected
                      ? 'border-slop-accent bg-slop-soft-tint/65'
                      : 'border-black/[0.08] bg-slop-panel/60 dark:border-white/[0.1]'
                  }`}
                >
                  <div className="flex items-center gap-3 p-3.5">
                    <button
                      type="button"
                      aria-pressed={selected}
                      disabled={busy}
                      onClick={() => void selectAiProvider(provider)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-60"
                    >
                      <Terminal aria-hidden="true" className="h-5 w-5 shrink-0 text-slop-ink" />
                      <span className="min-w-0 flex-1">
                        <span className="font-display block text-base font-bold text-slop-ink">
                          {getProviderDisplayName(provider)}
                        </span>
                        <span
                          className={`block font-mono-num text-xs ${
                            isRunning
                              ? 'font-semibold text-slop-accent'
                              : available
                                ? 'text-stone-600 dark:text-stone-400'
                                : 'text-stone-500 dark:text-stone-400'
                          }`}
                        >
                          {statusLine}
                        </span>
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-2">
                      {!available && (
                        <button
                          type="button"
                          disabled={busy || isRunning}
                          onClick={() => void installHarness(provider)}
                          className="slop-btn bg-slop-accent inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold text-white disabled:opacity-60"
                        >
                          {isRunning ? (
                            <>
                              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                              Installing...
                            </>
                          ) : (
                            <>
                              <Download aria-hidden="true" className="h-3.5 w-3.5" />
                              Install
                            </>
                          )}
                        </button>
                      )}
                      {available && selected && (
                        <span className="bg-slop-accent shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold text-white">
                          Active
                        </span>
                      )}
                      {available && !selected && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void selectAiProvider(provider)}
                          className="slop-btn rounded-lg border border-black/[0.1] bg-slop-ground px-2.5 py-1 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
                        >
                          Use
                        </button>
                      )}
                    </div>
                  </div>

                  {job && (job.status === 'running' || job.status === 'error') && (
                    <div
                      role={job.status === 'error' ? 'alert' : 'status'}
                      aria-live="polite"
                      className={`border-t px-3.5 py-2.5 text-xs ${
                        job.status === 'error'
                          ? 'border-rose-200/80 bg-rose-50/75 text-rose-900 dark:border-rose-500/25 dark:bg-rose-950/40 dark:text-rose-200'
                          : 'border-black/[0.06] bg-slop-ground/60 text-stone-600 dark:border-white/[0.08] dark:text-stone-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">
                          {job.status === 'error' ? job.error || 'Install failed' : job.message}
                        </span>
                        {job.status === 'error' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void installHarness(provider)}
                            className="shrink-0 font-bold underline"
                          >
                            Retry
                          </button>
                        )}
                      </div>
                      {job.outputTail?.trim() && (
                        <details className="mt-1.5">
                          <summary className="cursor-pointer font-semibold opacity-80">
                            Installer output
                          </summary>
                          <pre className="mt-1.5 max-h-40 overflow-auto rounded-lg bg-black/[0.05] p-2 font-mono-num text-[11px] whitespace-pre-wrap dark:bg-black/30">
                            {job.outputTail.trim()}
                          </pre>
                        </details>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {activeInstalled ? (
            signInCheckedForActive?.signedIn ? (
              <div
                role="status"
                className="flex items-center gap-2 rounded-xl border border-emerald-200 border-l-3 border-l-emerald-500 bg-emerald-50/75 px-3.5 py-2.5 text-xs font-semibold text-emerald-950 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/50 dark:text-emerald-200"
              >
                <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0" />
                {getProviderDisplayName(settings.aiProvider)} is installed and signed in.
              </div>
            ) : (
              <div className="space-y-2.5 rounded-xl border border-black/[0.08] bg-slop-panel/50 p-3.5 text-xs dark:border-white/[0.1]">
                <div className="font-bold text-slop-ink">
                  Sign in to {getProviderDisplayName(settings.aiProvider)}
                </div>
                <p className="text-stone-600 dark:text-stone-400">
                  {getHarnessSignInHint(settings.aiProvider)}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 overflow-x-auto rounded-lg bg-slop-ground px-2.5 py-1.5 font-mono-num text-[11px] font-semibold text-slop-ink">
                    {signInCommand}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copySignInCmd(signInCommand)}
                    className="slop-btn inline-flex items-center gap-1 rounded-lg border border-black/[0.09] bg-slop-ground px-2.5 py-1.5 text-xs font-bold text-slop-ink hover:bg-slop-panel dark:border-white/[0.12]"
                  >
                    {copiedSignInCmd ? (
                      <>
                        <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                        Copy
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={signInCheckedForActive?.checking}
                    onClick={() => void checkSelectedCoachSignIn(settings.aiProvider)}
                    className="slop-btn inline-flex items-center gap-1 rounded-lg border border-black/[0.09] bg-slop-ground px-2.5 py-1.5 text-xs font-bold text-slop-ink hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12]"
                  >
                    <RefreshCw
                      aria-hidden="true"
                      className={`h-3.5 w-3.5 ${signInCheckedForActive?.checking ? 'animate-spin' : ''}`}
                    />
                    Check sign-in
                  </button>
                </div>
              </div>
            )
          ) : (
            <p className="text-xs text-stone-600 dark:text-stone-400">
              Install a harness above now, or continue and install/configure one later in Settings →
              Coach.
            </p>
          )}

          <div className="border-t border-black/[0.08] pt-5 dark:border-white/[0.1]">
            <div className="font-display text-base font-bold text-slop-ink">Weekly review</div>
            <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
              Your week starts {DAYS_OF_WEEK[(schedule.dayOfWeek + 1) % 7]}. The night before,{' '}
              {DAYS_OF_WEEK[schedule.dayOfWeek]} at {formatScheduleTime(schedule.hour, schedule.minute)} (
              {schedule.timezone}), your coach reviews the week and plans the next.{' '}
              Change the week start in Settings → Profile and the review time in Settings →
              Coach.
            </p>
            {tz && tz !== schedule.timezone && (
              <button
                type="button"
                onClick={() => void useBrowserTimeZone(tz)}
                disabled={busy}
                className={`${secondaryButtonClass} mt-3`}
              >
                Use my time zone ({tz})
              </button>
            )}
          </div>
        </div>
        )}
      </>
    );
  };

  const renderFinish = () => {
    const coachSummary: Array<[string, string]> = [
      [
        'Week',
        `${draft.runDaysPerWeek != null ? `${draft.runDaysPerWeek} run days` : 'Flexible run days'}${
          draft.preferredLongRunDay ? ` · long run ${draft.preferredLongRunDay}` : ''
        } · ${draft.strengthDaysPerWeek > 0 ? `${draft.strengthDaysPerWeek}× strength` : 'no strength'}`,
      ],
      ['Coaching style', draft.coachingPhilosophy.trim() || 'Not set — your coach uses its judgment'],
    ];
    const summary: Array<[string, string]> = [
      ['Name', draft.name.trim() || 'Not set'],
      ['Goal', draft.goalEvent?.trim() || 'Not set'],
      ...(hasCoach ? coachSummary : []),
      [
        'Runs',
        settings.dataSource === 'apple_health'
          ? settings.appleHealth?.hasData
            ? 'Apple Health'
            : 'Apple Health (not synced yet)'
          : settings.dataSource === 'garmin'
            ? settings.garmin?.connected
              ? `Garmin${settings.garmin.accountName ? ` (${settings.garmin.accountName})` : ''}`
              : 'Garmin (not connected yet)'
            : 'Demo runs',
      ],
      ['AI coach', hasCoach ? getProviderDisplayName(settings.aiProvider) : 'Off'],
    ];
    return (
      <>
        {stepHeading(
          "You're all set",
          hasCoach
            ? 'Your coach starts with an initial assessment of your recent running, a roadmap toward your goal and your first week of training.'
            : 'Build a workout or start from a ready-made one, and put it on a day if you like to plan ahead.'
        )}
        <dl className="divide-y divide-black/[0.07] rounded-xl border border-black/[0.08] bg-slop-panel/50 dark:divide-white/[0.08] dark:border-white/[0.1]">
          {summary.map(([term, value]) => (
            <div key={term} className="grid grid-cols-[7.5rem_1fr] gap-3 px-3.5 py-2.5 text-sm">
              <dt className="font-bold text-stone-600 dark:text-stone-400">{term}</dt>
              <dd className="min-w-0 break-words text-slop-ink">{value}</dd>
            </div>
          ))}
        </dl>
        {hasCoach && (!hasRunSource || !providerAvailable) && (
          <p className="mt-4 text-xs text-amber-800 dark:text-amber-300">
            {!hasRunSource
              ? 'Connect Garmin or sync runs from Apple Health first for a useful assessment. '
              : ''}
            {!providerAvailable
              ? `${getProviderCliName(settings.aiProvider)} wasn't found on your server, so generating a plan will fail until it's installed.`
              : ''}
          </p>
        )}
      </>
    );
  };

  return (
    <main className="flex min-h-dvh justify-center bg-slop-ground px-4 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-[calc(1.5rem+env(safe-area-inset-top))] text-slop-ink sm:pt-10">
      <div className="w-full max-w-xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="h-9 w-9 shrink-0 overflow-hidden rounded-xl shadow-xs"
              style={{ backgroundColor: palette.highlight }}
            >
              <MascotImage
                src={palette.mascotSrc}
                avifSrc={palette.mascotAvifSrc}
                alt=""
                ariaHidden={true}
              />
            </div>
            <span className="font-display text-lg font-bold leading-none text-slop-ink">
              Slop<span className="text-slop-accent">Miles</span>
            </span>
          </div>
          {step !== 'finish' && (
            <button
              type="button"
              onClick={() => void finish(false)}
              disabled={busy}
              className="rounded-lg px-2.5 py-1.5 text-xs font-bold text-stone-600 transition hover:bg-black/[0.05] hover:text-slop-ink disabled:opacity-60 dark:text-stone-400 dark:hover:bg-white/[0.07]"
            >
              Skip setup
            </button>
          )}
        </div>

        <nav aria-label="Setup progress" className="mt-6">
          <ol className="flex gap-1.5">
            {STEPS.map((s, i) => (
              <li key={s.id} className="flex-1">
                <span
                  aria-current={s.id === step ? 'step' : undefined}
                  className={`block h-1.5 rounded-full ${
                    i <= stepIndex ? 'bg-slop-accent' : 'bg-black/[0.08] dark:bg-white/[0.1]'
                  }`}
                />
                <span className="sr-only">
                  {s.label}
                  {i < stepIndex ? ' (done)' : ''}
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-2 text-xs font-bold text-stone-600 dark:text-stone-400">
            Step {stepIndex + 1} of {STEPS.length} · {STEPS[stepIndex]?.label}
          </p>
        </nav>

        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (step === 'finish') void finish(hasCoach);
            else goNext();
          }}
          className="slop-surface slop-msg-in mt-4 rounded-2xl p-5 sm:p-7"
          key={step}
        >
          {(error || notice) && (
            <div
              role={error || notice?.type === 'err' ? 'alert' : 'status'}
              className={`mb-5 rounded-xl border border-l-3 px-3.5 py-2.5 text-xs font-semibold ${
                error || notice?.type === 'err'
                  ? 'border-rose-200 border-l-rose-500 bg-rose-50/80 text-rose-900 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/50 dark:text-rose-200'
                  : 'border-emerald-200 border-l-emerald-500 bg-emerald-50/75 text-emerald-950 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/50 dark:text-emerald-200'
              }`}
            >
              {error ?? notice?.text}
            </div>
          )}

          {step === 'about' && renderAbout()}
          {step === 'training' && renderTraining()}
          {step === 'coaching' && renderCoaching()}
          {step === 'runs' && renderRuns()}
          {step === 'coach' && renderCoach()}
          {step === 'finish' && renderFinish()}

          <div className="mt-8 flex flex-wrap-reverse items-center justify-between gap-3 border-t border-black/[0.08] pt-5 dark:border-white/[0.1]">
            {stepIndex > 0 ? (
              <button type="button" onClick={goBack} disabled={busy} className={secondaryButtonClass}>
                <ArrowLeft aria-hidden="true" className="h-4 w-4" />
                Back
              </button>
            ) : (
              <span />
            )}
            {step === 'finish' ? (
              <div className="flex flex-wrap items-center gap-2.5">
                {hasCoach && (
                  <button
                    type="button"
                    onClick={() => void finish(false)}
                    disabled={busy}
                    className={secondaryButtonClass}
                  >
                    Explore first
                  </button>
                )}
                <button type="submit" disabled={busy} className={primaryButtonClass}>
                  {busy ? (
                    <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles aria-hidden="true" className="h-4 w-4" />
                  )}
                  {hasCoach ? 'Build my first plan' : 'Open SlopMiles'}
                </button>
              </div>
            ) : (
              <button type="submit" disabled={busy} className={primaryButtonClass}>
                {busy && <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" />}
                {step === 'runs' && !hasRunSource ? 'Skip for now' : 'Continue'}
                {!busy && <ArrowRight aria-hidden="true" className="h-4 w-4" />}
              </button>
            )}
          </div>
        </form>
        <ConfirmDialog
          open={isAskingCoachSwitch}
          onClose={() => setIsAskingCoachSwitch(false)}
          title="Let the coach plan your weeks?"
          actions={
            <>
              <button
                type="button"
                onClick={() => setIsAskingCoachSwitch(false)}
                className={SECONDARY_BUTTON_CLASS}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => saveCoachEnabled(true, keepsPlannedWorkouts)}
                className={PRIMARY_BUTTON_CLASS}
              >
                Turn On
              </button>
            </>
          }
        >
          <p className="text-sm text-stone-600 dark:text-stone-400">
            You have {handBuiltCount === 1 ? 'a workout' : `${handBuiltCount} workouts`} planned from today on. The
            coach’s plan replaces what you planned on the same days. You can still change its plan.
          </p>
          <label className="mt-3 flex items-start gap-2 text-sm font-semibold text-slop-ink">
            <input
              type="checkbox"
              checked={keepsPlannedWorkouts}
              onChange={(e) => setKeepsPlannedWorkouts(e.target.checked)}
              className="mt-0.5"
            />
            Save them to My Workouts first
          </label>
        </ConfirmDialog>
      </div>
    </main>
  );
}
