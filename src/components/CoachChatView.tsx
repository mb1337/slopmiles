import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  ArrowUp,
  ChevronLeft,
  RefreshCw,
  Square,
  SquarePen,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type {
  AppSettings,
  CoachChatMessage,
  CoachChatSession,
  LiveRunsSyncState,
  MacrocycleRoadmap,
  RaceEvent,
  WeeklyReportRecord,
} from '../../shared/types';
import {
  CHAT_SESSION_INACTIVITY_MS,
  chatNotificationTag,
  resolveDefaultChatSession,
} from '../../shared/chatSessions';
import { api } from '../lib/api';
import { getScrollBehavior } from '../lib/browser';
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
  formatShortDate,
} from '../lib/format';
import {
  COACH_CHAT_LOADING_MESSAGES,
  useRotatingLoadingMessage,
} from '../lib/loadingMessages';
import {
  getModelSelectionSettingsPatch,
  getProviderModelSlot,
} from '../lib/models';
import { closeNotifications } from '../lib/pwa';
import { getThemePalette, useResolvedThemeMode } from '../lib/themes';
import {
  getPendingCoachTurn,
  isTurnStopped,
  type PendingCoachTurn,
  sendCoachTurn,
  useCoachTurn,
} from '../lib/useCoachTurn';
import { usePageVisible } from '../lib/usePageVisible';
import { useProviderModels } from '../lib/useProviderModels';
import { CoachProposalCard } from './CoachProposalCard';
import { MarkdownContent } from './MarkdownContent';
import { ModelPicker } from './ModelPicker';
import { MascotImage } from './MascotImage';
import { UnreadDot } from './UnreadDot';

interface CoachChatViewProps {
  settings: AppSettings;
  onSettingsUpdated: (next: AppSettings) => void;
  onReportUpdated: (report: WeeklyReportRecord) => void;
  onRoadmapUpdated?: (roadmap: MacrocycleRoadmap) => void;
  onRacesUpdated: (races: RaceEvent[]) => void;
  onLiveSyncUpdated?: (liveSync: LiveRunsSyncState | null) => void;
  onAutoAmendmentStarted?: () => void;
  onOpenDashboard: () => void;
  onOpenRunDate?: (dateIso: string) => void;
  onOpenReviews?: () => void;
  onOpenAssessment?: (assessmentId?: string) => void;
  onOpenRaces: () => void;
  /** Opens Settings → Coach at the coach's memories. */
  onOpenMemories: () => void;
  /** Whether any chat has a reply that hasn't been on screen. Also called after leaving the chat. */
  onUnreadChange: (hasUnread: boolean) => void;
  /** A reply was read back after its connection dropped: reload what the coach may have changed. */
  onReplyRecovered: () => void;
  /** A conversation to open, from a tapped notification. */
  requestedSessionId: string | null;
  onRequestedSessionOpened: () => void;
}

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
  settings,
  onSettingsUpdated,
  onReportUpdated,
  onRoadmapUpdated,
  onRacesUpdated,
  onLiveSyncUpdated,
  onAutoAmendmentStarted,
  onOpenDashboard,
  onOpenRunDate,
  onOpenReviews,
  onOpenAssessment,
  onOpenRaces,
  onOpenMemories,
  onUnreadChange,
  onReplyRecovered,
  requestedSessionId,
  onRequestedSessionOpened,
}: CoachChatViewProps) {
  const composerInputId = useId();
  const conversationsHeadingId = useId();

  const [initialDraft] = useState<CoachDraftState>(() => loadCoachDraft());
  /** A message sent before the athlete left the chat, still being answered. */
  const [resumedTurn] = useState(getPendingCoachTurn);
  const [sessions, setSessions] = useState<CoachChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<CoachChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingSession, setLoadingSession] = useState(false);
  const [sending, setSending] = useState(Boolean(resumedTurn));
  const [pendingUserText, setPendingUserText] = useState(resumedTurn?.text ?? null);
  const [draft, setDraft] = useState(initialDraft.text);
  const [error, setError] = useState<string | null>(null);
  const [savingModel, setSavingModel] = useState(false);
  const [isDesktopViewport, setIsDesktopViewport] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );
  // Below `lg` the chat opens on the session list; a conversation is pushed on top of it.
  // A draft saved against a conversation, or a reply on its way, reopens that conversation instead.
  const [mobileView, setMobileView] = useState<'list' | 'thread'>(() =>
    resumedTurn || resolveInitialCoachSessionRequest(initialDraft) ? 'thread' : 'list'
  );
  const showMobileList = !isDesktopViewport && mobileView === 'list';
  const showMobileThread = !isDesktopViewport && mobileView === 'thread';

  const [sessionTab, setSessionTab] = useState<'active' | 'archived'>('active');
  const [archivingSessionId, setArchivingSessionId] = useState<string | null>(null);
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);
  const [decidingMessageId, setDecidingMessageId] = useState<string | null>(null);

  const {
    progress: turnProgress,
    stopping,
    begin: beginTurn,
    end: endTurn,
    stop: stopTurn,
  } = useCoachTurn();

  const threadContainerRef = useRef<HTMLDivElement | null>(null);
  const hasInitialScrolledRef = useRef(false);
  const sessionRequestIdRef = useRef(0);
  /** Goes up when an archive or delete changes the list, so a load from before it can't undo that. */
  const sessionListVersionRef = useRef(0);
  const sessionFocusTimeRef = useRef<number | null>(null);
  const sessionsLoadedRef = useRef(false);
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

  useEffect(() => {
    let active = true;
    setLoading(true);
    const requestedSessionId = resumedTurn
      ? (resumedTurn.sessionId ?? undefined)
      : resolveInitialCoachSessionRequest(initialDraft);
    api
      .getCoachChat(requestedSessionId)
      .then((res) => {
        if (!active) return;
        const resolved = resumedTurn
          ? {
              activeSessionId: resumedTurn.sessionId,
              messages: resumedTurn.sessionId === res.activeSessionId ? res.messages : [],
              focusTimeMs: null,
            }
          : applyInitialCoachChatLoad(initialDraft, draftRef.current, res);
        sessionFocusTimeRef.current = resolved.focusTimeMs;
        sessionsLoadedRef.current = true;
        setSessions(res.sessions);
        setActiveSessionId(resolved.activeSessionId);
        setMessages(resolved.messages);
        if (Array.isArray(res.races)) {
          onRacesUpdatedRef.current(res.races);
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
        // Only now, so the loaded messages can't replace the reply.
        if (resumedTurn) void followTurn(resumedTurn);
      });
    return () => {
      active = false;
    };
  }, [initialDraft, resumedTurn]);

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

  // Keep up with a reply as it is written, unless the reader has scrolled up.
  const liveText = turnProgress?.text ?? '';
  useLayoutEffect(() => {
    const el = threadContainerRef.current;
    if (!el || !liveText) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 200) el.scrollTop = el.scrollHeight;
  }, [liveText]);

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

  // A reply counts as read once its conversation is on screen in a visible tab.
  const pageVisible = usePageVisible();
  const readingSessionId =
    pageVisible &&
    !loading &&
    !loadingSession &&
    !showMobileList &&
    activeSession &&
    messages.some((m) => m.sessionId === activeSessionId) &&
    // Otherwise it was continued on another device, and the newest reply isn't here yet.
    messages.length >= activeSession.messageCount
      ? activeSessionId
      : null;
  // Before paint, so a reply that arrives while being read never flashes a dot.
  useLayoutEffect(() => {
    // Nothing is known about unread replies until the list has loaded.
    if (sessions.length === 0 && !sessionsLoadedRef.current) return;
    if (readingSessionId && sessions.some((s) => s.id === readingSessionId && s.unread)) {
      setSessions((prev) =>
        prev.map((s) => (s.id === readingSessionId ? { ...s, unread: undefined } : s))
      );
      // If this fails the chat is still unread on the server, and shows as such on the next load.
      api.markCoachSessionRead(readingSessionId).catch(() => undefined);
      closeNotifications(chatNotificationTag(readingSessionId));
      return;
    }
    onUnreadChange(sessions.some((s) => s.unread));
  }, [sessions, readingSessionId, onUnreadChange]);

  useEffect(() => {
    if (!requestedSessionId || loading || sending) return;
    onRequestedSessionOpened();
    void handleSelectSession(requestedSessionId, { reload: true });
  }, [requestedSessionId, loading, sending]);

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

  const sendMessage = async (targetSessionId: string | null = activeSessionId) => {
    const text = draft.trim();
    if (!text || sending || loading || (loadingSession && targetSessionId !== null)) return;

    setError(null);
    setSending(true);
    setPendingUserText(text);
    setDraft('');
    clearCoachDraft();
    const target = sessions.find((s) => s.id === targetSessionId);
    await followTurn(
      sendCoachTurn(text, {
        sessionId: targetSessionId,
        messageCount: target ? Math.max(messages.length, target.messageCount) : 0,
        knownSessionIds: sessionsLoadedRef.current ? sessions.map((s) => s.id) : null,
      })
    );
  };

  /** Shows a turn's progress, then its reply. Gives the message back if it fails or is stopped. */
  const followTurn = async ({ id, sessionId, text, reply }: PendingCoachTurn) => {
    beginTurn(id);
    try {
      const res = await reply;
      sessionFocusTimeRef.current = null;
      setActiveSessionId(res.session.id);
      setSessions(res.sessions);
      // Has to come from here too: once the athlete has left the chat, its state goes nowhere.
      onUnreadChange(res.sessions.some((s) => s.unread));
      if (res.recoveredMessages) {
        setMessages(res.recoveredMessages);
        onRacesUpdated(res.races);
        // What else the coach changed was only in the lost response.
        onReplyRecovered();
        return;
      }
      const superseded = new Map((res.supersededMessages ?? []).map((m) => [m.id, m]));
      const added = [res.userMessage, res.assistantMessage];
      setMessages((prev) => [
        // A resumed turn may have loaded these already.
        ...prev
          .filter((m) => !added.some((a) => a.id === m.id))
          .map((m) => superseded.get(m.id) ?? m),
        ...added,
      ]);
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
        sessionTarget: sessionId ? { kind: 'session', sessionId } : { kind: 'new' },
      });
      if (!isTurnStopped(err)) setError(err instanceof Error ? err.message : String(err));
      setDraft(text);
    } finally {
      endTurn();
      setSending(false);
      setPendingUserText(null);
      textareaRef.current?.focus();
    }
  };

  const handleStop = () => {
    setError(null);
    stopTurn().catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };

  const resetToNewSession = () => {
    sessionRequestIdRef.current += 1;
    sessionFocusTimeRef.current = null;
    setError(null);
    setLoadingSession(false);
    setSessionTab('active');
    setActiveSessionId(null);
    setMessages([]);
    hasInitialScrolledRef.current = false;
  };

  const handleStartNewSession = () => {
    if (sending) return;
    resetToNewSession();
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

  const handleSelectSession = async (sessionId: string, options?: { reload?: boolean }) => {
    const isBehind =
      (sessions.find((s) => s.id === sessionId)?.messageCount ?? 0) > messages.length;
    if (sending || (sessionId === activeSessionId && !options?.reload && !isBehind)) {
      if (sessionId === activeSessionId) showThreadView(sessionId);
      return;
    }
    showThreadView(sessionId);
    const requestId = ++sessionRequestIdRef.current;
    const listVersion = sessionListVersionRef.current;
    sessionFocusTimeRef.current = Date.now();
    setError(null);
    setLoadingSession(true);
    setActiveSessionId(sessionId);
    hasInitialScrolledRef.current = false;
    try {
      const res = await api.getCoachChat(sessionId);
      if (requestId !== sessionRequestIdRef.current) return;
      if (listVersion === sessionListVersionRef.current) setSessions(res.sessions);
      setActiveSessionId(res.activeSessionId);
      setMessages(res.messages);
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
    setError(null);
    setArchivingSessionId(sessionId);
    try {
      const res = await api.updateCoachSession(sessionId, { archived });
      sessionListVersionRef.current += 1;
      setSessions(res.sessions);
      // Another conversation may be open or still loading: only closing this one stops a load.
      if (archived && activeSessionIdRef.current === sessionId) {
        sessionRequestIdRef.current += 1;
        setLoadingSession(false);
        sessionFocusTimeRef.current = null;
        setActiveSessionId(null);
        setMessages([]);
        hasInitialScrolledRef.current = false;
        if (mobileViewRef.current === 'thread' && window.innerWidth < 1024) {
          handleBackToList();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setArchivingSessionId(null);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (sending || deletingSessionId || archivingSessionId) return;
    let requestId: number | null = null;
    setError(null);
    setDeletingSessionId(sessionId);
    try {
      const res = await api.deleteCoachSession(sessionId);
      sessionListVersionRef.current += 1;
      setSessions(res.sessions);
      if (activeSessionIdRef.current === sessionId) {
        requestId = ++sessionRequestIdRef.current;
        setLoadingSession(false);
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
      }
    } catch (err) {
      if (requestId !== null && requestId !== sessionRequestIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingSessionId(null);
    }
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
      if (res.updatedReport) {
        onReportUpdated(res.updatedReport);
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

  const chatSlot = getProviderModelSlot(settings, 'chat');
  const { provider: chatProvider, cliAvailable: chatCliAvailable } = chatSlot;
  const chatEffort = chatSlot.effort;
  const { models: availableChatModels } = useProviderModels(chatProvider, {
    enabled: chatCliAvailable,
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const handleChange = () => setIsDesktopViewport(mq.matches);
    handleChange();
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  const handleSelectChatModel = async (nextModel: string) => {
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

  /** The session rows: beside the open conversation on desktop, and as the whole Chat page on phones. */
  const renderSessionList = (variant: 'sidebar' | 'page') => (
    <>
      {archivedSessions.length > 0 && (
        <div
          className={`mb-2 flex items-center gap-1.5 ${variant === 'page' ? 'px-4 pt-1' : 'px-2'}`}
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
        <div aria-current="true" className="mb-0.5 rounded-xl bg-slop-soft-tint px-3 py-2.5 text-[0.8125rem]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slop-ink">New conversation</span>
            <span className="text-[10px] font-bold uppercase tracking-wider text-slop-accent">
              Draft
            </span>
          </div>
          <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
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
        <div
          className={
            variant === 'page' ? 'divide-y divide-black/[0.06] dark:divide-white/[0.07]' : 'space-y-0.5'
          }
        >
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
                  variant === 'page' ? 'text-sm' : 'text-[0.8125rem]'
                }`}
              >
                {sess.title}
              </span>
              {sess.unread && <UnreadDot label="New reply" className="ml-auto" />}
              {variant === 'page' && isActive && sending && (
                <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-slop-accent">
                  <RefreshCw aria-hidden="true" className="h-3 w-3 animate-spin" />
                  Replying
                </span>
              )}
            </div>
            {sess.lastMessagePreview && (
              <p className="mt-0.5 line-clamp-2 break-words text-xs leading-snug text-stone-500 dark:text-stone-400">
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
                className={`group relative rounded-xl transition ${
                  isHighlighted
                    ? 'bg-slop-soft-tint'
                    : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void handleSelectSession(sess.id)}
                  disabled={(sending && !isActive) || isBusy}
                  aria-current={isActive ? 'true' : undefined}
                  className="block w-full rounded-xl px-3 py-2.5 text-left disabled:opacity-60"
                >
                  {label}
                </button>

                {/* On the date's line. Shown on hover and keyboard focus, and always for touch. */}
                <div className="absolute bottom-1 right-1.5 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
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

  return (
    <div className="relative flex min-h-0 flex-1 flex-row overflow-hidden bg-slop-ground">
      {/* ==================== DESKTOP CONVERSATION LIST (lg+), as on iPad ==================== */}
      {isDesktopViewport && (
        <section
          aria-labelledby={conversationsHeadingId}
          className="flex w-72 shrink-0 flex-col border-r border-black/[0.07] dark:border-white/[0.08]"
        >
          <div className="flex h-16 shrink-0 items-center justify-between gap-2 pl-5 pr-3">
            <h1
              id={conversationsHeadingId}
              className="font-display text-2xl font-bold tracking-tight text-slop-ink"
            >
              Chat
            </h1>
            <button
              type="button"
              onClick={handleStartNewSession}
              disabled={sending || (activeSessionId === null && messages.length === 0)}
              aria-label="New chat"
              title="New chat"
              className="slop-btn inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slop-accent transition hover:bg-black/[0.05] disabled:opacity-40 dark:hover:bg-white/[0.08]"
            >
              <SquarePen aria-hidden="true" className="h-[1.125rem] w-[1.125rem]" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2 pb-4">
            {loading && sessions.length === 0 ? (
              <p role="status" className="px-3 py-2 text-xs text-stone-500 dark:text-stone-400">
                Loading conversations...
              </p>
            ) : (
              renderSessionList('sidebar')
            )}
          </div>
        </section>
      )}

      {/* ==================== CONVERSATION (on phones, the list or the open conversation) ==================== */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Header: a page title over the phone list, a back bar in a phone conversation */}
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
                ? 'h-16 border-b border-black/[0.07] px-6 dark:border-white/[0.08]'
                : 'px-4 pb-1 pt-4 sm:px-6'
            }`}
          >
            {isDesktopViewport ? (
              <h2 className="min-w-0 flex-1 truncate font-display text-base font-bold text-slop-ink">
                {activeSession?.title ?? (loading ? '' : 'New conversation')}
              </h2>
            ) : (
              <h1 className="min-w-0 flex-1 truncate font-display text-[1.75rem] font-bold leading-tight tracking-tight text-slop-ink">
                Chat
              </h1>
            )}

            {isDesktopViewport && activeSession && !activeSession.archivedAt && (
              <button
                type="button"
                onClick={() => void handleArchiveSession(activeSession.id, true)}
                disabled={sending || Boolean(archivingSessionId) || Boolean(deletingSessionId)}
                title="Archive this chat (find it later under Archived)"
                className="slop-btn inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold text-stone-600 transition hover:bg-black/[0.05] hover:text-slop-ink disabled:opacity-45 dark:text-stone-300 dark:hover:bg-white/[0.08]"
              >
                <Archive aria-hidden="true" className="h-3.5 w-3.5" />
                Archive
              </button>
            )}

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
                                  onClick={onOpenMemories}
                                  className="inline-flex items-center gap-1 rounded-lg bg-violet-100/80 px-2.5 py-1 text-[11px] font-bold text-violet-900 transition hover:bg-violet-200/80 dark:bg-violet-500/20 dark:text-violet-300 dark:hover:bg-violet-500/30"
                                >
                                  ✓ Saved {memoriesAdded.length}{' '}
                                  {memoriesAdded.length === 1 ? 'note' : 'notes'}
                                </button>
                              )}
                              {memoriesUpdated.length > 0 && (
                                <button
                                  type="button"
                                  onClick={onOpenMemories}
                                  className="inline-flex items-center gap-1 rounded-lg bg-violet-100/80 px-2.5 py-1 text-[11px] font-bold text-violet-900 transition hover:bg-violet-200/80 dark:bg-violet-500/20 dark:text-violet-300 dark:hover:bg-violet-500/30"
                                >
                                  Updated {memoriesUpdated.length}{' '}
                                  {memoriesUpdated.length === 1 ? 'note' : 'notes'}
                                </button>
                              )}
                              {memoriesRemoved.length > 0 && (
                                <span
                                  title={memoriesRemoved.map((n) => n.content).join('\n')}
                                  className="inline-flex items-center rounded-lg bg-slop-panel px-2.5 py-1 text-[11px] font-semibold text-stone-600 dark:text-stone-400"
                                >
                                  Cleaned up {memoriesRemoved.length}{' '}
                                  {memoriesRemoved.length === 1 ? 'note' : 'notes'} · restore in Settings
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
                        {turnProgress ? 'Sent' : 'Sending...'}
                      </span>
                    </div>

                    <div className="flex flex-col items-start">
                      {liveText && (
                        <div className="mb-2 w-full max-w-full text-sm leading-relaxed text-slop-ink">
                          <MarkdownContent content={liveText} />
                        </div>
                      )}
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
                        <span
                          key={stopping ? 'stopping' : (turnProgress?.activity ?? coachLoadingTick)}
                          className="slop-msg-in min-w-0 break-words"
                        >
                          {stopping
                            ? 'Stopping...'
                            : turnProgress?.activity
                              ? `${turnProgress.activity}...`
                              : coachLoadingMessage}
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
                <ModelPicker
                  slot={chatSlot}
                  models={availableChatModels}
                  label="Chat model"
                  disabled={savingModel || sending}
                  onSelectModel={handleSelectChatModel}
                  onSelectEffort={handleSelectChatEffort}
                />

              <span className="flex-1" />

              {sending && turnProgress && !showMobileList ? (
                <button
                  key="stop"
                  type="button"
                  onClick={handleStop}
                  disabled={stopping}
                  aria-label="Stop reply"
                  title="Stop"
                  className="slop-btn bg-slop-accent inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white transition disabled:opacity-40 pointer-coarse:h-10 pointer-coarse:w-10"
                >
                  <Square aria-hidden="true" className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  key="send"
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
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
