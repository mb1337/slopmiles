import fs from 'node:fs';
import path from 'node:path';

/** Guidance the coach only needs for some tasks, kept out of the instructions until it asks for it. */
export interface CoachSkill {
  /** Folder name: lowercase words joined by hyphens. */
  name: string;
  /** Says when to read the skill. Coach CLIs show this before loading the rest. */
  description: string;
  body: string;
}

/** Codex and Antigravity both discover project skills here. */
const SKILLS_DIR = '.agents/skills';

const skillPath = (skill: CoachSkill) => `${SKILLS_DIR}/${skill.name}/SKILL.md`;

export function writeCoachSkills(workspaceDir: string, skills: readonly CoachSkill[]): void {
  for (const skill of skills) {
    const file = path.join(workspaceDir, skillPath(skill));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.body.trim()}\n`,
      'utf8'
    );
  }
}

/** Lists skills by path as well, because Pi runs with skill discovery turned off. */
export function buildSkillsSection(skills: readonly CoachSkill[]): string {
  if (skills.length === 0) return '';
  return `## Skills
Each of these files covers one kind of task. Read it when the task comes up, before you start, and skip the rest.
${skills.map((skill) => `- \`${skillPath(skill)}\` — ${skill.description}`).join('\n')}

`;
}
