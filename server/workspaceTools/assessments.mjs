#!/usr/bin/env node
import path from 'node:path';
import { fmtDistKm, parseCliArgs, readJson } from './_lib.mjs';

const assessments = readJson(path.join('context', 'assessments.json'), []) || [];
const { hasFlag, getOpt } = parseCliArgs();

const idOpt = getOpt('--id');
const filtered = idOpt ? assessments.filter((a) => a.id === idOpt) : assessments;
const limit = Number(getOpt('--limit')) || 4;
const full = hasFlag('--full') || Boolean(idOpt);
const slice = filtered.slice(0, limit);

if (slice.length === 0) {
  console.log('No prior assessments found.');
  process.exit(0);
}

for (const a of slice) {
  const headlinePart = a.headline ? ` "${a.headline}"` : '';
  const racePart = a.raceName ? ` | Race: ${a.raceName}` : '';
  const reasonPart = a.triggerReason ? ` | Reason: ${a.triggerReason}` : '';
  console.log(
    `[${a.windowStartDate}..${a.windowEndDate}] (${a.triggerType}, ${a.lookbackDays}d, id=${a.id})${headlinePart} | ${a.runsCount} runs, ${a.totalMovingMinutes}m, ${fmtDistKm(a.totalDistanceKm)}${racePart}${reasonPart}`
  );
  if (full && a.markdown) {
    console.log('--- Assessment ---');
    console.log(a.markdown);
    console.log('--- End Assessment ---');
  }
}
