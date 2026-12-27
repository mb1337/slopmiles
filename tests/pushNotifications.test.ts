import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type {
  AssessmentRecord,
  MacrocycleRoadmap,
  PlannedWorkout,
  WeeklyReportRecord,
} from '../shared/types.js';
import {
  formatScheduledTime12h,
  resolveWorkoutScheduledTime,
} from '../shared/workoutUtils.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slopmiles-push-test-'));
process.env.DATA_DIR = tmpDir;

const db = await import('../server/db.js');
const webPush = await import('../server/services/webPush.js');
const { decryptWebPushPayload } = await import('./helpers/webPushDecrypt.js');
const pushNotifications = await import('../server/services/pushNotifications.js');
const scheduler = await import('../server/services/scheduler.js');

after(() => {
  scheduler.stopWeeklyScheduler();
  db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function generateTestDeviceKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    publicKey: ecdh.getPublicKey(null, 'uncompressed'),
    privateKey: ecdh.getPrivateKey(),
    auth,
    p256dhBase64Url: webPush.toBase64Url(ecdh.getPublicKey(null, 'uncompressed')),
    authBase64Url: webPush.toBase64Url(auth),
  };
}

function makeReportWithPlan(
  id: string,
  plan: PlannedWorkout[],
  opts?: { reviewMarkdown?: string; totalDistanceKm?: number; runsCount?: number }
): WeeklyReportRecord {
  return {
    id,
    createdAt: '2026-12-06T23:00:00Z',
    weekStartDate: '2026-11-30',
    weekEndDate: '2026-12-06',
    planStartDate: plan[0]?.date ?? '2026-12-07',
    planEndDate: plan[plan.length - 1]?.date ?? '2026-12-13',
    dataSource: 'demo',
    generatorMode: 'antigravity_cli',
    modelUsed: 'gemini-4-neon-high',
    triggerType: 'scheduled',
    runsCount: opts?.runsCount ?? 4,
    totalDistanceKm: opts?.totalDistanceKm ?? 45.2,
    totalMovingSeconds: 15000,
    totalElevationMeters: 210,
    avgHeartrate: 146,
    runsSnapshot: [],
    analysis: {
      reviewMarkdown: opts?.reviewMarkdown ?? '## Great week\nSolid aerobic base.',
      plan,
    },
  };
}

describe('RFC 8291 & RFC 8292 Web Push crypto (iOS Safari / APNs compatible)', () => {
  it('encrypts and decrypts payloads matching exact RFC 8291 HMAC HKDF derivations', () => {
    const device = generateTestDeviceKeys();
    const plaintext = JSON.stringify({
      title: "Today's Workout (7:00 AM): Easy Aerobic Run",
      body: 'Starts in 30 min · 45 min · 5.0 mi · Zone 2',
      url: '/?date=2026-12-08',
      tag: 'slopmiles-workout-2026-12-08',
      category: 'workout',
    });

    const encrypted = webPush.encryptWebPushPayload({
      plaintext,
      userPublicKey: device.p256dhBase64Url,
      userAuthSecret: device.authBase64Url,
    });

    // Verify RFC 8188 header layout: salt (16) || rs (4) || idlen (1 = 65) || keyid (65)
    assert.equal(encrypted.readUInt32BE(16), 4096);
    assert.equal(encrypted[20], 65);
    assert.equal(encrypted[21], 0x04);

    const decrypted = decryptWebPushPayload({
      encrypted,
      userPrivateKey: device.privateKey,
      userAuthSecret: device.auth,
    });
    assert.equal(decrypted.toString('utf8'), plaintext);

    // Cross-check against literal RFC 8291 §3.3-3.4 HMAC-SHA-256 formulas
    const salt = encrypted.subarray(0, 16);
    const asPublic = encrypted.subarray(21, 86);
    const ciphertextWithTag = encrypted.subarray(86);
    const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
    const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);

    const uaEcdh = crypto.createECDH('prime256v1');
    uaEcdh.setPrivateKey(device.privateKey);
    const ecdhSecret = uaEcdh.computeSecret(asPublic);

    const prkKey = crypto.createHmac('sha256', device.auth).update(ecdhSecret).digest();
    const ikm = crypto
      .createHmac('sha256', prkKey)
      .update(
        Buffer.concat([
          Buffer.from('WebPush: info\0', 'utf8'),
          device.publicKey,
          asPublic,
          Buffer.from([0x01]),
        ])
      )
      .digest();
    const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
    const cek = crypto
      .createHmac('sha256', prk)
      .update(Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), Buffer.from([0x01])]))
      .digest()
      .subarray(0, 16);
    const nonce = crypto
      .createHmac('sha256', prk)
      .update(Buffer.concat([Buffer.from('Content-Encoding: nonce\0', 'utf8'), Buffer.from([0x01])]))
      .digest()
      .subarray(0, 12);

    const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(tag);
    const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    assert.equal(padded[padded.length - 1], 0x02);
    assert.equal(padded.subarray(0, padded.length - 1).toString('utf8'), plaintext);
  });

  it('builds verifiable ES256 VAPID headers compliant with Apple web.push.apple.com', () => {
    const vapid = webPush.generateVapidKeys('mailto:runner@slopmiles.app');
    const endpoint = 'https://web.push.apple.com/QE1234567890abcdef';
    const nowSec = 1_765_000_000;

    const { authorization, jwt } = webPush.buildVapidAuthorizationHeader({
      endpoint,
      vapidKeys: vapid,
      nowSeconds: nowSec,
    });

    assert.equal(authorization, `vapid t=${jwt}, k=${vapid.publicKey}`);
    const [headerB64, payloadB64, sigB64] = jwt.split('.');
    assert.ok(headerB64 && payloadB64 && sigB64);

    const header = JSON.parse(webPush.fromBase64Url(headerB64).toString('utf8'));
    const claims = JSON.parse(webPush.fromBase64Url(payloadB64).toString('utf8'));
    assert.deepEqual(header, { typ: 'JWT', alg: 'ES256' });
    assert.equal(claims.aud, 'https://web.push.apple.com');
    assert.equal(claims.sub, 'mailto:runner@slopmiles.app');
    assert.ok(claims.exp > nowSec && claims.exp - nowSec <= 24 * 3600);

    const rawPub = webPush.fromBase64Url(vapid.publicKey);
    const pubKeyObj = crypto.createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: webPush.toBase64Url(rawPub.subarray(1, 33)),
        y: webPush.toBase64Url(rawPub.subarray(33, 65)),
      },
      format: 'jwk',
    });
    const sigBuf = webPush.fromBase64Url(sigB64);
    assert.equal(sigBuf.length, 64);
    const valid = crypto.verify(
      'sha256',
      Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
      { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
      sigBuf
    );
    assert.equal(valid, true);
  });

  it('validates push subscription endpoints and rejects insecure or private hosts', () => {
    const device = generateTestDeviceKeys();

    const ok = webPush.validatePushSubscriptionInput({
      endpoint: 'https://web.push.apple.com/QTestEndpoint123',
      keys: { p256dh: device.p256dhBase64Url, auth: device.authBase64Url },
    });
    assert.equal(ok.endpoint, 'https://web.push.apple.com/QTestEndpoint123');

    assert.throws(
      () =>
        webPush.validatePushSubscriptionInput({
          endpoint: 'http://web.push.apple.com/insecure',
          keys: { p256dh: device.p256dhBase64Url, auth: device.authBase64Url },
        }),
      /HTTPS/i
    );

    assert.throws(
      () =>
        webPush.validatePushSubscriptionInput({
          endpoint: 'https://localhost:3001/push',
          keys: { p256dh: device.p256dhBase64Url, auth: device.authBase64Url },
        }),
      /not allowed/i
    );

    assert.throws(
      () =>
        webPush.validatePushSubscriptionInput({
          endpoint: 'https://192.168.1.50/push',
          keys: { p256dh: device.p256dhBase64Url, auth: device.authBase64Url },
        }),
      /not allowed/i
    );

    assert.throws(
      () =>
        webPush.validatePushSubscriptionInput({
          endpoint: 'https://web.push.apple.com/QTestEndpoint123',
          keys: { p256dh: 'not-a-valid-key', auth: device.authBase64Url },
        }),
      /p256dh/i
    );
  });
});

describe('Default weekday workout times, per-workout overrides, and relative notifications', () => {
  it('persists weekday default times, syncs un-customized upcoming workouts, and preserves overrides', () => {
    db.saveDataSource('demo');
    const firstKeys = webPush.getOrCreateVapidKeys();
    const secondKeys = webPush.getOrCreateVapidKeys();
    assert.equal(firstKeys.publicKey, secondKeys.publicKey);

    const cfg = db.savePushNotificationConfig({
      workoutsEnabled: true,
      workoutLeadMinutes: 45,
      weeklyReviewsEnabled: true,
      assessmentsEnabled: false,
    });
    assert.deepEqual(cfg, {
      workoutsEnabled: true,
      workoutLeadMinutes: 45,
      weeklyReviewsEnabled: true,
      assessmentsEnabled: false,
      chatRepliesEnabled: true,
    });

    // Save a plan with Tuesday & Wednesday workouts
    db.saveWeeklyReport(
      makeReportWithPlan('rep-times-sync', [
        {
          id: 'w-tue-sync',
          dayOfWeek: 'Tuesday',
          date: '2026-12-08',
          scheduledTime: '07:00',
          title: 'Easy Run',
          workoutType: 'easy',
          targetDistanceKm: 8,
          targetDurationMinutes: 45,
          targetPaceDescription: '9:00 /mi',
          targetHrZone: 'Zone 2',
          details: 'Easy.',
          rationale: 'Base.',
        },
        {
          id: 'w-wed-sync',
          dayOfWeek: 'Wednesday',
          date: '2026-12-09',
          scheduledTime: '07:00',
          title: 'Intervals',
          workoutType: 'intervals',
          targetDistanceKm: 9,
          targetDurationMinutes: 50,
          targetPaceDescription: '7:15 /mi',
          targetHrZone: 'Zone 4',
          details: '6x800m.',
          rationale: 'VO2.',
        },
      ])
    );

    // Override Wednesday to 18:00 manually
    const overridden = db.updateWorkoutCompletion('rep-times-sync', 'w-wed-sync', {
      scheduledTime: '18:00',
    });
    assert.equal(overridden?.analysis.plan[1].scheduledTime, '18:00');
    assert.equal(overridden?.analysis.plan[1].scheduledTimeCustomized, true);

    // Change weekday defaults for Tuesday (06:15) and Wednesday (06:30)
    const savedDefaults = db.saveDefaultWorkoutTimes(
      { tuesday: '06:15', wednesday: '06:30', saturday: '08:30' },
      { todayIso: '2026-12-08' }
    );
    assert.equal(savedDefaults.defaultWorkoutTimes.tuesday, '06:15');
    assert.equal(savedDefaults.defaultWorkoutTimes.wednesday, '06:30');
    assert.equal(savedDefaults.defaultWorkoutTimes.saturday, '08:30');
    assert.equal(formatScheduledTime12h('06:15'), '6:15 AM');
    assert.equal(formatScheduledTime12h('18:00'), '6:00 PM');

    const reloaded = db.getWeeklyReportById('rep-times-sync');
    // Tuesday (un-customized) updated to new default; Wednesday (customized) stayed 18:00
    assert.equal(reloaded?.analysis.plan[0].scheduledTime, '06:15');
    assert.equal(reloaded?.analysis.plan[1].scheduledTime, '18:00');
    assert.equal(reloaded?.analysis.plan[1].scheduledTimeCustomized, true);

    // Resetting Wednesday returns it to the Wednesday default (06:30)
    const reset = db.updateWorkoutCompletion('rep-times-sync', 'w-wed-sync', {
      scheduledTime: null,
    });
    assert.equal(reset?.analysis.plan[1].scheduledTime, '06:30');
    assert.equal(reset?.analysis.plan[1].scheduledTimeCustomized, undefined);

    // Verify deleteAllUserData preserves default times, push config, and subscriptions, while clearing sent dedup
    const device = generateTestDeviceKeys();
    const saved = db.upsertPushSubscription({
      endpoint: 'https://web.push.apple.com/QDeviceOne',
      p256dh: device.p256dhBase64Url,
      auth: device.authBase64Url,
      label: pushNotifications.describePushDeviceLabel(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        true
      ),
    });
    assert.equal(saved.label, 'iPhone · Safari PWA');
    db.markSentWorkoutPush('demo', 'w-tue-sync@2026-12-08@06:15#45', '2026-12-08');
    db.deleteAllUserData();

    assert.equal(db.listPushSubscriptions().length, 1);
    assert.equal(db.getPushNotificationConfig().workoutLeadMinutes, 45);
    assert.equal(db.getDefaultWorkoutTimes().tuesday, '06:15');
    assert.equal(db.hasSentWorkoutPush('demo', 'w-tue-sync@2026-12-08@06:15#45'), false);

    db.deletePushSubscriptionById(saved.id);
  });

  it('fires workout notifications relative to scheduled time, handles cross-midnight & rescheduling, and skips rest/completed days', async () => {
    db.saveDataSource('demo');
    db.saveAthleteProfile({ units: 'mi' });
    db.saveScheduleConfig({ timezone: 'America/Chicago' });
    db.saveDefaultWorkoutTimes(
      {
        tuesday: '07:00',
        wednesday: '07:00',
        thursday: '06:00',
      },
      { syncUpcomingPlans: false }
    );
    db.savePushNotificationConfig({
      workoutsEnabled: true,
      workoutLeadMinutes: 30, // 30 min before scheduled time
      weeklyReviewsEnabled: true,
      assessmentsEnabled: true,
    });

    const device = generateTestDeviceKeys();
    const sub = db.upsertPushSubscription({
      endpoint: 'https://web.push.apple.com/QWorkoutDevice',
      p256dh: device.p256dhBase64Url,
      auth: device.authBase64Url,
      label: 'iPhone · Safari PWA',
    });

    const plan: PlannedWorkout[] = [
      {
        id: 'w-tue',
        dayOfWeek: 'Tuesday',
        date: '2026-12-08',
        // Omit scheduledTime intentionally to test fallback to Tuesday default (07:00)
        title: 'Tempo Cruise Intervals',
        workoutType: 'tempo',
        targetDistanceKm: 10,
        targetDurationMinutes: 55,
        targetPaceDescription: '7:45 /mi',
        targetHrZone: 'Zone 3-4',
        details: '2x15 min at threshold.',
        strengthAddon: '15 min hip & calf stability',
        rationale: 'Lactate threshold development.',
        completed: false,
      },
      {
        id: 'w-wed',
        dayOfWeek: 'Wednesday',
        date: '2026-12-09',
        title: 'Rest & Recovery',
        workoutType: 'rest',
        targetDistanceKm: 0,
        targetDurationMinutes: 0,
        targetPaceDescription: '',
        targetHrZone: '',
        details: 'Full rest day.',
        rationale: 'Absorb threshold work.',
      },
      {
        id: 'w-thu',
        dayOfWeek: 'Thursday',
        date: '2026-12-10',
        scheduledTime: '06:00',
        title: 'Easy Aerobic Run',
        workoutType: 'easy',
        targetDistanceKm: 8,
        targetDurationMinutes: 45,
        targetPaceDescription: '9:00 /mi',
        targetHrZone: 'Zone 2',
        details: 'Easy effort.',
        rationale: 'Aerobic volume.',
        completed: false,
      },
      {
        id: 'w-fri',
        dayOfWeek: 'Friday',
        date: '2026-12-11',
        scheduledTime: '07:00',
        title: 'Completed Run',
        workoutType: 'easy',
        targetDistanceKm: 6,
        targetDurationMinutes: 35,
        targetPaceDescription: '9:15 /mi',
        targetHrZone: 'Zone 2',
        details: 'Already done.',
        rationale: 'Recovery.',
        completed: true,
      },
    ];
    db.saveWeeklyReport(makeReportWithPlan('rep-workout-test', plan));

    assert.equal(resolveWorkoutScheduledTime(plan[0], db.getDefaultWorkoutTimes()), '07:00');
    assert.equal(resolveWorkoutScheduledTime(plan[1], db.getDefaultWorkoutTimes()), undefined);

    const sentRequests: Array<{ headers: Record<string, string>; decrypted: Record<string, unknown> }> = [];
    const mockFetch: webPush.FetchLike = async (_input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const rawBody = Buffer.from(init?.body as Uint8Array);
      const plain = decryptWebPushPayload({
          encrypted: rawBody,
          userPrivateKey: device.privateKey,
          userAuthSecret: device.auth,
        })
        .toString('utf8');
      sentRequests.push({ headers, decrypted: JSON.parse(plain) });
      return { ok: true, status: 201, text: async () => '' };
    };

    // Tuesday 06:29 CST (12:29 UTC) -> 1 min too early for 30m before 07:00
    const tooEarly = await pushNotifications.runScheduledWorkoutReminderCheck({
      now: new Date('2026-12-08T12:29:00Z'),
      fetchImpl: mockFetch,
    });
    assert.equal(tooEarly.sent, false);
    assert.equal(tooEarly.reason, 'no_due_workout');

    // Tuesday 06:30 CST (12:30 UTC) -> right on time (30m before 07:00)
    const onTime = await pushNotifications.runScheduledWorkoutReminderCheck({
      now: new Date('2026-12-08T12:30:00Z'),
      fetchImpl: mockFetch,
    });
    assert.equal(onTime.sent, true);
    assert.deepEqual(onTime.sentDates, ['2026-12-08']);
    assert.equal(sentRequests.length, 1);
    assert.equal(sentRequests[0].headers['Content-Encoding'], 'aes128gcm');
    assert.equal(
      sentRequests[0].decrypted.title,
      "Today's Workout (7:00 AM): Tempo Cruise Intervals"
    );
    assert.match(String(sentRequests[0].decrypted.body), /Starts in 30 min/);
    assert.match(String(sentRequests[0].decrypted.body), /6\.2 mi/);
    assert.match(String(sentRequests[0].decrypted.body), /\+ Strength/);
    assert.equal(sentRequests[0].decrypted.url, '/?date=2026-12-08');

    // Tuesday 06:35 CST -> deduplicated (already sent for 07:00)
    const dup = await pushNotifications.runScheduledWorkoutReminderCheck({
      now: new Date('2026-12-08T12:35:00Z'),
      fetchImpl: mockFetch,
    });
    assert.equal(dup.sent, false);
    assert.equal(dup.reason, 'already_sent');

    // Reschedule Tuesday's workout to 17:30 -> fires again at 17:00 CST (23:00 UTC)
    db.updateWorkoutCompletion('rep-workout-test', 'w-tue', { scheduledTime: '17:30' });
    const rescheduled = await pushNotifications.runScheduledWorkoutReminderCheck({
      now: new Date('2026-12-08T23:00:00Z'),
      fetchImpl: mockFetch,
    });
    assert.equal(rescheduled.sent, true);
    assert.equal(sentRequests.length, 2);
    assert.equal(
      sentRequests[1].decrypted.title,
      "Today's Workout (5:30 PM): Tempo Cruise Intervals"
    );

    // Cross-midnight lead time: 12 hours (720 min) before Thursday 06:00 AM fires Wednesday 18:00 CST (2026-12-10T00:00:00Z)
    db.savePushNotificationConfig({ workoutLeadMinutes: 720 });
    const prevEvening = await pushNotifications.runScheduledWorkoutReminderCheck({
      now: new Date('2026-12-10T00:00:00Z'), // 2026-12-09 18:00 CST
      fetchImpl: mockFetch,
    });
    assert.equal(prevEvening.sent, true);
    assert.deepEqual(prevEvening.sentDates, ['2026-12-10']);
    assert.equal(
      sentRequests[2].decrypted.title,
      "Tomorrow's Workout (6:00 AM): Easy Aerobic Run"
    );
    assert.equal(sentRequests[2].decrypted.url, '/?date=2026-12-10');

    // Completed workout on Friday 07:00 (with 0m lead) -> skipped
    db.savePushNotificationConfig({ workoutLeadMinutes: 0 });
    const completedRes = await pushNotifications.runScheduledWorkoutReminderCheck({
      now: new Date('2026-12-11T13:00:00Z'), // 07:00 CST
      fetchImpl: mockFetch,
    });
    assert.equal(completedRes.sent, false);
    assert.equal(completedRes.reason, 'no_due_workout');

    db.deletePushSubscriptionById(sub.id);
  });

  it('sends weekly review & assessment notifications and auto-prunes 410 Gone subscriptions', async () => {
    db.saveAthleteProfile({ units: 'km' });
    db.savePushNotificationConfig({
      workoutsEnabled: true,
      workoutLeadMinutes: 30,
      weeklyReviewsEnabled: true,
      assessmentsEnabled: true,
    });

    const activeDevice = generateTestDeviceKeys();
    const staleDevice = generateTestDeviceKeys();
    const activeSub = db.upsertPushSubscription({
      endpoint: 'https://web.push.apple.com/QActiveSub',
      p256dh: activeDevice.p256dhBase64Url,
      auth: activeDevice.authBase64Url,
      label: 'iPhone · Safari PWA',
    });
    db.upsertPushSubscription({
      endpoint: 'https://web.push.apple.com/QExpiredSub',
      p256dh: staleDevice.p256dhBase64Url,
      auth: staleDevice.authBase64Url,
      label: 'Old iPhone',
    });

    const deliveredCategories: string[] = [];
    const deliveredUrls: string[] = [];
    const mockFetch: webPush.FetchLike = async (input, init) => {
      const url = String(input);
      if (url.endsWith('QExpiredSub')) {
        return { ok: false, status: 410, text: async () => 'Unregistered' };
      }
      const rawBody = Buffer.from(init?.body as Uint8Array);
      const parsed = JSON.parse(
        decryptWebPushPayload({
            encrypted: rawBody,
            userPrivateKey: activeDevice.privateKey,
            userAuthSecret: activeDevice.auth,
          })
          .toString('utf8')
      );
      deliveredCategories.push(parsed.category);
      deliveredUrls.push(parsed.url);
      return { ok: true, status: 201, text: async () => '' };
    };

    const report = makeReportWithPlan('rep-end-cycle', [], {
      reviewMarkdown: '## Strong cycle finish',
      totalDistanceKm: 52.4,
      runsCount: 5,
    });
    const assessment: AssessmentRecord = {
      id: 'assess-eoc-1',
      createdAt: '2026-12-27T19:00:00Z',
      windowStartDate: '2026-10-05',
      windowEndDate: '2026-12-27',
      lookbackDays: 84,
      dataSource: 'demo',
      generatorMode: 'antigravity_cli',
      modelUsed: 'gemini-4-neon-high',
      triggerType: 'end_of_cycle',
      runsCount: 44,
      totalDistanceKm: 410.5,
      totalMovingSeconds: 135000,
      totalElevationMeters: 1800,
      avgHeartrate: 147,
      markdown: '# End of Cycle Assessment',
    };
    const roadmap: MacrocycleRoadmap = {
      id: 'rm-next-1',
      createdAt: '2026-12-27T19:00:00Z',
      dataSource: 'demo',
      generatorMode: 'antigravity_cli',
      modelUsed: 'gemini-4-neon-high',
      title: 'Spring Half Build',
      summary: '12-week threshold build',
      startDate: '2026-12-28',
      endDate: '2027-03-21',
      sourceAssessmentId: assessment.id,
      phases: [],
    };

    await pushNotifications.notifyWeeklyReviewCompleted({
      report,
      assessment,
      roadmap,
      isInitialSetup: false,
      fetchImpl: mockFetch,
    });

    assert.deepEqual(deliveredCategories, ['weekly_review', 'assessment']);
    assert.deepEqual(deliveredUrls, ['/reviews', '/roadmap?assessment=assess-eoc-1']);
    const remaining = db.listPushSubscriptions();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, activeSub.id);
    assert.ok(remaining[0].lastSentAt);

    deliveredCategories.length = 0;
    await pushNotifications.notifyWeeklyReviewCompleted({
      report: makeReportWithPlan('rep-init', [], { reviewMarkdown: '' }),
      assessment: { ...assessment, id: 'assess-init-1', triggerType: 'initial' },
      roadmap,
      isInitialSetup: true,
      fetchImpl: mockFetch,
    });
    assert.deepEqual(deliveredCategories, ['assessment']);

    db.deletePushSubscriptionById(activeSub.id);
  });

  it('skips reminders for a rest-day strength add-on once strengthCompleted is true', () => {
    const restWithStrength: PlannedWorkout = {
      id: 'w-rest-strength',
      dayOfWeek: 'Wednesday',
      date: '2026-12-09',
      scheduledTime: '07:00',
      title: 'Rest & Mobility',
      workoutType: 'rest',
      targetDistanceKm: 0,
      targetDurationMinutes: 0,
      targetPaceDescription: '',
      targetHrZone: '',
      details: '',
      strengthAddon: '- Calf raises 3x15',
      rationale: '',
      completed: false,
      strengthCompleted: false,
    };

    assert.equal(pushNotifications.isWorkoutEligibleForReminder(restWithStrength), true);
    assert.equal(
      pushNotifications.isWorkoutEligibleForReminder({
        ...restWithStrength,
        strengthCompleted: true,
      }),
      false
    );
  });
});
