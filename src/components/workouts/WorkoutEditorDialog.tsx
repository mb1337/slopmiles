import { useId, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import type { MeasuredCourse, StrengthActivityType, TargetZone, UnitPreference, WorkoutTemplate, WorkoutType } from '../../../shared/types';
import {
  NUMBERED_HEART_RATE_ZONES,
  PACE_ZONES,
  targetZoneLabel,
  type PercentOf,
  TRAINING_HEART_RATE_ZONES,
} from '../../../shared/targetZones';
import { TEMPLATE_LIMITS, TEMPLATE_WORKOUT_TYPES } from '../../../shared/workoutTemplates';
import { WORKOUT_STYLES } from '../../lib/format';
import { useAthleteZones } from '../../lib/useAthleteZones';
import {
  automaticTitle,
  changePlace,
  defaultRunSteps,
  draftFingerprint,
  fromDraft,
  newWorkout,
  onlyStep,
  runStepDraft,
  shownTarget,
  strengthStepDraft,
  isNamedAfterSteps,
  toDraft,
  withPercent,
  type BlockDraft,
  type RunStepDraft,
  type StepsDraft,
  type StrengthStepDraft,
  type WorkoutDraft,
} from '../../lib/workoutDraft';
import { ToggleSwitch } from '../ToggleSwitch';
import {
  ChoiceChip,
  errorText,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  QUIET_BUTTON_CLASS,
  ReplaceConfirmation,
  SECONDARY_BUTTON_CLASS,
  WorkoutDialog,
} from './WorkoutDialog';

const SMALL_FIELD_CLASS = 'slop-input rounded-lg py-1.5 text-base sm:text-sm';
const SMALL_INPUT_CLASS = `${SMALL_FIELD_CLASS} px-2.5 font-medium`;
// The arrow has the right edge to itself.
const SELECT_CLASS = `${SMALL_FIELD_CLASS} pl-2.5 pr-9 font-semibold`;
const BOX_CLASS = 'rounded-xl border border-black/[0.08] bg-slop-panel/50 dark:border-white/[0.1]';

const ACTIVITIES: ReadonlyArray<{ id: StrengthActivityType; label: string }> = [
  { id: 'functional', label: 'Functional Strength' },
  { id: 'traditional', label: 'Traditional Strength' },
  { id: 'core', label: 'Core Training' },
];

function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block min-w-0 text-[0.6875rem] font-bold text-stone-600 dark:text-stone-400 ${className}`}>
      <span className="mb-1 block">{label}</span>
      {children}
    </label>
  );
}

function ZoneChips({
  label,
  zones,
  selected,
  onPick,
  percentOf,
  percent = null,
  onPercent,
}: {
  label: string;
  zones: readonly TargetZone[];
  selected: TargetZone | undefined;
  /** Without a zone when the selected one is pressed again. */
  onPick: (zone?: TargetZone) => void;
  /** With a range of one's own beside the zones. */
  percentOf?: PercentOf;
  percent?: RunStepDraft['percent'];
  onPercent?: (patch: Partial<RunStepDraft>) => void;
}) {
  const percentField = (key: 'low' | 'high') =>
    percentOf &&
    percent && (
      <input
        type="text"
        inputMode="decimal"
        aria-label={`${key === 'low' ? 'Lowest' : 'Highest'} percent of ${percentOf === 'vo2max' ? 'VO2max' : 'max heart rate'}`}
        value={percent[key]}
        maxLength={5}
        onChange={(e) => onPercent?.(withPercent(percentOf, { ...percent, [key]: e.target.value }))}
        className={`${SMALL_INPUT_CLASS} font-mono-num w-16`}
      />
    );
  return (
    <div role="group" aria-label={label}>
      <p className="mb-1 text-[0.6875rem] font-bold text-stone-600 dark:text-stone-400">{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {zones.map((zone) => (
          <ChoiceChip key={zone} selected={selected === zone} onClick={() => onPick(selected === zone ? undefined : zone)}>
            {targetZoneLabel(zone)}
          </ChoiceChip>
        ))}
        {percentOf && (
          <ChoiceChip
            selected={percent !== null}
            onClick={() => (percent ? onPick() : onPercent?.(withPercent(percentOf, { low: '', high: '' })))}
          >
            Custom %
          </ChoiceChip>
        )}
      </div>
      {percentOf && percent && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-400">
          {percentField('low')}–{percentField('high')}% of {percentOf === 'vo2max' ? 'VO2max' : 'max heart rate'}
        </p>
      )}
    </div>
  );
}

function ZoneHint({ children }: { children: ReactNode }) {
  return <p className="text-xs text-stone-600 dark:text-stone-400">{children}</p>;
}

const NO_TARGET = { low: '', high: '', zone: null, percent: null };

function RunStepFields({
  step,
  units,
  zones: { athlete, isFromApple, hasLoaded },
  treadmill,
  onChange,
}: {
  step: RunStepDraft;
  units: UnitPreference;
  zones: ReturnType<typeof useAthleteZones>;
  treadmill: boolean;
  onChange: (patch: Partial<RunStepDraft>) => void;
}) {
  const isPace = !treadmill && step.target === 'pace';
  const isDuration = isPace && step.goal === 'distance';
  const isHeartRate = treadmill || step.target === 'heartRate';
  const { vdot, maxHeartRate, heartRateZones } = athlete;
  const shown = { ...step, ...shownTarget(step, athlete, units) };
  const pickZone = (id?: TargetZone) => onChange({ ...NO_TARGET, ...(id ? { zone: { id } } : {}) });
  const text = (key: 'time' | 'distance' | 'low' | 'high' | 'speed' | 'incline' | 'cue', placeholder: string, label: string) => (
    <input
      type="text"
      aria-label={label}
      inputMode={key === 'cue' || key === 'time' || step.target === 'pace' ? undefined : 'decimal'}
      value={shown[key]}
      // An example beside a zone could pass for its target.
      placeholder={(step.zone || step.percent) && (key === 'low' || key === 'high') ? '' : placeholder}
      maxLength={key === 'cue' ? TEMPLATE_LIMITS.cue : 12}
      onChange={(e) => {
        const patch = { [key]: e.target.value };
        // A target that is typed over is no longer the zone's.
        onChange(key === 'low' || key === 'high' ? { low: shown.low, high: shown.high, ...patch, zone: null, percent: null } : patch);
      }}
      className={`${SMALL_INPUT_CLASS} ${key === 'cue' ? 'w-full' : 'font-mono-num w-20'}`}
    />
  );
  const feel = (
    <Field label="How it should feel" className="basis-full sm:flex-1 sm:basis-48">
      {text('cue', 'Hard but controlled', 'How it should feel')}
    </Field>
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Length">
            <select
              value={step.goal}
              onChange={(e) => {
                const goal = e.target.value as RunStepDraft['goal'];
                onChange({
                  goal,
                  ...(goal === 'time' && !step.time ? { time: '10:00' } : {}),
                  ...(goal === 'distance' && !step.distance ? { distance: '400', distanceUnit: 'm' as const } : {}),
                  // A pace isn't a duration, or the other way round.
                  ...(isPace && (goal === 'distance') !== isDuration ? { low: '', high: '' } : {}),
                });
              }}
              className={SELECT_CLASS}
            >
              <option value="time">Time</option>
              {/* The distance a watch measures on a treadmill is a guess. */}
              {!treadmill && <option value="distance">Distance</option>}
              <option value="open">Open</option>
            </select>
          </Field>
          {step.goal === 'time' && (
            <span className="flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-400">
              {text('time', '10:00', 'Minutes and seconds')}min
            </span>
          )}
          {step.goal === 'distance' && (
            <span className="flex items-center gap-1.5">
              {text('distance', '800', 'Distance')}
              <select
                aria-label="Unit"
                value={step.distanceUnit}
                onChange={(e) => onChange({ distanceUnit: e.target.value as RunStepDraft['distanceUnit'] })}
                className={SELECT_CLASS}
              >
                <option value="m">m</option>
                <option value={units}>{units}</option>
              </select>
            </span>
          )}
          {step.goal === 'open' && (
            <span className="pb-3 text-xs text-stone-600 dark:text-stone-400">Until you end it on the watch</span>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {treadmill ? (
            <>
              <Field label={units === 'mi' ? 'Speed (mph)' : 'Speed (km/h)'}>{text('speed', '6.0', 'Belt speed')}</Field>
              <Field label="Incline (%)">{text('incline', '1', 'Incline')}</Field>
            </>
          ) : (
            <Field label="Target">
              <select
                value={step.target}
                onChange={(e) => onChange({ target: e.target.value as RunStepDraft['target'], ...NO_TARGET })}
                className={SELECT_CLASS}
              >
                <option value="none">None</option>
                <option value="pace">{step.goal === 'distance' ? 'Duration' : 'Pace'}</option>
                <option value="heartRate">Heart rate</option>
              </select>
            </Field>
          )}
          {(treadmill || step.target !== 'none') && (
            <Field label={isDuration ? 'From, to (min:sec)' : isPace ? `From, to (min/${units})` : 'Heart rate (bpm)'}>
              <span className="flex items-center gap-1.5">
                {isDuration
                  ? text('low', '3:10', 'Shortest duration')
                  : text('low', isPace ? '8:00' : '140', isPace ? 'Fastest pace' : 'Lowest heart rate')}
                –
                {isDuration
                  ? text('high', '3:15', 'Longest duration')
                  : text('high', isPace ? '8:15' : '150', isPace ? 'Slowest pace' : 'Highest heart rate')}
              </span>
            </Field>
          )}
        </div>
        {!isPace && !isHeartRate && feel}
      </div>
      {isPace && (
        <>
          <ZoneChips
            label={vdot ? `From your VDOT (${vdot.toFixed(1)})` : 'By VDOT'}
            zones={PACE_ZONES}
            selected={step.zone?.id}
            onPick={pickZone}
            percentOf="vo2max"
            percent={step.percent}
            onPercent={onChange}
          />
          {!vdot && <ZoneHint>Set your VDOT in Races to get a pace for these.</ZoneHint>}
        </>
      )}
      {isHeartRate && (
        <>
          <ZoneChips
            label={maxHeartRate ? `From your max heart rate (${maxHeartRate} bpm)` : 'By max heart rate'}
            zones={TRAINING_HEART_RATE_ZONES}
            selected={step.zone?.id}
            onPick={pickZone}
            percentOf="hrmax"
            percent={step.percent}
            onPercent={onChange}
          />
          {hasLoaded && !maxHeartRate && (
            <ZoneHint>Enter your max heart rate in Settings to get heart rates for these.</ZoneHint>
          )}
          <ZoneChips
            label={isFromApple ? 'Your Apple Health zones' : 'Heart rate zones'}
            zones={NUMBERED_HEART_RATE_ZONES}
            selected={step.zone?.id}
            onPick={pickZone}
          />
          {hasLoaded && maxHeartRate && !heartRateZones && (
            <ZoneHint>These get heart rates once your runs have synced.</ZoneHint>
          )}
        </>
      )}
      {(isPace || isHeartRate) && feel}
      {(step.source.description || step.description) && (
        <DescriptionField value={step.description} onChange={(description) => onChange({ description })} />
      )}
    </div>
  );
}

function StrengthStepFields({
  step,
  isPart,
  onChange,
}: {
  step: StrengthStepDraft;
  /** A warmup or cooldown, which needs no name. */
  isPart: boolean;
  onChange: (patch: Partial<StrengthStepDraft>) => void;
}) {
  const seconds = (
    <span className="flex items-center gap-1.5 text-xs font-normal text-stone-600 dark:text-stone-400">
      <input
        type="text"
        inputMode="numeric"
        aria-label="Seconds"
        value={step.seconds}
        placeholder="60"
        maxLength={5}
        onChange={(e) => onChange({ seconds: e.target.value })}
        className={`${SMALL_INPUT_CLASS} font-mono-num w-20`}
      />
      sec
    </span>
  );
  if (step.isRest) return <Field label="Length">{seconds}</Field>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
        <Field label="Name" className="basis-full sm:flex-1 sm:basis-56">
          <input
            type="text"
            value={step.name}
            placeholder={isPart ? 'Hip mobility' : 'Bulgarian split squat'}
            maxLength={TEMPLATE_LIMITS.exercise}
            onChange={(e) => onChange({ name: e.target.value })}
            className={`${SMALL_INPUT_CLASS} w-full`}
          />
        </Field>
        <div className="flex items-end gap-2">
          <Field label="How much">
            <select
              value={step.goesByTime ? 'time' : 'reps'}
              onChange={(e) => onChange({ goesByTime: e.target.value === 'time' })}
              className={SELECT_CLASS}
            >
              <option value="reps">Reps</option>
              <option value="time">Time</option>
            </select>
          </Field>
          {step.goesByTime ? (
            seconds
          ) : (
            <input
              type="text"
              aria-label="Reps"
              value={step.reps}
              placeholder="10/leg"
              maxLength={TEMPLATE_LIMITS.reps}
              onChange={(e) => onChange({ reps: e.target.value })}
              className={`${SMALL_INPUT_CLASS} font-mono-num w-24`}
            />
          )}
        </div>
      </div>
      <Field label="How to do it">
        <textarea
          rows={2}
          value={step.description}
          placeholder="Back foot on a bench, chest up…"
          maxLength={TEMPLATE_LIMITS.description}
          onChange={(e) => onChange({ description: e.target.value })}
          className={`${SMALL_INPUT_CLASS} w-full`}
        />
      </Field>
    </div>
  );
}

/** What the coach wrote about a set or a step, to change or clear. */
function DescriptionField({ value, onChange }: { value: string; onChange: (description: string) => void }) {
  return (
    <Field label="Description">
      <textarea
        rows={2}
        value={value}
        maxLength={TEMPLATE_LIMITS.description}
        onChange={(e) => onChange(e.target.value)}
        className={`${SMALL_INPUT_CLASS} w-full`}
      />
    </Field>
  );
}

/** Numeric repeat input that lets the user clear the field while typing and clamps on blur. */
function RepeatInput({ value, onChange }: { value: number; onChange: (repeat: number) => void }) {
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  const shown = focused ? text : String(value);
  return (
    <input
      type="number"
      min={1}
      max={50}
      value={shown}
      onFocus={() => {
        setText(String(value));
        setFocused(true);
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        const parsed = Math.round(Number(raw));
        if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= 1) {
          onChange(Math.min(50, parsed));
        }
      }}
      onBlur={() => {
        setFocused(false);
        const parsed = Math.round(Number(text));
        const clamped = Number.isFinite(parsed) ? Math.min(50, Math.max(1, parsed)) : 1;
        setText(String(clamped));
        if (clamped !== value) onChange(clamped);
      }}
      className={`${SMALL_INPUT_CLASS} font-mono-num w-16`}
    />
  );
}

/** Warmup, blocks and cooldown, the same for runs and strength. */
function StepsEditor<Step extends { key: string }>({
  steps,
  onChange,
  newPart,
  newWork,
  newRest,
  isRest,
  setRest,
  names,
  renderFields,
}: {
  steps: StepsDraft<Step>;
  onChange: (next: StepsDraft<Step>) => void;
  newPart: () => Step;
  newWork: () => Step;
  newRest: () => Step;
  isRest: (step: Step) => boolean;
  setRest: (rest: boolean) => Partial<Step>;
  names: { work: string; rest: string };
  renderFields: (step: Step, isPart: boolean, change: (patch: Partial<Step>) => void) => ReactNode;
}) {
  const changeBlock = (index: number, patch: Partial<BlockDraft<Step>>) =>
    onChange({ ...steps, blocks: steps.blocks.map((block, i) => (i === index ? { ...block, ...patch } : block)) });

  const part = (key: 'warmup' | 'cooldown', label: string) => {
    const step = steps[key];
    return (
      <div className={BOX_CLASS}>
        <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm font-bold text-slop-ink">
          {label}
          <ToggleSwitch checked={step !== null} onChange={(on) => onChange({ ...steps, [key]: on ? newPart() : null })} />
        </label>
        {step && (
          <div className="border-t border-black/[0.07] p-3.5 dark:border-white/[0.08]">
            {renderFields(step, true, (patch) => onChange({ ...steps, [key]: { ...step, ...patch } }))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-3">
      {part('warmup', 'Warmup')}
      {steps.blocks.map((block, blockIndex) => {
        const setSteps = (next: Step[]) => changeBlock(blockIndex, { steps: next });
        return (
          <div key={block.key} className={BOX_CLASS}>
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <label className="flex items-center gap-2 text-sm font-bold text-slop-ink">
                Repeat
                <RepeatInput
                  value={block.repeat}
                  onChange={(repeat) => changeBlock(blockIndex, { repeat })}
                />
                {block.repeat === 1 ? 'time' : 'times'}
              </label>
              {steps.blocks.length > 1 && (
                <button
                  type="button"
                  aria-label="Delete part"
                  title="Delete part"
                  onClick={() => onChange({ ...steps, blocks: steps.blocks.filter((_, i) => i !== blockIndex) })}
                  className={QUIET_BUTTON_CLASS}
                >
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                </button>
              )}
            </div>
            {block.description !== undefined && (
              <div className="border-t border-black/[0.07] p-3.5 dark:border-white/[0.08]">
                <DescriptionField
                  value={block.description}
                  onChange={(description) => changeBlock(blockIndex, { description })}
                />
              </div>
            )}
            <ol>
              {block.steps.map((step, index) => {
                const swap = (other: number) => {
                  const next = [...block.steps];
                  [next[index], next[other]] = [next[other], next[index]];
                  setSteps(next);
                };
                return (
                  <li key={step.key} className="border-t border-black/[0.07] p-3.5 dark:border-white/[0.08]">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <select
                        aria-label="Kind of step"
                        value={isRest(step) ? 'rest' : 'work'}
                        onChange={(e) => {
                          const patch = setRest(e.target.value === 'rest');
                          setSteps(block.steps.map((other, i) => (i === index ? { ...other, ...patch } : other)));
                        }}
                        className={SELECT_CLASS}
                      >
                        <option value="work">{names.work}</option>
                        <option value="rest">{names.rest}</option>
                      </select>
                      <span className="-mr-2 flex">
                        <button type="button" aria-label="Move up" title="Move up" disabled={index === 0} onClick={() => swap(index - 1)} className={QUIET_BUTTON_CLASS}>
                          <ArrowUp aria-hidden="true" className="h-4 w-4" />
                        </button>
                        <button type="button" aria-label="Move down" title="Move down" disabled={index === block.steps.length - 1} onClick={() => swap(index + 1)} className={QUIET_BUTTON_CLASS}>
                          <ArrowDown aria-hidden="true" className="h-4 w-4" />
                        </button>
                        <button type="button" aria-label="Delete step" title="Delete step" disabled={block.steps.length === 1} onClick={() => setSteps(block.steps.filter((_, i) => i !== index))} className={QUIET_BUTTON_CLASS}>
                          <X aria-hidden="true" className="h-4 w-4" />
                        </button>
                      </span>
                    </div>
                    {renderFields(step, false, (patch) =>
                      setSteps(block.steps.map((other, i) => (i === index ? { ...other, ...patch } : other)))
                    )}
                  </li>
                );
              })}
            </ol>
            {block.optional && (
              <p className="flex items-center justify-between gap-2 border-t border-black/[0.07] px-3.5 py-2 text-xs text-stone-600 dark:border-white/[0.08] dark:text-stone-400">
                +{block.optional.repeat} if {block.optional.condition}
                <button type="button" onClick={() => changeBlock(blockIndex, { optional: undefined })} className={QUIET_BUTTON_CLASS}>
                  Remove
                </button>
              </p>
            )}
            <div className="flex flex-wrap border-t border-black/[0.07] px-1 py-1 dark:border-white/[0.08]">
              <button type="button" onClick={() => setSteps([...block.steps, newWork()])} className={QUIET_BUTTON_CLASS}>
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                {names.work}
              </button>
              <button type="button" onClick={() => setSteps([...block.steps, newRest()])} className={QUIET_BUTTON_CLASS}>
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                {names.rest}
              </button>
            </div>
          </div>
        );
      })}
      <button
        type="button"
        onClick={() =>
          onChange({ ...steps, blocks: [...steps.blocks, { key: `block-${Date.now()}`, repeat: 1, steps: [newWork()] }] })
        }
        className={QUIET_BUTTON_CLASS}
      >
        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
        Add another part
      </button>
      {part('cooldown', 'Cooldown')}
    </div>
  );
}

/** Builds a workout or changes one. A steady run takes a type and a length; the rest is there for those who want it. */
export function WorkoutEditorDialog({
  title,
  workout,
  newType = 'easy',
  units,
  vdot,
  maxHeartRate,
  courses,
  submitLabel,
  lockType = false,
  runsOnly = false,
  replaces,
  onSubmit,
  onClose,
}: {
  title: string;
  /** Null for a new one. */
  workout: WorkoutTemplate | null;
  /** What a new one starts as. */
  newType?: WorkoutType;
  units: UnitPreference;
  /** The athlete's current VDOT, to fill in paces from. */
  vdot?: number;
  /** From the athlete's profile. Without one, the one estimated from their runs is used. */
  maxHeartRate?: number | null;
  courses: readonly MeasuredCourse[];
  submitLabel: string;
  /** Keep the workout type fixed (e.g. when editing an added strength workout). */
  lockType?: boolean;
  /** For a second run, which can't be strength. */
  runsOnly?: boolean;
  /** What the workout would take the place of, to ask first. */
  replaces?: (workout: WorkoutTemplate) => { title: string; canAddSecondRun: boolean } | null;
  /** Rejects when it wasn't saved, which keeps the dialog open. */
  onSubmit: (workout: WorkoutTemplate, asSecondRun: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const nameId = useId();
  const zones = useAthleteZones(vdot, maxHeartRate);
  const [original] = useState(() => (workout ? toDraft(workout, units) : newWorkout(newType, units)));
  const [draft, setDraft] = useState(original);
  // What the draft was before the athlete touched it, so a change of type can still swap in other steps.
  const [untouched, setUntouched] = useState(original);
  // Once expanded into warmup/repeats/cooldown, stay in the multi-step editor even if Warmup is turned off.
  const [isStructured, setIsStructured] = useState(() => !onlyStep(original));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmsLeaving, setConfirmsLeaving] = useState(false);
  const [replacing, setReplacing] = useState<{ title: string; canAddSecondRun: boolean } | null>(null);

  const isStrength = draft.workoutType === 'strength';
  const treadmill = draft.place === 'treadmill';
  const update = (next: WorkoutDraft) => {
    // "6 × 800 m" is only right for as long as the steps are, so it's named after them again.
    const isStale =
      next.title === original.title &&
      (next.workoutType !== draft.workoutType || stepsOf(next) !== stepsOf(draft)) &&
      isNamedAfterSteps(original, units);
    setDraft(isStale ? { ...next, title: '' } : next);
    setError(null);
    setConfirmsLeaving(false);
    setReplacing(null);
  };
  const stepsOf = ({ run, strength }: WorkoutDraft) => draftFingerprint({ ...draft, run, strength });
  const isUntouched = stepsOf(draft) === stepsOf(untouched);

  const chooseType = (workoutType: WorkoutType) => {
    if (lockType || workoutType === draft.workoutType) return;
    const next: WorkoutDraft = {
      ...draft,
      workoutType,
      targetHrZone: undefined,
      ...(workoutType === 'strength' ? { place: 'anywhere' } : {}),
    };
    // Steps the athlete has set stay.
    if (isUntouched && workoutType !== 'strength') {
      next.run = defaultRunSteps(workoutType, next.place === 'treadmill', units);
      setIsStructured(!onlyStep(next));
    }
    if (isUntouched) setUntouched(next);
    update(next);
  };
  const choosePlace = (place: WorkoutDraft['place']) => {
    const next = changePlace(draft, place, units);
    if (isUntouched) setUntouched(next);
    update(next);
  };

  const close = () => {
    if (saving) return;
    if (draftFingerprint(draft) === draftFingerprint(original) || confirmsLeaving) onClose();
    else setConfirmsLeaving(true);
  };
  /** Without an answer yet, asks first when it would replace a workout. */
  const submit = async (asSecondRun?: boolean) => {
    setError(null);
    setSaving(true);
    try {
      const made = fromDraft(draft, units);
      const replaced = asSecondRun === undefined ? replaces?.(made) : null;
      if (replaced) {
        setReplacing(replaced);
        setSaving(false);
        return;
      }
      await onSubmit(made, asSecondRun ?? false);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  const only = onlyStep(draft);
  const runStep = (fields: Parameters<typeof runStepDraft>[0]) => runStepDraft(fields, units, treadmill);

  return (
    <WorkoutDialog
      title={title}
      wide
      error={error}
      onClose={close}
      footer={
        confirmsLeaving ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-slop-ink">
            Discard your changes?
            <span className="flex gap-2">
              <button type="button" onClick={() => setConfirmsLeaving(false)} className={SECONDARY_BUTTON_CLASS}>
                Keep Editing
              </button>
              <button type="button" onClick={onClose} className={PRIMARY_BUTTON_CLASS}>
                Discard
              </button>
            </span>
          </div>
        ) : replacing ? (
          <ReplaceConfirmation
            question={`Replace “${replacing.title}”?`}
            busy={saving}
            canAddSecondRun={replacing.canAddSecondRun}
            onCancel={() => setReplacing(null)}
            onConfirm={(asSecondRun) => void submit(asSecondRun)}
          />
        ) : (
          <button type="button" disabled={saving} onClick={() => void submit()} className={`${PRIMARY_BUTTON_CLASS} w-full`}>
            {saving ? 'Saving...' : submitLabel}
          </button>
        )
      }
    >
      <div className="space-y-5">
        {!lockType && (
          <div>
            <p className={LABEL_CLASS}>Type</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {TEMPLATE_WORKOUT_TYPES.filter((type) => !runsOnly || type !== 'strength').map((type) => (
                <ChoiceChip key={type} selected={draft.workoutType === type} onClick={() => chooseType(type)}>
                  {WORKOUT_STYLES[type].label}
                </ChoiceChip>
              ))}
            </div>
          </div>
        )}

        {!isStrength && (
          <div>
            <p className={LABEL_CLASS}>Where</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {[
                { id: 'anywhere', name: 'Anywhere' },
                { id: 'treadmill', name: 'Treadmill' },
                { id: 'track', name: 'Track' },
                ...courses.filter((course) => !course.track),
              ].map(({ id, name }) => (
                <ChoiceChip key={id} selected={draft.place === id} onClick={() => choosePlace(id)}>
                  {name}
                </ChoiceChip>
              ))}
            </div>
          </div>
        )}

        {isStrength ? (
          <>
            <StepsEditor
              steps={draft.strength}
              onChange={(strength) => update({ ...draft, strength })}
              newPart={() => strengthStepDraft({ durationSeconds: 300 })}
              newWork={() => strengthStepDraft({ purpose: 'work', reps: '10' })}
              newRest={() => strengthStepDraft({ purpose: 'recovery', durationSeconds: 60 })}
              isRest={(step) => step.isRest}
              setRest={(isRest) => ({ isRest })}
              names={{ work: 'Exercise', rest: 'Rest' }}
              renderFields={(step, isPart, change) => <StrengthStepFields step={step} isPart={isPart} onChange={change} />}
            />
            <Field label="Saved in Apple Health as">
              <select
                value={draft.activity}
                onChange={(e) => update({ ...draft, activity: e.target.value as StrengthActivityType })}
                className={SELECT_CLASS}
              >
                {ACTIVITIES.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </>
        ) : !isStructured && only ? (
          <div>
            <RunStepFields
              step={only}
              units={units}
              zones={zones}
              treadmill={treadmill}
              onChange={(patch) =>
                update({
                  ...draft,
                  run: { ...draft.run, blocks: [{ ...draft.run.blocks[0], steps: [{ ...only, ...patch }] }] },
                })
              }
            />
            <button
              type="button"
              onClick={() => {
                setIsStructured(true);
                update({ ...draft, run: { ...draft.run, warmup: runStep({ durationSeconds: 600 }) } });
              }}
              className={`${QUIET_BUTTON_CLASS} mt-2`}
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              Add warmup, repeats or cooldown
            </button>
          </div>
        ) : (
          <StepsEditor
            steps={draft.run}
            onChange={(run) => update({ ...draft, run })}
            newPart={() => runStep({ durationSeconds: 600 })}
            newWork={() => runStep({ purpose: 'work', durationSeconds: 300 })}
            newRest={() => runStep({ purpose: 'recovery', durationSeconds: 120 })}
            isRest={(step) => step.isRecovery}
            setRest={(isRecovery) => ({ isRecovery })}
            names={{ work: 'Run', rest: 'Recovery' }}
            renderFields={(step, _isPart, change) => (
              <RunStepFields
                step={step}
                units={units}
                zones={zones}
                treadmill={treadmill}
                onChange={change}
              />
            )}
          />
        )}

        <div>
          <label htmlFor={nameId} className={LABEL_CLASS}>
            Name
          </label>
          <input
            id={nameId}
            type="text"
            value={draft.title}
            maxLength={TEMPLATE_LIMITS.title}
            placeholder={automaticTitle(draft, units)}
            onChange={(e) => update({ ...draft, title: e.target.value })}
            className={`${INPUT_CLASS} mt-1`}
          />
        </div>
      </div>
    </WorkoutDialog>
  );
}
