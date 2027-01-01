#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { MILE, TODAY_ISO, addDaysIso, config, fmtDistKm, isNum, readJson, root, units } from './_lib.mjs';

const VALID_TYPES = new Set([
  'easy',
  'recovery',
  'tempo',
  'intervals',
  'long',
  'hills',
  'race',
  'strength',
  'cross',
  'rest',
]);
const VALID_CATS = new Set(['injury', 'schedule', 'preference', 'goal', 'general']);
const NON_RUN_TYPES = new Set(['rest', 'strength', 'cross']);
const VALID_PHASES = new Set(['base', 'build', 'peak', 'taper', 'recovery', 'transition', 'race']);
const VALID_STRENGTH_ACTIVITIES = new Set(['traditional', 'functional', 'core']);
const EMPTY_STRENGTH_ADDON_RE =
  /^(none|n\/?a|nil|null|[-–—]+|no\s+strength(\s+(add-?on|routine|training|session|work|today))?|none\s*([—–\-:(,].*|\b(today|scheduled|needed|required|planned)\b.*))\.?$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const errors = [];

function readJsonStrict(rel) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  } catch (err) {
    errors.push(`${rel}: invalid JSON (${err.message})`);
    return null;
  }
}

function requireNonEmptyMarkdown(rel) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) {
    errors.push(`${rel}: file missing`);
  } else if (!fs.readFileSync(full, 'utf8').trim()) {
    errors.push(`${rel}: must contain non-empty Markdown`);
  }
}

function validateRoadmapObj(obj, label, requirePopulated, requireFutureEndDate = false) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    errors.push(`${label}: must be a JSON object`);
    return;
  }
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const phases = Array.isArray(obj.phases) ? obj.phases : [];
  if (!requirePopulated && !title && phases.length === 0) return;

  if (!title) errors.push(`${label}: non-empty "title" is required`);
  const startDate = typeof obj.startDate === 'string' ? obj.startDate.trim() : '';
  const endDate = typeof obj.endDate === 'string' ? obj.endDate.trim() : '';
  if (!ISO_RE.test(startDate)) errors.push(`${label}: "startDate" (YYYY-MM-DD) is required`);
  if (!ISO_RE.test(endDate)) errors.push(`${label}: "endDate" (YYYY-MM-DD) is required`);
  if (ISO_RE.test(startDate) && ISO_RE.test(endDate) && endDate < startDate) {
    errors.push(`${label}: "endDate" must be on or after "startDate"`);
  }
  if (requireFutureEndDate && TODAY_ISO && ISO_RE.test(endDate) && endDate <= TODAY_ISO) {
    errors.push(`${label}: "endDate" must be strictly after ${TODAY_ISO}`);
  }
  if (!Array.isArray(obj.phases) || obj.phases.length === 0) {
    errors.push(`${label}: "phases" must be a non-empty array`);
    return;
  }
  let maxPhaseEnd = '';
  obj.phases.forEach((p, i) => {
    if (!p || typeof p !== 'object') {
      errors.push(`${label}.phases[${i}]: must be an object`);
      return;
    }
    if (typeof p.name !== 'string' || !p.name.trim()) {
      errors.push(`${label}.phases[${i}]: non-empty "name" is required`);
    }
    if (!VALID_PHASES.has(p.phaseType)) {
      errors.push(
        `${label}.phases[${i}]: invalid phaseType "${p.phaseType}" (use base|build|peak|taper|recovery|transition|race)`
      );
    }
    const pStart = typeof p.startDate === 'string' ? p.startDate.trim() : '';
    const pEnd = typeof p.endDate === 'string' ? p.endDate.trim() : '';
    if (!ISO_RE.test(pStart) || !ISO_RE.test(pEnd) || pEnd < pStart) {
      errors.push(
        `${label}.phases[${i}]: valid startDate and endDate (YYYY-MM-DD, endDate >= startDate) required`
      );
    } else {
      if (ISO_RE.test(startDate) && pStart < startDate) {
        errors.push(
          `${label}.phases[${i}]: startDate (${pStart}) cannot be before roadmap startDate (${startDate})`
        );
      }
      if (ISO_RE.test(endDate) && pEnd > endDate) {
        errors.push(
          `${label}.phases[${i}]: endDate (${pEnd}) cannot exceed roadmap endDate (${endDate})`
        );
      }
      if (!maxPhaseEnd || pEnd > maxPhaseEnd) maxPhaseEnd = pEnd;
    }
    if (typeof p.targetWeeklyMinutesMin !== 'number' || p.targetWeeklyMinutesMin < 0) {
      errors.push(`${label}.phases[${i}]: targetWeeklyMinutesMin must be a number >= 0`);
    }
    if (
      typeof p.targetWeeklyMinutesMax !== 'number' ||
      p.targetWeeklyMinutesMax < (p.targetWeeklyMinutesMin ?? 0)
    ) {
      errors.push(`${label}.phases[${i}]: targetWeeklyMinutesMax must be >= targetWeeklyMinutesMin`);
    }
    if (p.details !== undefined && typeof p.details !== 'string') {
      errors.push(`${label}.phases[${i}]: details must be a Markdown string`);
    }
  });
  if (ISO_RE.test(endDate) && maxPhaseEnd && maxPhaseEnd !== endDate) {
    errors.push(`${label}: final phase endDate (${maxPhaseEnd}) must match roadmap endDate (${endDate})`);
  }
}

const TIME_RANGE_RE = /^(\d{1,2}(?::[0-5]\d){1,2})(?:\s*[-–]\s*(\d{1,2}(?::[0-5]\d){1,2}))?$/;
const clock = (text) => text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
const isRange = (v, re) => typeof v === 'string' && re.test(v.trim());

function validateTreadmill(w, label) {
  if (w?.treadmill === undefined || w.treadmill === false) return;
  if (w.treadmill !== true) {
    errors.push(`${label}: "treadmill" must be true, or left out`);
    return;
  }
  if (['rest', 'strength', 'cross', 'race'].includes(w.workoutType)) {
    errors.push(`${label}: a ${w.workoutType} day can't have "treadmill"; remove it`);
    return;
  }
  if (w.targetDistanceKm) {
    errors.push(`${label}: treadmill runs are planned by time, so targetDistanceKm must be 0`);
  }
  // The watch reads the speed of a steady run from here.
  if (!w.structure && !isPreservedRun(w) && !/\d\s*(mph|km\/h|kph)/i.test(w.targetPaceDescription ?? '')) {
    errors.push(`${label}: a steady treadmill run needs the belt speed in targetPaceDescription, e.g. ${units === 'mi' ? '"6.4 mph' : '"10.3 km/h'} at 1%, conversational"`);
  }
}

const courses = (() => {
  const list = readJson('courses.json', []);
  return Array.isArray(list) ? list : [];
})();
const tracks = (() => {
  const list = readJson('tracks.json', []);
  return Array.isArray(list) ? list : [];
})();
const findCourse = (w) =>
  typeof w?.course === 'string'
    ? (courses.find((c) => c.id === w.course.trim()) ??
      courses.find((c) => c.name.toLowerCase() === w.course.trim().toLowerCase()))
    : undefined;

/** Days planned before runs off a track or course went by time only, or by the athlete without a belt speed. They keep their unchanged steps. */
const preservedRuns = config.preservedRuns && typeof config.preservedRuns === 'object' ? config.preservedRuns : {};
/** Days that already had a deleted course keep it only if untouched on that same date. */
const preservedCourses = config.preservedCourses && typeof config.preservedCourses === 'object' ? config.preservedCourses : {};
const placeKey = (w) => `${Boolean(w?.treadmill)}|${Boolean(w?.track)}|${findCourse(w)?.id ?? ''}`;
/** A day's second run, which goes by the key that the server keeps its preserved fields under. */
const secondRunOf = (w) => (w?.secondRun && typeof w.secondRun === 'object' ? { ...w.secondRun, date: `${w.date}#2` } : null);
function validateSecondRun(w, label) {
  if (w?.secondRun === undefined || w?.secondRun === null) return;
  const run = secondRunOf(w);
  if (!run || Array.isArray(w.secondRun)) {
    errors.push(`${label}: secondRun must be an object`);
    return;
  }
  const at = `${label} secondRun`;
  if (NON_RUN_TYPES.has(w.workoutType) && w.workoutType !== 'cross') {
    errors.push(`${at}: a ${w.workoutType} day can't have a second run. Make the run the day's own workout`);
  }
  if (typeof run.title !== 'string' || !run.title.trim()) errors.push(`${at}: title is required`);
  if (!VALID_TYPES.has(run.workoutType) || NON_RUN_TYPES.has(run.workoutType)) {
    errors.push(`${at}: workoutType must be a run, not "${run.workoutType}"`);
  }
  if (typeof run.targetDurationMinutes !== 'number' || run.targetDurationMinutes <= 0) {
    errors.push(`${at}: targetDurationMinutes must be > 0`);
  }
  if (run.strengthStructure || run.strengthAddon) errors.push(`${at}: put strength on the day, not on its second run`);
  validateDescription(run, at);
  validateTreadmill(run, at);
  validatePlace(run, at);
  validateStructure(run, at);
}
const MAX_DESCRIPTION = 200;
const MAX_WORKOUT_DESCRIPTION = 400;
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
/** What's wrong with the description of a workout, set or step, if anything. It can be left out or empty. */
function descriptionProblem(value, max) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') return '"description" must be text';
  const { length } = oneLine(value);
  return length > max ? `"description" has ${length} characters; use ${max} at most` : '';
}
function validateDescription(w, label) {
  const problem = descriptionProblem(w?.description, MAX_WORKOUT_DESCRIPTION);
  if (problem) errors.push(`${label}: ${problem}`);
}
/** Everything the coach says about a workout, to look for what it shouldn't. */
const workoutText = (w) => {
  const parts = [w.structure, w.strengthStructure].flatMap((s) => [s?.warmup, ...(Array.isArray(s?.blocks) ? s.blocks : []), s?.cooldown]);
  return [w.title, w.description, w.details, ...parts.flatMap((part) => [part?.description, ...(part?.steps ?? []).map((step) => step?.description)])]
    .filter((text) => typeof text === 'string')
    .join('\n');
};
const isPreservedRun = (w) => {
  const kept = w?.date ? preservedRuns[w.date] : undefined;
  // A steady run has its belt speed in the text.
  if (kept && !kept.structure && kept.pace !== (w.targetPaceDescription ?? '')) return false;
  return Boolean(kept && kept.place === placeKey(w) && JSON.stringify(w.structure ?? null) === JSON.stringify(kept.structure ?? null));
};

/** Mirrors `isCourseDistance` in shared/courses.ts. */
function isCourseDistance({ distanceMeters: length, layout, splitsAtMeters }, meters) {
  const loop = layout === 'loop';
  const marks = [0, ...splitsAtMeters, length];
  const period = loop ? length : 2 * length;
  const unrolled = loop ? marks : marks.flatMap((mark) => [mark, -mark]);
  return unrolled.some((from) =>
    unrolled.some((to) => {
      const past = (((meters - (to - from)) % period) + period) % period;
      return Math.min(past, period - past) <= 5;
    })
  );
}

function validatePlace(w, label) {
  if (w?.track !== undefined && typeof w.track !== 'boolean') {
    errors.push(`${label}: "track" must be true, or left out`);
  }
  const places = [w?.treadmill && 'treadmill', w?.track && 'track', w?.course && 'course'].filter(Boolean);
  if (places.length > 1) errors.push(`${label}: a run is in one place, so keep only one of "${places.join('", "')}"`);
  if (['rest', 'strength', 'cross'].includes(w?.workoutType)) {
    for (const key of ['track', 'course']) {
      if (w[key]) errors.push(`${label}: a ${w.workoutType} day can't have "${key}"; remove it`);
    }
    return;
  }
  if (w?.course) {
    const course = findCourse(w);
    const activeCourses = courses.filter((c) => !c.removed);
    if (!course) {
      const isTrack = tracks.some((t) => t.name.toLowerCase() === String(w.course).trim().toLowerCase());
      errors.push(
        isTrack
          ? `${label}: "${w.course}" is a track; set "track": true instead of "course"`
          : activeCourses.length
          ? `${label}: "course" must be the id of a course in courses.json: ${activeCourses.map((c) => `${c.id} (${c.name})`).join(', ')}`
          : `${label}: the athlete has no measured courses; remove "course" and plan by time or on a track`
      );
    } else if (course.removed && preservedCourses[w.date] !== course.id) {
      errors.push(`${label}: "${course.name}" was removed; never pick a course marked removed`);
    }
  }
  if (w && !w.track && !w.course && w.workoutType !== 'race' && w.targetDistanceKm > 0 && w.targetDurationMinutes === 0) {
    errors.push(`${label}: runs that aren't on a track or measured course go by time, so set targetDurationMinutes`);
  }
}

/** Mirrors `allowsStepMeters` in shared/courses.ts: what's wrong with a step by distance, if anything. */
function metersProblem(w, meters, isWork) {
  if (w.track || w.treadmill || isPreservedRun(w) || !isNum(meters)) return '';
  const course = findCourse(w);
  if (course && isCourseDistance(course, meters)) return '';
  if (w.workoutType === 'race' && isWork) return '';
  if (course) {
    const marks = [0, ...course.splitsAtMeters, course.distanceMeters].join(', ');
    return `of ${meters} m doesn't start and end at marks of "${course.name}" (${course.layout}, marks at ${marks} m); change the distance or use "seconds"`;
  }
  return 'goes by "meters", but this run isn\'t on a track or measured course; use "seconds", or set "track": true if it should be on a track';
}

/** Mirrors `parseCoachStructure` in shared/workoutStructure.ts, which drops a structure that breaks these rules. */
function validateStructure(w, label) {
  const s = w?.structure;
  if (s === undefined || s === null) return;
  const before = errors.length;
  const fail = (where, message) => errors.push(`${label}: structure.${where} ${message}`);
  if (['rest', 'strength', 'cross'].includes(w.workoutType)) {
    errors.push(`${label}: only runs can have a "structure"; remove it`);
    return;
  }
  if (typeof s !== 'object' || !Array.isArray(s.blocks) || s.blocks.length === 0) {
    fail('blocks', 'must be a non-empty array of { "repeat", "steps" }');
    return;
  }
  const checkStep = (step, where) => {
    if (!step || typeof step !== 'object') return fail(where, 'must be an object');
    const problem = metersProblem(w, step.meters, step.purpose === 'work');
    if (problem) fail(where, problem);
    if (w.treadmill && (step.seconds === undefined || step.meters !== undefined || step.pace)) {
      fail(where, 'needs "seconds" and can\'t have "meters" or "pace" on a treadmill run; give a belt "speed" instead');
    } else if (w.treadmill && !step.speed && !isPreservedRun(w)) {
      fail(where, `needs the belt "speed" in ${units === 'mi' ? 'mph' : 'km/h'} on a treadmill run, also in a warmup, cooldown or recovery`);
    }
    if (step.speed !== undefined && step.speed !== '') {
      const [, slow, fast = slow] = /^(\d{1,2}(?:\.\d+)?)(?:\s*[-–]\s*(\d{1,2}(?:\.\d+)?))?(?:\s*(?:mph|km\/h))?$/.exec(String(step.speed).trim()) ?? [];
      const perSecond = (units === 'mi' ? MILE : 1000) / 3600;
      if (!w.treadmill) fail(where, '"speed" is only for treadmill runs; use "pace"');
      else if (![slow, fast].every((v) => Number(v) * perSecond >= 0.8 && Number(v) * perSecond <= 9)) {
        fail(where, `"speed" must be a belt speed in ${units === 'mi' ? 'mph' : 'km/h'}, e.g. "9.2" or "9.0-9.4"`);
      }
    }
    if (step.incline !== undefined) {
      if (!w.treadmill) fail(where, '"incline" is only for treadmill runs');
      else if (!(isNum(step.incline) && step.incline >= 0 && step.incline <= 40)) fail(where, '"incline" must be a percentage from 0 to 40, e.g. 1');
    }
    if (step.seconds !== undefined && step.meters !== undefined) fail(where, 'takes "seconds" or "meters", not both');
    if (step.seconds !== undefined && !(isNum(step.seconds) && step.seconds >= 5 && step.seconds <= 21600)) {
      fail(where, '"seconds" must be a number from 5 to 21600');
    }
    if (step.meters !== undefined && !(isNum(step.meters) && step.meters >= 20 && step.meters <= 200000)) {
      fail(where, '"meters" must be a number from 20 to 200000');
    }
    if ((step.pace || step.time) && step.hr) fail(where, 'takes "pace" or "time", or "hr", not both');
    if (step.pace && step.meters !== undefined) {
      fail(where, 'is by distance, so give the "time" the whole step should take instead of "pace", e.g. "3:12-3:17"');
    }
    if (step.time) {
      const [, fast, slow = fast] = TIME_RANGE_RE.exec(String(step.time).trim()) ?? [];
      if (step.meters === undefined) fail(where, '"time" goes with "meters"; on a step with "seconds" use "pace"');
      else if (!fast) fail(where, '"time" must be the whole step\'s time, e.g. "3:12-3:17"');
      else if (![fast, slow].every((t) => step.meters / clock(t) >= 0.8 && step.meters / clock(t) <= 9)) {
        fail(where, `"time" of ${step.time} doesn't fit ${step.meters} m`);
      }
    }
    if (step.split !== undefined) {
      if (step.meters === undefined) fail(where, '"split" is only for steps with "meters"');
      else if (step.split !== 200 && step.split !== 400) fail(where, '"split" must be 200 or 400');
      else if (findCourse(w)) fail(where, '"split" is only for a track; a course gives splits at its own marks');
      else if (!w.track && !isPreservedRun(w)) fail(where, '"split" is only for a track; leave it out here');
    }
    if (step.cue !== undefined && !(typeof step.cue === 'string' && step.cue.trim() && step.cue.trim().length <= 40)) {
      fail(where, '"cue" must be a few words, 40 characters at most');
    }
    const described = descriptionProblem(step.description, MAX_DESCRIPTION);
    if (described) fail(where, described);
    if (step.pace && !isRange(step.pace, new RegExp(`^\\d{1,2}:[0-5]\\d\\s*[-–]\\s*\\d{1,2}:[0-5]\\d(\\s*/\\s*${units})?$`))) {
      fail(where, `"pace" must be a range per ${units}, e.g. "6:25-6:35"`);
    }
    if (step.hr && !isRange(step.hr, /^\d{2,3}\s*[-–]\s*\d{2,3}(\s*bpm)?$/)) {
      fail(where, '"hr" must be a range in bpm, e.g. "150-160"');
    }
    return undefined;
  };
  const steps = [];
  let totalSteps = 0;
  if (s.warmup) {
    checkStep(s.warmup, 'warmup');
    steps.push(s.warmup);
    totalSteps += 1;
  }
  let hasWork = false;
  s.blocks.forEach((block, b) => {
    const repeat = block?.repeat ?? 1;
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 120) {
      fail(`blocks[${b}]`, '"repeat" must be a whole number from 1 to 120');
      return;
    }
    if (!Array.isArray(block.steps) || block.steps.length === 0) {
      fail(`blocks[${b}]`, 'needs a non-empty "steps" array');
      return;
    }
    const described = descriptionProblem(block.description, MAX_DESCRIPTION);
    if (described) fail(`blocks[${b}]`, described);
    block.steps.forEach((step, i) => {
      checkStep(step, `blocks[${b}].steps[${i}]`);
      if (step?.purpose === 'work') hasWork = true;
      else if (step?.purpose !== 'recovery') fail(`blocks[${b}].steps[${i}]`, '"purpose" must be "work" or "recovery"');
    });
    if (block.optional !== undefined && block.optional !== null) {
      const extra = block.optional;
      if (!Number.isInteger(extra?.repeat) || extra.repeat < 1 || extra.repeat > 5) {
        fail(`blocks[${b}].optional`, '"repeat" must be a whole number from 1 to 5');
      }
      if (typeof extra?.if !== 'string' || !extra.if.trim() || extra.if.trim().length > 80) {
        fail(`blocks[${b}].optional`, '"if" must say when to add it, in 80 characters at most, e.g. "you feel good"');
      }
      if (block.steps[block.steps.length - 1]?.purpose !== 'recovery') {
        fail(`blocks[${b}].optional`, 'needs the block to end with a recovery, which is when the athlete decides');
      }
    }
    const optionalRepeat = Number.isInteger(block.optional?.repeat) && block.optional.repeat > 0 ? block.optional.repeat : 0;
    totalSteps += (repeat + optionalRepeat) * block.steps.length;
    for (let i = 0; i < repeat; i++) steps.push(...block.steps);
  });
  if (s.cooldown) {
    checkStep(s.cooldown, 'cooldown');
    steps.push(s.cooldown);
    totalSteps += 1;
  }
  if (!hasWork) fail('blocks', 'need at least one step with "purpose": "work"');
  if (totalSteps > 120) fail('blocks', 'add up to more than 120 steps');
  if (errors.length > before || !(w.targetDurationMinutes > 0)) return;

  // Steps given as a distance without a pace are timed at the session's average pace, so allow for error.
  const secondsPerMeter = w.targetDistanceKm > 0 ? (w.targetDurationMinutes * 60) / (w.targetDistanceKm * 1000) : 0.37;
  const minutes =
    steps.reduce((total, step) => {
      if (step.seconds) return total + step.seconds;
      if (!step.meters) return total;
      const times = typeof step.time === 'string' ? step.time.match(/\d{1,2}(?::\d{2}){1,2}/g)?.map(clock) : undefined;
      if (times) return total + (times[0] + times[times.length - 1]) / 2;
      const paces = typeof step.pace === 'string' ? step.pace.match(/\d{1,2}:\d{2}/g)?.map(clock) : undefined;
      const perMeter = paces ? (paces[0] + paces[1]) / 2 / (units === 'mi' ? MILE : 1000) : secondsPerMeter;
      return total + step.meters * perMeter;
    }, 0) / 60;
  if (steps.every((step) => step.seconds || step.meters) && Math.abs(minutes - w.targetDurationMinutes) > Math.max(5, w.targetDurationMinutes * 0.2)) {
    errors.push(
      `${label}: structure adds up to about ${Math.round(minutes)} min but targetDurationMinutes is ${w.targetDurationMinutes}; make them describe the same session`
    );
  }
}

const hasStrengthAddon = (w) =>
  typeof w?.strengthAddon === 'string' && Boolean(w.strengthAddon.trim()) && !EMPTY_STRENGTH_ADDON_RE.test(w.strengthAddon.trim());

/** Mirrors `parseCoachStrengthStructure` in shared/workoutStructure.ts. */
function validateStrengthStructure(w, label) {
  const s = w?.strengthStructure;
  if (s === undefined || s === null) return;
  const fail = (where, message) => errors.push(`${label}: strengthStructure.${where} ${message}`);
  const hasStrength = w.workoutType === 'strength' || hasStrengthAddon(w);
  if (!hasStrength) {
    errors.push(`${label}: "strengthStructure" is only for strength days or days with a "strengthAddon"; name the strength there, or remove it`);
    return;
  }
  if (typeof s !== 'object' || Array.isArray(s) || !Array.isArray(s.blocks) || s.blocks.length === 0) {
    fail('blocks', 'must be a non-empty array of { "repeat", "steps" }');
    return;
  }
  if (s.title !== undefined && s.title !== '') {
    if (typeof s.title !== 'string' || !s.title.trim() || s.title.replace(/\s+/g, ' ').trim().length > 60) {
      fail('title', 'must be a non-empty string up to 60 characters');
    }
  }
  if (s.activity !== undefined && s.activity !== '' && !VALID_STRENGTH_ACTIVITIES.has(s.activity)) {
    fail('activity', 'must be "traditional", "functional" or "core"');
  }
  const checkStep = (step, where, { requireName, allowReps }) => {
    if (!step || typeof step !== 'object' || Array.isArray(step)) return fail(where, 'must be an object');
    if (step.name !== undefined && step.name !== '') {
      if (typeof step.name !== 'string' || !step.name.trim() || step.name.replace(/\s+/g, ' ').trim().length > 60) {
        fail(where, '"name" must be a non-empty string up to 60 characters');
      }
    } else if (requireName) {
      fail(where, 'needs an exercise "name" (e.g. "Bulgarian split squat")');
    }
    if (step.reps !== undefined && step.reps !== '') {
      if (!allowReps) {
        fail(where, '"reps" is only for "work" steps');
      } else if (step.seconds !== undefined) {
        fail(where, 'takes "reps" or "seconds", not both');
      } else if (typeof step.reps === 'number') {
        if (!Number.isInteger(step.reps) || step.reps < 1 || step.reps > 999) {
          fail(where, '"reps" must be a whole number from 1 to 999 or a short label like "10/leg"');
        }
      } else if (
        typeof step.reps !== 'string' ||
        !step.reps.trim() ||
        step.reps.replace(/\s+/g, ' ').trim().length > 20
      ) {
        fail(where, '"reps" must be a non-empty string up to 20 characters (e.g. "10" or "8/leg")');
      }
    }
    if (step.seconds !== undefined && !(isNum(step.seconds) && step.seconds >= 5 && step.seconds <= 21600)) {
      fail(where, '"seconds" must be a number from 5 to 21600');
    }
    const described = descriptionProblem(step.description, MAX_DESCRIPTION);
    if (described) fail(where, described);
    return undefined;
  };
  let totalSteps = 0;
  if (s.warmup) {
    checkStep(s.warmup, 'warmup', { requireName: false, allowReps: false });
    totalSteps += 1;
  }
  let hasWork = false;
  s.blocks.forEach((block, b) => {
    const repeat = block?.repeat ?? 1;
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 120) {
      fail(`blocks[${b}]`, '"repeat" must be a whole number from 1 to 120');
      return;
    }
    if (!Array.isArray(block.steps) || block.steps.length === 0) {
      fail(`blocks[${b}]`, 'needs a non-empty "steps" array');
      return;
    }
    const described = descriptionProblem(block.description, MAX_DESCRIPTION);
    if (described) fail(`blocks[${b}]`, described);
    block.steps.forEach((step, i) => {
      if (step?.purpose === 'work') hasWork = true;
      else if (step?.purpose !== 'recovery') {
        fail(`blocks[${b}].steps[${i}]`, '"purpose" must be "work" or "recovery"');
      }
      checkStep(step, `blocks[${b}].steps[${i}]`, {
        requireName: step?.purpose === 'work',
        allowReps: step?.purpose === 'work',
      });
    });
    totalSteps += repeat * block.steps.length;
  });
  if (s.cooldown) {
    checkStep(s.cooldown, 'cooldown', { requireName: false, allowReps: false });
    totalSteps += 1;
  }
  if (!hasWork) fail('blocks', 'need at least one step with "purpose": "work"');
  if (totalSteps > 120) fail('blocks', 'add up to more than 120 steps');
}

function validateVdotFile() {
  const vdotPath = path.join(root, 'vdot.json');
  if (!fs.existsSync(vdotPath)) return;
  const v = readJsonStrict('vdot.json');
  if (v === null) return;
  if (typeof v !== 'object' || Array.isArray(v)) {
    errors.push('vdot.json: must be a JSON object ({} when no VDOT is set)');
    return;
  }
  if (Object.keys(v).length === 0) return;

  const vdotMin = config.vdotMin ?? 20;
  const vdotMax = config.vdotMax ?? 90;
  const vdotSources = new Set(config.vdotSources ?? ['race', 'time_trial', 'workout', 'estimated']);

  if (typeof v.value !== 'number' || !(v.value >= vdotMin && v.value <= vdotMax)) {
    errors.push(`vdot.json: "value" must be a number between ${vdotMin} and ${vdotMax}`);
  }
  if (!vdotSources.has(v.source)) {
    errors.push(`vdot.json: "source" must be one of ${[...vdotSources].join(' | ')}`);
  }
  if (typeof v.detail !== 'string' || !v.detail.trim()) {
    errors.push('vdot.json: "detail" is required (what the VDOT is based on)');
  }
  if (typeof v.effortDate !== 'string' || !ISO_RE.test(v.effortDate)) {
    errors.push('vdot.json: "effortDate" (YYYY-MM-DD) is required');
  } else if (TODAY_ISO && v.effortDate > TODAY_ISO) {
    errors.push(`vdot.json: "effortDate" cannot be after ${TODAY_ISO}`);
  }
  if (v.runId !== undefined && v.runId !== null && v.runId !== '') {
    const runsPath = path.join(root, 'context', 'runs.json');
    const knownRuns = fs.existsSync(runsPath) ? JSON.parse(fs.readFileSync(runsPath, 'utf8')) : [];
    if (!knownRuns.some((r) => r.id === v.runId)) {
      errors.push(`vdot.json: unknown runId "${v.runId}" (look up exact id via node tools/runs.mjs)`);
    }
  }
}

function validateAssessmentOutputs() {
  requireNonEmptyMarkdown('output/assessment.md');
  const roadmapOutPath = path.join(root, 'output', 'roadmap.json');
  if (!fs.existsSync(roadmapOutPath)) {
    errors.push('output/roadmap.json: file missing');
  } else {
    const rmObj = readJsonStrict('output/roadmap.json');
    if (rmObj !== null) validateRoadmapObj(rmObj, 'output/roadmap.json', true, true);
  }
}

function validateChatWorkspace() {
  const notes = readJsonStrict('notes.json');
  if (notes !== null) {
    if (!Array.isArray(notes)) errors.push('notes.json: must be an array');
    else {
      notes.forEach((n, i) => {
        if (!n || typeof n.content !== 'string' || !n.content.trim()) {
          errors.push(`notes.json[${i}]: content is required`);
        }
        if (!VALID_CATS.has(n?.category)) {
          errors.push(`notes.json[${i}]: invalid category "${n?.category}"`);
        }
      });
    }
  }

  const races = readJsonStrict('races.json');
  if (races !== null) {
    if (!Array.isArray(races)) errors.push('races.json: must be an array');
    else {
      races.forEach((r, i) => {
        if (!r || typeof r.date !== 'string' || !ISO_RE.test(r.date)) {
          errors.push(`races.json[${i}]: date must be YYYY-MM-DD`);
        }
        if (!r || typeof r.distance !== 'string' || !r.distance.trim()) {
          errors.push(`races.json[${i}]: distance is required`);
        }
        if (r?.finishTime !== undefined && r?.finishTime !== null && r?.finishTime !== '') {
          if (typeof r.finishTime !== 'string') {
            errors.push(`races.json[${i}]: finishTime must be a string (h:mm:ss or mm:ss)`);
          } else {
            const raw = r.finishTime.trim();
            if (raw) {
              const m = raw.match(/^(?:(\d{1,3}):)?(\d{1,3}):([0-5]\d)(?:\.\d+)?$/);
              const hours = m ? Number(m[1] ?? 0) : 0;
              const minutes = m ? Number(m[2]) : 0;
              const seconds = m ? Number(m[3]) : 0;
              const total = m && (m[1] === undefined || minutes <= 59) ? hours * 3600 + minutes * 60 + seconds : 0;
              if (!(total > 0)) {
                errors.push(`races.json[${i}]: finishTime must be h:mm:ss or mm:ss`);
              } else {
                if (TODAY_ISO && typeof r.date === 'string' && ISO_RE.test(r.date) && r.date > TODAY_ISO) {
                  errors.push(`races.json[${i}]: finishTime cannot be set on a future race`);
                }
                const distNorm =
                  typeof r.distance === 'string'
                    ? r.distance.trim().toLowerCase().replace(/[\s_-]+/g, '')
                    : '';
                let meters = null;
                if (/^(half(marathon)?|hm|13\.1(mi(les?)?)?|21\.1k(m)?)$/.test(distNorm)) meters = 21097.5;
                else if (/^((full)?marathon|full|fm|26\.2(mi(les?)?)?|42\.2k(m)?)$/.test(distNorm)) meters = 42195;
                else if (distNorm === 'mile') meters = MILE;
                else {
                  const dm = distNorm.match(/^(\d+(?:\.\d+)?)(m|meters?|km?|kilometers?|mi|miles?)$/);
                  const val = dm ? Number(dm[1]) : 0;
                  if (dm && val > 0) {
                    meters = dm[2].startsWith('mi') ? val * MILE : dm[2].startsWith('k') ? val * 1000 : val;
                  }
                }
                if (meters !== null && meters / total > 7.5) {
                  errors.push(`races.json[${i}]: finishTime ${raw} is too fast for ${r.distance.trim()} (enter h:mm:ss)`);
                }
              }
            }
          }
        }
      });
    }
  }

  if (fs.existsSync(path.join(root, 'plan', 'schedule.json'))) {
    const schedule = readJsonStrict('plan/schedule.json');
    if (schedule !== null) {
      if (!Array.isArray(schedule)) errors.push('plan/schedule.json: must be an array');
      else {
        schedule.forEach((w, i) => {
          if (!w || typeof w.date !== 'string') errors.push(`plan/schedule.json[${i}]: missing date`);
          if (!VALID_TYPES.has(w?.workoutType)) {
            errors.push(`plan/schedule.json[${i}] (${w?.date}): invalid workoutType "${w?.workoutType}"`);
          }
          if (typeof w?.targetDurationMinutes !== 'number' || w.targetDurationMinutes < 0) {
            errors.push(`plan/schedule.json[${i}] (${w?.date}): targetDurationMinutes must be >= 0`);
          }
          if (!w?.readOnly) {
            validateTreadmill(w, `plan/schedule.json[${i}] (${w?.date})`);
            validatePlace(w, `plan/schedule.json[${i}] (${w?.date})`);
            validateStructure(w, `plan/schedule.json[${i}] (${w?.date})`);
            validateStrengthStructure(w, `plan/schedule.json[${i}] (${w?.date})`);
            validateDescription(w, `plan/schedule.json[${i}] (${w?.date})`);
            validateSecondRun(w, `plan/schedule.json[${i}] (${w?.date})`);
          }
        });
      }
    }
  }

  if (fs.existsSync(path.join(root, 'run_corrections.json'))) {
    const corrections = readJsonStrict('run_corrections.json');
    const runsCtx = readJsonStrict('context/runs.json') || [];
    const validRunIds = new Set([
      ...(config.initialCorrectionRunIds || []),
      ...(Array.isArray(runsCtx) ? runsCtx.map((r) => String(r.id)) : []),
    ]);
    const OVERRIDE_KEYS = [
      'name',
      'sportType',
      'distanceMeters',
      'movingTimeSeconds',
      'elapsedTimeSeconds',
      'totalElevationGainMeters',
      'averageHeartrate',
      'maxHeartrate',
      'perceivedExertion',
      'description',
    ];
    const ALLOWED_CORR_KEYS = new Set(['runId', 'reason', ...OVERRIDE_KEYS]);
    if (corrections !== null) {
      if (!Array.isArray(corrections)) errors.push('run_corrections.json: must be an array');
      else {
        const seenRunIds = new Set();
        corrections.forEach((c, i) => {
          if (!c || typeof c !== 'object') {
            errors.push(`run_corrections.json[${i}]: must be an object`);
            return;
          }
          const runId = typeof c.runId === 'string' ? c.runId.trim() : '';
          if (!runId) {
            errors.push(`run_corrections.json[${i}]: runId is required`);
          } else {
            if (seenRunIds.has(runId)) errors.push(`run_corrections.json[${i}]: duplicate runId "${runId}"`);
            seenRunIds.add(runId);
            if (!validRunIds.has(runId)) {
              errors.push(
                `run_corrections.json[${i}]: unknown runId "${runId}" (look up exact id via node tools/runs.mjs)`
              );
            }
          }
          if (typeof c.reason !== 'string' || !c.reason.trim()) {
            errors.push(`run_corrections.json[${i}]: non-empty reason is required`);
          }
          for (const key of Object.keys(c)) {
            if (!ALLOWED_CORR_KEYS.has(key)) {
              if (key === 'distanceKm' || key === 'distanceMiles' || key === 'distance') {
                errors.push(
                  `run_corrections.json[${i}]: use "distanceMeters" instead of "${key}" (1 mi = 1609.344 m, 1 km = 1000 m)`
                );
              } else if (key === 'movingTimeMinutes' || key === 'durationMinutes' || key === 'duration') {
                errors.push(`run_corrections.json[${i}]: use "movingTimeSeconds" instead of "${key}" (1 min = 60 s)`);
              } else if (key === 'averageSpeedMps' || key === 'pace') {
                errors.push(
                  `run_corrections.json[${i}]: omit "${key}" (averageSpeedMps is recomputed automatically from distanceMeters & movingTimeSeconds)`
                );
              } else {
                errors.push(`run_corrections.json[${i}]: unknown field "${key}"`);
              }
            }
          }
          if (!OVERRIDE_KEYS.some((k) => c[k] !== undefined)) {
            errors.push(
              `run_corrections.json[${i}]: must include at least one corrected field (e.g. distanceMeters, movingTimeSeconds)`
            );
          }
          if (c.distanceMeters !== undefined && (typeof c.distanceMeters !== 'number' || !Number.isFinite(c.distanceMeters) || c.distanceMeters < 0)) {
            errors.push(`run_corrections.json[${i}]: distanceMeters must be a number >= 0`);
          }
          if (c.movingTimeSeconds !== undefined && (typeof c.movingTimeSeconds !== 'number' || !Number.isFinite(c.movingTimeSeconds) || c.movingTimeSeconds <= 0)) {
            errors.push(`run_corrections.json[${i}]: movingTimeSeconds must be a number > 0`);
          }
          if (c.elapsedTimeSeconds !== undefined && (typeof c.elapsedTimeSeconds !== 'number' || !Number.isFinite(c.elapsedTimeSeconds) || c.elapsedTimeSeconds <= 0)) {
            errors.push(`run_corrections.json[${i}]: elapsedTimeSeconds must be a number > 0`);
          }
          if (c.totalElevationGainMeters !== undefined && (typeof c.totalElevationGainMeters !== 'number' || !Number.isFinite(c.totalElevationGainMeters) || c.totalElevationGainMeters < 0)) {
            errors.push(`run_corrections.json[${i}]: totalElevationGainMeters must be a number >= 0`);
          }
          if (c.averageHeartrate !== undefined && c.averageHeartrate !== null && (typeof c.averageHeartrate !== 'number' || c.averageHeartrate < 30 || c.averageHeartrate > 250)) {
            errors.push(`run_corrections.json[${i}]: averageHeartrate must be null or 30..250`);
          }
          if (c.maxHeartrate !== undefined && c.maxHeartrate !== null && (typeof c.maxHeartrate !== 'number' || c.maxHeartrate < 30 || c.maxHeartrate > 250)) {
            errors.push(`run_corrections.json[${i}]: maxHeartrate must be null or 30..250`);
          }
          if (c.perceivedExertion !== undefined && c.perceivedExertion !== null && (typeof c.perceivedExertion !== 'number' || c.perceivedExertion < 1 || c.perceivedExertion > 10)) {
            errors.push(`run_corrections.json[${i}]: perceivedExertion must be null or 1..10`);
          }
        });
      }
    }
  }

  if (fs.existsSync(path.join(root, 'run_notes.json'))) {
    const runNotes = readJsonStrict('run_notes.json');
    const runsCtx = readJsonStrict('context/runs.json') || [];
    const validRunNoteRunIds = new Set([
      ...(config.initialRunNoteRunIds || []),
      ...(Array.isArray(runsCtx) ? runsCtx.map((r) => String(r.id)) : []),
    ]);
    const ALLOWED_RUN_NOTE_KEYS = new Set(['id', 'runId', 'content', 'runName', 'runDate', 'updatedAt']);
    if (runNotes !== null) {
      if (!Array.isArray(runNotes)) errors.push('run_notes.json: must be an array');
      else {
        runNotes.forEach((n, i) => {
          if (!n || typeof n !== 'object') {
            errors.push(`run_notes.json[${i}]: must be an object`);
            return;
          }
          const runId = typeof n.runId === 'string' ? n.runId.trim() : '';
          if (!runId) errors.push(`run_notes.json[${i}]: runId is required`);
          else if (!validRunNoteRunIds.has(runId)) {
            errors.push(`run_notes.json[${i}]: unknown runId "${runId}" (look up exact id via node tools/runs.mjs)`);
          }
          if (typeof n.content !== 'string' || !n.content.trim()) {
            errors.push(`run_notes.json[${i}]: non-empty content is required`);
          }
          for (const key of Object.keys(n)) {
            if (!ALLOWED_RUN_NOTE_KEYS.has(key)) {
              if (key === 'note' || key === 'text' || key === 'body') {
                errors.push(`run_notes.json[${i}]: use "content" instead of "${key}"`);
              } else if (key === 'activityId' || key === 'workoutId') {
                errors.push(`run_notes.json[${i}]: use "runId" instead of "${key}"`);
              } else {
                errors.push(`run_notes.json[${i}]: unknown field "${key}"`);
              }
            }
          }
        });
      }
    }
  }

  if (fs.existsSync(path.join(root, 'amend_review.json'))) {
    const amendObj = readJsonStrict('amend_review.json');
    if (amendObj !== null) {
      if (!amendObj || typeof amendObj !== 'object' || Array.isArray(amendObj)) {
        errors.push('amend_review.json: must be a JSON object { "amend": boolean, "reason": string }');
      } else {
        if (typeof amendObj.amend !== 'boolean') errors.push('amend_review.json: "amend" must be true or false');
        if (amendObj.amend && (typeof amendObj.reason !== 'string' || !amendObj.reason.trim())) {
          errors.push('amend_review.json: non-empty "reason" is required when "amend" is true');
        }
      }
    }
  }

  if (fs.existsSync(path.join(root, 'roadmap.json'))) {
    const rmObj = readJsonStrict('roadmap.json');
    if (rmObj !== null) validateRoadmapObj(rmObj, 'roadmap.json', false, false);
  }
}

function validateReviewWorkspace() {
  const isInitial = config.mode === 'initial_assessment';
  const requireReviewMd = Boolean(config.requireReviewMarkdown);
  const expectedPlanDays = config.expectedPlanDays ?? 7;

  if (isInitial) {
    validateAssessmentOutputs();
  } else if (requireReviewMd) {
    requireNonEmptyMarkdown('output/review.md');
  }

  const questionsPath = path.join(root, 'output', 'questions.json');
  if (requireReviewMd && !isInitial && fs.existsSync(questionsPath)) {
    const questions = readJsonStrict('output/questions.json');
    const maxQuestions = config.maxFollowUpQuestions ?? 3;
    const maxLen = config.maxFollowUpQuestionLength ?? 280;
    if (questions !== null) {
      if (!Array.isArray(questions)) {
        errors.push('output/questions.json: must be a JSON array of question strings ([] when there are none)');
      } else {
        if (questions.length > maxQuestions) {
          errors.push(`output/questions.json: ask at most ${maxQuestions} questions`);
        }
        for (const [i, q] of questions.entries()) {
          if (typeof q !== 'string' || !q.trim()) {
            errors.push(`output/questions.json[${i}]: must be a non-empty string`);
          } else if (q.trim().length > maxLen) {
            errors.push(`output/questions.json[${i}]: keep each question under ${maxLen} characters`);
          }
        }
      }
    }
  }

  if (fs.existsSync(path.join(root, 'output', 'retired_notes.json'))) {
    const retired = readJsonStrict('output/retired_notes.json');
    const notes = readJsonStrict('notes.json');
    const notesById = new Map((Array.isArray(notes) ? notes : []).map((n) => [n?.id, n]));
    if (retired !== null && !Array.isArray(retired)) {
      errors.push('output/retired_notes.json: must be a JSON array ([] when every note still matters)');
    } else {
      for (const [i, entry] of (retired ?? []).entries()) {
        const note = notesById.get(entry?.id);
        if (!note) {
          errors.push(`output/retired_notes.json[${i}]: "id" must be the exact id of a note in notes.json`);
        } else if (note.keep) {
          errors.push(`output/retired_notes.json[${i}]: the athlete asked to keep this note, so remove the entry`);
        }
        if (typeof entry?.reason !== 'string' || !entry.reason.trim()) {
          errors.push(`output/retired_notes.json[${i}]: "reason" is required`);
        }
      }
    }
  }

  const schedule = readJsonStrict('output/schedule.json');
  if (schedule) {
    if (!Array.isArray(schedule) || schedule.length !== expectedPlanDays) {
      errors.push(`output/schedule.json: must contain exactly ${expectedPlanDays} daily entries`);
    } else {
      for (const [i, w] of schedule.entries()) {
        if (!w || typeof w.title !== 'string' || !w.title.trim()) {
          errors.push(`output/schedule.json[${i}]: title is required`);
        }
        if (!VALID_TYPES.has(w?.workoutType)) {
          errors.push(`output/schedule.json[${i}] (${w?.date}): invalid workoutType "${w?.workoutType}"`);
        }
        if (typeof w?.targetDurationMinutes !== 'number' || w.targetDurationMinutes < 0) {
          errors.push(`output/schedule.json[${i}] (${w?.date}): targetDurationMinutes must be >= 0`);
        }
        if (typeof w?.targetDistanceKm !== 'number' || w.targetDistanceKm < 0) {
          errors.push(`output/schedule.json[${i}] (${w?.date}): targetDistanceKm must be >= 0`);
        }
        if (!w?.readOnly) {
          validateTreadmill(w, `output/schedule.json[${i}] (${w?.date})`);
          validatePlace(w, `output/schedule.json[${i}] (${w?.date})`);
          validateStructure(w, `output/schedule.json[${i}] (${w?.date})`);
          validateStrengthStructure(w, `output/schedule.json[${i}] (${w?.date})`);
          validateDescription(w, `output/schedule.json[${i}] (${w?.date})`);
          validateSecondRun(w, `output/schedule.json[${i}] (${w?.date})`);
        }
      }
    }
  }
}

validateVdotFile();
if (config.mode === 'chat') {
  validateChatWorkspace();
} else if (config.mode === 'assessment') {
  validateAssessmentOutputs();
} else {
  validateReviewWorkspace();
}

const HARD_TYPES = new Set(['tempo', 'intervals', 'hills', 'race']);
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayName = (iso) => DAYS[new Date(`${iso}T12:00:00Z`).getUTCDay()];
const isIso = (v) => typeof v === 'string' && ISO_RE.test(v);
const sum = (list, key) => list.reduce((total, item) => total + (isNum(item?.[key]) ? item[key] : 0), 0);

function printRoadmapTotals(rel) {
  const phases = (readJson(rel)?.phases || []).filter((p) => p && isIso(p.startDate) && isIso(p.endDate));
  if (phases.length === 0) return;
  console.log(`\n${rel}:`);
  phases.forEach((p, i) => {
    const days = Math.round((Date.parse(p.endDate) - Date.parse(p.startDate)) / 86400000) + 1;
    console.log(
      `- ${p.name}: ${dayName(p.startDate).slice(0, 3)} ${p.startDate}..${dayName(p.endDate).slice(0, 3)} ${p.endDate} (${days % 7 === 0 ? `${days / 7} wk` : `${days} days`}), ${p.targetWeeklyMinutesMin}-${p.targetWeeklyMinutesMax} min/wk`
    );
    const prev = phases[i - 1];
    if (prev && p.startDate !== addDaysIso(prev.endDate, 1)) {
      console.log(`  CHECK: should start ${addDaysIso(prev.endDate, 1)}, the day after "${prev.name}" ends`);
    }
  });
}

function printPlanTotals(rel, roadmapRel) {
  const plan = readJson(rel);
  if (!Array.isArray(plan) || plan.length === 0 || !plan.every((w) => isIso(w?.date))) return;
  const seconds = plan.filter((w) => !w.readOnly && w.secondRun).map((w) => ({ ...w.secondRun, date: w.date }));
  const runs = [...plan, ...plan.flatMap((w) => (w.readOnly && w.secondRun ? [{ ...w.secondRun, date: w.date, readOnly: true }] : [])), ...seconds].filter(
    (w) => !NON_RUN_TYPES.has(w.workoutType)
  );
  const hard = runs.filter((w) => HARD_TYPES.has(w.workoutType));
  const strength = plan.filter((w) => w.workoutType === 'strength');
  const treadmill = runs.filter((w) => w.treadmill);
  const runMinutes = sum(runs, 'targetDurationMinutes');
  const hardMinutes = sum(hard, 'targetDurationMinutes');
  console.log(`\n${rel} (${plan[0].date}..${plan[plan.length - 1].date}):`);
  console.log(
    `- Running: ${runs.length} runs, ${runMinutes} min, ${fmtDistKm(sum(runs, 'targetDistanceKm'))}${treadmill.length ? ` (not counting ${treadmill.length} on the treadmill, planned by time)` : ''}${strength.length ? ` | Strength: ${strength.length} days, ${sum(strength, 'targetDurationMinutes')} min` : ''}`
  );
  if (runMinutes > 0) {
    console.log(
      `- Hard sessions (tempo, intervals, hills, race): ${hardMinutes} of ${runMinutes} min (${Math.round((hardMinutes / runMinutes) * 100)}%), counting their easy warm-up, recovery and cool-down`
    );
  }
  const phase = (readJson(roadmapRel)?.phases || []).find(
    (p) => p && p.startDate <= plan[0].date && p.endDate >= plan[0].date
  );
  if (phase && plan.length === 7 && isNum(phase.targetWeeklyMinutesMin) && isNum(phase.targetWeeklyMinutesMax)) {
    const { targetWeeklyMinutesMin: min, targetWeeklyMinutesMax: max } = phase;
    const verdict = runMinutes < min ? 'below' : runMinutes > max ? 'above' : 'within';
    console.log(`- Roadmap phase "${phase.name}": ${min}-${max} min/wk, so this plan is ${verdict} target`);
  }
  for (const w of runs) {
    if (w.readOnly || w.treadmill) continue;
    for (const step of (Array.isArray(w.structure?.blocks) ? w.structure.blocks : []).flatMap((b) => b?.steps ?? [])) {
      const [, fast, slow = fast] = TIME_RANGE_RE.exec(String(step?.time ?? '').trim()) ?? [];
      if (!fast || !step.meters) continue;
      const perUnit = (units === 'mi' ? MILE : 1000) / step.meters;
      const pace = [fast, slow].map((t) => Math.round(clock(t) * perUnit)).map((t) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`);
      console.log(`- ${w.date} ${step.meters} m in ${step.time} is ${pace.join('-')} per ${units}`);
    }
  }
  for (const w of runs) {
    if (w.readOnly || w.treadmill || w.track || w.course || w.workoutType === 'race' || isPreservedRun(w)) continue;
    const text = workoutText(w);
    // "10K effort" and "8:30 per mile" are fine: they say how fast to run, not how far.
    const found =
      text.match(/\b\d+(?:\.\d+)?[\s-]?(?:mi|miles?|km|k|m|meters?|kilometers?)\b(?!\s*(?:race\s+)?(?:pace|effort|race))/i) ??
      // "Easy 5" and "Long run 11" name miles too.
      String(w.title).match(/\b(?:easy|long|recovery|steady|run)\s+\d{1,2}(?:\.\d+)?\b(?!\s*(?:[×x:%–-]|min|s\b|sec|h))/i);
    if (found) {
      console.log(`- CHECK: ${w.date} "${w.title}" says "${found[0]}", but it isn't on a track or measured course. If that's how far to run, give the time instead`);
    }
  }
  for (const w of hard) {
    if (!w.structure && !w.readOnly) {
      console.log(`- CHECK: ${w.date} "${w.title}" has no "structure", so its hard parts can't be compared with the run`);
    }
  }
  for (const w of plan) {
    if (w.readOnly) continue;
    if (!w.strengthStructure && (w.workoutType === 'strength' || hasStrengthAddon(w))) {
      console.log(`- CHECK: ${w.date} "${w.title}" has strength work without a "strengthStructure", so it can't be sent to the watch`);
    }
  }
  for (const w of plan) {
    if (w.dayOfWeek && w.dayOfWeek !== dayName(w.date)) {
      console.log(`- CHECK: ${w.date} is a ${dayName(w.date)}, not ${w.dayOfWeek}`);
    }
  }
}

function printWordCount(rel, target) {
  const file = path.join(root, rel);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
  if (text) console.log(`\n${rel}: ${text.split(/\s+/).length} words (aim for about ${target}; a little over is fine)`);
}

/** In chat, only totals what the coach edited: the files are set up before tool_config.json. */
function editedSinceSetup(...rels) {
  const modified = (rel) => {
    const file = path.join(root, rel);
    return fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
  };
  const setUpAt = modified('context/tool_config.json');
  return rels.some((rel) => modified(rel) > setUpAt);
}

function printTotals() {
  if (config.mode === 'chat') {
    if (editedSinceSetup('plan/schedule.json')) printPlanTotals('plan/schedule.json', 'roadmap.json');
    if (editedSinceSetup('roadmap.json')) printRoadmapTotals('roadmap.json');
    return;
  }
  const writesAssessment = config.mode !== 'weekly_review';
  if (writesAssessment) {
    printWordCount('output/assessment.md', '250-400');
    printRoadmapTotals('output/roadmap.json');
  } else if (config.requireReviewMarkdown) {
    printWordCount('output/review.md', '80-130');
  }
  if (config.mode !== 'assessment') {
    printPlanTotals('output/schedule.json', writesAssessment ? 'output/roadmap.json' : 'roadmap.json');
  }
}

if (errors.length > 0) {
  console.error('VALIDATION FAILED:\n- ' + errors.join('\n- '));
  process.exitCode = 1;
} else {
  console.log('VALIDATION OK');
}
printTotals();
