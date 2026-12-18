import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { StravaRun } from '../shared/types.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-delete-data-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const scheduler = await import('../server/services/scheduler.js');

after(() => {
  scheduler.stopWeeklyScheduler();
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeRun(id: string, source: 'strava_api' | 'demo' = 'strava_api'): StravaRun {
  return {
    id,
    name: `Run ${id}`,
    sportType: 'Run',
    startDate: '2026-11-28T13:00:00Z',
    startDateLocal: '2026-11-28T07:00:00Z',
    distanceMeters: 8047,
    movingTimeSeconds: 2700,
    elapsedTimeSeconds: 2750,
    totalElevationGainMeters: 35,
    averageSpeedMps: 8047 / 2700,
    averageHeartrate: 145,
    source,
  };
}

describe('deleteAllUserData', () => {
  it('deletes all training data while preserving connections, settings, and auth sessions', () => {
    // 1. Seed connections & settings that MUST be preserved
    db.saveSecrets({
      stravaClientId: '123456',
      stravaClientSecret: 'secret-value',
    });
    db.saveStravaTokens({
      accessToken: 'access-tok',
      refreshToken: 'refresh-tok',
      expiresAt: 1999999999,
      athleteName: 'Jane Runner',
      athleteId: 42,
      scope: 'read,activity:read_all',
    });
    db.saveDataSource('strava_api');
    db.saveAiProvider('antigravity_cli');
    db.saveAgyModel('gemini-4-neon');
    db.saveAgyChatModel('gemini-4-neon');
    db.saveAgyReasoningEffort('high');
    db.saveAgyChatReasoningEffort('medium');
    db.saveAgyCliPath('/usr/local/bin/agy');
    db.saveThemeColor('cobalt');
    db.saveThemeMode('dark');
    db.saveAthleteProfile({
      name: 'Jane',
      goalEvent: 'Sub-3:20 Marathon',
      runDaysPerWeek: 5,
      preferredLongRunDay: 'Sunday',
      units: 'km',
      injuriesOrConstraints: 'Watch left Achilles',
      coachingPhilosophy: '80/20 polarized',
      strengthDaysPerWeek: 2,
      strengthEquipment: 'Kettlebells, Bands',
      strengthNotes: '25 min eccentric calves',
    });
    db.saveScheduleConfig({
      enabled: false,
      dayOfWeek: 6,
      hour: 20,
      minute: 15,
      timezone: 'America/New_York',
      lookbackDays: 7,
      assessmentLookbackDays: 56,
    });
    const loginCode = db.createAuthLoginCode({ label: 'Test Device' });
    const redeemed = db.consumeAuthLoginCode(loginCode.code, 'Test Browser');
    assert.ok(redeemed);

    // 2. Seed all user training data that MUST be deleted
    const run1 = makeRun('run-1', 'strava_api');
    const run2 = makeRun('run-2', 'demo');
    db.upsertSyncedRuns([run1, run2], { timezone: 'America/New_York' });
    db.saveLiveRunsCache({
      source: 'strava_api',
      lookbackDays: 7,
      fetchedAt: '2026-12-06T12:00:00Z',
      runs: [run1],
    });
    db.saveRunCorrection({
      runId: 'run-1',
      reason: 'GPS spike',
      overrides: { distanceMeters: 7500 },
      source: 'manual',
      createdAt: '2026-11-28T15:00:00Z',
      updatedAt: '2026-11-28T15:00:00Z',
    });
    db.saveRunNote({
      id: 'run-note-1',
      runId: 'run-1',
      content: 'Felt great on trails',
      source: 'coach_chat',
      createdAt: '2026-11-28T16:00:00Z',
      updatedAt: '2026-11-28T16:00:00Z',
    });
    db.saveWeeklyReport({
      id: 'report-1',
      createdAt: '2026-11-29T19:00:00Z',
      weekStartDate: '2026-11-23',
      weekEndDate: '2026-11-29',
      planStartDate: '2026-11-30',
      planEndDate: '2026-12-06',
      dataSource: 'strava_api',
      generatorMode: 'antigravity_cli',
      modelUsed: 'gemini-4-neon-high',
      triggerType: 'manual',
      runsCount: 1,
      totalDistanceKm: 8.05,
      totalMovingSeconds: 2700,
      totalElevationMeters: 35,
      avgHeartrate: 145,
      runsSnapshot: [run1],
      analysis: {
        reviewMarkdown: 'Solid week.',
        plan: [],
      },
    });
    db.saveAssessment({
      id: 'assess-1',
      createdAt: '2026-11-29T19:00:00Z',
      windowStartDate: '2026-09-07',
      windowEndDate: '2026-11-29',
      lookbackDays: 84,
      dataSource: 'strava_api',
      generatorMode: 'antigravity_cli',
      modelUsed: 'gemini-4-neon-high',
      triggerType: 'initial',
      runsCount: 12,
      totalDistanceKm: 100,
      totalMovingSeconds: 30000,
      totalElevationMeters: 400,
      avgHeartrate: 148,
      markdown: '# Initial Assessment',
    });
    db.saveRoadmap({
      id: 'roadmap-1',
      createdAt: '2026-11-29T19:00:00Z',
      dataSource: 'strava_api',
      generatorMode: 'antigravity_cli',
      modelUsed: 'gemini-4-neon-high',
      title: 'Spring Half Build',
      summary: '12-week aerobic progression.',
      startDate: '2026-11-30',
      endDate: '2027-02-21',
      sourceAssessmentId: 'assess-1',
      phases: [
        {
          id: 'phase-1',
          name: 'Base',
          phaseType: 'base',
          startDate: '2026-11-30',
          endDate: '2027-02-21',
          weeksCount: 12,
          targetWeeklyMinutesMin: 220,
          targetWeeklyMinutesMax: 260,
          details: 'Consistent easy mileage.\n\n- Easy runs + strides\n\nKeep easy days conversational.',
        },
      ],
    });
    db.saveCoachMemory({
      id: 'mem-1',
      content: 'Prefers morning runs before 7am',
      category: 'preference',
      source: 'manual',
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-11-20T00:00:00Z',
    });
    const chatSession = db.createCoachChatSession('Marathon pacing');
    db.appendCoachChatMessage({
      id: 'msg-1',
      sessionId: chatSession.id,
      role: 'user',
      content: 'How should I pace my half marathon?',
      createdAt: '2026-11-25T10:00:00Z',
    });
    db.appendCoachChatMessage({
      id: 'msg-2',
      sessionId: chatSession.id,
      role: 'assistant',
      content: 'Start controlled and negative split.',
      createdAt: '2026-11-25T10:00:05Z',
    });
    db.saveRace({
      id: 'race-1',
      name: 'Spring Half Marathon',
      date: '2027-04-18',
      distance: 'Half Marathon',
      goalTime: '1:35:00',
      createdAt: '2026-11-15T00:00:00Z',
    });
    const shoe1 = db.saveShoe({
      name: 'Pegasus 41',
      brand: 'Nike',
      initialDistanceMeters: 50000,
      maxDistanceMeters: 643738,
    });
    db.setRunShoe('run-1', shoe1.id);
    db.appendSchedulerLog({
      id: 'log-1',
      timestamp: '2026-11-29T19:00:00Z',
      triggerType: 'manual',
      status: 'success',
      message: 'Generated weekly review',
      reportId: 'report-1',
    });

    // Verify coach_context_updated_at was set by race/memory writes
    assert.ok(db.getKvUpdatedAt('coach_context_updated_at'));

    // 3. Delete all user data
    db.saveAppleHealthMeta({ characteristics: { biologicalSex: 'female' }, device: { name: 'Phone' } });
    const deleted = db.deleteAllUserData();
    scheduler.resetSchedulerRunState();

    // 4. Verify counts and emptiness of all data tables/keys
    assert.deepEqual(deleted, {
      syncedRuns: 2,
      runCorrections: 1,
      runNotes: 1,
      weeklyReports: 1,
      assessments: 1,
      roadmaps: 1,
      coachMemories: 1,
      chatSessions: 1,
      chatMessages: 2,
      races: 1,
      schedulerLogs: 1,
      healthWorkouts: 0,
      healthDailyMetrics: 0,
      shoes: 1,
      runShoes: 1,
    });

    assert.equal(db.listSyncedRuns({ source: 'strava_api' }).length, 0);
    assert.equal(db.listSyncedRuns({ source: 'demo' }).length, 0);
    assert.equal(db.getLiveRunsCache(), null);
    assert.deepEqual(db.getAppleHealthMeta(), {});
    assert.equal(db.listRunCorrections().length, 0);
    assert.equal(db.listRunNotes().length, 0);
    assert.equal(db.listWeeklyReports(100).length, 0);
    assert.equal(db.listAssessments(100).length, 0);
    assert.equal(db.listRoadmaps(100).length, 0);
    assert.equal(db.listCoachMemories().length, 0);
    assert.equal(db.listCoachChatSessions().length, 0);
    assert.equal(db.listCoachChatMessages(chatSession.id).length, 0);
    assert.equal(db.listRaces().length, 0);
    assert.equal(db.listShoes().length, 0);
    assert.equal(db.listRunShoeAssignments().length, 0);
    assert.equal(db.listSchedulerLogs(50).length, 0);
    assert.equal(db.getKvUpdatedAt('coach_context_updated_at'), null);
    assert.equal(scheduler.getSchedulerStatus().recentLogs.length, 0);
    assert.equal(scheduler.getSchedulerStatus().lastCompletedJob, null);

    // 5. Verify connections, settings, and auth sessions are preserved intact
    const secrets = db.getSecrets();
    assert.equal(secrets.stravaClientId, '123456');
    assert.equal(secrets.stravaClientSecret, 'secret-value');

    const tokens = db.getStravaTokens();
    assert.ok(tokens);
    assert.equal(tokens.refreshToken, 'refresh-tok');
    assert.equal(tokens.athleteName, 'Jane Runner');

    const settings = db.getAppSettings();
    assert.equal(settings.dataSource, 'strava_api');
    assert.equal(settings.aiProvider, 'antigravity_cli');
    assert.equal(settings.agyModel, 'gemini-4-neon');
    assert.equal(settings.agyChatModel, 'gemini-4-neon');
    assert.equal(settings.agyReasoningEffort, 'high');
    assert.equal(settings.agyChatReasoningEffort, 'medium');
    assert.equal(settings.themeColor, 'cobalt');
    assert.equal(settings.themeMode, 'dark');
    assert.equal(settings.stravaConnected, true);
    assert.equal(settings.stravaAthleteName, 'Jane Runner');
    assert.equal(settings.stravaClientIdConfigured, true);
    assert.equal(settings.athlete.name, 'Jane');
    assert.equal(settings.athlete.goalEvent, 'Sub-3:20 Marathon');
    assert.equal(settings.athlete.units, 'km');
    assert.equal(settings.athlete.strengthEquipment, 'Kettlebells, Bands');
    assert.equal(settings.schedule.enabled, false);
    assert.equal(settings.schedule.dayOfWeek, 6);
    assert.equal(settings.schedule.hour, 20);
    assert.equal(settings.schedule.minute, 15);
    assert.equal(settings.schedule.timezone, 'America/New_York');
    assert.equal(settings.schedule.assessmentLookbackDays, 56);

    const sessions = db.listAuthSessions();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, redeemed.session.id);
  });
});
