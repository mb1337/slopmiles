import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type {
  AthleteProfile,
  CoachFollowUpQuestion,
  PlannedWorkout,
  WeeklyReportRecord,
} from '../shared/types.js';
import {
  applyFollowUpAnswers,
  mergeFollowUpQuestions,
  parseFollowUpQuestionList,
} from '../shared/followUpQuestions.js';
import {
  createChatWorkspace,
  createWeeklyReviewWorkspace,
} from '../server/services/coachWorkspace.js';
import { buildWeeklyReviewNotification } from '../server/services/pushNotifications.js';
import { saveFollowUpAnswers, saveWeeklyReport } from '../server/db.js';

function makeAthlete(): AthleteProfile {
  return {
    name: 'Test Runner',
    goalEvent: 'Half Marathon',
    runDaysPerWeek: 5,
    preferredLongRunDay: 'Sunday',
    units: 'mi',
    injuriesOrConstraints: '',
    coachingPhilosophy: 'Direct and practical.',
    strengthDaysPerWeek: 0,
    strengthEquipment: '',
    strengthNotes: '',
  };
}

const DAYS = [
  { dayOfWeek: 'Monday', date: '2026-12-07' },
  { dayOfWeek: 'Tuesday', date: '2026-12-08' },
  { dayOfWeek: 'Wednesday', date: '2026-12-09' },
  { dayOfWeek: 'Thursday', date: '2026-12-10' },
  { dayOfWeek: 'Friday', date: '2026-12-11' },
  { dayOfWeek: 'Saturday', date: '2026-12-12' },
  { dayOfWeek: 'Sunday', date: '2026-12-13' },
];

function makePlan(): PlannedWorkout[] {
  return DAYS.map((d, idx) => ({
    id: `w-${idx}`,
    dayOfWeek: d.dayOfWeek,
    date: d.date,
    title: idx === 0 ? 'Rest' : 'Easy Run',
    workoutType: idx === 0 ? 'rest' : 'easy',
    targetDistanceKm: idx === 0 ? 0 : 8,
    targetDurationMinutes: idx === 0 ? 0 : 45,
    targetPaceDescription: idx === 0 ? 'Rest' : '9:00 /mi',
    targetHrZone: idx === 0 ? 'Recovery' : 'Zone 2',
    details: idx === 0 ? 'Full rest.' : 'Steady aerobic miles.',
    strengthAddon: '',
    rationale: 'Build base.',
    completed: false,
  }));
}

function makeReport(
  id: string,
  followUpQuestions?: CoachFollowUpQuestion[]
): WeeklyReportRecord {
  return {
    id,
    createdAt: '2026-12-06T01:00:00Z',
    weekStartDate: '2026-11-30',
    weekEndDate: '2026-12-06',
    planStartDate: '2026-12-07',
    planEndDate: '2026-12-13',
    dataSource: 'apple_health',
    generatorMode: 'antigravity_cli',
    modelUsed: 'gemini-4-neon-high',
    triggerType: 'scheduled',
    runsCount: 4,
    totalDistanceKm: 35,
    totalMovingSeconds: 12000,
    totalElevationMeters: 200,
    avgHeartrate: 145,
    runsSnapshot: [],
    analysis: {
      reviewMarkdown: '# Solid week\n\nGood consistency.',
      nextWeekTargetMinutes: 270,
      nextWeekTargetDistanceKm: 48,
      plan: makePlan(),
      ...(followUpQuestions ? { followUpQuestions } : {}),
    },
  };
}

function fillPlanOutputs(dir: string): void {
  const schedPath = path.join(dir, 'output', 'schedule.json');
  const schedule = JSON.parse(fs.readFileSync(schedPath, 'utf8')) as Array<Record<string, unknown>>;
  fs.writeFileSync(
    schedPath,
    JSON.stringify(
      schedule.map((d) => ({
        ...d,
        title: 'Easy Run',
        workoutType: 'easy',
        targetDurationMinutes: 40,
        targetDistanceKm: 7,
      })),
      null,
      2
    ),
    'utf8'
  );
}

function runValidate(dir: string): { ok: boolean; output: string } {
  try {
    const output = execFileSync(process.execPath, [path.join(dir, 'tools', 'validate.mjs')], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { ok: true, output };
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string };
    return { ok: false, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

describe('follow-up question helpers', () => {
  it('parses strings and objects, drops blanks and duplicates, and caps the count', () => {
    assert.deepEqual(
      parseFollowUpQuestionList([
        '  How did   the long run feel? ',
        { question: 'Any calf pain since Tuesday?' },
        '',
        'how did the long run feel?',
        42,
        'Can you run Saturday morning?',
        'A fourth question',
      ]),
      ['How did the long run feel?', 'Any calf pain since Tuesday?', 'Can you run Saturday morning?']
    );
    assert.deepEqual(parseFollowUpQuestionList({ question: 'nope' }), []);
  });

  it('keeps answered questions and the ids of repeated pending questions when merging', () => {
    let n = 0;
    const merged = mergeFollowUpQuestions({
      existing: [
        { id: 'q1', question: 'Why was Thursday cut short?', askedAt: 't0', answer: 'Work ran late', answeredAt: 't1' },
        { id: 'q2', question: 'Any calf pain?', askedAt: 't0' },
        { id: 'q3', question: 'Dropped question?', askedAt: 't0' },
      ],
      coachQuestions: ['Why was Thursday cut short?', 'Any calf pain?', 'New question?'],
      nowIso: 't2',
      createId: () => `new-${++n}`,
    });
    assert.deepEqual(merged, [
      { id: 'q1', question: 'Why was Thursday cut short?', askedAt: 't0', answer: 'Work ran late', answeredAt: 't1' },
      { id: 'q2', question: 'Any calf pain?', askedAt: 't0' },
      { id: 'new-1', question: 'New question?', askedAt: 't2' },
    ]);
  });

  it('applies, trims and clears answers, and rejects unknown ids', () => {
    const questions: CoachFollowUpQuestion[] = [
      { id: 'q1', question: 'A?', askedAt: 't0' },
      { id: 'q2', question: 'B?', askedAt: 't0', answer: 'old', answeredAt: 't1' },
    ];
    assert.deepEqual(
      applyFollowUpAnswers({
        questions,
        answers: [
          { questionId: 'q1', answer: '  yes  ' },
          { questionId: 'q2', answer: '' },
        ],
        nowIso: 't5',
      }),
      [
        { id: 'q1', question: 'A?', askedAt: 't0', answer: 'yes', answeredAt: 't5' },
        { id: 'q2', question: 'B?', askedAt: 't0' },
      ]
    );
    assert.equal(
      applyFollowUpAnswers({ questions, answers: [{ questionId: 'zzz', answer: 'x' }], nowIso: 't5' }),
      null
    );
  });
});

describe('weekly review workspace follow-up questions', () => {
  it('reads questions the coach writes to output/questions.json', () => {
    const ws = createWeeklyReviewWorkspace({
      todayIso: '2026-12-06',
      lookbackDays: 7,
      isInitialReview: false,
      athlete: makeAthlete(),
      runs: [],
      previousReports: [],
      races: [],
      memories: [],
      planDates: DAYS,
      hasPlannedPreviousWeek: true,
    });
    try {
      const questionsPath = path.join(ws.dir, 'output', 'questions.json');
      assert.deepEqual(JSON.parse(fs.readFileSync(questionsPath, 'utf8')), []);
      assert.match(fs.readFileSync(path.join(ws.dir, 'INSTRUCTIONS.md'), 'utf8'), /output\/questions\.json/);

      fs.writeFileSync(path.join(ws.dir, 'output', 'review.md'), '# Good week', 'utf8');
      fillPlanOutputs(ws.dir);

      fs.writeFileSync(questionsPath, JSON.stringify(['', 'x', 'y', 'z']), 'utf8');
      const bad = runValidate(ws.dir);
      assert.equal(bad.ok, false);
      assert.match(bad.output, /questions\.json\[0\]: must be a non-empty string/);
      assert.match(bad.output, /at most 3 questions/);

      fs.writeFileSync(questionsPath, JSON.stringify(['Did the hamstring tightness ease up?']), 'utf8');
      assert.equal(runValidate(ws.dir).ok, true);

      const { analysis } = ws.readResult();
      assert.equal(analysis.followUpQuestions?.length, 1);
      assert.equal(analysis.followUpQuestions?.[0].question, 'Did the hamstring tightness ease up?');
      assert.ok(analysis.followUpQuestions?.[0].id);
      assert.equal(analysis.followUpQuestions?.[0].answer, undefined);
    } finally {
      ws.cleanup();
    }
  });

  it('never fails a review over a malformed questions file', () => {
    const ws = createWeeklyReviewWorkspace({
      todayIso: '2026-12-06',
      lookbackDays: 7,
      isInitialReview: false,
      athlete: makeAthlete(),
      runs: [],
      previousReports: [],
      races: [],
      memories: [],
      planDates: DAYS,
      hasPlannedPreviousWeek: true,
    });
    try {
      fs.writeFileSync(path.join(ws.dir, 'output', 'review.md'), '# Good week', 'utf8');
      fillPlanOutputs(ws.dir);
      fs.writeFileSync(path.join(ws.dir, 'output', 'questions.json'), '{not json', 'utf8');
      assert.deepEqual(ws.readResult().analysis.followUpQuestions, []);
    } finally {
      ws.cleanup();
    }
  });

  it('gives an amendment the answers and keeps answered questions', () => {
    const baseReport = makeReport('rep-amend', [
      {
        id: 'q-answered',
        question: 'Why was Thursday cut short?',
        askedAt: '2026-12-06T01:00:00Z',
        answer: 'Left knee felt sore after 2 miles.',
        answeredAt: '2026-12-06T09:00:00Z',
      },
      { id: 'q-pending', question: 'Can you run Saturday morning?', askedAt: '2026-12-06T01:00:00Z' },
    ]);
    const ws = createWeeklyReviewWorkspace({
      todayIso: '2026-12-07',
      lookbackDays: 7,
      isInitialReview: false,
      athlete: makeAthlete(),
      runs: [],
      previousReports: [baseReport],
      races: [],
      memories: [],
      planDates: DAYS,
      amendment: {
        baseReport,
        sinceIso: '2026-12-06T01:00:00Z',
        extendedWeekEndDate: '2026-12-07',
        addedRuns: [],
        updatedRuns: [],
        addedOrUpdatedMemories: [],
        addedRaces: [],
        addedOrUpdatedCorrections: [],
        athleteProfileUpdated: false,
        otherContextUpdated: false,
        chatReason: "The athlete answered the coach's follow-up questions.",
        requestSource: 'follow_up_answers',
      },
    });
    try {
      const followUp = JSON.parse(
        fs.readFileSync(path.join(ws.dir, 'context', 'follow_up.json'), 'utf8')
      ) as Array<{ question: string; answer: string | null }>;
      assert.deepEqual(
        followUp.map((q) => [q.question, q.answer]),
        [
          ['Why was Thursday cut short?', 'Left knee felt sore after 2 miles.'],
          ['Can you run Saturday morning?', null],
        ]
      );
      const questionsPath = path.join(ws.dir, 'output', 'questions.json');
      assert.deepEqual(JSON.parse(fs.readFileSync(questionsPath, 'utf8')), [
        'Can you run Saturday morning?',
      ]);
      const instructions = fs.readFileSync(path.join(ws.dir, 'INSTRUCTIONS.md'), 'utf8');
      assert.match(instructions, /context\/follow_up\.json/);
      assert.doesNotMatch(instructions, /from Coach Chat/);

      fs.writeFileSync(
        questionsPath,
        JSON.stringify(['Can you run Saturday morning?', 'Does the knee hurt on stairs?']),
        'utf8'
      );
      const questions = ws.readResult().analysis.followUpQuestions ?? [];
      assert.deepEqual(
        questions.map((q) => [q.id === 'q-answered' || q.id === 'q-pending' ? q.id : 'new', q.answer ?? null]),
        [
          ['q-answered', 'Left knee felt sore after 2 miles.'],
          ['q-pending', null],
          ['new', null],
        ]
      );
    } finally {
      ws.cleanup();
    }
  });

  it('shows questions and answers to Coach Chat and in prior reports', () => {
    const report = makeReport('rep-chat', [
      {
        id: 'q1',
        question: 'Why was Thursday cut short?',
        askedAt: '2026-12-06T01:00:00Z',
        answer: 'Work ran late.',
        answeredAt: '2026-12-06T09:00:00Z',
      },
    ]);
    const chat = createChatWorkspace({
      todayIso: '2026-12-08',
      athlete: makeAthlete(),
      activeReport: report,
      allReports: [report],
      liveRuns: [],
      races: [],
      memories: [],
    });
    try {
      assert.deepEqual(
        JSON.parse(fs.readFileSync(path.join(chat.dir, 'plan', 'follow_up.json'), 'utf8')),
        [{ question: 'Why was Thursday cut short?', answer: 'Work ran late.' }]
      );
    } finally {
      chat.cleanup();
    }

    const review = createWeeklyReviewWorkspace({
      todayIso: '2026-12-13',
      lookbackDays: 7,
      isInitialReview: false,
      athlete: makeAthlete(),
      runs: [],
      previousReports: [report],
      races: [],
      memories: [],
      planDates: DAYS,
      hasPlannedPreviousWeek: true,
    });
    try {
      const out = execFileSync(
        process.execPath,
        [path.join(review.dir, 'tools', 'reports.mjs'), '--full'],
        { encoding: 'utf8' }
      );
      assert.match(out, /Q: Why was Thursday cut short\?/);
      assert.match(out, /A: Work ran late\./);
    } finally {
      review.cleanup();
    }
  });
});

describe('saving follow-up answers', () => {
  it('saves answers, reports what changed, and rejects unknown questions', () => {
    saveWeeklyReport(
      makeReport('rep-db', [
        { id: 'q1', question: 'A?', askedAt: '2026-12-06T01:00:00Z' },
        { id: 'q2', question: 'B?', askedAt: '2026-12-06T01:00:00Z' },
      ])
    );

    assert.deepEqual(saveFollowUpAnswers('missing', []), { status: 'not_found' });
    assert.deepEqual(saveFollowUpAnswers('rep-db', [{ questionId: 'nope', answer: 'x' }]), {
      status: 'unknown_question',
    });

    const first = saveFollowUpAnswers(
      'rep-db',
      [{ questionId: 'q1', answer: 'Yes, felt fine.' }],
      '2026-12-07T08:00:00Z'
    );
    assert.equal(first.status, 'ok');
    if (first.status !== 'ok') return;
    assert.equal(first.changed, true);
    assert.equal(first.newlyAnswered, 1);
    assert.equal(first.report.analysis.followUpQuestions?.[0].answer, 'Yes, felt fine.');
    assert.equal(first.report.analysis.followUpQuestions?.[0].answeredAt, '2026-12-07T08:00:00Z');
    assert.equal(first.report.analysis.followUpQuestions?.[1].answer, undefined);

    const repeat = saveFollowUpAnswers('rep-db', [{ questionId: 'q1', answer: 'Yes, felt fine.' }]);
    assert.equal(repeat.status === 'ok' && repeat.changed, false);
  });

  it('mentions pending questions in the review notification', () => {
    const payload = buildWeeklyReviewNotification({
      report: makeReport('rep-push', [{ id: 'q1', question: 'A?', askedAt: 't0' }]),
      units: 'mi',
    });
    assert.match(payload.body, /Your coach has a question for you\./);
  });
});
