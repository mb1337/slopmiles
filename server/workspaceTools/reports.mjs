#!/usr/bin/env node
import path from 'node:path';
import { fmtDistKm, parseCliArgs, readJson } from './_lib.mjs';

const reports = readJson(path.join('context', 'reports.json'), []) || [];
const { hasFlag, getOpt } = parseCliArgs();

const idOpt = getOpt('--id');
const filtered = idOpt ? reports.filter((r) => r.id === idOpt) : reports;
const limit = Number(getOpt('--limit')) || 4;
const full = hasFlag('--full') || Boolean(idOpt);
const slice = filtered.slice(0, limit);

if (slice.length === 0) {
  console.log('No prior weekly reports found.');
  process.exit(0);
}

for (const r of slice) {
  if (r.plannedBy === 'athlete') {
    console.log(`[Plan ${r.planStartDate}..${r.planEndDate}] (id=${r.id}) planned by the athlete, without a review`);
    if (full && r.planSummary?.length) {
      console.log(
        `  Plan: ${r.planSummary.map((w) => `${w.dayOfWeek.slice(0, 3)} ${w.title}(${w.workoutType},${w.targetDurationMinutes}m${w.isSecondRun ? ',second run that day' : ''}${w.completed ? ',done' : w.skipped?.includes('main') ? ',skipped by the athlete' : ''})`).join(' | ')}`
      );
    }
    continue;
  }
  const headlinePart = r.headline ? ` "${r.headline}"` : '';
  console.log(
    `[${r.weekStartDate}..${r.weekEndDate}] (id=${r.id})${headlinePart} | ${r.runsCount} runs, ${r.totalMovingMinutes}m, ${fmtDistKm(r.totalDistanceKm)} | Plan [${r.planStartDate}..${r.planEndDate}] target ${r.nextWeekTargetMinutes ?? '?'}m${typeof r.planVdot === 'number' ? ` | Plan VDOT ${r.planVdot.toFixed(1)}` : ''}`
  );
  if (full) {
    if (r.reviewMarkdown) {
      console.log('--- Review ---');
      console.log(r.reviewMarkdown);
      console.log('--- End Review ---');
    }
    if (r.followUpQuestions?.length) {
      console.log('  Follow-up questions:');
      for (const q of r.followUpQuestions) {
        console.log(`  - Q: ${q.question}`);
        console.log(`    A: ${q.answer ?? '(not answered)'}`);
      }
    }
    if (r.planSummary?.length) {
      console.log(
        `  Plan: ${r.planSummary.map((w) => `${w.dayOfWeek.slice(0, 3)} ${w.title}(${w.workoutType},${w.targetDurationMinutes}m${w.isSecondRun ? ',second run that day' : ''}${w.completed ? ',done' : w.skipped?.includes('main') ? ',skipped by the athlete' : ''})`).join(' | ')}`
      );
    }
  }
}
