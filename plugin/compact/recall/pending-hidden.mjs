// Hidden user messages (a subagent's report, a message from another session, a loaded skill's text) are missing from
// the list Claude Code hands the plugin at a cut, but they are already in the transcript. This prints the ones the
// model has not answered yet, read from the end of the file: a transcript can be hundreds of MB.
// usage: node pending-hidden.mjs <transcript>  -> JSON { messages: [text], skills: [{ name, dir }] }
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { redact } from './shared.mjs';

const READ_BYTES = 8 * 1024 * 1024;
/** All messages together. The longest of 15 measured over 45 days had 13190 characters. */
export const MAX_CHARS = 16_000;
const SKILL_TEXT = /^Base directory for this skill: ([^\r\n]+)/;

const textOf = (content) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('\n') : '';

export function pendingHidden(events) {
  let messages = [], skills = [], answerId;
  const called = new Map();
  for (const event of events) {
    if (!event || event.isSidechain) continue;
    if (event.type === 'system' && event.subtype === 'compact_boundary') { messages = []; skills = []; continue; }
    if (event.type === 'assistant') {
      // One answer is logged as several lines, with results of its parallel calls between them.
      if (event.message?.id === undefined || event.message.id !== answerId) { messages = []; skills = []; }
      answerId = event.message?.id;
      for (const part of Array.isArray(event.message?.content) ? event.message.content : []) {
        if (part?.type === 'tool_use' && part.name === 'Skill') called.set(part.id, part.input?.skill);
      }
      continue;
    }
    if (event.type !== 'user' || !event.isMeta) continue;
    const text = textOf(event.message?.content);
    const dir = SKILL_TEXT.exec(text)?.[1].trim();
    if (event.origin?.kind === 'peer') messages.push(text);
    else if (dir) skills.push({ name: String(called.get(event.sourceToolUseID) ?? dir.split(/[\\/]/).pop()), dir });
  }
  const share = Math.floor(MAX_CHARS / Math.max(1, messages.length));
  return {
    messages: messages.map(redact).map((text) => text.length <= share ? text : `${text.slice(0, share)}\n[… cut here, ${text.length - share} more characters in the transcript]`),
    skills,
  };
}

export function readPendingHidden(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const start = Math.max(0, size - READ_BYTES);
    const buffer = Buffer.alloc(size - start);
    const read = fs.readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8', 0, read).split('\n');
    if (start > 0) lines.shift();
    return pendingHidden(lines.map((line) => { try { return JSON.parse(line); } catch { return undefined; } }));
  } finally { fs.closeSync(fd); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(readPendingHidden(process.argv[2])));
}
