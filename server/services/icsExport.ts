import { allWorkouts } from '../../shared/doubles.js';
import { workoutPlaceLabel } from '../../shared/courses.js';
import { formatDistance } from '../../shared/format.js';
import { strengthAddonInstructions, workoutInstructions } from '../../shared/workoutOutline.js';
import type { DefaultWorkoutTimes, UnitPreference, WeeklyReportRecord } from '../../shared/types.js';
import {
  parseScheduledTimeMinutes,
  resolveWorkoutScheduledTime,
} from '../../shared/workoutUtils.js';

function formatIcsLocalDateTime(dateIso: string, totalMinutes: number): string {
  const dayOffset = Math.floor(totalMinutes / 1440);
  const minuteOfDay = ((totalMinutes % 1440) + 1440) % 1440;
  const base = new Date(`${dateIso}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + dayOffset);
  const ymd = base.toISOString().slice(0, 10).replace(/-/g, '');
  const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, '0');
  const mm = String(minuteOfDay % 60).padStart(2, '0');
  return `${ymd}T${hh}${mm}00`;
}

export function buildIcsForReport(
  report: WeeklyReportRecord,
  defaultTimes: DefaultWorkoutTimes,
  units: UnitPreference,
  timezone = 'UTC'
): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SlopMiles//Unserious AI Running Coach//EN',
    'CALSCALE:GREGORIAN',
  ];

  for (const w of allWorkouts(report.analysis.plan)) {
    const dateCompact = w.date.replace(/-/g, '');
    const nextDay = new Date(`${w.date}T00:00:00Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const nextCompact = nextDay.toISOString().slice(0, 10).replace(/-/g, '');
    const scheduledTime = resolveWorkoutScheduledTime(w, defaultTimes);
    const startMinutes = parseScheduledTimeMinutes(scheduledTime);
    const durationMin = w.targetDurationMinutes > 0 ? w.targetDurationMinutes : 45;
    const label = workoutPlaceLabel(w);
    const place = label ? ` (${w.course ? label : label.toLowerCase()})` : '';
    const strength = strengthAddonInstructions(w, units);
    const desc = [
      `Type: ${w.workoutType.toUpperCase()}${place}`,
      w.targetDurationMinutes > 0
        ? `Duration: ${w.targetDurationMinutes} min${w.targetDistanceKm > 0 ? ` (~${formatDistance(w.targetDistanceKm, units)})` : ''}`
        : 'Rest Day',
      w.targetPaceDescription?.trim()
        ? `Target Pace / Effort: ${w.targetPaceDescription.trim()}`
        : '',
      w.targetHrZone?.trim() ? `HR / Zone: ${w.targetHrZone.trim()}` : '',
      workoutInstructions(w, units),
      strength ? `Strength / Stability:\n${strength}` : '',
      w.rationale ? `Coach Rationale: ${w.rationale}` : '',
    ]
      .filter(Boolean)
      .join('\n')
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');

    const dtStartLine =
      startMinutes !== null
        ? `DTSTART;TZID=${timezone}:${formatIcsLocalDateTime(w.date, startMinutes)}`
        : `DTSTART;VALUE=DATE:${dateCompact}`;
    const dtEndLine =
      startMinutes !== null
        ? `DTEND;TZID=${timezone}:${formatIcsLocalDateTime(w.date, startMinutes + durationMin)}`
        : `DTEND;VALUE=DATE:${nextCompact}`;

    lines.push(
      'BEGIN:VEVENT',
      `UID:${w.id}@slopmiles.local`,
      dtStartLine,
      dtEndLine,
      `SUMMARY:${`${w.title}${place}`.replace(/[\\;,]/g, '\\$&')}`,
      `DESCRIPTION:${desc}`,
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
