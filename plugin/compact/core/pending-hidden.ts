import type { CompactTrigger, SessionMessage } from './types.js';
import { guardSectionBody } from './seed-guard.js';

/**
 * Claude Code leaves hidden user messages (a subagent's report, a message from another session, a loaded skill's text)
 * out of the list it hands the plugin, so a cut on one lost it, and a list ending with the assistant's answer is
 * refused by the API ("must end with a user message"). recall/pending-hidden.mjs reads them from the transcript; the
 * note built here carries them over the cut.
 */
export const PENDING_HIDDEN_TIMEOUT_MS = 3_000;

export type PendingHidden = {
  messages: readonly string[];
  skills: readonly { name: string; dir: string }[];
};

/** The JSON pending-hidden.mjs prints, or undefined when it is not that. */
export function parsePendingHidden(stdout: string): PendingHidden | undefined {
  let value: unknown;
  try { value = JSON.parse(stdout); } catch { return undefined; }
  if (!value || typeof value !== 'object') return undefined;
  const { messages, skills } = value as { messages?: unknown; skills?: unknown };
  if (!Array.isArray(messages) || !Array.isArray(skills)) return undefined;
  return {
    messages: messages.filter((text): text is string => typeof text === 'string' && text.length > 0),
    skills: skills.filter((skill): skill is { name: string; dir: string } => typeof skill?.name === 'string' && typeof skill?.dir === 'string'),
  };
}

/** The other triggers run between turns, and a call still running gets its result next, so no note may follow those. */
export function canFollowTail(tail: readonly SessionMessage[], trigger: CompactTrigger): boolean {
  return trigger === 'auto' && !(tail.at(-1)?.toolUses.length);
}

/** Without what the kept list already shows, should Claude Code start handing these messages over. */
export function notShownIn(hidden: PendingHidden, tail: readonly SessionMessage[]): PendingHidden {
  const shown = (text: string) => tail.some((message) => message.role === 'user' && message.text.includes(text));
  return {
    messages: hidden.messages.filter((text) => !shown(text.slice(0, 200))),
    skills: hidden.skills.filter((skill) => !shown(`Base directory for this skill: ${skill.dir}`)),
  };
}

/** The user-role note after the kept tail, or undefined when nothing was hidden and the list may end as it is. */
export function hiddenMessageNote(tail: readonly SessionMessage[], hidden: PendingHidden | undefined, transcriptPath: string | null): SessionMessage | undefined {
  const parts: string[] = [];
  if (hidden?.messages.length) {
    parts.push(
      'These messages arrived just before the context was compacted, and you have not answered them yet. They come from a subagent or another session, not from the user:',
      ...hidden.messages.map(guardSectionBody),
    );
  }
  if (hidden?.skills.length) {
    parts.push(
      'These skills had just been loaded, and their instructions were compacted away. Before you continue with a task that needs one, load it again with the Skill tool or read its file:',
      hidden.skills.map((skill) => guardSectionBody(`- ${skill.name}: ${skill.dir}/SKILL.md`)).join('\n'),
    );
  }
  if (!parts.length) {
    if (tail.at(-1)?.role !== 'assistant') return undefined;
    parts.push(`The message that started this turn arrived just before the context was compacted and is not shown above. It is usually a subagent's final report or a message from another session. Read it before you continue: it is the last \`"type":"user"\` line before the newest \`compact_boundary\` line in ${transcriptPath ?? 'the session transcript'}`);
  }
  return {
    role: 'user',
    text: `<system-reminder>\nNote from the exo-compact plugin, not from the user.\n\n${parts.join('\n\n')}\n</system-reminder>`,
    toolUses: [],
  };
}
