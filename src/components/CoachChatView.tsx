import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  ArrowUp,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  Flag,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AiModelInfo,
  AiProviderMode,
  AppSettings,
  CoachChatMessage,
  CoachChatSession,
  CoachMemory,
  CoachMemoryCategory,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  PlannedWorkout,
  RaceEvent,
  WeeklyReportRecord,
} from '../../shared/types';
import { CHAT_SESSION_INACTIVITY_MS, resolveDefaultChatSession } from '../../shared/chatSessions';
import { computeEffectiveRunValues } from '../../shared/runCorrections';
import { api } from '../lib/api';
import { getScrollBehavior, supportsAnchorPositionArea } from '../lib/browser';
import {
  applyInitialCoachChatLoad,
  clearCoachDraft,
  loadCoachDraft,
  resolveInitialCoachSessionRequest,
  saveCoachDraft,
  type CoachDraftSessionTarget,
  type CoachDraftState,
} from '../lib/coachDraft';
import {
  formatDateTime,
  formatDistance,
  formatDistanceFromMeters,
  formatDuration,
  formatElevation,
  formatPace,
  formatShortDate,
  WORKOUT_STYLES,
} from '../lib/format';
import {
  hasSeparateStrengthAddon,
  canManuallyCompleteWorkout,
  withRestDayCompletion,
  isStrengthTrainingCompleted,
  isWorkoutCompleted,
  isWorkoutTitleCrossedOff,
  normalizeStrengthAddon,
} from '../../shared/workoutUtils';
import { getSessionRuns } from '../../shared/workoutSession';
import {
  COACH_CHAT_LOADING_MESSAGES,
  useRotatingLoadingMessage,
} from '../lib/loadingMessages';
import {
  formatReasoningEffortLabel,
  getAvailableEffortLevels,
  getDefaultModelOptionLabel,
  getModelSelectionSettingsPatch,
  getProviderModelSlot,
} from '../lib/models';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import { useProviderModels } from '../lib/useProviderModels';
import { CoachProposalCard } from './CoachProposalCard';
import { MarkdownContent } from './MarkdownContent';
import { MascotImage } from './MascotImage';
import { FieldNotesIcon } from './NavIcons';

interface CoachChatViewProps {
  todayIso: string;
  report: WeeklyReportRecord | null;
  races: RaceEvent[];
  settings: AppSettings;
  isGenerating: boolean;
  onSettingsUpdated: (next: AppSettings) => void;
  onReportUpdated: (report: WeeklyReportRecord) => void;
  onRoadmapUpdated?: (roadmap: MacrocycleRoadmap) => void;
  onRacesUpdated: (races: RaceEvent[]) => void;
  onLiveSyncUpdated?: (liveSync: LiveRunsSyncState | null) => void;
  onAutoAmendmentStarted?: () => void;
  onToggleWorkout: (reportId: string, workoutId: string, completed: boolean) => void;
  onToggleStrength: (reportId: string, workoutId: string, strengthCompleted: boolean) => void;
  onOpenDashboard: () => void;
  onOpenRunDate?: (dateIso: string) => void;
  onOpenReviews?: () => void;
  onOpenAssessment?: (assessmentId?: string) => void;
  onOpenRaces: () => void;
  onGenerateReview: () => void;
}

const sessionRunNames = (workout: PlannedWorkout) =>
  getSessionRuns(workout)
    .map((run) => run.name)
    .join(' + ');

const MEMORY_CATEGORY_META: Record<
  CoachMemoryCategory,
  { label: string; spine: string; badgeClass: string }
> = {
  injury: {
    label: 'Body',
    spine: '#E11D48',
    badgeClass: 'bg-rose-50 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300',
  },
  schedule: {
    label: 'Schedule',
    spine: '#0284C7',
    badgeClass: 'bg-sky-50 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300',
  },
  goal: {
    label: 'Goal',
    spine: '#D97706',
    badgeClass: 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  },
  preference: {
    label: 'Pref',
    spine: '#7C3AED',
    badgeClass: 'bg-violet-50 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300',
  },
  general: {
    label: 'Note',
    spine: '#059669',
    badgeClass: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300',
  },
};

const MEMORY_CATEGORY_ORDER: CoachMemoryCategory[] = [
  'injury',
  'schedule',
  'goal',
  'preference',
  'general',
];

type SidebarAccordionSection = 'sessions' | 'notes' | 'week';

/** Marks the history entry of a conversation opened over the phone session list. */
const THREAD_HISTORY_KEY = 'slopChatThread';

function historyStateObject(): Record<string, unknown> {
  const state: unknown = window.history.state;
  return state && typeof state === 'object' ? (state as Record<string, unknown>) : {};
}

function isThreadHistoryEntry(): boolean {
  return historyStateObject()[THREAD_HISTORY_KEY] === true;
}

const CHAT_STARTER_PROMPTS = [
  'How should I approach this week?',
  'My legs feel heavy today. Should I adjust?',
  "I can't run tomorrow. Can we move the workout?",
  'What pace should my easy runs be?',
] as const;

export function CoachChatView({
  todayIso,
  report,
  races,
  settings,
  isGenerating,
  onSettingsUpdated,
  onReportUpdated,
  onRoadmapUpdated,
  onRacesUpdated,
  onLiveSyncUpdated,
  onAutoAmendmentStarted,
  onToggleWorkout,
  onToggleStrength,
  onOpenDashboard,
  onOpenRunDate,
  onOpenReviews,
  onOpenAssessment,
  onOpenRaces,
  onGenerateReview,
}: CoachChatViewProps) {
  const modelPopoverId = useId();
  const composerInputId = useId();
  const newMemoryInputId = useId();
  const editMemoryInputId = useId();
  const desktopSidebarId = useId();
  const mobileDrawerId = useId();

  const [initialDraft] = useState<CoachDraftState>(() => loadCoachDraft());
  const [sessions, setSessions] = useState<CoachChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<CoachChatMessage[]>([]);
  const [memories, setMemories] = useState<CoachMemory[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingSession, setLoadingSession] = useState(false);
  const [sending, setSending] = useState(false);
  const [pendingUserText, setPendingUserText] = useState<string | null>(null);
  const [draft, setDraft] = useState(initialDraft.text);
  const [error, setError] = useState<string | null>(null);
  const [savingModel, setSavingModel] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [highlightedModelIdx, setHighlightedModelIdx] = useState(0);
  const [isDesktopViewport, setIsDesktopViewport] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );
  // Below `lg` the chat opens on the session list; a conversation is pushed on top of it.
  // A draft saved against a conversation reopens that conversation instead.
  const [mobileView, setMobileView] = useState<'list' | 'thread'>(() =>
    resolveInitialCoachSessionRequest(initialDraft) ? 'thread' : 'list'
  );
  const showMobileList = !isDesktopViewport && mobileView === 'list';
  const showMobileThread = !isDesktopViewport && mobileView === 'thread';

  // Push-over sidebar state (accordion: Sessions, Field Notes, Remaining This Week)
  // Desktop opens with the Sessions & Notes panel showing; phones have the list as their page.
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : false
  );
  const [activeAccordion, setActiveAccordion] = useState<SidebarAccordionSection | null>(
    'sessions'
  );
  const [sessionTab, setSessionTab] = useState<'active' | 'archived'>('active');
  const [archivingSessionId, setArchivingSessionId] = useState<string | null>(null);
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);
  const [memoryFilter, setMemoryFilter] = useState<'all' | CoachMemoryCategory>('all');
  const [newMemoryText, setNewMemoryText] = useState('');
  const [newMemoryCat, setNewMemoryCat] = useState<CoachMemoryCategory>('general');
  const [savingNewMemory, setSavingNewMemory] = useState(false);
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editingMemoryText, setEditingMemoryText] = useState('');
  const [editingMemoryCat, setEditingMemoryCat] = useState<CoachMemoryCategory>('general');
  const [savingEditMemory, setSavingEditMemory] = useState(false);

  const [expandedWorkoutId, setExpandedWorkoutId] = useState<string | null>(null);
  const [recentlyAdjustedDates, setRecentlyAdjustedDates] = useState<Set<string>>(new Set());
  const [decidingMessageId, setDecidingMessageId] = useState<string | null>(null);

  const threadContainerRef = useRef<HTMLDivElement | null>(null);
  const hasInitialScrolledRef = useRef(false);
  const sessionRequestIdRef = useRef(0);
  const sessionFocusTimeRef = useRef<number | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // On phones the list's "new chat" box and an open conversation keep separate drafts.
  const listDraftRef = useRef('');
  const threadDraftRef = useRef<{ sessionId: string | null; text: string } | null>(null);
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const mobileViewRef = useRef(mobileView);
  mobileViewRef.current = mobileView;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const modelTriggerRef = useRef<HTMLButtonElement | null>(null);
  const modelPopoverRef = useRef<HTMLDivElement | null>(null);
  const modelOptionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const mobileDrawerRef = useRef<HTMLDialogElement | null>(null);
  const onRacesUpdatedRef = useRef(onRacesUpdated);
  onRacesUpdatedRef.current = onRacesUpdated;

  const resolvedMode = useResolvedThemeMode();
  const theme = getThemePalette(settings.themeColor, resolvedMode);
  const units = settings.athlete.units;
  const { message: coachLoadingMessage, tick: coachLoadingTick } = useRotatingLoadingMessage(
    COACH_CHAT_LOADING_MESSAGES,
    Boolean(pendingUserText || sending),
    2800
  );

  const upcomingRacesCount = useMemo(
    () => races.filter((r) => r.date >= todayIso).length,
    [races, todayIso]
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    const requestedSessionId = resolveInitialCoachSessionRequest(initialDraft);
    api
      .getCoachChat(requestedSessionId)
      .then((res) => {
        if (!active) return;
        const resolved = applyInitialCoachChatLoad(initialDraft, draftRef.current, res);
        sessionFocusTimeRef.current = resolved.focusTimeMs;
        setSessions(res.sessions);
        setActiveSessionId(resolved.activeSessionId);
        setMessages(resolved.messages);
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
  }, [initialDraft]);

  // The server writes a long reply's list summary (and sometimes the title) after the reply:
  // reload the list until it has. It always finishes or gives up within a couple of minutes.
  const summaryPending = sessions.some((s) => s.summaryPending);
  useEffect(() => {
    if (!summaryPending || sending) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .getCoachChat()
        .then((res) => {
          if (!cancelled) setSessions(res.sessions);
        })
        .catch(() => undefined);
    }, 4_000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [summaryPending, sessions, sending]);

  useEffect(() => {
    if (sending) return;
    if (draft.length === 0) {
      clearCoachDraft();
      return;
    }
    const sessionTarget: CoachDraftSessionTarget = loading
      ? initialDraft.sessionTarget
      : activeSessionId && !showMobileList
        ? { kind: 'session', sessionId: activeSessionId }
        : { kind: 'new' };
    saveCoachDraft({ text: draft, sessionTarget });
  }, [draft, activeSessionId, loading, sending, initialDraft, showMobileList]);

  useLayoutEffect(() => {
    if (loading || loadingSession) return;
    const el = threadContainerRef.current;
    if (!el) return;
    if (!hasInitialScrolledRef.current) {
      el.scrollTop = el.scrollHeight;
      hasInitialScrolledRef.current = true;
      return;
    }
    el.scrollTo({ top: el.scrollHeight, behavior: getScrollBehavior() });
  }, [loading, loadingSession, messages.length, pendingUserText, sending, showMobileList]);

  const activeSessions = useMemo(
    () => sessions.filter((s) => !s.archivedAt),
    [sessions]
  );

  const archivedSessions = useMemo(
    () => sessions.filter((s) => Boolean(s.archivedAt)),
    [sessions]
  );

  const visibleSessions = sessionTab === 'archived' ? archivedSessions : activeSessions;

  const activeSession = useMemo(
    () => (activeSessionId ? sessions.find((s) => s.id === activeSessionId) ?? null : null),
    [sessions, activeSessionId]
  );

  useEffect(() => {
    if (sessionTab === 'archived' && archivedSessions.length === 0) {
      setSessionTab('active');
    }
  }, [sessionTab, archivedSessions.length]);

  useEffect(() => {
    if (!activeSessionId || loading || loadingSession || sending || decidingMessageId) return;

    const checkInactivity = () => {
      if (draftRef.current.trim().length > 0) return;
      const currentSession = sessionsRef.current.find((s) => s.id === activeSessionId);
      if (!currentSession) return;
      const updatedMs = new Date(currentSession.updatedAt).getTime();
      const lastActivityMs = Math.max(
        Number.isFinite(updatedMs) ? updatedMs : 0,
        sessionFocusTimeRef.current ?? 0
      );
      if (Date.now() - lastActivityMs >= CHAT_SESSION_INACTIVITY_MS) {
        sessionRequestIdRef.current += 1;
        sessionFocusTimeRef.current = null;
        setActiveSessionId(null);
        setMessages([]);
        setRecentlyAdjustedDates(new Set());
        hasInitialScrolledRef.current = false;
        // On phones a stale conversation goes back to the list rather than going blank.
        if (mobileViewRef.current === 'thread' && window.innerWidth < 1024) {
          handleBackToList();
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkInactivity();
      }
    };

    const intervalId = window.setInterval(checkInactivity, 60_000);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', checkInactivity);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', checkInactivity);
    };
  }, [activeSessionId, loading, loadingSession, sending, decidingMessageId]);

  const adjustableWorkouts = useMemo(() => {
    if (!report) return [];
    return report.analysis.plan
      .map((w) => withRestDayCompletion(w, todayIso))
      .filter((w) => !isWorkoutCompleted(w) && w.date >= todayIso);
  }, [report, todayIso]);

  const visibleMemories = useMemo(() => {
    if (memoryFilter === 'all') return memories;
    return memories.filter((m) => m.category === memoryFilter);
  }, [memories, memoryFilter]);

  const sendMessage = async (targetSessionId: string | null = activeSessionId) => {
    const text = draft.trim();
    if (!text || sending || loading || (loadingSession && targetSessionId !== null)) return;

    setError(null);
    setSending(true);
    setPendingUserText(text);
    setDraft('');
    clearCoachDraft();

    try {
      const res = await api.sendCoachMessage({
        message: text,
        sessionId: targetSessionId ?? undefined,
        reportId: report?.id,
      });
      sessionFocusTimeRef.current = null;
      setActiveSessionId(res.session.id);
      setSessions(res.sessions);
      const superseded = new Map((res.supersededMessages ?? []).map((m) => [m.id, m]));
      setMessages((prev) => [
        ...prev.map((m) => superseded.get(m.id) ?? m),
        res.userMessage,
        res.assistantMessage,
      ]);
      setMemories(res.memories);
      if (Array.isArray(res.races)) {
        onRacesUpdated(res.races);
      }
      if (res.updatedReport) {
        onReportUpdated(res.updatedReport);
      }
      if (res.currentVdot !== undefined) {
        onSettingsUpdated({ ...settings, currentVdot: res.currentVdot });
      }
      if (
        (res.assistantMessage.actions?.runNotesAdded?.length ?? 0) > 0 ||
        (res.assistantMessage.actions?.runNotesUpdated?.length ?? 0) > 0
      ) {
        onLiveSyncUpdated?.(res.liveSync ?? null);
      }
    } catch (err) {
      saveCoachDraft({
        text,
        sessionTarget: targetSessionId
          ? { kind: 'session', sessionId: targetSessionId }
          : { kind: 'new' },
      });
      setError(err instanceof Error ? err.message : String(err));
      setDraft(text);
    } finally {
      setSending(false);
      setPendingUserText(null);
      textareaRef.current?.focus();
    }
  };

  const resetToNewSession = () => {
    sessionRequestIdRef.current += 1;
    sessionFocusTimeRef.current = null;
    setError(null);
    setLoadingSession(false);
    setSessionTab('active');
    setActiveSessionId(null);
    setMessages([]);
    setRecentlyAdjustedDates(new Set());
    hasInitialScrolledRef.current = false;
  };

  const handleStartNewSession = () => {
    if (sending) return;
    resetToNewSession();
    if (window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
    textareaRef.current?.focus();
  };

  // ---- Phone navigation: session list ⇄ conversation ----
  // Opening a conversation adds a history entry, so the browser's back gesture returns to the list.

  const showListView = () => {
    if (mobileViewRef.current !== 'thread') return;
    threadDraftRef.current = { sessionId: activeSessionIdRef.current, text: draftRef.current };
    setDraft(listDraftRef.current);
    setMobileView('list');
  };

  /** Pushes the conversation for `sessionId` (null: a new one) over the list. */
  const showThreadView = (sessionId: string | null, options?: { listDraftSent?: boolean }) => {
    if (window.innerWidth >= 1024) return;
    if (mobileViewRef.current === 'list') {
      listDraftRef.current = options?.listDraftSent ? '' : draftRef.current;
      const saved = threadDraftRef.current;
      setDraft(!options?.listDraftSent && saved?.sessionId === sessionId ? saved.text : '');
    }
    hasInitialScrolledRef.current = false;
    setMobileView('thread');
    if (!isThreadHistoryEntry()) {
      window.history.pushState({ ...historyStateObject(), [THREAD_HISTORY_KEY]: true }, '');
    }
  };

  const handleBackToList = () => {
    if (isThreadHistoryEntry()) {
      window.history.back();
    } else {
      showListView();
    }
  };

  useEffect(() => {
    const handlePopState = () => {
      if (!isThreadHistoryEntry()) showListView();
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
    // Registered once: showListView only reads refs and state setters.
  }, []);

  // Keep the history entry in step with the view the chat opened on: a reload or a return from
  // another tab lands on the list, and a restored conversation draft opens over it.
  useEffect(() => {
    if (mobileViewRef.current === 'list' && isThreadHistoryEntry()) {
      const { [THREAD_HISTORY_KEY]: _thread, ...rest } = historyStateObject();
      window.history.replaceState(rest, '');
    } else if (
      mobileViewRef.current === 'thread' &&
      window.innerWidth < 1024 &&
      !isThreadHistoryEntry()
    ) {
      window.history.pushState({ ...historyStateObject(), [THREAD_HISTORY_KEY]: true }, '');
    }
  }, []);

  const sendFromList = () => {
    if (!draft.trim() || sending || loading) return;
    resetToNewSession();
    void sendMessage(null);
    showThreadView(null, { listDraftSent: true });
  };

  const handleSelectSession = async (sessionId: string) => {
    if (sending || sessionId === activeSessionId) {
      if (window.innerWidth < 1024) setSidebarOpen(false);
      if (sessionId === activeSessionId) showThreadView(sessionId);
      return;
    }
    showThreadView(sessionId);
    const requestId = ++sessionRequestIdRef.current;
    sessionFocusTimeRef.current = Date.now();
    setError(null);
    setLoadingSession(true);
    setActiveSessionId(sessionId);
    hasInitialScrolledRef.current = false;
    try {
      const res = await api.getCoachChat(sessionId);
      if (requestId !== sessionRequestIdRef.current) return;
      setSessions(res.sessions);
      setActiveSessionId(res.activeSessionId);
      setMessages(res.messages);
      setMemories(res.memories);
      setRecentlyAdjustedDates(new Set());
      if (window.innerWidth < 1024) {
        setSidebarOpen(false);
      }
    } catch (err) {
      if (requestId !== sessionRequestIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestId === sessionRequestIdRef.current) {
        setLoadingSession(false);
      }
    }
  };

  const handleArchiveSession = async (sessionId: string, archived: boolean) => {
    if (sending || archivingSessionId || deletingSessionId) return;
    const requestId = ++sessionRequestIdRef.current;
    setError(null);
    setArchivingSessionId(sessionId);
    try {
      const res = await api.updateCoachSession(sessionId, { archived });
      if (requestId !== sessionRequestIdRef.current) return;
      setSessions(res.sessions);
      if (archived && activeSessionId === sessionId) {
        sessionFocusTimeRef.current = null;
        setActiveSessionId(null);
        setMessages([]);
        setRecentlyAdjustedDates(new Set());
        hasInitialScrolledRef.current = false;
        if (mobileViewRef.current === 'thread' && window.innerWidth < 1024) {
          handleBackToList();
        }
      }
    } catch (err) {
      if (requestId !== sessionRequestIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setArchivingSessionId(null);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (sending || deletingSessionId || archivingSessionId) return;
    const requestId = ++sessionRequestIdRef.current;
    setError(null);
    setDeletingSessionId(sessionId);
    try {
      const res = await api.deleteCoachSession(sessionId);
      if (requestId !== sessionRequestIdRef.current) return;
      setSessions(res.sessions);
      if (activeSessionId === sessionId) {
        sessionFocusTimeRef.current = null;
        const nextSession = resolveDefaultChatSession(res.sessions);
        if (nextSession) {
          hasInitialScrolledRef.current = false;
          const loaded = await api.getCoachChat(nextSession.id);
          if (requestId !== sessionRequestIdRef.current) return;
          setActiveSessionId(loaded.activeSessionId);
          setMessages(loaded.messages);
        } else {
          setActiveSessionId(null);
          setMessages([]);
        }
        setRecentlyAdjustedDates(new Set());
      }
    } catch (err) {
      if (requestId !== sessionRequestIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingSessionId(null);
    }
  };

  const toggleAccordion = (section: SidebarAccordionSection) => {
    setActiveAccordion((prev) => (prev === section ? null : section));
  };

  const handleApplyProposal = async (messageId: string) => {
    if (decidingMessageId) return;
    setError(null);
    setDecidingMessageId(messageId);
    try {
      const res = await api.applyCoachProposal(messageId);
      sessionFocusTimeRef.current = Date.now();
      setMessages((prev) => prev.map((m) => (m.id === messageId ? res.message : m)));
      if (Array.isArray(res.races)) {
        onRacesUpdated(res.races);
      }
      if (Array.isArray(res.memories)) {
        setMemories(res.memories);
      }
      if (res.updatedReport) {
        onReportUpdated(res.updatedReport);
        const adjusted = res.message.actions?.updatedWorkouts ?? [];
        if (adjusted.length > 0) {
          setRecentlyAdjustedDates(new Set(adjusted.map((u) => u.date)));
        }
      }
      if (res.updatedRoadmap) {
        onRoadmapUpdated?.(res.updatedRoadmap);
      }
      if (
        (res.message.actions?.runCorrectionsApplied?.length ?? 0) > 0 ||
        (res.message.actions?.runCorrectionsRemoved?.length ?? 0) > 0 ||
        (res.message.actions?.runNotesRemoved?.length ?? 0) > 0 ||
        Boolean(res.message.actions?.reviewAmended)
      ) {
        onLiveSyncUpdated?.(res.liveSync ?? null);
      }
      if (res.autoAmendmentStarted) {
        onAutoAmendmentStarted?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDecidingMessageId(null);
    }
  };

  const handleDiscardProposal = async (messageId: string) => {
    if (decidingMessageId) return;
    setError(null);
    setDecidingMessageId(messageId);
    try {
      const res = await api.discardCoachProposal(messageId);
      sessionFocusTimeRef.current = Date.now();
      setMessages((prev) => prev.map((m) => (m.id === messageId ? res.message : m)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDecidingMessageId(null);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemoryText.trim() || savingNewMemory) return;
    setSavingNewMemory(true);
    setError(null);
    try {
      const res = await api.createCoachMemory({
        content: newMemoryText.trim(),
        category: newMemoryCat,
      });
      setMemories(res.memories);
      setNewMemoryText('');
      setMemoryFilter('all');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingNewMemory(false);
    }
  };

  const startEditMemory = (mem: CoachMemory) => {
    setEditingMemoryId(mem.id);
    setEditingMemoryText(mem.content);
    setEditingMemoryCat(mem.category);
  };

  const handleSaveEditMemory = async (e: React.FormEvent, id: string) => {
    e.preventDefault();
    if (!editingMemoryText.trim() || savingEditMemory) return;
    setSavingEditMemory(true);
    setError(null);
    try {
      const res = await api.updateCoachMemory(id, {
        content: editingMemoryText.trim(),
        category: editingMemoryCat,
      });
      setMemories(res.memories);
      setEditingMemoryId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEditMemory(false);
    }
  };

  const handleRetireMemory = async (id: string) => {
    try {
      const res = await api.deleteCoachMemory(id);
      setMemories(res.memories);
      if (editingMemoryId === id) setEditingMemoryId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const chatSlot = getProviderModelSlot(settings, 'chat');
  const { provider: chatProvider, cliAvailable: chatCliAvailable } = chatSlot;
  const chatEffort = chatSlot.effort;
  const { models: availableChatModels } = useProviderModels(chatProvider, {
    enabled: chatCliAvailable,
  });

  const activeChatModel = chatSlot.model;
  const activeChatEffort = chatEffort?.value ?? '';
  const availableChatEfforts = getAvailableEffortLevels(chatSlot, availableChatModels);
  const showChatEffort = Boolean(chatEffort) && availableChatEfforts.length > 0;
  const allowsDefaultChatModel = chatSlot.allowsDefaultModel;
  const defaultChatModelLabel = getDefaultModelOptionLabel(chatSlot, availableChatModels);

  const modelOptions = useMemo(() => {
    const list = availableChatModels.map((m) => ({ id: m.id, label: m.label }));
    const withCustom =
      activeChatModel && !list.some((m) => m.id === activeChatModel)
        ? [{ id: activeChatModel, label: activeChatModel }, ...list]
        : list;
    if (!allowsDefaultChatModel) return withCustom;
    return [{ id: '', label: defaultChatModelLabel }, ...withCustom];
  }, [availableChatModels, activeChatModel, allowsDefaultChatModel, defaultChatModelLabel]);

  const activeChatModelLabel = useMemo(() => {
    const match = modelOptions.find((m) => m.id === activeChatModel);
    const baseLabel = match?.label ?? (activeChatModel || chatSlot.displayName);
    if (activeChatEffort) {
      return `${baseLabel} · ${formatReasoningEffortLabel(activeChatEffort)}`;
    }
    return baseLabel;
  }, [modelOptions, activeChatModel, activeChatEffort, chatSlot.displayName]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const handleChange = () => {
      setIsDesktopViewport(mq.matches);
      // Narrowing to a phone layout shouldn't pop the desktop panel up as a modal drawer.
      if (!mq.matches) setSidebarOpen(false);
    };
    handleChange();
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  // Synchronize native modal <dialog> for mobile drawer (< lg)
  useEffect(() => {
    const dialog = mobileDrawerRef.current;
    if (!dialog) return;
    const shouldShowMobileModal = sidebarOpen && !isDesktopViewport;
    if (shouldShowMobileModal && !dialog.open) {
      dialog.showModal();
    } else if (!shouldShowMobileModal && dialog.open) {
      dialog.close();
    }
  }, [sidebarOpen, isDesktopViewport]);

  const positionModelFallbackPopover = useCallback(() => {
    const pop = modelPopoverRef.current;
    const trigger = modelTriggerRef.current;
    if (!pop || !trigger || supportsAnchorPositionArea()) return;
    const rect = trigger.getBoundingClientRect();
    const popWidth = Math.min(260, window.innerWidth - 32);
    const left = Math.max(16, Math.min(rect.left, window.innerWidth - popWidth - 16));
    pop.style.position = 'fixed';
    pop.style.inset = 'auto';
    // The trigger sits in the composer at the bottom, so open upward when there's no room below.
    const popHeight = pop.offsetHeight || 320;
    const fitsBelow = rect.bottom + 6 + popHeight <= window.innerHeight - 8;
    pop.style.top = `${fitsBelow ? rect.bottom + 6 : Math.max(8, rect.top - 6 - popHeight)}px`;
    pop.style.left = `${left}px`;
    pop.style.minWidth = `${Math.min(230, popWidth)}px`;
  }, []);

  useEffect(() => {
    const pop = modelPopoverRef.current;
    if (!pop) return;
    const handleToggle = (e: Event) => {
      const toggleEvent = e as ToggleEvent;
      const isNowOpen = toggleEvent.newState === 'open';
      setModelMenuOpen(isNowOpen);
      if (isNowOpen) {
        positionModelFallbackPopover();
        const selectedIdx = Math.max(
          0,
          modelOptions.findIndex((m) => m.id === activeChatModel)
        );
        setHighlightedModelIdx(selectedIdx);
        window.requestAnimationFrame(() => {
          modelOptionRefs.current[selectedIdx]?.focus();
        });
      }
    };
    pop.addEventListener('toggle', handleToggle);
    return () => pop.removeEventListener('toggle', handleToggle);
  }, [modelOptions, activeChatModel, positionModelFallbackPopover]);

  useEffect(() => {
    if (!modelMenuOpen || supportsAnchorPositionArea()) return;
    const update = () => positionModelFallbackPopover();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [modelMenuOpen, positionModelFallbackPopover]);

  const closeModelPopover = (restoreFocus = false) => {
    modelPopoverRef.current?.hidePopover?.();
    if (restoreFocus) {
      modelTriggerRef.current?.focus();
    }
  };

  const handleModelListboxKeyDown = (e: React.KeyboardEvent) => {
    if (modelOptions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = (highlightedModelIdx + 1) % modelOptions.length;
      setHighlightedModelIdx(next);
      modelOptionRefs.current[next]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (highlightedModelIdx - 1 + modelOptions.length) % modelOptions.length;
      setHighlightedModelIdx(next);
      modelOptionRefs.current[next]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHighlightedModelIdx(0);
      modelOptionRefs.current[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      const last = modelOptions.length - 1;
      setHighlightedModelIdx(last);
      modelOptionRefs.current[last]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeModelPopover(true);
    }
  };

  const handleSelectChatModel = async (nextModel: string) => {
    closeModelPopover(true);
    if (nextModel === activeChatModel) return;
    setSavingModel(true);
    setError(null);
    try {
      const res = await api.updateSettings(
        getModelSelectionSettingsPatch(chatSlot, nextModel, availableChatModels)
      );
      onSettingsUpdated(res.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingModel(false);
    }
  };

  const handleSelectChatEffort = async (nextEffort: string) => {
    closeModelPopover(true);
    if (!chatEffort || nextEffort === activeChatEffort) return;
    setSavingModel(true);
    setError(null);
    try {
      const res = await api.updateSettings({ [chatEffort.key]: nextEffort });
      onSettingsUpdated(res.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingModel(false);
    }
  };

  /** Greeting and starters for an empty chat; starters fill the box so they can be edited first. */
  const renderGreeting = () => (
    <div className="flex flex-col items-center justify-center-safe py-6 text-center sm:py-16">
      <div
        className="mb-4 h-16 w-16 overflow-hidden rounded-2xl"
        style={{ backgroundColor: theme.highlight }}
      >
        <MascotImage
          src={theme.mascotSrc}
          avifSrc={theme.mascotAvifSrc}
          alt=""
          ariaHidden={true}
        />
      </div>
      <h2 className="font-display text-xl font-bold text-slop-ink">
        Hey {settings.athlete.name || 'Runner'} — how are the legs?
      </h2>
      <p className="mt-1.5 text-xs text-stone-500 dark:text-stone-400">
        Ask about your plan, report how a run felt, or request a change.
      </p>
      {/* Starters fill the box rather than sending, so they can be edited first. */}
      <div className="mt-5 flex max-w-xl flex-wrap justify-center gap-2">
        {CHAT_STARTER_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => {
              setDraft(prompt);
              textareaRef.current?.focus();
            }}
            className="slop-btn rounded-xl border border-black/[0.09] bg-slop-ground px-3 py-2 text-left text-xs font-semibold text-stone-700 transition hover:border-slop-accent/40 hover:bg-slop-soft-tint hover:text-slop-ink dark:border-white/[0.12] dark:text-stone-300 pointer-coarse:min-h-11"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );

  /** The phone Chat page: every session, with the box below for starting a new one. */
  const renderMobileSessionPage = () => (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain bg-slop-ground">
      {loading ? (
        <div className="flex h-64 items-center justify-center text-xs font-semibold text-stone-500 dark:text-stone-400">
          <RefreshCw className="mr-2 h-4 w-4 animate-spin text-slop-accent" />
          Loading sessions...
        </div>
      ) : sessions.length === 0 && !sending ? (
        <div className="px-4 py-6">{renderGreeting()}</div>
      ) : (
        <div className="mx-auto max-w-3xl py-2">{renderSessionList('page')}</div>
      )}
    </div>
  );

  /** The session rows: in the sidebar on desktop, and as the whole Chat page on phones. */
  const renderSessionList = (variant: 'sidebar' | 'page') => (
    <>
      {archivedSessions.length > 0 && (
        <div
          className={`mb-2 flex items-center gap-1.5 ${variant === 'page' ? 'px-4 pt-1' : 'px-1'}`}
        >
          <button
            type="button"
            onClick={() => setSessionTab('active')}
            className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
              sessionTab === 'active'
                ? 'bg-[#1F1D1A] text-white dark:bg-stone-100 dark:text-[#171614]'
                : 'text-stone-600 hover:bg-black/[0.05] dark:text-stone-400 dark:hover:bg-white/[0.08]'
            }`}
          >
            Active ({activeSessions.length})
          </button>
          <button
            type="button"
            onClick={() => setSessionTab('archived')}
            className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
              sessionTab === 'archived'
                ? 'bg-[#1F1D1A] text-white dark:bg-stone-100 dark:text-[#171614]'
                : 'text-stone-600 hover:bg-black/[0.05] dark:text-stone-400 dark:hover:bg-white/[0.08]'
            }`}
          >
            <Archive className="h-3 w-3" />
            Archived ({archivedSessions.length})
          </button>
        </div>
      )}

      {variant === 'sidebar' && sessionTab === 'active' && activeSessionId === null && (
        <div className="mb-1 border-l-2 border-slop-accent bg-slop-soft-tint/70 px-3 py-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slop-ink">New Session</span>
            <span className="text-[10px] font-bold uppercase tracking-wider text-slop-accent">
              Draft
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-stone-500 dark:text-stone-400">
            Send a message to start this conversation.
          </p>
        </div>
      )}

      {/* A new conversation still waiting for its first reply has no row of its own yet. */}
      {variant === 'page' && sessionTab === 'active' && sending && activeSessionId === null && (
        <button
          type="button"
          onClick={() => showThreadView(null)}
          className="mb-1 flex w-full items-start gap-2 border-l-2 border-slop-accent bg-slop-soft-tint/65 py-3 pl-3.5 pr-4 text-left"
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-center justify-between gap-2">
              <span className="truncate text-sm font-bold text-slop-ink">New conversation</span>
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-slop-accent">
                <RefreshCw aria-hidden="true" className="h-3 w-3 animate-spin" />
                Replying
              </span>
            </span>
            {pendingUserText && (
              <span className="mt-0.5 line-clamp-2 block break-words text-xs leading-snug text-stone-500 dark:text-stone-400">
                {pendingUserText}
              </span>
            )}
          </span>
        </button>
      )}

      {visibleSessions.length === 0 ? (
        <p className="px-2 py-5 text-center text-xs text-stone-500 dark:text-stone-400">
          {sessionTab === 'archived'
            ? 'No archived sessions.'
            : archivedSessions.length > 0
              ? 'No active sessions. Check Archived for older chats.'
              : 'No past sessions yet.'}
        </p>
      ) : (
        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
          {visibleSessions.map((sess) => {
            const isActive = sess.id === activeSessionId;
            // On the phone list no conversation is open, so only the one being replied to stands out.
            const isHighlighted = variant === 'sidebar' ? isActive : isActive && sending;
            const isArchived = Boolean(sess.archivedAt);
            const isBusy =
              deletingSessionId === sess.id || archivingSessionId === sess.id;
            const label = (
              <>
            <div className="flex items-center justify-between gap-1.5">
              <span
                className={`truncate font-bold text-slop-ink ${
                  variant === 'page' ? 'text-sm' : 'text-xs'
                }`}
              >
                {sess.title}
              </span>
              {variant === 'page' && isActive && sending && (
                <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-slop-accent">
                  <RefreshCw aria-hidden="true" className="h-3 w-3 animate-spin" />
                  Replying
                </span>
              )}
            </div>
            {sess.lastMessagePreview && (
              <p
                className={`mt-0.5 line-clamp-2 break-words leading-snug text-stone-500 dark:text-stone-400 ${
                  variant === 'page' ? 'text-xs' : 'text-[11px]'
                }`}
              >
                {sess.lastMessagePreview}
              </p>
            )}
            <div className="font-mono-num mt-1 flex items-center gap-2 text-[10px] font-medium text-stone-400 dark:text-stone-500">
              <span>{formatShortDate(sess.updatedAt)}</span>
              <span>·</span>
              <span>
                {sess.messageCount} {sess.messageCount === 1 ? 'msg' : 'msgs'}
              </span>
            </div>
              </>
            );

            if (variant === 'page') {
              // Swiping a row left reveals Archive and Delete: a horizontal scroller that snaps
              // either to the row or to its actions, so no gesture code is needed.
              return (
                <div
                  key={sess.id}
                  className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      const row = e.currentTarget.parentElement;
                      // A tap on a row with its actions showing puts them away.
                      if (row && row.scrollLeft > 4) {
                        row.scrollTo({ left: 0, behavior: getScrollBehavior() });
                        return;
                      }
                      void handleSelectSession(sess.id);
                    }}
                    disabled={(sending && !isActive) || isBusy}
                    className={`w-full min-w-0 shrink-0 snap-start border-l-2 py-3 pl-3.5 pr-4 text-left transition disabled:opacity-60 ${
                      isHighlighted
                        ? 'border-slop-accent bg-slop-soft-tint/65'
                        : 'border-transparent bg-slop-ground'
                    }`}
                  >
                    {label}
                  </button>
                  <div className="flex shrink-0 snap-end">
                    <button
                      type="button"
                      onClick={() => void handleArchiveSession(sess.id, !isArchived)}
                      disabled={
                        sending || Boolean(archivingSessionId) || Boolean(deletingSessionId)
                      }
                      aria-label={
                        isArchived
                          ? `Unarchive session ${sess.title}`
                          : `Archive session ${sess.title}`
                      }
                      className="flex w-20 flex-col items-center justify-center gap-1 bg-indigo-600 text-[11px] font-bold text-white disabled:opacity-60"
                    >
                      {isArchived ? (
                        <ArchiveRestore aria-hidden="true" className="h-4 w-4" />
                      ) : (
                        <Archive aria-hidden="true" className="h-4 w-4" />
                      )}
                      {isArchived ? 'Unarchive' : 'Archive'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSession(sess.id)}
                      disabled={
                        sending || Boolean(deletingSessionId) || Boolean(archivingSessionId)
                      }
                      aria-label={`Delete session ${sess.title}`}
                      className="flex w-20 flex-col items-center justify-center gap-1 bg-rose-600 text-[11px] font-bold text-white disabled:opacity-60"
                    >
                      <Trash2 aria-hidden="true" className="h-4 w-4" />
                      Delete
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={sess.id}
                className={`group flex items-start gap-2 border-l-2 px-2.5 py-2.5 transition ${
                  isHighlighted
                    ? 'border-slop-accent bg-slop-soft-tint/65'
                    : 'border-transparent hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void handleSelectSession(sess.id)}
                  disabled={(sending && !isActive) || isBusy}
                  className="min-w-0 flex-1 text-left disabled:opacity-60"
                >
                  {label}
                </button>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => void handleArchiveSession(sess.id, !isArchived)}
                    disabled={
                      sending || Boolean(archivingSessionId) || Boolean(deletingSessionId)
                    }
                    aria-label={
                      isArchived
                        ? `Unarchive session ${sess.title}`
                        : `Archive session ${sess.title}`
                    }
                    title={isArchived ? 'Unarchive session' : 'Archive session'}
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-stone-400 transition disabled:opacity-40 dark:text-stone-500 ${
                      isArchived
                        ? 'hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-500/20 dark:hover:text-emerald-300'
                        : 'hover:bg-amber-50 hover:text-amber-700 dark:hover:bg-amber-500/20 dark:hover:text-amber-300'
                    }`}
                  >
                    {isArchived ? (
                      <ArchiveRestore className="h-3.5 w-3.5" />
                    ) : (
                      <Archive className="h-3.5 w-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDeleteSession(sess.id)}
                    disabled={
                      sending || Boolean(deletingSessionId) || Boolean(archivingSessionId)
                    }
                    aria-label={`Delete session ${sess.title}`}
                    title="Delete session"
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-stone-400 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40 dark:text-stone-500 dark:hover:bg-rose-500/20 dark:hover:text-rose-300`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );

  const renderSidebarContent = ({ includeSessions = true }: { includeSessions?: boolean } = {}) => {
    const sessionsExpanded = activeAccordion === 'sessions';
    const notesExpanded = activeAccordion === 'notes';
    const weekExpanded = activeAccordion === 'week';

    return (
      <div className="flex h-full flex-col bg-slop-rail">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.07] px-5 py-3.5 dark:border-white/[0.08]">
          <h2 className="font-display text-base font-bold text-slop-ink">
            {includeSessions ? 'Sessions & Notes' : 'Notes & This Week'}
          </h2>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-stone-600 transition hover:bg-black/[0.06] dark:text-stone-300 dark:hover:bg-white/[0.1]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* ==================== ACCORDION 1: SESSIONS (on phones they have their own page) ==================== */}
        {includeSessions && (
        <div
          className={`flex flex-col border-b border-black/[0.07] dark:border-white/[0.08] ${
            sessionsExpanded ? 'min-h-0 flex-1 overflow-hidden' : 'shrink-0'
          }`}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-3">
            <button
              type="button"
              onClick={() => toggleAccordion('sessions')}
              aria-expanded={sessionsExpanded}
              className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs font-bold text-slop-ink"
            >
              {sessionsExpanded ? (
                <ChevronDown className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
              )}
              <MessageSquare className="h-3.5 w-3.5 shrink-0 text-slop-accent" />
              <span className="truncate">Sessions</span>
              <span className="font-mono-num text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                {activeSessions.length}
              </span>
            </button>

            <button
              type="button"
              onClick={handleStartNewSession}
              disabled={sending}
              className="slop-btn text-slop-accent inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold transition hover:bg-slop-soft-tint disabled:opacity-45"
            >
              <Plus className="h-3 w-3 stroke-[2.5]" />
              New
            </button>
          </div>

          {sessionsExpanded && (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3 pb-3">
              {renderSessionList('sidebar')}
            </div>
          )}
        </div>
        )}

        {/* ==================== ACCORDION 2: FIELD NOTES ==================== */}
        <div
          className={`flex flex-col border-b border-black/[0.07] dark:border-white/[0.08] ${
            notesExpanded ? 'min-h-0 flex-1 overflow-hidden' : 'shrink-0'
          }`}
        >
          <button
            type="button"
            onClick={() => toggleAccordion('notes')}
            aria-expanded={notesExpanded}
            className="flex w-full shrink-0 items-center justify-between gap-2 px-4 py-3 text-left text-xs font-bold text-slop-ink hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
          >
            <span className="flex min-w-0 items-center gap-2">
              {notesExpanded ? (
                <ChevronDown className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
              )}
              <FieldNotesIcon />
              <span className="truncate">Field Notes</span>
              <span className="font-mono-num text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                {memories.length}
              </span>
            </span>
          </button>

          {notesExpanded && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {/* Inline Quick-Jot Composer */}
              <form
                onSubmit={handleAddMemory}
                className="shrink-0 border-y border-black/[0.06] px-4 py-3 dark:border-white/[0.08]"
              >
                <div className="flex items-center gap-2">
                  <label htmlFor={newMemoryInputId} className="sr-only">
                    Add a field note for Coach
                  </label>
                  <input
                    id={newMemoryInputId}
                    name="newMemory"
                    type="text"
                    value={newMemoryText}
                    onChange={(e) => setNewMemoryText(e.target.value)}
                    placeholder="Jot a note for Coach..."
                    className="slop-input min-h-9 min-w-0 flex-1 rounded-xl bg-slop-ground px-3 py-1.5 text-base font-medium text-slop-ink placeholder:text-stone-500 dark:placeholder:text-stone-400 sm:text-xs"
                  />
                  <button
                    type="submit"
                    disabled={savingNewMemory || !newMemoryText.trim()}
                    className="slop-btn bg-slop-accent h-9 shrink-0 rounded-xl px-3.5 text-xs font-bold text-white disabled:opacity-45"
                  >
                    Add
                  </button>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-1">
                  {MEMORY_CATEGORY_ORDER.map((cat) => {
                    const meta = MEMORY_CATEGORY_META[cat];
                    const active = newMemoryCat === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setNewMemoryCat(cat)}
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold transition ${
                          active
                            ? 'bg-slop-ground text-slop-ink ring-1 ring-black/15 dark:ring-white/20'
                            : 'text-stone-500 hover:bg-black/[0.04] dark:text-stone-400 dark:hover:bg-white/[0.06]'
                        }`}
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: meta.spine }}
                        />
                        {meta.label}
                      </button>
                    );
                  })}
                </div>
              </form>

              {/* Filter Pills + Hairline-Divided Field Notes List */}
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-3">
                {memories.length > 0 && (
                  <div className="mb-2.5 flex items-center gap-1 overflow-x-auto pb-0.5">
                    <button
                      type="button"
                      onClick={() => setMemoryFilter('all')}
                      className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                        memoryFilter === 'all'
                          ? 'bg-[#1F1D1A] text-white dark:bg-stone-100 dark:text-[#171614]'
                          : 'text-stone-600 hover:bg-black/[0.05] dark:text-stone-400 dark:hover:bg-white/[0.08]'
                      }`}
                    >
                      All ({memories.length})
                    </button>
                    {MEMORY_CATEGORY_ORDER.map((cat) => {
                      const count = memories.filter((m) => m.category === cat).length;
                      if (count === 0) return null;
                      const meta = MEMORY_CATEGORY_META[cat];
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setMemoryFilter(cat)}
                          className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                            memoryFilter === cat
                              ? 'bg-[#1F1D1A] text-white dark:bg-stone-100 dark:text-[#171614]'
                              : 'text-stone-600 hover:bg-black/[0.05] dark:text-stone-400 dark:hover:bg-white/[0.08]'
                          }`}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: meta.spine }}
                          />
                          {meta.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {visibleMemories.length === 0 ? (
                  <p className="py-6 text-center text-xs text-stone-500 dark:text-stone-400">
                    No field notes yet.
                  </p>
                ) : (
                  <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
                    {visibleMemories.map((mem) => {
                      const meta = MEMORY_CATEGORY_META[mem.category] ?? MEMORY_CATEGORY_META.general;
                      const isEditing = editingMemoryId === mem.id;

                      return (
                        <article
                          key={mem.id}
                          className="relative py-3 pl-3 first:pt-1"
                        >
                          <div
                            className="absolute bottom-3 left-0 top-3 w-0.5 rounded-full"
                            style={{ backgroundColor: meta.spine }}
                          />

                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}
                              >
                                {meta.label}
                              </span>
                              <span className="font-mono-num text-[10px] text-stone-400 dark:text-stone-500">
                                {formatShortDate(mem.updatedAt)}
                              </span>
                            </div>

                            {!isEditing && (
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => startEditMemory(mem)}
                                  aria-label={`Edit field note: ${mem.content.slice(0, 40)}`}
                                  className="rounded px-1.5 py-0.5 text-[0.6875rem] font-semibold text-stone-600 transition hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-400 dark:hover:bg-white/[0.08]"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRetireMemory(mem.id)}
                                  aria-label={`Retire field note: ${mem.content.slice(0, 40)}`}
                                  className="rounded px-1.5 py-0.5 text-[0.6875rem] font-semibold text-stone-600 transition hover:bg-rose-50 hover:text-rose-700 dark:text-stone-400 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                                >
                                  Retire
                                </button>
                              </div>
                            )}
                          </div>

                          {isEditing ? (
                            <form
                              onSubmit={(e) => void handleSaveEditMemory(e, mem.id)}
                              className="mt-2 space-y-2"
                            >
                              <label htmlFor={editMemoryInputId} className="sr-only">
                                Edit field note
                              </label>
                              <textarea
                                id={editMemoryInputId}
                                name="editMemory"
                                rows={2}
                                value={editingMemoryText}
                                onChange={(e) => setEditingMemoryText(e.target.value)}
                                className="slop-input w-full rounded-xl bg-slop-ground px-2.5 py-1.5 text-base text-slop-ink sm:text-xs"
                              />
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap gap-1">
                                  {MEMORY_CATEGORY_ORDER.map((cat) => {
                                    const cMeta = MEMORY_CATEGORY_META[cat];
                                    return (
                                      <button
                                        key={cat}
                                        type="button"
                                        onClick={() => setEditingMemoryCat(cat)}
                                        className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                                          editingMemoryCat === cat
                                            ? 'bg-[#1F1D1A] text-white dark:bg-stone-100 dark:text-[#171614]'
                                            : 'bg-black/[0.05] text-stone-600 dark:bg-white/[0.08] dark:text-stone-300'
                                        }`}
                                      >
                                        {cMeta.label}
                                      </button>
                                    );
                                  })}
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingMemoryId(null)}
                                    className="rounded-lg px-2 py-1 text-[11px] font-semibold text-stone-500 hover:bg-black/[0.05] dark:text-stone-400 dark:hover:bg-white/[0.08]"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="submit"
                                    disabled={savingEditMemory || !editingMemoryText.trim()}
                                    className="bg-slop-accent rounded-lg px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-50"
                                  >
                                    Save
                                  </button>
                                </div>
                              </div>
                            </form>
                          ) : (
                            <p className="mt-1.5 break-words text-xs leading-relaxed text-slop-ink">
                              {mem.content}
                            </p>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ==================== ACCORDION 3: REMAINING THIS WEEK ==================== */}
        <div
          className={`flex flex-col ${
            weekExpanded ? 'min-h-0 flex-1 overflow-hidden' : 'shrink-0'
          }`}
        >
          <button
            type="button"
            onClick={() => toggleAccordion('week')}
            aria-expanded={weekExpanded}
            className="flex w-full shrink-0 items-center justify-between gap-2 px-4 py-3 text-left text-xs font-bold text-slop-ink hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
          >
            <span className="flex min-w-0 items-center gap-2">
              {weekExpanded ? (
                <ChevronDown className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
              )}
              <Calendar className="h-3.5 w-3.5 shrink-0 text-stone-500 dark:text-stone-400" />
              <span className="truncate">
                {report ? `Remaining This Week` : 'No Active Weekly Plan'}
              </span>
              {report && (
                <span className="font-mono-num text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                  {adjustableWorkouts.length}
                </span>
              )}
            </span>
          </button>

          {weekExpanded && (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 pb-3">
              {!report ? (
                <button
                  type="button"
                  onClick={onGenerateReview}
                  disabled={isGenerating}
                  className="slop-btn bg-slop-accent w-full rounded-xl py-2 text-xs font-bold text-white disabled:opacity-60"
                >
                  {isGenerating ? 'Generating...' : 'Run Weekly Review'}
                </button>
              ) : (
                <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
                  {report.analysis.plan.map((planned) => {
                    const workout = withRestDayCompletion(planned, todayIso);
                    const style = WORKOUT_STYLES[workout.workoutType] ?? WORKOUT_STYLES.easy;
                    const isPast = workout.date < todayIso;
                    const isCompleted = isWorkoutCompleted(workout);
                    const isLocked = Boolean(isCompleted || isPast);
                    const isAdjusted = recentlyAdjustedDates.has(workout.date);
                    const isOpen = expandedWorkoutId === workout.id;
                    const hasAddon = hasSeparateStrengthAddon(workout);
                    const strengthAddon = normalizeStrengthAddon(workout.strengthAddon);
                    const fullyDone = isWorkoutTitleCrossedOff(workout);

                    return (
                      <div
                        key={workout.id}
                        className={`py-2.5 text-xs ${
                          isLocked && (!hasAddon || workout.strengthCompleted) ? 'opacity-55' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          {canManuallyCompleteWorkout(workout) ? (
                            <button
                              type="button"
                              onClick={() =>
                                workout.workoutType === 'strength'
                                  ? onToggleStrength(
                                      report.id,
                                      workout.id,
                                      !isStrengthTrainingCompleted(workout)
                                    )
                                  : onToggleWorkout(report.id, workout.id, !workout.completed)
                              }
                              aria-label={
                                workout.workoutType === 'strength'
                                  ? `Mark ${workout.title} strength complete`
                                  : `Mark ${workout.title} complete`
                              }
                              aria-pressed={workout.completed}
                              className={`flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-md border ${
                                workout.completed
                                  ? 'border-emerald-500 bg-emerald-500 text-white'
                                  : workout.workoutType === 'strength'
                                    ? 'border-violet-400 bg-violet-50 text-violet-700 dark:border-violet-500/50 dark:bg-violet-500/15 dark:text-violet-300'
                                    : 'border-stone-400 bg-slop-ground text-transparent dark:border-stone-500'
                              }`}
                            >
                              {workout.workoutType === 'strength' && !workout.completed ? (
                                <Dumbbell aria-hidden="true" className="h-3 w-3" />
                              ) : (
                                <Check aria-hidden="true" className="h-3 w-3 stroke-[3]" />
                              )}
                            </button>
                          ) : isCompleted ? (
                            <span className="flex h-5.5 w-5.5 shrink-0 items-center justify-center text-emerald-600">
                              <Check aria-hidden="true" className="h-4 w-4" />
                              <span className="sr-only">Completed</span>
                            </span>
                          ) : (
                            <span
                              aria-hidden="true"
                              className="flex h-5.5 w-5.5 shrink-0 items-center justify-center text-stone-300 dark:text-stone-600"
                            >
                              —
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() => setExpandedWorkoutId(isOpen ? null : workout.id)}
                            className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: style.hex }}
                                />
                                <span className="font-mono-num text-[10px] font-bold text-stone-500 dark:text-stone-400">
                                  {workout.dayOfWeek.slice(0, 3)}
                                </span>
                                <span
                                  className={`truncate font-bold text-slop-ink ${
                                    fullyDone ? 'line-through' : ''
                                  }`}
                                >
                                  {workout.title}
                                </span>
                                {workout.matchedRun && (
                                  <span
                                    title={`Matched to: ${sessionRunNames(workout)}`}
                                    className="shrink-0 rounded bg-emerald-100 px-1 text-[9px] font-bold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
                                  >
                                    Synced
                                  </span>
                                )}
                                {isAdjusted && (
                                  <span className="rounded bg-emerald-100 px-1 text-[9px] font-bold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                                    Updated
                                  </span>
                                )}
                              </div>
                            </div>
                            <span className="font-mono-num shrink-0 text-[10px] font-bold text-stone-500 dark:text-stone-400">
                              {workout.targetDurationMinutes > 0
                                ? `${workout.targetDurationMinutes}m`
                                : 'Rest'}
                            </span>
                          </button>
                        </div>

                        {hasAddon && !isOpen && (
                          <div className="mt-1.5 pl-7">
                            <button
                              type="button"
                              onClick={() =>
                                onToggleStrength(
                                  report.id,
                                  workout.id,
                                  !workout.strengthCompleted
                                )
                              }
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold transition ${
                                workout.strengthCompleted
                                  ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-300'
                                  : 'bg-violet-100 text-violet-900 hover:bg-violet-200/70 dark:bg-violet-500/20 dark:text-violet-300 dark:hover:bg-violet-500/30'
                              }`}
                            >
                              {workout.strengthCompleted ? (
                                <Check className="h-2.5 w-2.5 stroke-[3]" />
                              ) : (
                                <Dumbbell className="h-2.5 w-2.5" />
                              )}
                              {workout.strengthCompleted ? 'Strength Done' : 'Mark Strength Complete'}
                            </button>
                          </div>
                        )}

                        {isOpen && (
                          <div className="mt-2 space-y-1.5 pl-7 text-[11px] text-stone-600 dark:text-stone-300">
                            <div className="font-mono-num font-semibold text-slop-ink">
                              {style.label}
                              {workout.targetDistanceKm > 0
                                ? ` · ~${formatDistance(workout.targetDistanceKm, units)}`
                                : ''}
                              {workout.treadmill && ' · Treadmill'}
                              {workout.targetPaceDescription?.trim()
                                ? ` · ${workout.targetPaceDescription.trim()}`
                                : ''}
                            </div>
                            {workout.matchedRun && (
                              <div className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                                ✓ Matched: {sessionRunNames(workout)}
                              </div>
                            )}
                            {workout.details && <MarkdownContent content={workout.details} />}
                            {strengthAddon && (
                              <div
                                className={`border-l-2 py-0.5 pl-2.5 ${
                                  hasAddon && workout.strengthCompleted
                                    ? 'border-emerald-500 text-emerald-950 dark:text-emerald-200'
                                    : 'border-violet-500 text-violet-950 dark:text-violet-200'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1 font-bold">
                                    <Dumbbell className="h-3 w-3 shrink-0" />
                                    Strength
                                  </span>
                                  {hasAddon && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onToggleStrength(
                                          report.id,
                                          workout.id,
                                          !workout.strengthCompleted
                                        )
                                      }
                                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold transition ${
                                        workout.strengthCompleted
                                          ? 'bg-emerald-600 text-white'
                                          : 'bg-violet-600 text-white hover:bg-violet-700'
                                      }`}
                                    >
                                      <Check className="h-2.5 w-2.5 stroke-[3]" />
                                      {workout.strengthCompleted ? 'Done' : 'Mark Complete'}
                                    </button>
                                  )}
                                </div>
                                <MarkdownContent
                                  content={strengthAddon}
                                  className={`mt-1 min-w-0 flex-1 ${
                                    hasAddon && workout.strengthCompleted ? 'opacity-70' : ''
                                  }`}
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  <div className="flex items-center justify-between pt-3 text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={onOpenDashboard}
                      className="text-slop-accent hover:underline"
                    >
                      Full Plan →
                    </button>
                    {upcomingRacesCount > 0 && (
                      <button
                        type="button"
                        onClick={onOpenRaces}
                        className="text-stone-500 hover:text-slop-ink dark:text-stone-400"
                      >
                        {upcomingRacesCount} Upcoming {upcomingRacesCount === 1 ? 'Race' : 'Races'} →
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-row overflow-hidden bg-slop-ground">
      {/* ==================== MAIN FULL-SCREEN CHAT COLUMN ==================== */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Chat header: a page title over the phone list, a back bar in a phone conversation */}
        {showMobileThread ? (
          <div className="relative z-20 flex shrink-0 items-center gap-1 border-b border-black/[0.07] bg-slop-ground px-1.5 py-1 dark:border-white/[0.08]">
            <button
              type="button"
              onClick={handleBackToList}
              aria-label="Back to sessions"
              title="Back to sessions"
              className="slop-btn inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slop-ink transition hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            >
              <ChevronLeft aria-hidden="true" className="h-5 w-5 stroke-[2.25]" />
            </button>
            <h1 className="min-w-0 flex-1 truncate text-center font-display text-[0.9375rem] font-bold text-slop-ink">
              {activeSession?.title ?? 'New conversation'}
            </h1>
            {/* Balances the back button so the title stays centred. */}
            <span aria-hidden="true" className="w-11 shrink-0" />
          </div>
        ) : (
          <div
            className={`relative z-20 flex shrink-0 items-center gap-2 bg-slop-ground ${
              isDesktopViewport
                ? 'border-b border-black/[0.07] px-6 py-3 dark:border-white/[0.08]'
                : 'px-4 pb-1 pt-4 sm:px-6'
            }`}
          >
            {isDesktopViewport && (
              <div
                className="h-8 w-8 shrink-0 overflow-hidden rounded-xl"
                style={{ backgroundColor: theme.highlight }}
              >
                <MascotImage
                  src={theme.mascotSrc}
                  avifSrc={theme.mascotAvifSrc}
                  alt=""
                  ariaHidden={true}
                />
              </div>
            )}
            <h1
              className={`min-w-0 flex-1 truncate font-display font-bold text-slop-ink ${
                isDesktopViewport ? 'text-lg' : 'text-[1.75rem] leading-tight tracking-tight'
              }`}
            >
              Chat
            </h1>

            {isDesktopViewport && activeSession && !activeSession.archivedAt && (
              <button
                type="button"
                onClick={() => void handleArchiveSession(activeSession.id, true)}
                disabled={sending || Boolean(archivingSessionId) || Boolean(deletingSessionId)}
                title="Archive this chat (find it later under Sessions → Archived)"
                className="slop-btn inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold text-stone-600 transition hover:bg-black/[0.05] hover:text-slop-ink disabled:opacity-45 dark:text-stone-300 dark:hover:bg-white/[0.08]"
              >
                <Archive aria-hidden="true" className="h-3.5 w-3.5" />
                Archive
              </button>
            )}

            {/* On phones a new chat starts from the box under the session list. */}
            {isDesktopViewport && (
              <button
                type="button"
                onClick={handleStartNewSession}
                disabled={sending || (activeSessionId === null && messages.length === 0)}
                className="slop-btn inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold text-slop-ink transition hover:bg-black/[0.05] disabled:opacity-45 dark:hover:bg-white/[0.08]"
              >
                <Plus aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.5] text-slop-accent" />
                New
              </button>
            )}

            <button
              type="button"
              aria-expanded={sidebarOpen}
              aria-controls={isDesktopViewport ? desktopSidebarId : mobileDrawerId}
              onClick={() => {
                // The phone drawer has no Sessions section: the list is the page itself.
                if (!isDesktopViewport && (activeAccordion === 'sessions' || activeAccordion === null)) {
                  setActiveAccordion('notes');
                }
                setSidebarOpen((prev) => !prev);
              }}
              title={`${memories.length} field ${memories.length === 1 ? 'note' : 'notes'}`}
              className={`slop-btn inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-bold text-slop-ink transition ${
                isDesktopViewport ? 'h-9' : 'h-10'
              } ${
                sidebarOpen
                  ? 'bg-slop-soft-tint text-slop-accent'
                  : 'hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
              }`}
            >
              <FieldNotesIcon />
              <span>{isDesktopViewport ? 'Sessions & Notes' : 'Notes'}</span>
              {memories.length > 0 && (
                <span
                  aria-label={`${memories.length} field ${memories.length === 1 ? 'note' : 'notes'}`}
                  className="font-mono-num inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-slop-panel px-1.5 text-[10px] font-bold leading-none text-stone-700 ring-1 ring-black/[0.08] dark:text-stone-200 dark:ring-white/[0.12]"
                >
                  {memories.length}
                </span>
              )}
            </button>
          </div>
        )}

        {/* Archived session banner */}
        {activeSession?.archivedAt && !showMobileList && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-black/[0.07] bg-slop-panel px-4 py-2 text-xs text-stone-600 dark:border-white/[0.08] dark:text-stone-300 sm:px-6">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
              <Archive className="h-3.5 w-3.5 shrink-0 text-stone-400 dark:text-stone-500" />
              <span className="truncate">Archived session · Send a message to restore it.</span>
            </span>
            <button
              type="button"
              onClick={() => void handleArchiveSession(activeSession.id, false)}
              disabled={sending || Boolean(archivingSessionId)}
              className="slop-btn inline-flex shrink-0 items-center gap-1 rounded-lg border border-black/[0.09] bg-slop-ground px-2.5 py-1 text-[11px] font-bold text-slop-ink transition hover:bg-slop-panel disabled:opacity-45 dark:border-white/[0.12]"
            >
              <ArchiveRestore className="h-3 w-3 text-slop-accent" />
              Unarchive
            </button>
          </div>
        )}

        {/* Error notice */}
        {error && (
          <div
            role="alert"
            className="flex shrink-0 items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-900 dark:border-rose-500/30 dark:bg-rose-950/60 dark:text-rose-200 sm:px-6"
          >
            <span className="min-w-0 flex-1 break-words">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="shrink-0 font-bold underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Message Thread (on phones the session list comes first) */}
        {showMobileList ? (
          renderMobileSessionPage()
        ) : (
        <div
          ref={threadContainerRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain bg-slop-ground px-4 py-6 sm:px-6"
        >
          <div className="mx-auto max-w-3xl space-y-6">
            {loading || loadingSession ? (
              <div className="flex h-64 items-center justify-center text-xs font-semibold text-stone-500 dark:text-stone-400">
                <RefreshCw className="mr-2 h-4 w-4 animate-spin text-slop-accent" />
                Loading conversation...
              </div>
            ) : messages.length === 0 && !pendingUserText ? (
              renderGreeting()
            ) : (
              <>
                {messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  const proposal = msg.actions?.proposal;
                  const memoriesAdded = msg.actions?.memoriesAdded ?? [];
                  const memoriesUpdated = msg.actions?.memoriesUpdated ?? [];
                  const memoriesRemoved = msg.actions?.memoriesRemoved ?? [];
                  const runNotesAdded = msg.actions?.runNotesAdded ?? [];
                  const runNotesUpdated = msg.actions?.runNotesUpdated ?? [];
                  const isDeciding = decidingMessageId === msg.id;

                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={
                          isUser
                            ? 'bg-slop-accent min-w-0 max-w-[85%] break-words rounded-2xl px-4 py-2.5 text-sm leading-relaxed text-white sm:max-w-[74%]'
                            : 'min-w-0 w-full break-words text-sm leading-relaxed text-slop-ink'
                        }
                      >
                        {isUser ? (
                          <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                        ) : (
                          <MarkdownContent content={msg.content} />
                        )}

                        {!isUser && proposal && (
                          <CoachProposalCard
                            messageId={msg.id}
                            proposal={proposal}
                            units={units}
                            isDeciding={isDeciding}
                            onApply={() => void handleApplyProposal(msg.id)}
                            onDiscard={() => void handleDiscardProposal(msg.id)}
                            onOpenDashboard={onOpenDashboard}
                            onOpenRaces={onOpenRaces}
                            onOpenReviews={onOpenReviews}
                            onOpenAssessment={onOpenAssessment}
                          />
                        )}

                        {/* Inline Run Notes Strip (auto-applied notes attached to specific runs) */}
                        {!isUser && (runNotesAdded.length > 0 || runNotesUpdated.length > 0) && (
                          <div className="mt-3 rounded-xl border border-sky-200/90 border-l-3 border-l-sky-500 bg-sky-50/50 p-3 text-xs text-sky-950 dark:border-sky-500/25 dark:border-l-sky-400 dark:bg-sky-950/30 dark:text-sky-200">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 font-display font-bold">
                                <StickyNote className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                                {runNotesAdded.length > 0 && runNotesUpdated.length === 0
                                  ? runNotesAdded.length === 1
                                    ? 'Attached Note to Run'
                                    : `Attached ${runNotesAdded.length} Run Notes`
                                  : runNotesUpdated.length > 0 && runNotesAdded.length === 0
                                    ? runNotesUpdated.length === 1
                                      ? 'Updated Run Note'
                                      : `Updated ${runNotesUpdated.length} Run Notes`
                                    : 'Updated Run Notes'}
                              </span>
                            </div>
                            <ul className="mt-2 divide-y divide-black/[0.06] border-t border-black/[0.06] pt-1.5 dark:divide-white/[0.08] dark:border-white/[0.08]">
                              {runNotesAdded.map((n) => (
                                <li
                                  key={`${msg.id}-rnadd-${n.id}`}
                                  className="py-1.5 first:pt-0.5 last:pb-0"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                      <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-900 dark:bg-sky-500/20 dark:text-sky-300">
                                        Run Note
                                      </span>
                                      <span className="truncate">{n.runName}</span>
                                      <span className="font-mono-num text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                                        · {formatShortDate(n.runDate)}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenRunDate ? onOpenRunDate(n.runDate) : onOpenDashboard()
                                      }
                                      className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-sky-800 hover:underline dark:text-sky-300"
                                    >
                                      View Run <ArrowRight className="h-3 w-3" />
                                    </button>
                                  </div>
                                  <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-stone-700 dark:text-stone-300">
                                    {n.content}
                                  </p>
                                </li>
                              ))}
                              {runNotesUpdated.map((n) => (
                                <li
                                  key={`${msg.id}-rnupd-${n.id}`}
                                  className="py-1.5 first:pt-0.5 last:pb-0"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                      <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-900 dark:bg-sky-500/20 dark:text-sky-300">
                                        Updated Note
                                      </span>
                                      <span className="truncate">{n.runName}</span>
                                      <span className="font-mono-num text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                                        · {formatShortDate(n.runDate)}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenRunDate ? onOpenRunDate(n.runDate) : onOpenDashboard()
                                      }
                                      className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-sky-800 hover:underline dark:text-sky-300"
                                    >
                                      View Run <ArrowRight className="h-3 w-3" />
                                    </button>
                                  </div>
                                  <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-stone-700 dark:text-stone-300">
                                    {n.content}
                                  </p>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* Auto-saved VDOT */}
                        {!isUser && msg.actions?.vdotUpdated && (
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            <span className="inline-flex items-center gap-1 rounded-lg bg-sky-100/80 px-2.5 py-1 text-[11px] font-bold text-sky-900 dark:bg-sky-500/20 dark:text-sky-300">
                              ✓ Saved VDOT {msg.actions.vdotUpdated.value.toFixed(1)}
                              <span className="font-semibold text-sky-800/80 dark:text-sky-300/80">
                                · {msg.actions.vdotUpdated.detail}
                              </span>
                            </span>
                          </div>
                        )}

                        {/* Inline Memory Action Pills (auto-applied Field Notes) */}
                        {!isUser &&
                          (memoriesAdded.length > 0 ||
                            memoriesUpdated.length > 0 ||
                            memoriesRemoved.length > 0) && (
                            <div className="mt-2.5 flex flex-wrap gap-2">
                              {memoriesAdded.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveAccordion('notes');
                                    setSidebarOpen(true);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg bg-violet-100/80 px-2.5 py-1 text-[11px] font-bold text-violet-900 transition hover:bg-violet-200/80 dark:bg-violet-500/20 dark:text-violet-300 dark:hover:bg-violet-500/30"
                                >
                                  ✓ Saved {memoriesAdded.length}{' '}
                                  {memoriesAdded.length === 1 ? 'note' : 'notes'} to Field Notes
                                </button>
                              )}
                              {memoriesUpdated.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveAccordion('notes');
                                    setSidebarOpen(true);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg bg-violet-100/80 px-2.5 py-1 text-[11px] font-bold text-violet-900 transition hover:bg-violet-200/80 dark:bg-violet-500/20 dark:text-violet-300 dark:hover:bg-violet-500/30"
                                >
                                  Updated {memoriesUpdated.length}{' '}
                                  {memoriesUpdated.length === 1 ? 'note' : 'notes'}
                                </button>
                              )}
                              {memoriesRemoved.length > 0 && (
                                <span className="inline-flex items-center rounded-lg bg-slop-panel px-2.5 py-1 text-[11px] font-semibold text-stone-600 dark:text-stone-400">
                                  Retired {memoriesRemoved.length}{' '}
                                  {memoriesRemoved.length === 1 ? 'note' : 'notes'}
                                </span>
                              )}
                            </div>
                          )}
                      </div>

                      <div className={`mt-1.5 text-[0.6875rem] font-medium text-stone-400 dark:text-stone-500 ${isUser ? 'px-1' : ''}`}>
                        {formatDateTime(msg.createdAt)}
                      </div>
                    </div>
                  );
                })}

                {/* Optimistic message + witty Coach loading */}
                {pendingUserText && (
                  <>
                    <div className="flex flex-col items-end">
                      <div className="bg-slop-accent max-w-[85%] break-words rounded-2xl px-4 py-2.5 text-sm leading-relaxed text-white sm:max-w-[74%]">
                        <div className="whitespace-pre-wrap break-words">{pendingUserText}</div>
                      </div>
                      <span className="mt-1 px-1 text-[10px] font-medium text-stone-400 dark:text-stone-500">
                        Sending...
                      </span>
                    </div>

                    <div className="flex flex-col items-start">
                      <div
                        role="status"
                        aria-live="polite"
                        className="inline-flex max-w-[88%] items-center gap-2.5 py-1 text-xs font-semibold text-stone-600 dark:text-stone-300 sm:max-w-[78%]"
                      >
                        <div
                          className="h-6 w-6 shrink-0 overflow-hidden rounded-lg"
                          style={{ backgroundColor: theme.highlight }}
                        >
                          <MascotImage
                            src={theme.mascotSrc}
                            avifSrc={theme.mascotAvifSrc}
                            alt=""
                            ariaHidden={true}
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
        </div>

        )}

        {/* Composer: one card holding the message, the chat model and the send button */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (showMobileList) sendFromList();
            else void sendMessage();
          }}
          className="shrink-0 bg-slop-ground px-3 pb-3 pt-2 sm:px-6"
        >
          <div className="slop-composer mx-auto max-w-3xl rounded-[1.375rem] px-3 pb-2 pt-2.5">
            <label htmlFor={composerInputId} className="sr-only">
              {showMobileList ? 'Start a new chat with Coach' : 'Message Coach'}
            </label>
            <textarea
              ref={textareaRef}
              id={composerInputId}
              name="message"
              rows={1}
              enterKeyHint="send"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (e.nativeEvent.isComposing || e.keyCode === 229) {
                    return;
                  }
                  if (showMobileList) sendFromList();
                  else void sendMessage();
                }
              }}
              // On the list the next chat can be written while a reply is on its way.
              disabled={sending && !showMobileList}
              placeholder={showMobileList ? 'Start a new chat...' : 'Message Coach...'}
              className="slop-autogrow-textarea block min-h-7 resize-none bg-transparent px-1 py-0.5 text-base leading-snug font-medium text-slop-ink outline-none placeholder:text-stone-500 disabled:opacity-60 dark:placeholder:text-stone-400 sm:text-sm sm:leading-normal"
            />
            <div className="mt-1.5 flex items-center gap-2">
                <div className="relative min-w-0 max-w-[16rem]">
                  <button
                    ref={modelTriggerRef}
                    type="button"
                    popoverTarget={modelPopoverId}
                    aria-label={`Chat model: ${activeChatModelLabel}`}
                    aria-haspopup={showChatEffort ? 'dialog' : 'listbox'}
                    aria-expanded={modelMenuOpen}
                    aria-controls={modelPopoverId}
                    disabled={savingModel || sending}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault();
                        modelPopoverRef.current?.showPopover?.();
                      }
                    }}
                    className="inline-flex h-8 max-w-full items-center gap-1 rounded-full border border-black/[0.09] bg-slop-ground px-3 text-xs font-semibold text-stone-700 transition hover:bg-black/[0.04] disabled:opacity-60 pointer-coarse:h-9 dark:border-white/[0.12] dark:text-stone-200 dark:hover:bg-white/[0.06]"
                  >
                    <span className="truncate">{activeChatModelLabel}</span>
                    <ChevronDown
                      aria-hidden="true"
                      className={`h-3 w-3 shrink-0 text-stone-500 transition-transform duration-150 dark:text-stone-400 ${
                        modelMenuOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  <div
                    ref={modelPopoverRef}
                    id={modelPopoverId}
                    popover="auto"
                    role={showChatEffort ? 'dialog' : undefined}
                    aria-label={
                      chatEffort && showChatEffort
                        ? `Chat model and ${chatEffort.label.toLowerCase()}`
                        : undefined
                    }
                    className="slop-popover slop-msg-in max-h-80 min-w-[230px] max-w-[calc(100dvw-2rem)] overflow-y-auto rounded-2xl border border-black/[0.1] bg-slop-surface p-1.5 shadow-lg dark:border-white/[0.12]"
                  >
                    <div
                      role="listbox"
                      aria-label="Select chat model"
                      onKeyDown={handleModelListboxKeyDown}
                    >
                      {modelOptions.map((m, idx) => {
                        const selected = m.id === activeChatModel;
                        return (
                          <button
                            key={m.id || '__default__'}
                            ref={(el) => {
                              modelOptionRefs.current[idx] = el;
                            }}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onMouseEnter={() => setHighlightedModelIdx(idx)}
                            onClick={() => void handleSelectChatModel(m.id)}
                            className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs transition ${
                              selected
                                ? 'bg-slop-soft-tint text-slop-accent font-bold'
                                : 'font-medium text-stone-700 hover:bg-slop-panel hover:text-slop-ink dark:text-stone-300'
                            }`}
                          >
                            <span className="truncate">{m.label}</span>
                            {selected && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>

                    {chatEffort && showChatEffort && (
                      <div className="mt-1.5 border-t border-black/[0.08] px-2 pb-1 pt-2 dark:border-white/[0.1]">
                        <div className="text-[0.625rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                          {chatEffort.label}
                        </div>
                        <div
                          role="radiogroup"
                          aria-label={chatEffort.label}
                          className="mt-1.5 flex flex-wrap gap-1"
                        >
                          {['', ...availableChatEfforts].map((effort) => {
                            const selected = effort === activeChatEffort;
                            return (
                              <button
                                key={effort || '__default__'}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                onClick={() => void handleSelectChatEffort(effort)}
                                className={`rounded-lg px-2 py-1 text-[0.6875rem] font-semibold transition ${
                                  selected
                                    ? 'bg-slop-accent text-white'
                                    : 'bg-slop-panel text-stone-700 hover:bg-black/[0.08] dark:text-stone-300 dark:hover:bg-white/[0.1]'
                                }`}
                              >
                                {formatReasoningEffortLabel(effort)}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

              <span className="flex-1" />

              <button
                type="submit"
                disabled={
                  sending || loading || (loadingSession && !showMobileList) || !draft.trim()
                }
                aria-label={sending ? 'Sending message' : 'Send message'}
                title="Send"
                className="slop-btn bg-slop-accent inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white transition disabled:opacity-40 pointer-coarse:h-10 pointer-coarse:w-10"
              >
                {sending ? (
                  <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" />
                ) : (
                  <ArrowUp aria-hidden="true" className="h-[1.125rem] w-[1.125rem] stroke-[2.5]" />
                )}
              </button>
            </div>
          </div>
        </form>
      </div>

      {/* ==================== DESKTOP PUSH-OVER RIGHT SIDEBAR (lg+) ==================== */}
      <aside
        id={desktopSidebarId}
        aria-label="Sessions and Field Notes"
        inert={!sidebarOpen || !isDesktopViewport}
        className="slop-push-sidebar hidden shrink-0 overflow-hidden border-black/[0.08] dark:border-white/[0.08] lg:grid"
        style={{
          gridTemplateColumns: sidebarOpen ? '384px' : '0px',
          opacity: sidebarOpen ? 1 : 0,
          borderLeftWidth: sidebarOpen ? '1px' : '0px',
        }}
      >
        <div className="h-full w-[384px] min-w-0 overflow-hidden">
          {isDesktopViewport ? renderSidebarContent() : null}
        </div>
      </aside>

      {/* ==================== MOBILE MODAL SLIDE-OVER DRAWER (< lg) ==================== */}
      <dialog
        ref={mobileDrawerRef}
        id={mobileDrawerId}
        aria-label="Field Notes and this week"
        onClose={() => {
          if (!isDesktopViewport) setSidebarOpen(false);
        }}
        onClick={(e) => {
          if (e.target === mobileDrawerRef.current) {
            setSidebarOpen(false);
          }
        }}
        className="slop-drawer-dialog lg:hidden"
      >
        <div className="slop-drawer-sheet">
          {!isDesktopViewport ? renderSidebarContent({ includeSessions: false }) : null}
        </div>
      </dialog>
    </div>
  );
}
