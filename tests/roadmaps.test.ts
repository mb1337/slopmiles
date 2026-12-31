import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type {
  AssessmentRecord,
  AthleteProfile,
  MacrocycleRoadmap,
  RaceEvent,
  SyncedRun,
} from '../shared/types.js';
import {
  buildMacrocycles,
  getDefaultMacrocycleId,
} from '../shared/macrocycles.js';
import {
  createAssessmentWorkspace,
  createChatWorkspace,
  createWeeklyReviewWorkspace,
} from '../server/services/coachWorkspace.js';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-roadmaps-test-'));
process.env.DATA_DIR = tempDataDir;

const dbModule = await import('../server/db.js');
dbModule.saveCoachEnabled(true);
const coachChatModule = await import('../server/services/coachChat.js');

after(() => {
  dbModule.closeDb();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

function makeAthlete(): AthleteProfile {
  return {
    name: 'Test Runner',
    goalEvent: 'Spring Half Marathon',
    runDaysPerWeek: 5,
    preferredLongRunDay: 'Sunday',
    units: 'mi',
    injuriesOrConstraints: '',
    coachingPhilosophy: 'Direct and practical.',
    strengthDaysPerWeek: 2,
    strengthEquipment: 'Dumbbells',
    strengthNotes: 'Single-leg stability',
  };
}

function makeRace(overrides: Partial<RaceEvent> = {}): RaceEvent {
  return {
    id: overrides.id ?? 'race-half',
    name: overrides.name ?? 'Spring Half',
    date: overrides.date ?? '2027-02-21',
    distance: overrides.distance ?? 'Half Marathon',
    goalTime: overrides.goalTime ?? '1:32:00',
    notes: overrides.notes,
    createdAt: overrides.createdAt ?? '2026-12-01T00:00:00Z',
  };
}

function makeAssessment(overrides: Partial<AssessmentRecord> = {}): AssessmentRecord {
  return {
    id: overrides.id ?? 'assess-init',
    createdAt: overrides.createdAt ?? '2026-12-06T12:00:00Z',
    windowStartDate: overrides.windowStartDate ?? '2026-09-14',
    windowEndDate: overrides.windowEndDate ?? '2026-12-06',
    lookbackDays: overrides.lookbackDays ?? 84,
    dataSource: overrides.dataSource ?? 'apple_health',
    generatorMode: overrides.generatorMode ?? 'antigravity_cli',
    modelUsed: overrides.modelUsed ?? 'gemini-4-neon-high',
    triggerType: overrides.triggerType ?? 'initial',
    triggerReason: overrides.triggerReason,
    raceId: overrides.raceId,
    raceName: overrides.raceName,
    roadmapId: overrides.roadmapId,
    runsCount: overrides.runsCount ?? 40,
    totalDistanceKm: overrides.totalDistanceKm ?? 400,
    totalMovingSeconds: overrides.totalMovingSeconds ?? 144000,
    totalElevationMeters: overrides.totalElevationMeters ?? 2000,
    avgHeartrate: overrides.avgHeartrate ?? 145,
    markdown: overrides.markdown ?? '# Initial Assessment\n\nSolid aerobic base.',
  };
}

function makeRoadmap(overrides: Partial<MacrocycleRoadmap> = {}): MacrocycleRoadmap {
  return {
    id: overrides.id ?? 'rm-1',
    createdAt: overrides.createdAt ?? '2026-12-06T12:00:00Z',
    updatedAt: overrides.updatedAt,
    dataSource: overrides.dataSource ?? 'apple_health',
    generatorMode: overrides.generatorMode ?? 'antigravity_cli',
    modelUsed: overrides.modelUsed ?? 'gemini-4-neon-high',
    title: overrides.title ?? 'Spring Half Marathon Build',
    summary: overrides.summary ?? '11-week build targeting Spring Half.',
    startDate: overrides.startDate ?? '2026-12-07',
    endDate: overrides.endDate ?? '2027-02-21',
    goalRaceId: overrides.goalRaceId ?? 'race-half',
    goalRaceName: overrides.goalRaceName ?? 'Spring Half',
    goalRaceDate: overrides.goalRaceDate ?? '2027-02-21',
    sourceAssessmentId: overrides.sourceAssessmentId ?? 'assess-init',
    phases: overrides.phases ?? [
      {
        id: 'phase-1',
        name: 'Aerobic Base',
        phaseType: 'base',
        startDate: '2026-12-07',
        endDate: '2027-01-10',
        weeksCount: 5,
        targetWeeklyMinutesMin: 220,
        targetWeeklyMinutesMax: 260,
        details: 'Consistent easy volume and strides.\n\n- Easy runs + 4x20s strides\n- Long run up to 95 min\n\nKeep 80%+ strictly easy.',
      },
      {
        id: 'phase-2',
        name: 'Threshold & Race Prep',
        phaseType: 'build',
        startDate: '2027-01-11',
        endDate: '2027-02-07',
        weeksCount: 4,
        targetWeeklyMinutesMin: 250,
        targetWeeklyMinutesMax: 290,
        details: 'Threshold cruise intervals and half-marathon pacing.\n\n- 3x10 min threshold\n- Progressive long run\n\nInclude a cutback week in W8.',
      },
      {
        id: 'phase-3',
        name: 'Taper & Race',
        phaseType: 'taper',
        startDate: '2027-02-08',
        endDate: '2027-02-21',
        weeksCount: 2,
        targetWeeklyMinutesMin: 160,
        targetWeeklyMinutesMax: 210,
        details: 'Freshen up while staying sharp for race day.\n\n- Race-pace sharpeners\n\nPrioritize sleep and carb loading.',
      },
    ],
  };
}

function makeRun(id: string, localDate: string, movingMin: number): SyncedRun {
  return {
    id,
    name: `Run ${id}`,
    sportType: 'Run',
    startDate: `${localDate}T14:00:00Z`,
    startDateLocal: `${localDate}T08:00:00`,
    distanceMeters: movingMin * 180,
    movingTimeSeconds: movingMin * 60,
    elapsedTimeSeconds: movingMin * 60 + 30,
    totalElevationGainMeters: 60,
    averageSpeedMps: 3.0,
    averageHeartrate: 144,
    source: 'apple_health',
  };
}

describe('buildMacrocycles pairing (assessments are to roadmaps what weekly reviews are to plans)', () => {
  it('keeps initial assessment without a roadmap and shows the newly created upcoming roadmap as current', () => {
    const initialAssessment = makeAssessment({
      id: 'assess-init',
      triggerType: 'initial',
      windowStartDate: '2026-09-14',
      windowEndDate: '2026-12-06',
    });
    const roadmap1 = makeRoadmap({
      id: 'rm-1',
      sourceAssessmentId: 'assess-init',
      startDate: '2026-12-07',
      endDate: '2027-02-21',
    });

    const runs = [
      makeRun('r1', '2026-12-08', 45),
      makeRun('r2', '2026-12-10', 60),
    ];

    const macrocycles = buildMacrocycles({
      roadmaps: [roadmap1],
      assessments: [initialAssessment],
      runs,
      races: [makeRace()],
      todayIso: '2026-12-12',
      reviewDayOfWeek: 0,
      timezone: 'America/Chicago',
      dataSource: 'apple_health',
    });

    assert.equal(macrocycles.length, 2);

    // Newest: Active macrocycle roadmap (no assessment yet, links back to sourceAssessmentId)
    const active = macrocycles[0];
    assert.equal(active.id, 'roadmap:rm-1');
    assert.equal(active.isCurrent, true);
    assert.equal(active.isInitialBaseline, false);
    assert.equal(active.roadmap?.id, 'rm-1');
    assert.equal(active.assessment, null);
    assert.equal(active.sourceAssessmentId, 'assess-init');
    assert.equal(active.currentPhaseId, 'phase-1');
    assert.equal(active.stats.runsCount, 2);
    assert.equal(active.stats.totalMovingSeconds, 105 * 60);
    assert.equal(active.weeks.length, 11);
    assert.equal(active.weeks[0].actualMinutes, 105);
    assert.equal(active.weeks[0].phaseId, 'phase-1');

    // Older: Initial assessment stands alone with NO roadmap
    const initial = macrocycles[1];
    assert.equal(initial.id, 'assessment:assess-init');
    assert.equal(initial.isInitialBaseline, true);
    assert.equal(initial.roadmap, null);
    assert.equal(initial.assessment?.id, 'assess-init');

    assert.equal(getDefaultMacrocycleId(macrocycles, '2026-12-12'), 'roadmap:rm-1');
  });

  it('attaches a completed cycle assessment to the roadmap it evaluated while showing the next roadmap as current', () => {
    const initialAssessment = makeAssessment({
      id: 'assess-init',
      triggerType: 'initial',
      windowStartDate: '2026-09-14',
      windowEndDate: '2026-12-06',
    });
    const roadmap1 = makeRoadmap({
      id: 'rm-1',
      sourceAssessmentId: 'assess-init',
      startDate: '2026-12-07',
      endDate: '2027-02-21',
    });
    const cycle1Assessment = makeAssessment({
      id: 'assess-2',
      createdAt: '2027-02-21T19:00:00Z',
      triggerType: 'scheduled',
      windowStartDate: '2026-12-07',
      windowEndDate: '2027-02-21',
      roadmapId: 'rm-1',
      markdown: '# Spring Half Assessment\n\nExecuted build cleanly.',
    });
    const roadmap2 = makeRoadmap({
      id: 'rm-2',
      createdAt: '2027-02-21T19:00:00Z',
      title: 'Spring Base Reload',
      startDate: '2027-02-22',
      endDate: '2027-05-16',
      sourceAssessmentId: 'assess-2',
      phases: [
        {
          id: 'p1',
          name: 'Post-Race Recovery',
          phaseType: 'recovery',
          startDate: '2027-02-22',
          endDate: '2027-03-07',
          weeksCount: 2,
          targetWeeklyMinutesMin: 120,
          targetWeeklyMinutesMax: 160,
          details: 'Recover from half marathon.\n\n- Short easy jogs\n\nNo workouts for 10 days.',
        },
      ],
    });

    const macrocycles = buildMacrocycles({
      roadmaps: [roadmap2, roadmap1],
      assessments: [cycle1Assessment, initialAssessment],
      runs: [],
      todayIso: '2027-02-24',
      dataSource: 'apple_health',
    });

    assert.equal(macrocycles.length, 3);

    // 1. Current: Roadmap 2 (no assessment yet)
    assert.equal(macrocycles[0].id, 'roadmap:rm-2');
    assert.equal(macrocycles[0].roadmap?.id, 'rm-2');
    assert.equal(macrocycles[0].assessment, null);
    assert.equal(macrocycles[0].isCurrent, true);

    // 2. Completed: Roadmap 1 paired with Cycle 1 Assessment
    assert.equal(macrocycles[1].id, 'roadmap:rm-1');
    assert.equal(macrocycles[1].roadmap?.id, 'rm-1');
    assert.equal(macrocycles[1].assessment?.id, 'assess-2');
    assert.equal(macrocycles[1].isPast, true);

    // 3. Initial baseline: NO roadmap, only initial assessment
    assert.equal(macrocycles[2].id, 'assessment:assess-init');
    assert.equal(macrocycles[2].roadmap, null);
    assert.equal(macrocycles[2].assessment?.id, 'assess-init');
    assert.equal(macrocycles[2].isInitialBaseline, true);
  });

  it('clamps week logged minutes to the roadmap start date on a mid-week start', () => {
    const roadmap = makeRoadmap({
      id: 'rm-midweek',
      startDate: '2026-12-09',
      endDate: '2026-12-29',
      phases: [
        {
          id: 'p1',
          name: 'Base',
          phaseType: 'base',
          startDate: '2026-12-09',
          endDate: '2026-12-29',
          weeksCount: 3,
          targetWeeklyMinutesMin: 90,
          targetWeeklyMinutesMax: 120,
          details: '',
        },
      ],
    });
    const runs = [
      makeRun('before-start', '2026-12-08', 30),
      makeRun('after-start', '2026-12-10', 45),
    ];
    const [active] = buildMacrocycles({
      roadmaps: [roadmap],
      assessments: [],
      runs,
      todayIso: '2026-12-10',
      reviewDayOfWeek: 0,
      timezone: 'America/Chicago',
      dataSource: 'apple_health',
    });
    assert.equal(active.stats.totalMovingSeconds, 45 * 60);
    assert.equal(active.weeks[0].actualMinutes, 45);
    assert.deepEqual(active.weeks.slice(1).map((week) => week.actualMinutes), [null, null, null]);

    // Assessed early, the weeks after the assessment aren't counted, which isn't the same as no running.
    const assessed = buildMacrocycles({
      roadmaps: [roadmap],
      assessments: [
        makeAssessment({ id: 'early', triggerType: 'manual', roadmapId: roadmap.id, windowEndDate: '2026-12-15' }),
      ],
      runs: [...runs, makeRun('after-assessment', '2026-12-22', 50)],
      todayIso: '2027-01-10',
      reviewDayOfWeek: 0,
      timezone: 'America/Chicago',
      dataSource: 'apple_health',
    }).find((cycle) => cycle.roadmap?.id === roadmap.id);
    assert.deepEqual(assessed?.weeks.map((week) => week.actualMinutes), [45, 0, null, null]);
  });
});

describe('roadmap SQLite persistence, workspaces, and Coach Chat proposals', () => {
  it('saves, lists, resolves active roadmap, and unlinks cleanly on delete', () => {
    dbModule.saveDataSource('apple_health');
    const initAssess = makeAssessment({ id: 'assess-db-init', triggerType: 'initial' });
    dbModule.saveAssessment(initAssess);

    const rm1 = makeRoadmap({ id: 'rm-db-1', sourceAssessmentId: 'assess-db-init' });
    dbModule.saveRoadmap(rm1);

    assert.equal(dbModule.getRoadmapById('rm-db-1')?.title, 'Spring Half Marathon Build');
    assert.equal(dbModule.getActiveRoadmap('apple_health')?.id, 'rm-db-1');

    // Attach an assessment reviewing rm-db-1 (before rm-db-2 exists -> no active unassessed roadmap)
    const reviewAssess = makeAssessment({
      id: 'assess-db-2',
      triggerType: 'end_of_cycle',
      roadmapId: 'rm-db-1',
      windowStartDate: '2026-12-07',
      windowEndDate: '2027-02-21',
    });
    dbModule.saveAssessment(reviewAssess);
    assert.equal(dbModule.getActiveRoadmap('apple_health'), null);

    const rm2 = makeRoadmap({
      id: 'rm-db-2',
      title: 'Summer Build',
      startDate: '2027-02-22',
      endDate: '2027-05-16',
      sourceAssessmentId: 'assess-db-2',
    });
    dbModule.saveRoadmap(rm2);

    // Active roadmap should be the unassessed rm-db-2
    assert.equal(dbModule.getActiveRoadmap('apple_health')?.id, 'rm-db-2');

    // Deleting rm-db-1 clears roadmapId on assess-db-2
    assert.equal(dbModule.deleteRoadmap('rm-db-1'), true);
    assert.equal(dbModule.getAssessmentById('assess-db-2')?.roadmapId, undefined);

    // Deleting assess-db-2 clears sourceAssessmentId on rm-db-2
    assert.equal(dbModule.deleteAssessment('assess-db-2'), true);
    assert.equal(dbModule.getRoadmapById('rm-db-2')?.sourceAssessmentId, undefined);
  });

  it('writes read-only roadmap.json in weekly review workspace and previous_roadmap.json in assessment workspace', () => {
    const activeRm = makeRoadmap({ id: 'rm-ws-1' });
    const days = [
      { dayOfWeek: 'Monday', date: '2026-12-14' },
      { dayOfWeek: 'Tuesday', date: '2026-12-15' },
      { dayOfWeek: 'Wednesday', date: '2026-12-16' },
      { dayOfWeek: 'Thursday', date: '2026-12-17' },
      { dayOfWeek: 'Friday', date: '2026-12-18' },
      { dayOfWeek: 'Saturday', date: '2026-12-19' },
      { dayOfWeek: 'Sunday', date: '2026-12-20' },
    ];

    const reviewWs = createWeeklyReviewWorkspace({
      todayIso: '2026-12-13',
      lookbackDays: 7,
      isInitialReview: false,
      hasPlannedPreviousWeek: false,
      activeRoadmap: activeRm,
      roadmaps: [activeRm],
      athlete: makeAthlete(),
      runs: [],
      previousReports: [],
      races: [makeRace()],
      memories: [],
      planDates: days,
    });
    try {
      const rmFile = path.join(reviewWs.dir, 'roadmap.json');
      assert.equal(fs.existsSync(rmFile), true);
      const parsed = JSON.parse(fs.readFileSync(rmFile, 'utf8'));
      assert.equal(parsed.currentPhaseId, 'phase-1');
      assert.equal(parsed.currentPhaseName, 'Aerobic Base');
      assert.deepEqual(parsed.phases, activeRm.phases);
      const lookup = execFileSync(
        process.execPath,
        [path.join(reviewWs.dir, 'tools', 'roadmaps.mjs'), '--full'],
        { encoding: 'utf8' }
      );
      assert.match(lookup, /220-260m\/wk/);
      assert.match(lookup, /Keep 80%\+ strictly easy\./);
    } finally {
      reviewWs.cleanup();
    }

    const assessWs = createAssessmentWorkspace({
      todayIso: '2027-02-21',
      windowStartDate: '2026-12-07',
      windowEndDate: '2027-02-21',
      lookbackDays: 77,
      previousRoadmap: activeRm,
      previousRoadmaps: [activeRm],
      athlete: makeAthlete(),
      runs: [],
      previousReports: [],
      previousAssessments: [],
      races: [makeRace()],
      memories: [],
    });
    try {
      assert.equal(fs.existsSync(path.join(assessWs.dir, 'previous_roadmap.json')), true);
      assert.equal(fs.existsSync(path.join(assessWs.dir, 'output', 'roadmap.json')), true);
      const prevParsed = JSON.parse(
        fs.readFileSync(path.join(assessWs.dir, 'previous_roadmap.json'), 'utf8')
      );
      assert.equal(prevParsed.title, 'Spring Half Marathon Build');
    } finally {
      assessWs.cleanup();
    }
  });

  it('diffs roadmap.json edits in Coach Chat workspace and applies staged roadmap proposals', async () => {
    dbModule.saveDataSource('apple_health');
    const existingRm = makeRoadmap({ id: 'rm-chat-1' });
    dbModule.saveRoadmap(existingRm);

    const ws = createChatWorkspace({
      todayIso: '2026-12-15',
      athlete: makeAthlete(),
      activeReport: null,
      allReports: [],
      activeRoadmap: existingRm,
      roadmaps: [existingRm],
      liveRuns: [],
      races: [makeRace()],
      memories: [],
    });

    try {
      // Unchanged -> no roadmap proposal
      assert.equal(ws.readChanges().roadmap, undefined);

      const edited = JSON.parse(fs.readFileSync(path.join(ws.dir, 'roadmap.json'), 'utf8'));
      // Reject phases that do not span through roadmap endDate
      const badPhaseEnd = structuredClone(edited);
      badPhaseEnd.phases[2].endDate = '2027-02-14';
      fs.writeFileSync(path.join(ws.dir, 'roadmap.json'), JSON.stringify(badPhaseEnd, null, 2), 'utf8');
      assert.throws(
        () =>
          execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
            encoding: 'utf8',
            stdio: 'pipe',
          }),
        /final phase endDate/i
      );

      edited.phases[1].details = '## A lighter build\n\nUse controlled threshold work.';
      fs.writeFileSync(path.join(ws.dir, 'roadmap.json'), JSON.stringify(edited, null, 2), 'utf8');
      assert.equal(ws.readChanges().roadmap?.draft.phases[1].details, edited.phases[1].details);

      edited.title = 'Spring Half Build (Adjusted)';
      edited.phases[1].targetWeeklyMinutesMax = 310;
      fs.writeFileSync(path.join(ws.dir, 'roadmap.json'), JSON.stringify(edited, null, 2), 'utf8');

      const out = execFileSync(process.execPath, [path.join(ws.dir, 'tools', 'validate.mjs')], {
        encoding: 'utf8',
      });
      assert.ok(out.includes('VALIDATION OK'));

      const changes = ws.readChanges();
      assert.ok(changes.roadmap);
      assert.equal(changes.roadmap.isNew, false);
      assert.equal(changes.roadmap.roadmapId, 'rm-chat-1');
      assert.equal(changes.roadmap.draft.title, 'Spring Half Build (Adjusted)');
      assert.equal(changes.roadmap.draft.phases[1].targetWeeklyMinutesMax, 310);

      // Apply proposal through coachChat service
      const session = dbModule.createCoachChatSession('Update Roadmap');
      const msg = dbModule.appendCoachChatMessage({
        id: 'chat-rm-apply-1',
        sessionId: session.id,
        role: 'assistant',
        content: 'I staged an update to your macrocycle roadmap.',
        createdAt: '2026-12-15T12:00:00Z',
        actions: {
          proposal: {
            status: 'pending',
            roadmap: changes.roadmap,
          },
        },
      });

      const applied = await coachChatModule.applyCoachChatProposal(msg.id);
      assert.equal(applied.updatedRoadmap?.id, 'rm-chat-1');
      assert.equal(applied.updatedRoadmap?.title, 'Spring Half Build (Adjusted)');
      assert.equal(applied.updatedRoadmap?.phases[1].targetWeeklyMinutesMax, 310);
      assert.equal(applied.updatedRoadmap?.phases[1].details, edited.phases[1].details);
      assert.equal(dbModule.getRoadmapById('rm-chat-1')?.title, 'Spring Half Build (Adjusted)');
    } finally {
      ws.cleanup();
    }
  });
});
