/** What the coach is doing, by the workspace file or lookup tool a step names. First match wins. */
const ACTIVITIES: ReadonlyArray<[pattern: RegExp, reading: string, editing?: string]> = [
  [/validate\.mjs/, 'Double-checking its changes'],
  [/health\.mjs|\bhealth\//, 'Checking your recovery and health data'],
  [/vdot/, 'Working out your paces', 'Updating your VDOT'],
  [/run_corrections/, 'Looking at your run corrections', 'Drafting a run correction'],
  [/run_notes/, 'Reading your run notes', 'Writing a run note'],
  [/\bruns\.(?:mjs|json)/, 'Looking through your runs'],
  [/amend_review/, 'Looking at your weekly review', 'Asking for an updated review'],
  [/reports?\.(?:mjs|json)|review\.md|follow_up/, 'Reading your weekly reviews'],
  [/assessments?\.(?:mjs|json|md)/, 'Reading your assessments'],
  [/roadmaps?\.(?:mjs|json)/, 'Looking at your roadmap', 'Drafting roadmap changes'],
  [/races\.json/, 'Checking your race calendar', 'Drafting race changes'],
  [/schedule\.json|\bworkouts\b|\d{4}-\d{2}-\d{2}\.md/, 'Looking at your plan', 'Drafting plan changes'],
  [/notes\.json/, 'Reading its notes about you', 'Updating its notes about you'],
  [/history\.md/, 'Rereading this chat'],
  [/profile\.json/, 'Reading your profile'],
  [/SKILL\.md/, 'Reading its coaching guide'],
];

const EDIT_TOOL_RE = /edit|write|replace|file_change/i;
const WEB_TOOL_RE = /web|url/i;

/** One tool call in words for the athlete, never its command or path. */
export function describeCoachActivity(tool: string, detail = ''): string {
  if (WEB_TOOL_RE.test(tool)) return 'Looking something up online';
  const editing = EDIT_TOOL_RE.test(tool);
  const match = ACTIVITIES.find(([pattern]) => pattern.test(detail));
  if (match) return (editing && match[2]) || match[1];
  return editing ? 'Writing up changes' : 'Looking through your training data';
}
