#!/usr/bin/env node
import path from 'node:path';
import { parseCliArgs, readJson } from './_lib.mjs';

const roadmaps = readJson(path.join('context', 'roadmaps.json'), []) || [];
const { hasFlag, getOpt } = parseCliArgs();

const idOpt = getOpt('--id');
const filtered = idOpt ? roadmaps.filter((r) => r.id === idOpt) : roadmaps;
const limit = Number(getOpt('--limit')) || 4;
const full = hasFlag('--full') || Boolean(idOpt);
const slice = filtered.slice(0, limit);

if (slice.length === 0) {
  console.log('No macrocycle roadmaps found.');
  process.exit(0);
}

for (const r of slice) {
  const racePart = r.goalRaceName
    ? ` | Goal: ${r.goalRaceName}${r.goalRaceDate ? ` (${r.goalRaceDate})` : ''}`
    : '';
  console.log(
    `[${r.startDate}..${r.endDate}] (id=${r.id}) "${r.title}" | ${(r.phases || []).length} phases${racePart}`
  );
  if (full) {
    if (r.summary) console.log(`  Summary: ${r.summary}`);
    for (const p of r.phases || []) {
      console.log(
        `  - [${p.startDate}..${p.endDate}] ${p.name} (${p.phaseType}, ${p.weeksCount}w, ${p.targetWeeklyMinutesMin}-${p.targetWeeklyMinutesMax}m/wk)`
      );
      if (p.details) {
        console.log(`\n${p.details}\n`);
      }
    }
  }
}
