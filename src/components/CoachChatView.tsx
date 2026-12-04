import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Dumbbell,
  Flag,
  MessageCircle,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  CoachChatMessage,
  CoachMemory,
  CoachMemoryCategory,
  RaceEvent,
  WeeklyReportRecord,
} from '../../shared/types';
import { api } from '../lib/api';
import {
  formatDateTime,
  formatDistance,
  formatMinutes,
  formatShortDate,
  WORKOUT_STYLES,
} from '../lib/format';
import { normalizeStrengthAddon } from '../../shared/workoutUtils';
import {
  COACH_CHAT_LOADING_MESSAGES,
  useRotatingLoadingMessage,
} from '../lib/loadingMessages';
import { getThemePalette } from '../lib/themes';

interface CoachChatViewProps {
  report: WeeklyReportRecord | null;
  races: RaceEvent[];
  settings: AppSettings;
  isGenerating: boolean;
  onReportUpdated: (report: WeeklyReportRecord) => void;
  onRacesUpdated: (races: RaceEvent[]) => void;
  onToggleWorkout: (reportId: string, workoutId: string, completed: boolean) => void;
  onOpenDashboard: () => void;
  onOpenRaces: () => void;
  onGenerateReview: () => void;
}

const MEMORY_CATEGORY_META: Record<
  CoachMemoryCategory,
  { label: string; bg: string; text: string }
> = {
  injury: { label: 'Injury / Body', bg: 'bg-[#FFC2E2]', text: 'text-[#1E1B18]' },
  schedule: { label: 'Schedule', bg: 'bg-[#BAE6FD]', text: 'text-[#1E1B18]' },
  preference: { label: 'Preference', bg: 'bg-[#DDD6FE]', text: 'text-[#1E1B18]' },
  goal: { label: 'Goal', bg: 'bg-[#FFD84D]', text: 'text-[#1E1B18]' },
  general: { label: 'Note', bg: 'bg-[#C9F9DF]', text: 'text-[#1E1B18]' },
};

const STARTER_PROMPTS = [
  'My legs feel heavy today — can we dial back the rest of this week?',
  'I have a busy Friday and can’t run then. Can we shift my remaining workouts?',
  'I’m planning a Half Marathon — let’s add it to my calendar and set a goal time.',
  'Keep in mind my left calf gets tight on steep hills, so keep hills light.',
];

function formatRaceCountdown(dateIso: string, todayIso: string): string {
  const days = Math.round(
    (new Date(`${dateIso}T12:00:00Z`).getTime() - new Date(`${todayIso}T12:00:00Z`).getTime()) /
      86400_000
  );
  if (days < 0) return `${Math.abs(days)}d ago`;
  if (days === 0) return 'Race Day';
  if (days === 1) return 'Tomorrow';
  if (days <= 14) return `in ${days}d`;
  const weeks = Math.floor(days / 7);
  const rem = days % 7;
  return rem === 0 ? `in ${weeks}w` : `in ${weeks}w ${rem}d`;
}

function getTodayIsoInTimezone(timezone?: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function CoachChatView({
  report,
  races,
  settings,
  isGenerating,
  onReportUpdated,
  onRacesUpdated,
  onToggleWorkout,
  onOpenDashboard,
  onOpenRaces,
  onGenerateReview,
}: CoachChatViewProps) {
  const [messages, setMessages] = useState<CoachChatMessage[]>([]);
  const [memories, setMemories] = useState<CoachMemory[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [pendingUserText, setPendingUserText] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [recentlyAdjustedDates, setRecentlyAdjustedDates] = useState<Set<string>>(new Set());
  const [recentlyTouchedRaces, setRecentlyTouchedRaces] = useState<
    Map<string, 'added' | 'updated'>
  >(new Map());
  const [expandedWorkoutId, setExpandedWorkoutId] = useState<string | null>(null);

  // Manual memory form state
  const [showAddMemory, setShowAddMemory] = useState(false);
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [memoryContent, setMemoryContent] = useState('');
  const [memoryCategory, setMemoryCategory] = useState<CoachMemoryCategory>('general');
  const [savingMemory, setSavingMemory] = useState(false);

  const threadContainerRef = useRef<HTMLDivElement | null>(null);
  const hasInitialScrolledRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const onRacesUpdatedRef = useRef(onRacesUpdated);
  onRacesUpdatedRef.current = onRacesUpdated;

  const theme = getThemePalette(settings.themeColor);
  const units = settings.athlete.units;
  const { message: coachLoadingMessage, tick: coachLoadingTick } = useRotatingLoadingMessage(
    COACH_CHAT_LOADING_MESSAGES,
    Boolean(pendingUserText || sending),
    2800
  );
  const todayIso = useMemo(
    () => getTodayIsoInTimezone(settings.schedule.timezone),
    [settings.schedule.timezone]
  );

  const upcomingRaces = useMemo(
    () => races.filter((r) => r.date >= todayIso),
    [races, todayIso]
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getCoachChat()
      .then((res) => {
        if (!active) return;
        setMessages(res.messages);
        setMemories(res.memories);
        if (Array.isArray(res.races)) {
          onRacesUpdatedRef.current(res.races);
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (loading) return;
    const el = threadContainerRef.current;
    if (!el) return;
    if (!hasInitialScrolledRef.current) {
      el.scrollTop = el.scrollHeight;
      hasInitialScrolledRef.current = true;
      return;
    }
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [loading, messages.length, pendingUserText, sending]);

  const remainingCount = useMemo(() => {
    if (!report) return 0;
    return report.analysis.plan.filter((w) => !w.completed && w.date >= todayIso).length;
  }, [report, todayIso]);

  const weeklyTargetMinutes = useMemo(() => {
    if (!report) return 0;
    if (
      typeof report.analysis.nextWeekTargetMinutes === 'number' &&
      report.analysis.nextWeekTargetMinutes > 0
    ) {
      return report.analysis.nextWeekTargetMinutes;
    }
    return report.analysis.plan
      .filter((w) => !['rest', 'cross', 'strength'].includes(w.workoutType))
      .reduce((acc, w) => acc + (w.targetDurationMinutes || 0), 0);
  }, [report]);

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? draft).trim();
    if (!text || sending) return;

    setError(null);
    setSending(true);
    setPendingUserText(text);
    if (!textOverride) setDraft('');

    try {
      const res = await api.sendCoachMessage({
        message: text,
        reportId: report?.id,
        allowDemoFallback: true,
      });
      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
      setMemories(res.memories);
      if (Array.isArray(res.races)) {
        onRacesUpdated(res.races);
      }

      const addedRaces = res.assistantMessage.actions?.racesAdded ?? [];
      const updatedRaces = res.assistantMessage.actions?.racesUpdated ?? [];
      if (addedRaces.length > 0 || updatedRaces.length > 0) {
        const nextTouched = new Map<string, 'added' | 'updated'>();
        for (const r of addedRaces) nextTouched.set(r.id, 'added');
        for (const r of updatedRaces) nextTouched.set(r.id, 'updated');
        setRecentlyTouchedRaces(nextTouched);
      }

      if (res.updatedReport) {
        onReportUpdated(res.updatedReport);
        const adjusted = res.assistantMessage.actions?.updatedWorkouts ?? [];
        if (adjusted.length > 0) {
          setRecentlyAdjustedDates(new Set(adjusted.map((u) => u.date)));
          const firstUpdatedWorkout = res.updatedReport.analysis.plan.find(
            (w) => w.date === adjusted[0].date
          );
          if (firstUpdatedWorkout) {
            setExpandedWorkoutId(firstUpdatedWorkout.id);
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      if (!textOverride) setDraft(text);
    } finally {
      setSending(false);
      setPendingUserText(null);
      textareaRef.current?.focus();
    }
  };

  const handleClearChat = async () => {
    if (sending || messages.length === 0) return;
    try {
      await api.clearCoachChat();
      setMessages([]);
      setRecentlyAdjustedDates(new Set());
      setRecentlyTouchedRaces(new Map());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const resetMemoryForm = () => {
    setShowAddMemory(false);
    setEditingMemoryId(null);
    setMemoryContent('');
    setMemoryCategory('general');
  };

  const startEditMemory = (mem: CoachMemory) => {
    setEditingMemoryId(mem.id);
    setMemoryContent(mem.content);
    setMemoryCategory(mem.category);
    setShowAddMemory(true);
  };

  const handleSaveMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memoryContent.trim() || savingMemory) return;
    setSavingMemory(true);
    setError(null);
    try {
      const res = editingMemoryId
        ? await api.updateCoachMemory(editingMemoryId, {
            content: memoryContent.trim(),
            category: memoryCategory,
          })
        : await api.createCoachMemory({
            content: memoryContent.trim(),
            category: memoryCategory,
          });
      setMemories(res.memories);
      resetMemoryForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingMemory(false);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    try {
      const res = await api.deleteCoachMemory(id);
      setMemories(res.memories);
      if (editingMemoryId === id) resetMemoryForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const activeModelBadge =
    settings.aiProvider === 'antigravity_cli'
      ? settings.agyModel
      : settings.geminiModel;

  return (
    <div className="grid grid-cols-1 items-start gap-4 sm:gap-6 lg:grid-cols-12">
      {/* Main Chat Column */}
      <section className="slop-card flex h-[min(780px,calc(100dvh-10.5rem))] min-h-[420px] min-w-0 flex-col overflow-hidden rounded-2xl bg-white sm:min-h-[520px] sm:rounded-3xl lg:sticky lg:top-24 lg:col-span-7 xl:col-span-8">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b-2 border-[#1E1B18] bg-[#1E1B18] px-3 py-2 text-slop-canvas sm:gap-3 sm:px-5 sm:py-4">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
            <div className="h-8 w-8 shrink-0 overflow-hidden rounded-xl border-2 border-slop-highlight bg-slop-highlight sm:h-10 sm:w-10 sm:rounded-2xl">
              <img
                src={theme.mascotSrc}
                alt="SlopMiles Coach"
                className="h-full w-full scale-105 object-cover"
              />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
                <h2 className="shrink-0 font-display text-base leading-tight font-bold tracking-tight sm:text-lg">
                  Coach Chat
                </h2>
                <span
                  title={activeModelBadge}
                  className="inline-flex min-w-0 items-center gap-1 rounded-full border border-slop-highlight bg-slop-highlight/15 px-2 py-0.5 text-[10px] font-bold text-slop-highlight"
                >
                  <Sparkles className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">{activeModelBadge}</span>
                </span>
              </div>
              <p className="hidden text-[11px] font-medium text-stone-300 sm:block">
                Check in, adapt workouts, manage races, or share notes to remember
              </p>
            </div>
          </div>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleClearChat}
              disabled={sending}
              aria-label="Clear chat"
              title="Clear chat"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-stone-600 bg-stone-800 p-2 text-xs font-bold text-stone-200 transition hover:border-slop-highlight hover:text-white disabled:opacity-50 sm:px-3 sm:py-1.5"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Clear Chat</span>
            </button>
          )}
        </div>

        {/* Error notice */}
        {error && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b-2 border-[#1E1B18] bg-[#FFC2E2] px-4 py-2.5 text-xs font-bold text-[#1E1B18]">
            <span className="min-w-0 flex-1 break-words">{error}</span>
            <button type="button" onClick={() => setError(null)} className="shrink-0 underline">
              Dismiss
            </button>
          </div>
        )}

        {/* Message Thread */}
        <div
          ref={threadContainerRef}
          className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-slop-canvas/45 px-3.5 py-4 sm:px-5 sm:py-5"
        >
          {loading ? (
            <div className="flex h-64 items-center justify-center text-xs font-semibold text-stone-500">
              <RefreshCw className="mr-2 h-4 w-4 animate-spin text-slop-accent" />
              Loading conversation...
            </div>
          ) : messages.length === 0 && !pendingUserText ? (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <div className="slop-card-sm bg-slop-highlight-soft mb-4 flex h-14 w-14 -rotate-3 items-center justify-center rounded-2xl">
                <MessageCircle className="text-slop-accent h-7 w-7" />
              </div>
              <h3 className="font-display text-xl font-bold text-[#1E1B18]">
                Hey {settings.athlete.name || 'Runner'} — how are the legs feeling?
              </h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-stone-600">
                Tell me how training is going, if life threw a curveball at your schedule, or about
                upcoming races. I can{' '}
                <strong className="text-[#1E1B18]">adjust your remaining workouts this week</strong>,{' '}
                <strong className="text-[#1E1B18]">add or edit races on your calendar</strong>, and{' '}
                <strong className="text-[#1E1B18]">jot down notes in my coach notebook</strong> for
                future plans.
              </p>

              <div className="mt-5 grid w-full max-w-xl grid-cols-1 gap-2.5 sm:grid-cols-2">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void sendMessage(prompt)}
                    className="slop-card-sm min-w-0 break-words rounded-2xl bg-white p-3 text-left text-xs font-semibold text-[#1E1B18] transition hover:-translate-y-0.5 hover:bg-slop-highlight-soft"
                  >
                    “{prompt}”
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const updatedWorkouts = msg.actions?.updatedWorkouts ?? [];
                const racesAdded = msg.actions?.racesAdded ?? [];
                const racesUpdated = msg.actions?.racesUpdated ?? [];
                const memoriesAdded = msg.actions?.memoriesAdded ?? [];
                const memoriesRemoved = msg.actions?.memoriesRemoved ?? [];

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`min-w-0 max-w-[90%] break-words rounded-2xl border-2 border-[#1E1B18] px-4 py-3 text-sm leading-relaxed sm:max-w-[82%] ${
                        isUser
                          ? 'bg-slop-highlight-soft text-[#1E1B18] shadow-[3px_3px_0px_#1E1B18]'
                          : 'bg-white text-[#1E1B18] shadow-[3px_3px_0px_#1E1B18]'
                      }`}
                    >
                      <div className="whitespace-pre-wrap break-words">{msg.content}</div>

                      {/* Inline Action Cards for Assistant Turns */}
                      {!isUser && updatedWorkouts.length > 0 && (
                        <div className="mt-3 rounded-xl border-[1.5px] border-[#1E1B18] bg-[#C9F9DF] p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-display text-xs font-bold text-[#1E1B18]">
                              <Calendar className="h-3.5 w-3.5" />
                              Adjusted {updatedWorkouts.length}{' '}
                              {updatedWorkouts.length === 1 ? 'Workout' : 'Workouts'} This Week
                            </span>
                            <button
                              type="button"
                              onClick={onOpenDashboard}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#1E1B18] bg-white px-2 py-0.5 text-[11px] font-bold text-[#1E1B18] hover:bg-slop-highlight-soft"
                            >
                              Full Plan <ArrowRight className="h-3 w-3" />
                            </button>
                          </div>
                          <ul className="mt-2 space-y-1.5">
                            {updatedWorkouts.map((u) => {
                              const newStyle = WORKOUT_STYLES[u.newType] ?? WORKOUT_STYLES.easy;
                              return (
                                <li
                                  key={`${msg.id}-${u.date}`}
                                  className="rounded-lg border border-[#1E1B18]/40 bg-white/85 px-2.5 py-1.5"
                                >
                                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-[#1E1B18]">
                                    <span>
                                      {u.dayOfWeek} ({formatShortDate(u.date)})
                                    </span>
                                    <span className="text-stone-400">·</span>
                                    <span className="text-stone-500 line-through">
                                      {u.previousTitle}
                                    </span>
                                    <span>→</span>
                                    <span>{u.newTitle}</span>
                                    <span
                                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${newStyle.bg} ${newStyle.text} ${newStyle.border}`}
                                    >
                                      {newStyle.label}
                                      {u.newDurationMinutes > 0
                                        ? ` · ${u.newDurationMinutes}m`
                                        : ''}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-[11px] text-stone-700">
                                    {u.changeSummary}
                                  </p>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}

                      {!isUser && (racesAdded.length > 0 || racesUpdated.length > 0) && (
                        <div className="mt-2.5 rounded-xl border-[1.5px] border-[#1E1B18] bg-[#FFE0F0] p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-display text-xs font-bold text-[#1E1B18]">
                              <Flag className="h-3.5 w-3.5 text-slop-accent" />
                              {racesAdded.length > 0 && racesUpdated.length > 0
                                ? `Updated Race Calendar (${racesAdded.length} added, ${racesUpdated.length} edited)`
                                : racesAdded.length > 0
                                  ? `Added ${racesAdded.length} ${racesAdded.length === 1 ? 'Race' : 'Races'} to Calendar`
                                  : `Updated ${racesUpdated.length} ${racesUpdated.length === 1 ? 'Race' : 'Races'} on Calendar`}
                            </span>
                            <button
                              type="button"
                              onClick={onOpenRaces}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#1E1B18] bg-white px-2 py-0.5 text-[11px] font-bold text-[#1E1B18] hover:bg-slop-highlight-soft"
                            >
                              Race Calendar <ArrowRight className="h-3 w-3" />
                            </button>
                          </div>

                          <ul className="mt-2 space-y-1.5">
                            {racesAdded.map((r) => (
                              <li
                                key={`${msg.id}-race-add-${r.id}`}
                                className="rounded-lg border border-[#1E1B18]/40 bg-white/85 px-2.5 py-1.5"
                              >
                                <div className="flex flex-wrap items-center gap-1.5 font-bold text-[#1E1B18]">
                                  <span className="rounded-full border border-[#1E1B18] bg-[#C9F9DF] px-1.5 py-0.5 text-[10px] font-bold">
                                    Added
                                  </span>
                                  <span className="rounded-full border border-[#1E1B18] bg-slop-highlight px-2 py-0.5 text-[10px] font-bold">
                                    {r.distance}
                                  </span>
                                  <span className="break-words">{r.name}</span>
                                  <span className="font-mono-num text-[11px] text-stone-600">
                                    · {formatShortDate(r.date)}, {r.date.slice(0, 4)}
                                  </span>
                                </div>
                                {r.goalTime && (
                                  <div className="mt-1 text-[11px] font-bold text-slop-accent">
                                    Goal Time: <span className="font-mono-num">{r.goalTime}</span>
                                  </div>
                                )}
                                {r.notes && (
                                  <p className="mt-0.5 break-words text-[11px] text-stone-700">
                                    {r.notes}
                                  </p>
                                )}
                              </li>
                            ))}

                            {racesUpdated.map((r) => (
                              <li
                                key={`${msg.id}-race-upd-${r.id}`}
                                className="rounded-lg border border-[#1E1B18]/40 bg-white/85 px-2.5 py-1.5"
                              >
                                <div className="flex flex-wrap items-center gap-1.5 font-bold text-[#1E1B18]">
                                  <span className="rounded-full border border-[#1E1B18] bg-[#BAE6FD] px-1.5 py-0.5 text-[10px] font-bold">
                                    Edited
                                  </span>
                                  <span className="rounded-full border border-[#1E1B18] bg-slop-highlight px-2 py-0.5 text-[10px] font-bold">
                                    {r.distance}
                                  </span>
                                  {r.previousName !== r.name ? (
                                    <>
                                      <span className="text-stone-500 line-through">
                                        {r.previousName}
                                      </span>
                                      <span>→</span>
                                      <span className="break-words">{r.name}</span>
                                    </>
                                  ) : (
                                    <span className="break-words">{r.name}</span>
                                  )}
                                  <span className="font-mono-num text-[11px] text-stone-600">
                                    ·{' '}
                                    {r.previousDate !== r.date ? (
                                      <>
                                        <span className="line-through">
                                          {formatShortDate(r.previousDate)}
                                        </span>{' '}
                                        → {formatShortDate(r.date)}, {r.date.slice(0, 4)}
                                      </>
                                    ) : (
                                      `${formatShortDate(r.date)}, ${r.date.slice(0, 4)}`
                                    )}
                                  </span>
                                </div>
                                <p className="mt-0.5 break-words text-[11px] text-stone-700">
                                  {r.changeSummary}
                                </p>
                                {(r.goalTime || r.previousGoalTime !== r.goalTime) && (
                                  <div className="mt-1 text-[11px] font-bold text-slop-accent">
                                    Goal Time:{' '}
                                    <span className="font-mono-num">
                                      {r.goalTime ?? 'Cleared'}
                                    </span>
                                  </div>
                                )}
                                {r.notes && (
                                  <p className="mt-0.5 break-words text-[11px] text-stone-600">
                                    <span className="font-bold text-[#1E1B18]">Notes: </span>
                                    {r.notes}
                                  </p>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {!isUser && memoriesAdded.length > 0 && (
                        <div className="mt-2.5 rounded-xl border-[1.5px] border-[#1E1B18] bg-[#E9E2FF] p-3 text-xs">
                          <div className="flex items-center gap-1.5 font-display text-xs font-bold text-[#1E1B18]">
                            <BookOpen className="h-3.5 w-3.5 text-violet-700" />
                            Jotted Down in Coach&apos;s Notebook
                          </div>
                          <ul className="mt-1.5 space-y-1">
                            {memoriesAdded.map((mem) => {
                              const catMeta =
                                MEMORY_CATEGORY_META[mem.category] ?? MEMORY_CATEGORY_META.general;
                              return (
                                <li
                                  key={mem.id}
                                  className="flex items-start gap-2 rounded-lg border border-[#1E1B18]/30 bg-white/80 px-2.5 py-1.5"
                                >
                                  <span
                                    className={`mt-0.5 shrink-0 rounded-full border border-[#1E1B18] px-1.5 py-0.5 text-[10px] font-bold ${catMeta.bg} ${catMeta.text}`}
                                  >
                                    {catMeta.label}
                                  </span>
                                  <span className="min-w-0 break-words text-stone-800">{mem.content}</span>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}

                      {!isUser && memoriesRemoved.length > 0 && (
                        <div className="mt-2 rounded-xl border border-dashed border-[#1E1B18]/60 bg-stone-100 px-3 py-2 text-[11px] text-stone-600">
                          <span className="font-bold text-[#1E1B18]">Retired outdated note: </span>
                          {memoriesRemoved.map((r) => `“${r.content}”`).join(', ')}
                        </div>
                      )}
                    </div>

                    <div className="mt-1 flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 px-1 text-[10px] font-semibold text-stone-500">
                      <span>{isUser ? settings.athlete.name || 'You' : 'Coach'}</span>
                      <span>•</span>
                      <span>{formatDateTime(msg.createdAt)}</span>
                      {!isUser && msg.modelUsed && (
                        <>
                          <span>•</span>
                          <span className="break-all font-mono-num">{msg.modelUsed}</span>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Optimistic user message + coach typing indicator */}
              {pendingUserText && (
                <>
                  <div className="flex flex-col items-end">
                    <div className="min-w-0 max-w-[90%] break-words rounded-2xl border-2 border-[#1E1B18] bg-slop-highlight-soft px-4 py-3 text-sm leading-relaxed text-[#1E1B18] shadow-[3px_3px_0px_#1E1B18] sm:max-w-[82%]">
                      <div className="whitespace-pre-wrap break-words">{pendingUserText}</div>
                    </div>
                    <div className="mt-1 px-1 text-[10px] font-semibold text-stone-500">
                      {settings.athlete.name || 'You'} • sending...
                    </div>
                  </div>

                  <div className="flex flex-col items-start">
                    <div
                      role="status"
                      aria-live="polite"
                      className="inline-flex max-w-[90%] items-center gap-2.5 rounded-2xl border-2 border-[#1E1B18] bg-white px-3.5 py-2.5 text-xs font-bold text-stone-700 shadow-[3px_3px_0px_#1E1B18] sm:max-w-[82%] sm:px-4 sm:py-3"
                    >
                      <div className="slop-jog h-6 w-6 shrink-0 overflow-hidden rounded-lg border-[1.5px] border-[#1E1B18] bg-slop-highlight">
                        <img
                          src={theme.mascotSrc}
                          alt=""
                          aria-hidden="true"
                          className="h-full w-full scale-105 object-cover"
                        />
                      </div>
                      <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-slop-accent" />
                      <span key={coachLoadingTick} className="slop-msg-in min-w-0 break-words">
                        {coachLoadingMessage}
                      </span>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
          className="shrink-0 border-t-2 border-[#1E1B18] bg-white p-3 sm:p-4"
        >
          <div className="flex items-end gap-2 sm:gap-2.5">
            <textarea
              ref={textareaRef}
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
              disabled={sending}
              placeholder="Tell your coach how you're feeling, ask to tweak a workout, add or edit a race, or share a note..."
              className="min-w-0 flex-1 resize-none rounded-2xl border-2 border-[#1E1B18] bg-slop-canvas px-3 py-2 text-sm font-medium text-[#1E1B18] placeholder:text-stone-400 focus:bg-white focus:outline-none disabled:opacity-60 sm:px-3.5 sm:py-2.5"
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="slop-btn bg-slop-accent inline-flex h-11 shrink-0 items-center gap-1.5 rounded-2xl px-3.5 text-xs font-bold text-white disabled:opacity-50 sm:px-4"
            >
              {sending ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">{sending ? 'Sending' : 'Send'}</span>
            </button>
          </div>
          <p className="mt-2 hidden text-[11px] font-medium text-stone-500 sm:block">
            Press <kbd className="rounded border border-stone-300 bg-stone-100 px-1 py-0.5 font-mono-num text-[10px]">Enter</kbd> to send ·{' '}
            <kbd className="rounded border border-stone-300 bg-stone-100 px-1 py-0.5 font-mono-num text-[10px]">Shift+Enter</kbd> for new line · Only remaining uncompleted workouts are adjustable.
          </p>
        </form>
      </section>

      {/* Right Context Sidebar */}
      <div className="min-w-0 space-y-4 sm:space-y-6 lg:col-span-5 xl:col-span-4">
        {/* Remaining Workouts This Week */}
        <section className="slop-card min-w-0 rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                <Calendar className="h-3.5 w-3.5 shrink-0" />
                This Week&apos;s Plan
              </div>
              {report ? (
                <h3 className="mt-0.5 font-display text-lg font-bold text-[#1E1B18]">
                  {formatShortDate(report.planStartDate)} – {formatShortDate(report.planEndDate)}
                </h3>
              ) : (
                <h3 className="mt-0.5 font-display text-lg font-bold text-[#1E1B18]">
                  No Active Plan
                </h3>
              )}
            </div>
            {report && (
              <span className="shrink-0 rounded-full border-[1.5px] border-[#1E1B18] bg-slop-highlight px-2.5 py-0.5 font-mono-num text-[11px] font-bold text-[#1E1B18]">
                {remainingCount} left
              </span>
            )}
          </div>

          {!report ? (
            <div className="mt-3 rounded-2xl border-2 border-dashed border-stone-300 bg-slop-canvas p-4 text-center">
              <p className="text-xs font-medium text-stone-600">
                Generate a weekly review first so your coach has a plan to adjust.
              </p>
              <button
                type="button"
                onClick={onGenerateReview}
                disabled={isGenerating}
                className="slop-btn bg-slop-accent mt-3 inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white disabled:opacity-60"
              >
                {isGenerating ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {isGenerating ? 'Generating...' : 'Run Weekly Review'}
              </button>
            </div>
          ) : (
            <>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-stone-600">
                <span>
                  Target:{' '}
                  <strong className="font-mono-num text-[#1E1B18]">
                    {weeklyTargetMinutes} min ({formatMinutes(weeklyTargetMinutes)})
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={onOpenDashboard}
                  className="font-bold text-slop-accent hover:underline"
                >
                  Open Plan →
                </button>
              </div>

              <div className="mt-3 divide-y divide-dashed divide-stone-200">
                {report.analysis.plan.map((workout) => {
                  const style = WORKOUT_STYLES[workout.workoutType] ?? WORKOUT_STYLES.easy;
                  const isPast = workout.date < todayIso;
                  const isLocked = Boolean(workout.completed || isPast);
                  const isToday = workout.date === todayIso;
                  const isAdjusted = recentlyAdjustedDates.has(workout.date);
                  const isOpen = expandedWorkoutId === workout.id;
                  const strengthAddon = normalizeStrengthAddon(workout.strengthAddon);

                  return (
                    <div
                      key={workout.id}
                      className={`py-2.5 ${isLocked ? 'opacity-55' : ''}`}
                    >
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            onToggleWorkout(report.id, workout.id, !workout.completed)
                          }
                          aria-label={`Mark ${workout.title} complete`}
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-lg border-[1.5px] border-[#1E1B18] transition ${
                            workout.completed
                              ? 'bg-[#7CF2B8] text-[#1E1B18]'
                              : 'bg-white text-transparent hover:bg-slop-highlight-soft'
                          }`}
                        >
                          <Check className="h-3 w-3 stroke-[3]" />
                        </button>

                        <button
                          type="button"
                          onClick={() => setExpandedWorkoutId(isOpen ? null : workout.id)}
                          className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono-num text-[11px] font-bold text-stone-500">
                                {workout.dayOfWeek.slice(0, 3)} {formatShortDate(workout.date)}
                              </span>
                              {isToday && (
                                <span className="rounded-full bg-slop-accent px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">
                                  Today
                                </span>
                              )}
                              {isAdjusted && (
                                <span className="rounded-full border border-[#1E1B18] bg-slop-highlight px-1.5 py-0.5 text-[9px] font-bold uppercase text-[#1E1B18]">
                                  Updated
                                </span>
                              )}
                            </div>
                            <div
                              className={`truncate text-xs font-bold text-[#1E1B18] ${
                                workout.completed ? 'line-through' : ''
                              }`}
                            >
                              {workout.title}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${style.bg} ${style.text} ${style.border}`}
                            >
                              {workout.targetDurationMinutes > 0
                                ? `${workout.targetDurationMinutes}m`
                                : 'Rest'}
                            </span>
                            {isOpen ? (
                              <ChevronUp className="h-3.5 w-3.5 text-stone-500" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 text-stone-500" />
                            )}
                          </div>
                        </button>
                      </div>

                      {isOpen && (
                        <div className="mt-2 space-y-1.5 break-words rounded-xl border-[1.5px] border-[#1E1B18] bg-slop-canvas p-3 text-[11px] sm:ml-7">
                          <div className="flex flex-wrap items-center gap-1.5 font-mono-num font-bold text-[#1E1B18]">
                            <span>{style.label}</span>
                            {workout.targetDistanceKm > 0 && (
                              <span>· ~{formatDistance(workout.targetDistanceKm, units)}</span>
                            )}
                            <span>· {workout.targetPaceDescription}</span>
                          </div>
                          <div className="text-stone-600">{workout.targetHrZone}</div>
                          <div>
                            <span className="font-bold text-slop-accent">Main: </span>
                            <span className="text-[#1E1B18]">{workout.mainSet}</span>
                          </div>
                          {strengthAddon && (
                            <div className="flex items-start gap-1 text-violet-900">
                              <Dumbbell className="mt-0.5 h-3 w-3 shrink-0" />
                              <span>{strengthAddon}</span>
                            </div>
                          )}
                          <div className="border-t border-dashed border-stone-300 pt-1.5 text-stone-600">
                            <span className="font-bold text-[#1E1B18]">Why: </span>
                            {workout.rationale}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>

        {/* Upcoming Races on Calendar */}
        <section className="slop-card min-w-0 rounded-2xl bg-white p-4 sm:rounded-3xl sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slop-accent">
                <Flag className="h-3.5 w-3.5 shrink-0" />
                Race Calendar
              </div>
              <h3 className="mt-0.5 font-display text-lg font-bold text-[#1E1B18]">
                Upcoming Races ({upcomingRaces.length})
              </h3>
            </div>
            <button
              type="button"
              onClick={onOpenRaces}
              className="font-bold text-xs text-slop-accent hover:underline"
            >
              Open Calendar →
            </button>
          </div>

          {upcomingRaces.length === 0 ? (
            <div className="mt-3 rounded-2xl border-2 border-dashed border-stone-300 bg-slop-canvas p-3.5 text-center text-xs font-medium text-stone-500">
              No upcoming races scheduled. Tell your coach about a race (with date &amp; goal time)
              to add it straight to your calendar.
            </div>
          ) : (
            <div className="mt-3 space-y-2.5">
              {upcomingRaces.slice(0, 5).map((race) => {
                const touchedState = recentlyTouchedRaces.get(race.id);
                return (
                  <div
                    key={race.id}
                    className={`slop-card-sm rounded-2xl p-3 text-xs ${
                      touchedState ? 'bg-[#FFE0F0]/55' : 'bg-slop-canvas'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full border border-[#1E1B18] bg-slop-highlight px-2 py-0.5 text-[10px] font-bold text-[#1E1B18]">
                          {race.distance}
                        </span>
                        <span className="rounded-full border border-[#1E1B18] bg-[#C9F9DF] px-2 py-0.5 font-mono-num text-[10px] font-bold text-[#1E1B18]">
                          {formatRaceCountdown(race.date, todayIso)}
                        </span>
                        {touchedState && (
                          <span className="rounded-full border border-[#1E1B18] bg-white px-1.5 py-0.5 text-[9px] font-bold uppercase text-[#1E1B18]">
                            {touchedState === 'added' ? 'Added' : 'Updated'}
                          </span>
                        )}
                      </div>
                      <span className="font-mono-num text-[11px] font-bold text-stone-600">
                        {formatShortDate(race.date)}, {race.date.slice(0, 4)}
                      </span>
                    </div>

                    <div className="mt-1.5 break-words font-display text-sm font-bold text-[#1E1B18]">
                      {race.name}
                    </div>

                    {race.goalTime && (
                      <div className="mt-0.5 text-[11px] font-bold text-slop-accent">
                        Goal: <span className="font-mono-num">{race.goalTime}</span>
                      </div>
                    )}

                    {race.notes && (
                      <p className="mt-1 break-words text-[11px] leading-relaxed text-stone-700">
                        {race.notes}
                      </p>
                    )}
                  </div>
                );
              })}
              {upcomingRaces.length > 5 && (
                <button
                  type="button"
                  onClick={onOpenRaces}
                  className="w-full rounded-xl border border-dashed border-stone-300 py-1.5 text-[11px] font-bold text-stone-600 hover:bg-slop-canvas hover:text-[#1E1B18]"
                >
                  View all {upcomingRaces.length} upcoming races →
                </button>
              )}
            </div>
          )}
        </section>

        {/* Coach's Notebook / Memories */}
        <section className="slop-card min-w-0 rounded-2xl bg-slop-canvas p-4 sm:rounded-3xl sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-violet-700">
                <BookOpen className="h-3.5 w-3.5 shrink-0" />
                Coach&apos;s Notebook
              </div>
              <h3 className="mt-0.5 font-display text-lg font-bold text-[#1E1B18]">
                Saved Memories ({memories.length})
              </h3>
            </div>
            <button
              type="button"
              onClick={() => {
                if (showAddMemory) {
                  resetMemoryForm();
                } else {
                  setEditingMemoryId(null);
                  setMemoryContent('');
                  setMemoryCategory('general');
                  setShowAddMemory(true);
                }
              }}
              className="slop-btn inline-flex shrink-0 items-center gap-1 rounded-xl bg-white px-2.5 py-1.5 text-xs font-bold text-[#1E1B18] hover:bg-slop-highlight-soft"
            >
              {showAddMemory ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {showAddMemory ? 'Cancel' : 'Add Note'}
            </button>
          </div>

          <p className="mt-1 text-[11px] font-medium text-stone-600">
            Notes your coach jots down from chats (or that you add here) automatically carry into
            future chats and weekly plans.
          </p>

          {showAddMemory && (
            <form
              onSubmit={handleSaveMemory}
              className="mt-3 space-y-2.5 rounded-2xl border-2 border-[#1E1B18] bg-white p-3.5"
            >
              <div className="flex flex-wrap gap-1">
                {(Object.keys(MEMORY_CATEGORY_META) as CoachMemoryCategory[]).map((cat) => {
                  const meta = MEMORY_CATEGORY_META[cat];
                  const active = memoryCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setMemoryCategory(cat)}
                      className={`rounded-full border-[1.5px] border-[#1E1B18] px-2 py-0.5 text-[10px] font-bold transition ${
                        active ? `${meta.bg} ${meta.text}` : 'bg-stone-50 text-stone-600 hover:bg-stone-100'
                      }`}
                    >
                      {meta.label}
                    </button>
                  );
                })}
              </div>

              <textarea
                rows={2}
                required
                value={memoryContent}
                onChange={(e) => setMemoryContent(e.target.value)}
                placeholder="e.g. Tuesdays are busy workdays — keep runs under 35 min."
                className="w-full rounded-xl border-[1.5px] border-[#1E1B18] bg-slop-canvas px-3 py-2 text-xs font-medium text-[#1E1B18] focus:bg-white focus:outline-none"
              />

              <button
                type="submit"
                disabled={savingMemory || !memoryContent.trim()}
                className="slop-btn bg-slop-accent inline-flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                {savingMemory
                  ? 'Saving...'
                  : editingMemoryId
                    ? 'Update Memory'
                    : 'Save to Notebook'}
              </button>
            </form>
          )}

          <div className="mt-3 space-y-2.5">
            {memories.length === 0 ? (
              <div className="rounded-2xl border-2 border-dashed border-stone-300 bg-white/70 p-4 text-center text-xs font-medium text-stone-500">
                No notes saved yet. Mention an injury, travel date, or preference in chat and your
                coach will jot it down here.
              </div>
            ) : (
              memories.map((mem) => {
                const catMeta =
                  MEMORY_CATEGORY_META[mem.category] ?? MEMORY_CATEGORY_META.general;
                return (
                  <div
                    key={mem.id}
                    className="slop-card-sm rounded-2xl bg-white p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-full border border-[#1E1B18] px-2 py-0.5 text-[10px] font-bold ${catMeta.bg} ${catMeta.text}`}
                        >
                          {catMeta.label}
                        </span>
                        <span className="font-mono-num text-[10px] font-semibold text-stone-400">
                          {mem.source === 'coach_chat' ? 'Coach' : 'You'} ·{' '}
                          {formatShortDate(mem.updatedAt)}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => startEditMemory(mem)}
                          aria-label="Edit memory"
                          className="rounded-lg p-1 text-stone-500 transition hover:bg-slop-highlight-soft hover:text-[#1E1B18]"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteMemory(mem.id)}
                          aria-label="Delete memory"
                          className="rounded-lg p-1 text-stone-500 transition hover:bg-[#FFC2E2] hover:text-[#1E1B18]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <p className="mt-1.5 break-words leading-relaxed font-medium text-[#1E1B18]">
                      {mem.content}
                    </p>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
