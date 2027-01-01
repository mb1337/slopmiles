#!/usr/bin/env node
import path from 'node:path';
import {
  MILE,
  TODAY_ISO,
  addDaysIso,
  fmtClock,
  fmtDist,
  fmtHm,
  fmtPace,
  fmtTemp,
  fmtWeather,
  getWeekStartIso,
  isNum,
  parseCliArgs,
  printTable,
  readJson,
  root,
  units,
} from './_lib.mjs';

const healthDir = path.join(root, 'context', 'health');
const meta = readJson(path.join(healthDir, 'profile.json'), null);
if (!meta) {
  console.log('No watch health data in this workspace.');
  process.exit(0);
}
const isGarmin = meta.source === 'garmin';
const sourceLabel = isGarmin ? 'Garmin' : 'Apple Health';
const watchLabel = isGarmin ? 'Garmin' : 'Apple Watch';
const daily = readJson(path.join(healthDir, 'daily.json'), []) || [];
const load = readJson(path.join(healthDir, 'load.json'), []) || [];
const workouts = readJson(path.join(healthDir, 'workouts.json'), []) || [];
const hrp = meta.heartRateProfile || {};

const { args: argv, hasFlag, getOpt, numOpt } = parseCliArgs();
const command = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'readiness';

const r0 = (v) => (isNum(v) ? String(Math.round(v)) : '-');
const r1 = (v) => (isNum(v) ? v.toFixed(1) : '-');
const pace = (mps) => fmtPace(mps, '-');
const dist = (meters) => fmtDist(meters, '-');
const dur = (sec) => (isNum(sec) ? fmtClock(sec) : '-');
const elev = (meters) =>
  isNum(meters) ? (units === 'mi' ? `${Math.round(meters * 3.28084)} ft` : `${Math.round(meters)} m`) : '-';
const since = (days) => addDaysIso(TODAY_ISO, -(Math.max(1, Math.floor(days)) - 1));
const zoneShares = (seconds) => {
  if (!Array.isArray(seconds)) return null;
  const total = seconds.reduce((a, b) => a + b, 0);
  return total > 0 ? seconds.map((s) => Math.round((s / total) * 100)) : null;
};
const typeLabel = (w) => `${w.isIndoor ? 'indoor ' : ''}${w.activityType || 'workout'}`;
const vsBaseline = (value, b, digits) => {
  if (!isNum(value)) return '-';
  const v = digits ? value.toFixed(digits) : String(Math.round(value));
  if (!b || !isNum(b.mean)) return v;
  return `${v} (${digits ? b.mean.toFixed(digits) : Math.round(b.mean)})`;
};

function help() {
  console.log(
    [
      `${sourceLabel} tools (all dates local; units ${units}):`,
      '  readiness [--days 7]        Recovery vs 28-day baselines, flags, training load (default)',
      '  daily [--days 14]           Daily sleep, HRV, resting HR, VO2max, steps, energy, weight, SpO2',
      '  trends [--weeks 12]         Weekly averages: recovery, VO2max, weight, volume, load, intensity mix',
      '  load [--days 28]            Daily TRIMP with fitness (CTL), fatigue (ATL), form and ACWR',
      '  workouts [--days 14] [--runs|--other] [--limit N]   Every workout incl. cross-training',
      '  workout --id ID [--series SEC] [--from MIN] [--to MIN]   Deep dive: zones, splits, laps, dynamics, series',
      '  zones [--days 28] [--all]   Time in HR zones for runs (or all workouts) with a weekly breakdown',
      '  efficiency [--days 90]      Efficiency factor and aerobic decoupling of runs (aerobic fitness trend)',
      '  form [--days 90]            Running dynamics: cadence, stride, vertical oscillation, ground contact, power',
      '  hr-profile                  Max/resting HR and the zone ranges used',
    ].join('\n')
  );
}

function hrProfile() {
  console.log(
    `Max HR ${hrp.maxHr} bpm (${hrp.maxHrSource}${isNum(hrp.observedMaxHr) ? `, highest sustained ${hrp.observedMaxHr}` : ''}${isNum(hrp.ageMaxHr) ? `, age formula ${hrp.ageMaxHr}` : ''})`
  );
  console.log(`Resting HR ${hrp.restingHr} bpm (${hrp.restingHrSource}, 30-day median)`);
  if (meta.characteristics) {
    const c = meta.characteristics;
    const bits = [
      isNum(c.age) ? `age ${c.age}` : '',
      c.biologicalSex || '',
      isNum(c.heightCm) ? `${Math.round(c.heightCm)} cm` : '',
    ].filter(Boolean);
    if (bits.length) console.log(`Athlete: ${bits.join(', ')}`);
  }
  console.log(
    hrp.appleZoneStarts
      ? "Zones (the athlete's own from Apple Health, as on their watch):"
      : 'Zones (% of heart-rate reserve):'
  );
  for (const z of hrp.zones || []) console.log(`  Z${z.zone} ${z.label}: ${z.minBpm}-${z.maxBpm} bpm`);
  console.log('Zones are estimates: confirm against a recent race or threshold effort before prescribing HR targets.');
}

function readiness() {
  const days = numOpt('--days', 7);
  const from = since(days);
  const rows = daily.filter((d) => d.date >= from && d.date <= TODAY_ISO);
  console.log(
    `${sourceLabel} recovery, ${from}..${TODAY_ISO}${meta.lastSyncAt ? ` (last sync ${meta.lastSyncAt})` : ''}. Baselines in () are 28-day means.`
  );
  if (rows.length === 0) {
    console.log('No daily metrics in this window.');
  } else {
    const hasGarminRecovery = rows.some((d) => isNum(d.bodyBatteryHigh) || isNum(d.stressAvg));
    const hasGarminReadiness = rows.some((d) => isNum(d.trainingReadinessScore));
    printTable(
      [
        'date',
        'sleep',
        'deep',
        'REM',
        isGarmin ? 'HRV (RMSSD)' : 'HRV ms',
        'RHR',
        'resp',
        'wrist dT',
        ...(hasGarminRecovery ? ['BB', 'stress'] : []),
        ...(hasGarminReadiness ? ['gReady'] : []),
        'ready',
        'flags',
      ],
      rows.map((d) => [
        d.date,
        fmtHm(d.sleep?.asleepMinutes),
        fmtHm(d.sleep?.deepMinutes),
        fmtHm(d.sleep?.remMinutes),
        vsBaseline(d.hrvSdnnMs, d.baselines?.hrvSdnnMs),
        vsBaseline(d.restingHeartRate, d.baselines?.restingHeartRate),
        vsBaseline(d.respiratoryRate, d.baselines?.respiratoryRate, 1),
        isNum(d.wristTemperatureDeltaC)
          ? `${d.wristTemperatureDeltaC >= 0 ? '+' : ''}${d.wristTemperatureDeltaC.toFixed(1)}`
          : '-',
        ...(hasGarminRecovery
          ? [
              isNum(d.bodyBatteryHigh)
                ? `${Math.round(d.bodyBatteryHigh)}${isNum(d.bodyBatteryLow) ? `-${Math.round(d.bodyBatteryLow)}` : ''}`
                : '-',
              r0(d.stressAvg),
            ]
          : []),
        ...(hasGarminReadiness ? [r0(d.trainingReadinessScore)] : []),
        d.readiness || '-',
        (d.flags || []).join(',') || '-',
      ])
    );
  }
  const today = load.find((l) => l.date === TODAY_ISO) || load[load.length - 1];
  if (today) {
    const notes = [];
    if (isNum(today.acwr)) {
      if (today.acwr > 1.5) notes.push('ACWR above 1.5: load spike, injury risk rises');
      else if (today.acwr > 1.3) notes.push('ACWR 1.3-1.5: building fast');
      else if (today.acwr < 0.8) notes.push('ACWR below 0.8: load dropping (taper, rest or detraining)');
    }
    if (today.form < -25) notes.push('form below -25: heavy accumulated fatigue');
    else if (today.form > 15) notes.push('form above +15: fresh (taper or reduced training)');
    console.log(
      `Load today: fitness/CTL ${r0(today.ctl)}, fatigue/ATL ${r0(today.atl)}, form ${r0(today.form)}${isNum(today.acwr) ? `, ACWR ${today.acwr.toFixed(2)}` : ''}${notes.length ? ` -> ${notes.join('; ')}` : ''}`
    );
  }
  const vo2 = daily.slice().reverse().find((d) => isNum(d.vo2Max));
  if (vo2) {
    const older = daily.filter((d) => isNum(d.vo2Max) && d.date <= addDaysIso(vo2.date, -56)).pop();
    console.log(
      `VO2max (${watchLabel} estimate): ${vo2.vo2Max.toFixed(1)} on ${vo2.date}${older ? ` (was ${older.vo2Max.toFixed(1)} on ${older.date})` : ''}`
    );
  }
  if (!rows.some((d) => d.flags?.length)) return;
  console.log(
    'What the flags above mean: hrv_low (below baseline by >1 SD), resting_hr_high (>1 SD and 3+ bpm above), short_sleep (<6h or 1h below usual), respiratory_rate_high, wrist_temp_high (+0.5C). One flag is noise; several on the same morning, or flags on consecutive days, justify easing intensity.'
  );
}

function dailyCmd() {
  const days = numOpt('--days', 14);
  const from = since(days);
  const rows = daily.filter((d) => d.date >= from && d.date <= TODAY_ISO);
  if (rows.length === 0) {
    console.log(`No daily metrics since ${from}.`);
    return;
  }
  printTable(
    ['date', 'sleep', 'inBed', 'core', 'deep', 'REM', 'awake', 'HRV', 'RHR', 'walkHR', 'resp', 'SpO2', 'VO2', 'steps', 'kcal', 'exMin', 'kg'],
    rows.map((d) => {
      const s = d.sleep || {};
      return [
        d.date, fmtHm(s.asleepMinutes), fmtHm(s.inBedMinutes), fmtHm(s.coreMinutes), fmtHm(s.deepMinutes),
        fmtHm(s.remMinutes), fmtHm(s.awakeMinutes), r0(d.hrvSdnnMs), r0(d.restingHeartRate),
        r0(d.walkingHeartRateAverage), r1(d.respiratoryRate), r0(d.oxygenSaturationPct), r1(d.vo2Max),
        r0(d.steps), r0(d.activeEnergyKcal), r0(d.exerciseMinutes), r1(d.bodyMassKg),
      ];
    })
  );
  const withBed = rows.filter((d) => d.sleep?.bedtime && d.sleep?.wakeTime);
  if (withBed.length) {
    console.log(
      `Bed/wake times (UTC ISO): ${withBed.slice(-7).map((d) => `${d.date} ${d.sleep.bedtime.slice(11, 16)}-${d.sleep.wakeTime.slice(11, 16)}`).join(', ')}`
    );
  }
}

function trends() {
  const weeks = numOpt('--weeks', 12);
  const from = getWeekStartIso(addDaysIso(TODAY_ISO, -7 * (weeks - 1)));
  const buckets = new Map();
  const bucket = (date) => {
    const key = getWeekStartIso(date);
    if (!buckets.has(key)) {
      buckets.set(key, { rhr: [], hrv: [], sleep: [], vo2: [], kg: [], steps: [], runM: 0, runS: 0, otherS: 0, trimp: 0, z: [0, 0, 0, 0, 0] });
    }
    return buckets.get(key);
  };
  for (const d of daily) {
    if (d.date < from || d.date > TODAY_ISO) continue;
    const b = bucket(d.date);
    if (isNum(d.restingHeartRate)) b.rhr.push(d.restingHeartRate);
    if (isNum(d.hrvSdnnMs)) b.hrv.push(d.hrvSdnnMs);
    if (isNum(d.sleep?.asleepMinutes)) b.sleep.push(d.sleep.asleepMinutes);
    if (isNum(d.vo2Max)) b.vo2.push(d.vo2Max);
    if (isNum(d.bodyMassKg)) b.kg.push(d.bodyMassKg);
    if (isNum(d.steps)) b.steps.push(d.steps);
  }
  for (const w of workouts) {
    if (w.date < from || w.date > TODAY_ISO) continue;
    const b = bucket(w.date);
    if (w.isRun) {
      b.runM += w.distanceMeters || 0;
      b.runS += w.movingSeconds || 0;
      if (Array.isArray(w.hrZoneSeconds)) w.hrZoneSeconds.forEach((s, i) => { b.z[i] += s; });
    } else {
      b.otherS += w.movingSeconds || 0;
    }
    b.trimp += w.trimp || 0;
  }
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : undefined);
  const rows = Array.from(buckets.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([wk, b]) => {
      const zs = zoneShares(b.z);
      return [
        wk, dist(b.runM), fmtHm(b.runS / 60), fmtHm(b.otherS / 60), r0(b.trimp),
        zs ? `${zs[0] + zs[1]}/${zs[2]}/${zs[3] + zs[4]}` : '-',
        r0(avg(b.rhr)), r0(avg(b.hrv)), fmtHm(avg(b.sleep)),
        b.vo2.length ? b.vo2[b.vo2.length - 1].toFixed(1) : '-', r1(avg(b.kg)), r0(avg(b.steps)),
      ];
    });
  printTable(['week of', 'run dist', 'run time', 'other', 'TRIMP', 'Z1-2/Z3/Z4-5 %', 'RHR', 'HRV', 'sleep', 'VO2', 'kg', 'steps/d'], rows);
}

function loadCmd() {
  const days = numOpt('--days', 28);
  const from = since(days);
  const byDate = new Map();
  for (const w of workouts) {
    if (w.date < from) continue;
    const list = byDate.get(w.date) || [];
    list.push(`${typeLabel(w)} ${Math.round((w.movingSeconds || 0) / 60)}m${isNum(w.trimp) ? ` (${Math.round(w.trimp)})` : ''}`);
    byDate.set(w.date, list);
  }
  printTable(
    ['date', 'TRIMP', 'ATL', 'CTL', 'form', 'ACWR', 'workouts'],
    load
      .filter((l) => l.date >= from)
      .map((l) => [l.date, r0(l.trimp), r0(l.atl), r0(l.ctl), r0(l.form), isNum(l.acwr) ? l.acwr.toFixed(2) : '-', (byDate.get(l.date) || []).join('; ')])
  );
  console.log('TRIMP is Banister heart-rate load from every workout with HR (runs and cross-training). CTL = 42-day, ATL = 7-day weighted averages; form = CTL - ATL; ACWR = 7-day / 28-day mean load.');
}

function workoutsCmd() {
  const days = numOpt('--days', 14);
  const from = since(days);
  let list = workouts.filter((w) => w.date >= from);
  if (hasFlag('--runs')) list = list.filter((w) => w.isRun);
  if (hasFlag('--other')) list = list.filter((w) => !w.isRun);
  list = list.slice(0, numOpt('--limit', 60));
  if (list.length === 0) {
    console.log(`No workouts since ${from}.`);
    return;
  }
  printTable(
    ['date', 'time', 'id', 'type', 'dur', 'dist', 'pace', 'HR', 'max', 'TRIMP', 'Z1-2/Z3/Z4-5', 'effort'],
    list.map((w) => {
      const zs = zoneShares(w.hrZoneSeconds);
      return [
        `${w.date} ${(w.dayOfWeek || '').slice(0, 3)}`, w.startTimeLocal || '', w.id, typeLabel(w),
        dur(w.movingSeconds), w.distanceMeters ? dist(w.distanceMeters) : '-', w.isRun ? pace(w.averageSpeedMps) : '-',
        r0(w.averageHeartrate), r0(w.maxHeartrate), r0(w.trimp),
        zs ? `${zs[0] + zs[1]}/${zs[2]}/${zs[3] + zs[4]}` : '-',
        isNum(w.effortScore) ? String(w.effortScore) : isNum(w.estimatedEffortScore) ? `~${w.estimatedEffortScore.toFixed(1)}` : '-',
      ];
    })
  );
  console.log(`effort: athlete-rated 1-10${isGarmin ? '.' : '; ~ marks Apple Watch estimated effort.'}`);
}

const seriesFor = (id) => readJson(path.join(healthDir, 'series', `${id}.json`), null);

function interp(series, t) {
  if (!series || series.length === 0) return undefined;
  if (t <= series[0][0]) return series[0][1];
  const last = series[series.length - 1];
  if (t >= last[0]) return last[1];
  let lo = 0;
  let hi = series.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (series[mid][0] <= t) lo = mid;
    else hi = mid;
  }
  const [a0, a1] = series[lo];
  const [b0, b1] = series[hi];
  return b0 === a0 ? b1 : a1 + ((b1 - a1) * (t - a0)) / (b0 - a0);
}
function mean(series, from, to) {
  if (!series) return undefined;
  const vals = series.filter((p) => p[0] >= from && p[0] < to).map((p) => p[1]);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : undefined;
}
function unitSplits(s, splitMeters) {
  const d = s?.distance;
  if (!d || d.length < 2) return [];
  const total = d[d.length - 1][1];
  const out = [];
  let prevT = d[0][0];
  for (let i = 1; (i - 1) * splitMeters < total - 50; i++) {
    const target = Math.min(i * splitMeters, total);
    let t = d[d.length - 1][0];
    for (let j = 1; j < d.length; j++) {
      if (d[j][1] >= target) {
        const [a0, a1] = d[j - 1];
        const [b0, b1] = d[j];
        t = b1 === a1 ? b0 : a0 + ((target - a1) * (b0 - a0)) / (b1 - a1);
        break;
      }
    }
    const segM = target - (i - 1) * splitMeters;
    const secs = t - prevT;
    const a0 = s.altitude ? interp(s.altitude, prevT) : undefined;
    const a1 = s.altitude ? interp(s.altitude, t) : undefined;
    out.push({ n: i, meters: segM, secs, hr: mean(s.heartRate, prevT, t), power: mean(s.power, prevT, t), cadence: mean(s.cadence, prevT, t), elev: isNum(a0) && isNum(a1) ? a1 - a0 : undefined });
    prevT = t;
  }
  return out;
}

function workoutCmd() {
  const id = getOpt('--id');
  const w = workouts.find((x) => x.id === id);
  if (!w) {
    console.log('Unknown workout id. List ids with: node tools/health.mjs workouts --days 30');
    return;
  }
  console.log(`[${w.date} ${w.dayOfWeek || ''} ${w.startTimeLocal || ''}] ${typeLabel(w)} (id=${w.id})${w.source ? ` via ${w.source}` : ''}`);
  console.log(
    `Time ${dur(w.movingSeconds)} moving / ${dur(w.elapsedSeconds)} elapsed${w.distanceMeters ? `, ${dist(w.distanceMeters)} @ ${pace(w.averageSpeedMps)}` : ''}${isNum(w.maxSpeedMps) && w.isRun ? `, fastest ${pace(w.maxSpeedMps)}` : ''}${isNum(w.elevationGainMeters) ? `, +${elev(w.elevationGainMeters)}` : ''}${isNum(w.activeEnergyKcal) ? `, ${Math.round(w.activeEnergyKcal)} kcal` : ''}`
  );
  const weather = fmtWeather(w);
  if (weather) console.log(`Weather: ${weather}`);
  const eff = [isNum(w.effortScore) ? `rated ${w.effortScore}/10` : '', isNum(w.estimatedEffortScore) ? `watch estimate ${w.estimatedEffortScore.toFixed(1)}/10` : ''].filter(Boolean);
  if (eff.length) console.log(`Effort: ${eff.join(', ')}`);
  if (isNum(w.averageHeartrate)) {
    console.log(`HR avg ${r0(w.averageHeartrate)}, max ${r0(w.maxHeartrate)}, min ${r0(w.minHeartrate)}${isNum(w.heartRateRecoveryBpm) ? `, 1-min recovery -${r0(w.heartRateRecoveryBpm)} bpm` : ''}${isNum(w.trimp) ? ` | TRIMP ${r0(w.trimp)}` : ''}`);
  }
  if (Array.isArray(w.hrZoneSeconds)) {
    const zs = zoneShares(w.hrZoneSeconds) || [];
    console.log(`Time in zones: ${w.hrZoneSeconds.map((s, i) => `Z${i + 1} ${Math.round(s / 60)}m (${zs[i] || 0}%)`).join(', ')}`);
  }
  const fit = [
    isNum(w.aerobicDecouplingPct) ? `aerobic decoupling ${w.aerobicDecouplingPct.toFixed(1)}% (under 5% = well-coupled aerobic run)` : '',
    isNum(w.efficiencyFactor) ? `efficiency factor ${w.efficiencyFactor.toFixed(3)} m/min per bpm` : '',
  ].filter(Boolean);
  if (fit.length) console.log(fit.join(' | '));
  const dyn = [
    isNum(w.cadenceSpm) ? `cadence ${r0(w.cadenceSpm)} spm` : '',
    isNum(w.strideLengthMeters) ? `stride ${w.strideLengthMeters.toFixed(2)} m` : '',
    isNum(w.verticalOscillationCm) ? `vertical oscillation ${w.verticalOscillationCm.toFixed(1)} cm` : '',
    isNum(w.groundContactTimeMs) ? `ground contact ${r0(w.groundContactTimeMs)} ms` : '',
    isNum(w.averagePowerWatts) ? `power ${r0(w.averagePowerWatts)} W (max ${r0(w.maxPowerWatts)})` : '',
  ].filter(Boolean);
  if (dyn.length) console.log(`Form: ${dyn.join(', ')}`);

  const s = w.hasSeries ? seriesFor(w.id) : null;
  const splits = s ? unitSplits(s, units === 'mi' ? MILE : 1000) : [];
  if (splits.length) {
    console.log(`Splits per ${units}:`);
    printTable(
      ['#', 'dist', 'time', 'pace', 'HR', 'power', 'cad', 'elev'],
      splits.map((p) => [p.n, dist(p.meters), dur(p.secs), pace(p.meters / p.secs), r0(p.hr), r0(p.power), r0(p.cadence), isNum(p.elev) ? `${p.elev >= 0 ? '+' : ''}${elev(p.elev)}` : '-'])
    );
  } else if (Array.isArray(w.splits) && w.splits.length) {
    console.log('Splits per km:');
    printTable(
      ['#', 'dist', 'time', 'pace', 'HR', 'elev'],
      w.splits.map((p) => [p.splitNumber, dist(p.distanceMeters), dur(p.elapsedSeconds), pace(p.averageSpeedMps), r0(p.averageHeartrate), isNum(p.elevationDiffMeters) ? elev(p.elevationDiffMeters) : '-'])
    );
  }
  // The watch can log kilometer and mile segments side by side (tagged `unit`); keep the athlete's.
  const lapUnits = Array.isArray(w.laps) ? w.laps.map((l) => l.unit).filter(Boolean) : [];
  const lapUnit = lapUnits.includes(units) ? units : lapUnits[0];
  const laps = Array.isArray(w.laps) ? w.laps.filter((l) => !lapUnit || l.unit === lapUnit) : [];
  if (laps.length) {
    console.log(`Laps / segments (from the watch${lapUnit ? `, per ${lapUnit}` : ''}):`);
    printTable(
      ['#', 'kind', 'start', 'time', 'dist', 'pace', 'HR', 'max', 'power', 'cad'],
      laps.map((l) => [l.index, l.kind, dur(l.startOffsetSeconds), dur(l.durationSeconds), dist(l.distanceMeters), pace(l.averageSpeedMps), r0(l.averageHeartrate), r0(l.maxHeartrate), r0(l.averagePowerWatts), r0(l.averageCadenceSpm)])
    );
  }
  const step = numOpt('--series', 0);
  if (step) {
    if (!s) {
      console.log('No time series for this workout (only the last 90 days keep series).');
      return;
    }
    const fromSec = numOpt('--from', 0) * 60;
    const end = Math.max(...Object.values(s).map((arr) => (arr.length ? arr[arr.length - 1][0] : 0)));
    const toOpt = Number(getOpt('--to'));
    const toSec = Number.isFinite(toOpt) && toOpt > 0 ? toOpt * 60 : end;
    const rows = [];
    for (let t = fromSec; t <= toSec; t += step) {
      const d0 = s.distance ? interp(s.distance, t) : undefined;
      const d1 = s.distance ? interp(s.distance, t + step) : undefined;
      const spd = s.speed ? mean(s.speed, t, t + step) : isNum(d0) && isNum(d1) ? (d1 - d0) / step : undefined;
      rows.push([dur(t), isNum(d0) ? dist(d0) : '-', pace(spd), r0(mean(s.heartRate, t, t + step)), r0(mean(s.power, t, t + step)), r0(mean(s.cadence, t, t + step)), isNum(interp(s.altitude, t)) ? elev(interp(s.altitude, t)) : '-']);
    }
    console.log(`Series every ${step}s (time since start, includes pauses):`);
    printTable(['t', 'dist', 'pace', 'HR', 'power', 'cad', 'alt'], rows);
  }
}

function zonesCmd() {
  const days = numOpt('--days', 28);
  const from = since(days);
  const list = workouts.filter((w) => w.date >= from && (hasFlag('--all') || w.isRun) && Array.isArray(w.hrZoneSeconds));
  if (list.length === 0) {
    console.log(`No workouts with heart-rate data since ${from}.`);
    return;
  }
  const total = [0, 0, 0, 0, 0];
  const byWeek = new Map();
  for (const w of list) {
    const wk = getWeekStartIso(w.date);
    const z = byWeek.get(wk) || [0, 0, 0, 0, 0];
    w.hrZoneSeconds.forEach((s, i) => { total[i] += s; z[i] += s; });
    byWeek.set(wk, z);
  }
  const zs = zoneShares(total);
  console.log(`${hasFlag('--all') ? 'All workouts' : 'Runs'} since ${from}: ${total.map((s, i) => `Z${i + 1} ${fmtHm(s / 60)} (${zs[i]}%)`).join(', ')}`);
  console.log(`Easy (Z1-2) ${zs[0] + zs[1]}% | moderate (Z3) ${zs[2]}% | hard (Z4-5) ${zs[3] + zs[4]}%. A polarized week is roughly 80% easy with most of the rest hard; lots of Z3 is the classic "moderate rut".`);
  printTable(
    ['week of', 'Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'easy%'],
    Array.from(byWeek.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([wk, z]) => {
        const sh = zoneShares(z) || [0, 0, 0, 0, 0];
        return [wk, fmtHm(z[0] / 60), fmtHm(z[1] / 60), fmtHm(z[2] / 60), fmtHm(z[3] / 60), fmtHm(z[4] / 60), sh[0] + sh[1]];
      })
  );
  console.log(`Zone ranges: ${(hrp.zones || []).map((z) => `Z${z.zone} ${z.minBpm}-${z.maxBpm}`).join(', ')} (see hr-profile).`);
}

function efficiency() {
  const days = numOpt('--days', 90);
  const from = since(days);
  const runs = workouts.filter((w) => w.isRun && w.date >= from && isNum(w.efficiencyFactor)).slice().reverse();
  if (runs.length === 0) {
    console.log(`No runs with heart rate and distance since ${from}.`);
    return;
  }
  printTable(
    ['date', 'id', 'dur', 'pace', 'HR', 'EF', 'decoupling', 'Z1-2%', 'temp'],
    runs.map((w) => {
      const zs = zoneShares(w.hrZoneSeconds);
      return [w.date, w.id, dur(w.movingSeconds), pace(w.averageSpeedMps), r0(w.averageHeartrate), w.efficiencyFactor.toFixed(3), isNum(w.aerobicDecouplingPct) ? `${w.aerobicDecouplingPct.toFixed(1)}%` : '-', zs ? zs[0] + zs[1] : '-', fmtTemp(w.temperatureC)];
    })
  );
  const easy = runs.filter((w) => {
    const zs = zoneShares(w.hrZoneSeconds);
    return zs && zs[0] + zs[1] >= 70 && w.movingSeconds >= 20 * 60;
  });
  if (easy.length >= 4) {
    const half = Math.floor(easy.length / 2);
    const m = (arr) => arr.reduce((x, y) => x + y.efficiencyFactor, 0) / arr.length;
    const a = m(easy.slice(0, half));
    const b = m(easy.slice(half));
    const change = ((b - a) / a) * 100;
    console.log(`Easy runs (70%+ in Z1-2, 20+ min): EF ${a.toFixed(3)} -> ${b.toFixed(3)} (${change >= 0 ? '+' : ''}${change.toFixed(1)}%). Rising EF = more speed per heartbeat (aerobic gains); heat, hills, fatigue and illness lower it.`);
  }
  console.log('EF = meters per minute / average HR. Decoupling compares first-half and second-half EF; under 5% on a long steady run suggests aerobic durability.');
}

function formCmd() {
  const days = numOpt('--days', 90);
  const from = since(days);
  const runs = workouts
    .filter((w) => w.isRun && w.date >= from && (isNum(w.cadenceSpm) || isNum(w.groundContactTimeMs) || isNum(w.averagePowerWatts)))
    .slice()
    .reverse();
  if (runs.length === 0) {
    console.log(
      isGarmin
        ? `No running dynamics since ${from} (needs a Garmin watch with wrist running dynamics or an HRM-Pro/Running Dynamics Pod).`
        : `No running dynamics since ${from} (needs Apple Watch SE 2/Series 6 or later, or a supported pod).`
    );
    return;
  }
  printTable(
    ['date', 'id', 'dist', 'pace', 'cad', 'stride m', 'VO cm', 'GCT ms', 'power W', 'HR'],
    runs.map((w) => [w.date, w.id, dist(w.distanceMeters), pace(w.averageSpeedMps), r0(w.cadenceSpm), isNum(w.strideLengthMeters) ? w.strideLengthMeters.toFixed(2) : '-', r1(w.verticalOscillationCm), r0(w.groundContactTimeMs), r0(w.averagePowerWatts), r0(w.averageHeartrate)])
  );
  console.log('Compare like runs (similar pace and terrain). Within-run fatigue shows as falling cadence or stride with rising ground contact; check splits and series with: node tools/health.mjs workout --id ID --series 60');
}

const COMMANDS = {
  readiness,
  daily: dailyCmd,
  trends,
  load: loadCmd,
  workouts: workoutsCmd,
  workout: workoutCmd,
  zones: zonesCmd,
  efficiency,
  form: formCmd,
  'hr-profile': hrProfile,
};

(COMMANDS[command] || help)();
