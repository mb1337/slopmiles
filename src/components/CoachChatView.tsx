import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Dumbbell,
  Flag,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AgyModelInfo,
  AppSettings,
  CoachChatMessage,
  CoachChatSession,
  CoachMemory,
  CoachMemoryCategory,
  LiveRunsSyncState,
  MacrocycleRoadmap,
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
import {
  COACH_CHAT_LOADING_MESSAGES,
  useRotatingLoadingMessage,
} from '../lib/loadingMessages';
import {
  DEFAULT_AGY_MODELS,
  DEFAULT_CODEX_MODELS,
  DEFAULT_CODEX_REASONING_EFFORTS,
  formatReasoningEffortLabel,
} from '../lib/models';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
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
  const [agyModels, setAgyModels] = useState<AgyModelInfo[]>(DEFAULT_AGY_MODELS);
  const [codexModels, setCodexModels] = useState<AgyModelInfo[]>(DEFAULT_CODEX_MODELS);
  const [savingModel, setSavingModel] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [highlightedModelIdx, setHighlightedModelIdx] = useState(0);
  const [isDesktopViewport, setIsDesktopViewport] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );

  // Push-over sidebar state (accordion: Sessions, Field Notes, Remaining This Week)
  const [sidebarOpen, setSidebarOpen] = useState(false);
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
  const [expandedProposalKeys, setExpandedProposalKeys] = useState<Set<string>>(new Set());

  const threadContainerRef = useRef<HTMLDivElement | null>(null);
  const hasInitialScrolledRef = useRef(false);
  const sessionRequestIdRef = useRef(0);
  const sessionFocusTimeRef = useRef<number | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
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

  useEffect(() => {
    if (sending) return;
    if (draft.length === 0) {
      clearCoachDraft();
      return;
    }
    const sessionTarget: CoachDraftSessionTarget = loading
      ? initialDraft.sessionTarget
      : activeSessionId
        ? { kind: 'session', sessionId: activeSessionId }
        : { kind: 'new' };
    saveCoachDraft({ text: draft, sessionTarget });
  }, [draft, activeSessionId, loading, sending, initialDraft]);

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
  }, [loading, loadingSession, messages.length, pendingUserText, sending]);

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

  const sendMessage = async () => {
    const text = draft.trim();
    if (!text || sending || loading || loadingSession) return;

    const targetSessionId = activeSessionId;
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
        allowDemoFallback: true,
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
        const adjusted = res.assistantMessage.actions?.updatedWorkouts ?? [];
        if (adjusted.length > 0) {
          setRecentlyAdjustedDates(new Set(adjusted.map((u) => u.date)));
        }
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

  const handleStartNewSession = () => {
    if (sending) return;
    sessionRequestIdRef.current += 1;
    sessionFocusTimeRef.current = null;
    setError(null);
    setLoadingSession(false);
    setSessionTab('active');
    setActiveSessionId(null);
    setMessages([]);
    setRecentlyAdjustedDates(new Set());
    hasInitialScrolledRef.current = false;
    if (window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
    textareaRef.current?.focus();
  };

  const handleSelectSession = async (sessionId: string) => {
    if (sending || sessionId === activeSessionId) {
      if (window.innerWidth < 1024) setSidebarOpen(false);
      return;
    }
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

  const toggleProposalDetail = (key: string) => {
    setExpandedProposalKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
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

  const isCodex = settings.aiProvider === 'codex_cli';

  useEffect(() => {
    if (isCodex) {
      if (settings.codexCliAvailable) {
        void api
          .listCodexModels()
          .then((res) => {
            if (res.models.length > 0) setCodexModels(res.models);
          })
          .catch(() => undefined);
      }
    } else if (settings.agyCliAvailable) {
      void api
        .listAgyModels()
        .then((res) => {
          if (res.models.length > 0) setAgyModels(res.models);
        })
        .catch(() => undefined);
    }
  }, [isCodex, settings.agyCliAvailable, settings.codexCliAvailable]);

  const activeChatModel = isCodex ? settings.codexChatModel : settings.agyChatModel;
  const activeChatEffort = isCodex ? settings.codexChatReasoningEffort : '';
  const availableChatModels = isCodex ? codexModels : agyModels;
  const defaultCodexModel = useMemo(
    () => codexModels.find((m) => m.isDefault),
    [codexModels]
  );
  const availableCodexChatEfforts = useMemo(() => {
    if (!isCodex) return [] as string[];
    const selectedObj =
      codexModels.find((m) => m.id === settings.codexChatModel) ?? defaultCodexModel;
    const base =
      selectedObj?.reasoningEfforts && selectedObj.reasoningEfforts.length > 0
        ? [...selectedObj.reasoningEfforts]
        : [...DEFAULT_CODEX_REASONING_EFFORTS];
    if (
      settings.codexChatReasoningEffort &&
      !base.includes(settings.codexChatReasoningEffort)
    ) {
      base.push(settings.codexChatReasoningEffort);
    }
    return base;
  }, [isCodex, codexModels, defaultCodexModel, settings.codexChatModel, settings.codexChatReasoningEffort]);

  const modelOptions = useMemo(() => {
    const list = availableChatModels.map((m) => ({ id: m.id, label: m.label }));
    if (isCodex) {
      const defaultEntry = {
        id: '',
        label: defaultCodexModel
          ? `Default (${defaultCodexModel.label})`
          : 'Default (Codex CLI)',
      };
      const withCustom =
        activeChatModel && !list.some((m) => m.id === activeChatModel)
          ? [{ id: activeChatModel, label: activeChatModel }, ...list]
          : list;
      return [defaultEntry, ...withCustom];
    }
    if (activeChatModel && !list.some((m) => m.id === activeChatModel)) {
      return [{ id: activeChatModel, label: activeChatModel }, ...list];
    }
    return list;
  }, [isCodex, availableChatModels, activeChatModel, defaultCodexModel]);

  const activeChatModelLabel = useMemo(() => {
    const match = modelOptions.find((m) => m.id === activeChatModel);
    const baseLabel = match?.label ?? (activeChatModel || 'Codex CLI');
    if (isCodex && activeChatEffort) {
      return `${baseLabel} · ${formatReasoningEffortLabel(activeChatEffort)}`;
    }
    return baseLabel;
  }, [modelOptions, activeChatModel, isCodex, activeChatEffort]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const handleChange = () => setIsDesktopViewport(mq.matches);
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
    pop.style.top = `${rect.bottom + 6}px`;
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
        isCodex ? { codexChatModel: nextModel } : { agyChatModel: nextModel }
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
    if (nextEffort === activeChatEffort) return;
    setSavingModel(true);
    setError(null);
    try {
      const res = await api.updateSettings({ codexChatReasoningEffort: nextEffort });
      onSettingsUpdated(res.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingModel(false);
    }
  };

  const renderSidebarContent = () => {
    const sessionsExpanded = activeAccordion === 'sessions';
    const notesExpanded = activeAccordion === 'notes';
    const weekExpanded = activeAccordion === 'week';

    return (
      <div className="flex h-full flex-col bg-slop-rail">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.07] px-5 py-3.5 dark:border-white/[0.08]">
          <h2 className="font-display text-base font-bold text-slop-ink">Sessions &amp; Notes</h2>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-stone-600 transition hover:bg-black/[0.06] dark:text-stone-300 dark:hover:bg-white/[0.1]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* ==================== ACCORDION 1: SESSIONS ==================== */}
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
              {archivedSessions.length > 0 && (
                <div className="mb-2 flex items-center gap-1.5 px-1">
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

              {sessionTab === 'active' && activeSessionId === null && (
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
                    const isArchived = Boolean(sess.archivedAt);
                    const isBusy =
                      deletingSessionId === sess.id || archivingSessionId === sess.id;
                    return (
                      <div
                        key={sess.id}
                        className={`group flex items-start gap-2 border-l-2 px-2.5 py-2.5 transition ${
                          isActive
                            ? 'border-slop-accent bg-slop-soft-tint/65'
                            : 'border-transparent hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void handleSelectSession(sess.id)}
                          disabled={sending || isBusy}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-bold text-slop-ink">
                              {sess.title}
                            </span>
                          </div>
                          {sess.lastMessagePreview && (
                            <p className="mt-0.5 line-clamp-2 break-words text-[11px] leading-snug text-stone-500 dark:text-stone-400">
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
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-stone-400 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40 dark:text-stone-500 dark:hover:bg-rose-500/20 dark:hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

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
                                    title={`Matched to synced run: ${workout.matchedRun.name}`}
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
                              {workout.targetPaceDescription?.trim()
                                ? ` · ${workout.targetPaceDescription.trim()}`
                                : ''}
                            </div>
                            {workout.matchedRun && (
                              <div className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                                ✓ Matched: {workout.matchedRun.name}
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
        {/* Clean Chat Header */}
        <div className="relative z-20 flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.07] bg-slop-ground px-4 py-2.5 dark:border-white/[0.08] sm:px-6 sm:py-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div
              className="hidden h-8 w-8 shrink-0 overflow-hidden rounded-xl lg:block"
              style={{ backgroundColor: theme.highlight }}
            >
              <MascotImage
                src={theme.mascotSrc}
                avifSrc={theme.mascotAvifSrc}
                alt=""
                ariaHidden={true}
              />
            </div>

            <h1 className="sr-only font-display text-lg font-bold text-slop-ink sm:not-sr-only sm:shrink-0">
              Chat
            </h1>

            <div className="relative min-w-0 max-w-full sm:max-w-[260px]">
              <button
                ref={modelTriggerRef}
                type="button"
                popoverTarget={modelPopoverId}
                aria-label={`Chat model: ${activeChatModelLabel}`}
                aria-haspopup={isCodex ? 'dialog' : 'listbox'}
                aria-expanded={modelMenuOpen}
                aria-controls={modelPopoverId}
                disabled={savingModel || sending}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    modelPopoverRef.current?.showPopover?.();
                  }
                }}
                className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground px-3 py-1.5 text-xs font-semibold pointer-coarse:min-h-11 text-stone-700 transition hover:bg-slop-panel disabled:opacity-60 dark:border-white/[0.12] dark:text-stone-200"
              >
                <span className="truncate">{activeChatModelLabel}</span>
                <ChevronDown
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 shrink-0 text-stone-500 transition-transform duration-150 dark:text-stone-400 ${
                    modelMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              <div
                ref={modelPopoverRef}
                id={modelPopoverId}
                popover="auto"
                role={isCodex ? 'dialog' : undefined}
                aria-label={isCodex ? 'Chat model and reasoning effort' : undefined}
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

                {isCodex && (
                  <div className="mt-1.5 border-t border-black/[0.08] px-2 pb-1 pt-2 dark:border-white/[0.1]">
                    <div className="text-[0.625rem] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                      Reasoning Effort
                    </div>
                    <div
                      role="radiogroup"
                      aria-label="Reasoning effort"
                      className="mt-1.5 flex flex-wrap gap-1"
                    >
                      {['', ...availableCodexChatEfforts].map((effort) => {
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
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {activeSession && !activeSession.archivedAt && (
              <button
                type="button"
                onClick={() => void handleArchiveSession(activeSession.id, true)}
                disabled={sending || Boolean(archivingSessionId) || Boolean(deletingSessionId)}
                title="Archive this chat (find it later under Sessions → Archived)"
                // On phones this lives in the Sessions drawer, keeping the header uncluttered.
                className="slop-btn hidden h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground px-3 text-xs font-bold text-stone-700 transition hover:bg-slop-panel hover:text-slop-ink disabled:opacity-45 dark:border-white/[0.1] dark:text-stone-300 sm:inline-flex"
              >
                <Archive aria-hidden="true" className="h-3.5 w-3.5" />
                Archive
              </button>
            )}

            <button
              type="button"
              onClick={handleStartNewSession}
              disabled={sending || (activeSessionId === null && messages.length === 0)}
              aria-label="New session"
              title="New session"
              className="slop-btn inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-black/[0.09] bg-slop-ground text-xs font-bold text-slop-ink transition hover:bg-slop-panel disabled:opacity-45 dark:border-white/[0.1] sm:w-auto sm:px-3 pointer-coarse:h-11 pointer-coarse:w-11 sm:pointer-coarse:w-auto"
            >
              <Plus className="h-4 w-4 stroke-[2.5] text-slop-accent sm:h-3.5 sm:w-3.5" />
              <span className="hidden sm:inline">New</span>
            </button>

            <button
              type="button"
              aria-expanded={sidebarOpen}
              aria-controls={isDesktopViewport ? desktopSidebarId : mobileDrawerId}
              onClick={() => setSidebarOpen((prev) => !prev)}
              title={`${memories.length} field ${memories.length === 1 ? 'note' : 'notes'}`}
              className={`slop-btn inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-bold text-slop-ink transition sm:gap-2 sm:px-3 pointer-coarse:min-h-11 ${
                sidebarOpen
                  ? 'border-slop-accent bg-slop-soft-tint/70'
                  : 'border-black/[0.09] bg-slop-ground hover:bg-slop-panel dark:border-white/[0.12]'
              }`}
            >
              <FieldNotesIcon />
              <span className="hidden sm:inline">Sessions &amp; Notes</span>
              <span className="sm:hidden">Sessions</span>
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
        </div>

        {/* Archived session banner */}
        {activeSession?.archivedAt && (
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

        {/* Message Thread */}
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
            ) : (
              <>
                {messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  const proposal = msg.actions?.proposal;
                  const updatedWorkouts = msg.actions?.updatedWorkouts ?? [];
                  const racesAdded = msg.actions?.racesAdded ?? [];
                  const racesUpdated = msg.actions?.racesUpdated ?? [];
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

                        {/* Staged Plan & Race Proposal Strip (Pending / Applied / Discarded) */}
                        {!isUser && proposal && (
                          <div
                            className={`mt-3.5 rounded-xl border border-l-3 p-3.5 text-xs ${
                              proposal.status === 'pending'
                                ? 'border-amber-200/90 border-l-amber-500 bg-amber-50/55 text-amber-950 dark:border-amber-500/25 dark:border-l-amber-400 dark:bg-amber-950/30 dark:text-amber-200'
                                : proposal.status === 'applied'
                                  ? 'border-emerald-200/90 border-l-emerald-500 bg-emerald-50/50 text-emerald-950 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/30 dark:text-emerald-200'
                                  : 'border-black/[0.08] border-l-stone-400 bg-slop-panel text-stone-600 dark:border-white/[0.08] dark:text-stone-400'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 font-display font-bold">
                                <Calendar className="h-3.5 w-3.5" />
                                {proposal.status === 'pending'
                                  ? 'Proposed Changes'
                                  : proposal.status === 'applied'
                                    ? 'Changes Applied'
                                    : proposal.status === 'superseded'
                                      ? 'Replaced by a Newer Proposal'
                                      : 'Proposed Changes Discarded'}
                              </span>

                              {proposal.status === 'applied' && (
                                <div className="flex items-center gap-2.5">
                                  {((proposal.workouts?.length ?? 0) > 0 ||
                                    Boolean(proposal.reviewAmendment)) && (
                                    <button
                                      type="button"
                                      onClick={onOpenDashboard}
                                      className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
                                    >
                                      Full Plan <ArrowRight className="h-3 w-3" />
                                    </button>
                                  )}
                                  {proposal.reviewAmendment && onOpenReviews && (
                                    <button
                                      type="button"
                                      onClick={onOpenReviews}
                                      className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
                                    >
                                      Review <ArrowRight className="h-3 w-3" />
                                    </button>
                                  )}
                                  {proposal.roadmap && onOpenAssessment && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenAssessment()}
                                      className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
                                    >
                                      Roadmap <ArrowRight className="h-3 w-3" />
                                    </button>
                                  )}
                                  {(proposal.workouts?.length ?? 0) === 0 &&
                                    !proposal.reviewAmendment &&
                                    ((proposal.runCorrections?.length ?? 0) > 0 ||
                                      (proposal.runCorrectionsRemoved?.length ?? 0) > 0 ||
                                      (proposal.runNotesRemoved?.length ?? 0) > 0) && (
                                      <button
                                        type="button"
                                        onClick={onOpenDashboard}
                                        className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
                                      >
                                        View Runs <ArrowRight className="h-3 w-3" />
                                      </button>
                                    )}
                                  {((proposal.racesAdded?.length ?? 0) +
                                    (proposal.racesUpdated?.length ?? 0) +
                                    (proposal.racesRemoved?.length ?? 0)) > 0 && (
                                    <button
                                      type="button"
                                      onClick={onOpenRaces}
                                      className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
                                    >
                                      Races <ArrowRight className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>

                            {(proposal.status === 'pending' || proposal.status === 'applied') && (
                              <div className="mt-2.5 space-y-2 border-t border-black/[0.06] pt-2 dark:border-white/[0.08]">
                                {proposal.workouts && proposal.workouts.length > 0 && (
                                  <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                                    {proposal.workouts.map((u) => {
                                      const newStyle =
                                        WORKOUT_STYLES[u.newType] ?? WORKOUT_STYLES.easy;
                                      const detailKey = `${msg.id}-${u.date}`;
                                      const expanded = expandedProposalKeys.has(detailKey);
                                      const strength = normalizeStrengthAddon(
                                        u.patch.strengthAddon
                                      );
                                      return (
                                        <li
                                          key={detailKey}
                                          className="py-2 first:pt-0.5 last:pb-0.5"
                                        >
                                          <div className="flex items-start justify-between gap-2">
                                            <div className="min-w-0 flex-1">
                                              <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                                <span>
                                                  {u.dayOfWeek.slice(0, 3)} (
                                                  {formatShortDate(u.date)})
                                                </span>
                                                <span className="text-stone-400 dark:text-stone-500">·</span>
                                                <span className="text-stone-400 line-through dark:text-stone-500">
                                                  {u.previousTitle}
                                                </span>
                                                <span>→</span>
                                                <span>{u.newTitle}</span>
                                                <span
                                                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${newStyle.bg} ${newStyle.text}`}
                                                >
                                                  {newStyle.label}
                                                  {u.newDurationMinutes > 0
                                                    ? ` · ${u.newDurationMinutes}m`
                                                    : ''}
                                                </span>
                                              </div>
                                              <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-400">
                                                {u.changeSummary}
                                              </p>
                                            </div>
                                            <button
                                              type="button"
                                              onClick={() => toggleProposalDetail(detailKey)}
                                              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold text-stone-500 hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-400 dark:hover:bg-white/[0.08]"
                                            >
                                              {expanded ? 'Hide' : 'Details'}
                                            </button>
                                          </div>

                                          {expanded && (
                                            <div className="mt-2 space-y-1.5 border-l-2 border-black/[0.1] pl-3 text-[11px] text-stone-700 dark:border-white/[0.12] dark:text-stone-300">
                                              {(u.patch.targetPaceDescription?.trim() ||
                                                u.patch.targetHrZone?.trim()) && (
                                                <div className="font-mono-num text-stone-600 dark:text-stone-400">
                                                  {[
                                                    u.patch.targetPaceDescription?.trim(),
                                                    u.patch.targetHrZone?.trim(),
                                                  ]
                                                    .filter(Boolean)
                                                    .join(' · ')}
                                                </div>
                                              )}
                                              {u.patch.details && (
                                                <MarkdownContent content={u.patch.details} />
                                              )}
                                              {strength && (
                                                <div className="border-l-2 border-violet-500 pl-2.5 text-violet-950 dark:text-violet-200">
                                                  <span className="font-bold">Strength: </span>
                                                  <MarkdownContent content={strength} />
                                                </div>
                                              )}
                                            </div>
                                          )}
                                        </li>
                                      );
                                    })}
                                  </ul>
                                )}

                                {((proposal.racesAdded?.length ?? 0) > 0 ||
                                  (proposal.racesUpdated?.length ?? 0) > 0 ||
                                  (proposal.racesRemoved?.length ?? 0) > 0) && (
                                  <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                                    {(proposal.racesAdded ?? []).map((r) => (
                                      <li
                                        key={`${msg.id}-padd-${r.tempId}`}
                                        className="py-1.5 first:pt-0.5 last:pb-0.5"
                                      >
                                        <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                          <Flag className="h-3 w-3 text-rose-600 dark:text-rose-400" />
                                          <span className="rounded px-1.5 py-0.5 text-[10px] bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                                            Add Race
                                          </span>
                                          <span>{r.name}</span>
                                          <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                                            · {r.distance} · {formatShortDate(r.date)}
                                            {r.goalTime ? ` · ${r.goalTime}` : ''}
                                          </span>
                                        </div>
                                        {r.notes && (
                                          <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-400">
                                            {r.notes}
                                          </p>
                                        )}
                                      </li>
                                    ))}
                                    {(proposal.racesUpdated ?? []).map((r) => (
                                      <li
                                        key={`${msg.id}-pupd-${r.id}`}
                                        className="py-1.5 first:pt-0.5 last:pb-0.5"
                                      >
                                        <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                          <Flag className="h-3 w-3 text-rose-600 dark:text-rose-400" />
                                          <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-800 dark:bg-sky-500/20 dark:text-sky-300">
                                            Edit Race
                                          </span>
                                          <span>{r.name}</span>
                                          <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                                            · {formatShortDate(r.date)}
                                          </span>
                                        </div>
                                        <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-400">
                                          {r.changeSummary}
                                        </p>
                                      </li>
                                    ))}
                                    {(proposal.racesRemoved ?? []).map((r) => (
                                      <li
                                        key={`${msg.id}-prem-${r.id}`}
                                        className="py-1.5 first:pt-0.5 last:pb-0.5"
                                      >
                                        <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                          <Flag className="h-3 w-3 text-rose-600 dark:text-rose-400" />
                                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
                                            Remove Race
                                          </span>
                                          <span className="line-through text-stone-500 dark:text-stone-400">
                                            {r.name}
                                          </span>
                                          <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                                            · {r.distance} · {formatShortDate(r.date)}
                                          </span>
                                        </div>
                                      </li>
                                    ))}
                                  </ul>
                                )}

                                {(proposal.notesRemoved?.length ?? 0) > 0 && (
                                  <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                                    {(proposal.notesRemoved ?? []).map((n) => (
                                      <li
                                        key={`${msg.id}-pnrem-${n.id}`}
                                        className="py-1.5 first:pt-0.5 last:pb-0.5"
                                      >
                                        <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
                                            Retire Note
                                          </span>
                                          <span className="line-through text-stone-500 dark:text-stone-400">
                                            {n.content}
                                          </span>
                                        </div>
                                      </li>
                                    ))}
                                  </ul>
                                )}

                                {(proposal.runNotesRemoved?.length ?? 0) > 0 && (
                                  <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                                    {(proposal.runNotesRemoved ?? []).map((n) => (
                                      <li
                                        key={`${msg.id}-prnrem-${n.id}`}
                                        className="py-1.5 first:pt-0.5 last:pb-0.5"
                                      >
                                        <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                          <StickyNote className="h-3 w-3 shrink-0 text-rose-600 dark:text-rose-400" />
                                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
                                            Remove Run Note
                                          </span>
                                          <span className="truncate">{n.runName}</span>
                                          <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                                            · {formatShortDate(n.runDate)}
                                          </span>
                                        </div>
                                        <p className="mt-0.5 text-[11px] line-through text-stone-500 dark:text-stone-400">
                                          {n.content}
                                        </p>
                                      </li>
                                    ))}
                                  </ul>
                                )}

                                {((proposal.runCorrections?.length ?? 0) > 0 ||
                                  (proposal.runCorrectionsRemoved?.length ?? 0) > 0) && (
                                  <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                                    {(proposal.runCorrections ?? []).map((c) => {
                                      const detailKey = `${msg.id}-rcorr-${c.runId}`;
                                      const expanded = expandedProposalKeys.has(detailKey);
                                      const after = computeEffectiveRunValues(
                                        c.original,
                                        c.overrides
                                      );
                                      return (
                                        <li
                                          key={detailKey}
                                          className="py-2 first:pt-0.5 last:pb-0.5"
                                        >
                                          <div className="flex items-start justify-between gap-2">
                                            <div className="min-w-0 flex-1">
                                              <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                                <Pencil className="h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" />
                                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-900 dark:bg-amber-500/20 dark:text-amber-300">
                                                  {c.isUpdate ? 'Update Correction' : 'Correct Run'}
                                                </span>
                                                <span className="truncate">{c.runName}</span>
                                                <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                                                  · {formatShortDate(c.runDate)}
                                                </span>
                                              </div>
                                              <p className="font-mono-num mt-0.5 text-[11px] font-semibold text-stone-700 dark:text-stone-300">
                                                {c.changeSummary}
                                              </p>
                                              <p className="mt-0.5 text-[11px] italic text-stone-500 dark:text-stone-400">
                                                “{c.reason}”
                                              </p>
                                            </div>
                                            <button
                                              type="button"
                                              onClick={() => toggleProposalDetail(detailKey)}
                                              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold text-stone-500 hover:bg-black/[0.05] hover:text-slop-ink dark:text-stone-400 dark:hover:bg-white/[0.08]"
                                            >
                                              {expanded ? 'Hide' : 'Details'}
                                            </button>
                                          </div>

                                          {expanded && (
                                            <div className="mt-2 space-y-1.5 border-l-2 border-black/[0.1] pl-3 text-[11px] text-stone-700 dark:border-white/[0.12] dark:text-stone-300">
                                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                                <div>
                                                  <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400 dark:text-stone-500">
                                                    Original (Synced)
                                                  </div>
                                                  <div className="font-mono-num mt-0.5 text-stone-600 dark:text-stone-400">
                                                    {formatDistanceFromMeters(
                                                      c.original.distanceMeters,
                                                      units
                                                    )}{' '}
                                                    · {formatDuration(c.original.movingTimeSeconds)}{' '}
                                                    · {formatPace(c.original.averageSpeedMps, units)}
                                                    {c.original.averageHeartrate
                                                      ? ` · ${Math.round(c.original.averageHeartrate)} bpm`
                                                      : ''}
                                                    {c.original.totalElevationGainMeters > 0
                                                      ? ` · +${formatElevation(c.original.totalElevationGainMeters, units)}`
                                                      : ''}
                                                  </div>
                                                </div>
                                                <div>
                                                  <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                                                    Corrected
                                                  </div>
                                                  <div className="font-mono-num mt-0.5 font-semibold text-slop-ink">
                                                    {formatDistanceFromMeters(
                                                      after.distanceMeters,
                                                      units
                                                    )}{' '}
                                                    · {formatDuration(after.movingTimeSeconds)} ·{' '}
                                                    {formatPace(after.averageSpeedMps, units)}
                                                    {after.averageHeartrate
                                                      ? ` · ${Math.round(after.averageHeartrate)} bpm`
                                                      : ''}
                                                    {after.totalElevationGainMeters > 0
                                                      ? ` · +${formatElevation(after.totalElevationGainMeters, units)}`
                                                      : ''}
                                                  </div>
                                                </div>
                                              </div>
                                              <p className="text-[10px] text-stone-500 dark:text-stone-400">
                                                Original synced data is preserved and can be reverted anytime.
                                              </p>
                                            </div>
                                          )}
                                        </li>
                                      );
                                    })}

                                    {(proposal.runCorrectionsRemoved ?? []).map((rem) => (
                                      <li
                                        key={`${msg.id}-prrem-${rem.runId}`}
                                        className="py-2 first:pt-0.5 last:pb-0.5"
                                      >
                                        <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                          <RotateCcw className="h-3 w-3 shrink-0 text-rose-600 dark:text-rose-400" />
                                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-800 dark:bg-rose-500/20 dark:text-rose-300">
                                            Revert Run
                                          </span>
                                          <span className="truncate">{rem.runName}</span>
                                          <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                                            · {formatShortDate(rem.runDate)}
                                          </span>
                                        </div>
                                        <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-400">
                                          Restores original synced metrics
                                          {rem.previousReason ? ` (was: “${rem.previousReason}”)` : ''}.
                                        </p>
                                      </li>
                                    ))}
                                  </ul>
                                )}

                                {proposal.reviewAmendment && (
                                  <div className="py-1">
                                    <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                      <span className="rounded bg-slop-soft-tint px-1.5 py-0.5 text-[10px] text-slop-accent">
                                        Amend Review
                                      </span>
                                      <span className="font-mono-num text-[11px] text-stone-700 dark:text-stone-300">
                                        {formatShortDate(proposal.reviewAmendment.weekStartDate)} –{' '}
                                        {formatShortDate(
                                          proposal.reviewAmendment.extendedWeekEndDate ??
                                            proposal.reviewAmendment.weekEndDate
                                        )}
                                      </span>
                                      <span className="text-[11px] font-normal text-stone-400 dark:text-stone-500">
                                        · Plan {formatShortDate(proposal.reviewAmendment.planStartDate)}{' '}
                                        – {formatShortDate(proposal.reviewAmendment.planEndDate)}
                                      </span>
                                    </div>
                                    <p className="mt-1 text-[11px] text-stone-700 dark:text-stone-300">
                                      {proposal.reviewAmendment.summary ??
                                        proposal.reviewAmendment.reason}
                                    </p>
                                    {proposal.status === 'pending' && (
                                      <p className="mt-0.5 text-[10px] text-stone-500 dark:text-stone-400">
                                        Syncs latest runs and amends this review &amp; plan in place
                                        with any extra data added since.
                                      </p>
                                    )}
                                  </div>
                                )}

                                {proposal.roadmap && (
                                  <div className="py-1">
                                    <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-900 dark:bg-amber-500/20 dark:text-amber-300">
                                        {proposal.roadmap.isNew ? 'New Roadmap' : 'Macrocycle Roadmap'}
                                      </span>
                                      <span className="text-[11px] text-slop-ink">
                                        {proposal.roadmap.draft.title}
                                      </span>
                                      <span className="font-mono-num text-[11px] font-normal text-stone-500 dark:text-stone-400">
                                        · {formatShortDate(proposal.roadmap.draft.startDate)} –{' '}
                                        {formatShortDate(proposal.roadmap.draft.endDate)}
                                      </span>
                                      {proposal.roadmap.draft.goalRaceName && (
                                        <span className="rounded bg-fuchsia-100 px-1.5 py-0.5 text-[10px] text-fuchsia-900 dark:bg-fuchsia-500/20 dark:text-fuchsia-300">
                                          {proposal.roadmap.draft.goalRaceName}
                                        </span>
                                      )}
                                    </div>
                                    <p className="mt-1 text-[11px] text-stone-700 dark:text-stone-300">
                                      {proposal.roadmap.changeSummary}
                                    </p>
                                    {proposal.roadmap.draft.phases.length > 0 && (
                                      <ul className="mt-1.5 space-y-1 text-[11px] text-stone-600 dark:text-stone-400">
                                        {proposal.roadmap.draft.phases.map((phase) => (
                                          <li
                                            key={phase.id}
                                            className="flex flex-wrap items-baseline justify-between gap-x-2"
                                          >
                                            <span className="font-semibold text-slop-ink">
                                              {phase.name}{' '}
                                              <span className="font-normal text-stone-500 dark:text-stone-400">
                                                ({phase.weeksCount}w · {formatShortDate(phase.startDate)} –{' '}
                                                {formatShortDate(phase.endDate)})
                                              </span>
                                            </span>
                                            <span className="font-mono-num text-[10px] font-bold text-slop-accent">
                                              {phase.targetWeeklyMinutesMin === phase.targetWeeklyMinutesMax
                                                ? `${phase.targetWeeklyMinutesMin}m/wk`
                                                : `${phase.targetWeeklyMinutesMin}–${phase.targetWeeklyMinutesMax}m/wk`}
                                            </span>
                                            {phase.details && (
                                              <details className="basis-full">
                                                <summary className="w-fit cursor-pointer font-semibold">
                                                  Guidance for {phase.name}
                                                </summary>
                                                <MarkdownContent content={phase.details} className="mt-1" />
                                              </details>
                                            )}
                                          </li>
                                        ))}
                                      </ul>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}

                            {proposal.status === 'pending' && (
                              <div className="mt-3 flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={isDeciding}
                                  onClick={() => void handleApplyProposal(msg.id)}
                                  className="slop-btn bg-slop-accent inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white disabled:opacity-50"
                                >
                                  {isDeciding && proposal.reviewAmendment ? (
                                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Check className="h-3.5 w-3.5 stroke-[2.8]" />
                                  )}
                                  {isDeciding
                                    ? proposal.reviewAmendment
                                      ? 'Amending review...'
                                      : 'Applying...'
                                    : proposal.roadmap &&
                                        !proposal.reviewAmendment &&
                                        !(proposal.workouts?.length) &&
                                        !(proposal.racesAdded?.length) &&
                                        !(proposal.racesUpdated?.length) &&
                                        !(proposal.racesRemoved?.length) &&
                                        !(proposal.notesRemoved?.length) &&
                                        !(proposal.runNotesRemoved?.length) &&
                                        !(proposal.runCorrections?.length) &&
                                        !(proposal.runCorrectionsRemoved?.length)
                                      ? proposal.roadmap.isNew
                                        ? 'Create Roadmap'
                                        : 'Update Roadmap'
                                      : proposal.reviewAmendment &&
                                          !proposal.roadmap &&
                                          !(proposal.workouts?.length) &&
                                          !(proposal.racesAdded?.length) &&
                                          !(proposal.racesUpdated?.length) &&
                                          !(proposal.racesRemoved?.length) &&
                                          !(proposal.notesRemoved?.length) &&
                                          !(proposal.runNotesRemoved?.length) &&
                                          !(proposal.runCorrections?.length) &&
                                          !(proposal.runCorrectionsRemoved?.length)
                                        ? 'Amend Review'
                                        : 'Apply Changes'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isDeciding}
                                  onClick={() => void handleDiscardProposal(msg.id)}
                                  className="slop-btn rounded-xl border border-black/[0.09] bg-slop-ground px-3 py-1.5 text-xs font-bold text-stone-600 hover:bg-slop-panel disabled:opacity-50 dark:border-white/[0.12] dark:text-stone-300"
                                >
                                  Discard
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Legacy Inline Workout Adjustments (pre-proposal messages) */}
                        {!isUser && !proposal && updatedWorkouts.length > 0 && (
                          <div className="mt-3 rounded-xl border border-emerald-200/90 border-l-3 border-l-emerald-500 bg-emerald-50/50 p-3 text-xs text-emerald-950 dark:border-emerald-500/25 dark:border-l-emerald-400 dark:bg-emerald-950/30 dark:text-emerald-200">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 font-display font-bold">
                                <Calendar className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                                Adjusted {updatedWorkouts.length}{' '}
                                {updatedWorkouts.length === 1 ? 'Workout' : 'Workouts'}
                              </span>
                              <button
                                type="button"
                                onClick={onOpenDashboard}
                                className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline dark:text-emerald-300"
                              >
                                Full Plan <ArrowRight className="h-3 w-3" />
                              </button>
                            </div>
                            <ul className="mt-2 divide-y divide-black/[0.06] border-t border-black/[0.06] pt-1.5 dark:divide-white/[0.08] dark:border-white/[0.08]">
                              {updatedWorkouts.map((u) => {
                                const newStyle =
                                  WORKOUT_STYLES[u.newType] ?? WORKOUT_STYLES.easy;
                                return (
                                  <li
                                    key={`${msg.id}-${u.date}`}
                                    className="py-1.5 first:pt-0.5 last:pb-0"
                                  >
                                    <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                      <span>
                                        {u.dayOfWeek.slice(0, 3)} ({formatShortDate(u.date)})
                                      </span>
                                      <span className="text-stone-400 dark:text-stone-500">·</span>
                                      <span className="text-stone-400 line-through dark:text-stone-500">
                                        {u.previousTitle}
                                      </span>
                                      <span>→</span>
                                      <span>{u.newTitle}</span>
                                      <span
                                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${newStyle.bg} ${newStyle.text}`}
                                      >
                                        {newStyle.label}
                                        {u.newDurationMinutes > 0
                                          ? ` · ${u.newDurationMinutes}m`
                                          : ''}
                                      </span>
                                    </div>
                                    <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-400">
                                      {u.changeSummary}
                                    </p>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        )}

                        {/* Legacy Inline Race Calendar Updates (pre-proposal messages) */}
                        {!isUser && !proposal && (racesAdded.length > 0 || racesUpdated.length > 0) && (
                          <div className="mt-3 rounded-xl border border-rose-200/90 border-l-3 border-l-rose-500 bg-rose-50/50 p-3 text-xs text-rose-950 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-950/30 dark:text-rose-200">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 font-display font-bold">
                                <Flag className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
                                Race Calendar Updated
                              </span>
                              <button
                                type="button"
                                onClick={onOpenRaces}
                                className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-800 hover:underline dark:text-rose-300"
                              >
                                Races <ArrowRight className="h-3 w-3" />
                              </button>
                            </div>
                            <ul className="mt-2 divide-y divide-black/[0.06] border-t border-black/[0.06] pt-1.5 dark:divide-white/[0.08] dark:border-white/[0.08]">
                              {racesAdded.map((r) => (
                                <li
                                  key={`${msg.id}-add-${r.id}`}
                                  className="py-1.5 first:pt-0.5 last:pb-0"
                                >
                                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                                      Added
                                    </span>
                                    <span>{r.name}</span>
                                    <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                                      · {r.distance} · {formatShortDate(r.date)}
                                    </span>
                                  </div>
                                </li>
                              ))}
                              {racesUpdated.map((r) => (
                                <li
                                  key={`${msg.id}-upd-${r.id}`}
                                  className="py-1.5 first:pt-0.5 last:pb-0"
                                >
                                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-slop-ink">
                                    <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-800 dark:bg-sky-500/20 dark:text-sky-300">
                                      Edited
                                    </span>
                                    <span>{r.name}</span>
                                    <span className="font-mono-num text-[11px] text-stone-500 dark:text-stone-400">
                                      · {formatShortDate(r.date)}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-[11px] text-stone-600 dark:text-stone-400">
                                    {r.changeSummary}
                                  </p>
                                </li>
                              ))}
                            </ul>
                          </div>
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

        {/* Ultra-Clean Full-Width Bottom Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
          className="shrink-0 border-t border-black/[0.07] bg-slop-ground px-4 py-3 dark:border-white/[0.08] sm:px-6"
        >
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <label htmlFor={composerInputId} className="sr-only">
              Message Coach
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
                  void sendMessage();
                }
              }}
              disabled={sending}
              placeholder="Message Coach..."
              className="slop-input slop-autogrow-textarea min-w-0 flex-1 resize-none rounded-xl px-4 py-2.5 text-base leading-snug font-medium text-slop-ink placeholder:text-stone-500 disabled:opacity-60 dark:placeholder:text-stone-400 sm:text-sm sm:leading-normal"
            />
            <button
              type="submit"
              disabled={sending || loading || loadingSession || !draft.trim()}
              aria-label={sending ? 'Sending message' : 'Send message'}
              className="slop-btn bg-slop-accent inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl text-xs font-bold text-white disabled:opacity-45 sm:w-auto sm:px-5"
            >
              {sending ? (
                <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" />
              ) : (
                <Send aria-hidden="true" className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">{sending ? 'Sending' : 'Send'}</span>
            </button>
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
        <div className="h-full w-[384px] min-w-0 overflow-hidden">{renderSidebarContent()}</div>
      </aside>

      {/* ==================== MOBILE MODAL SLIDE-OVER DRAWER (< lg) ==================== */}
      <dialog
        ref={mobileDrawerRef}
        id={mobileDrawerId}
        aria-label="Sessions and Field Notes"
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
        <div className="slop-drawer-sheet">{renderSidebarContent()}</div>
      </dialog>
    </div>
  );
}
