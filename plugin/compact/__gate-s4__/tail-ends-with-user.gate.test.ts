import { describe, it, expect } from 'vitest';
import { register } from '../compact.js';
import { isCcCommandWrapperText } from '../core/extractor.js';
import { fakeHost, humanPrompt, assistantText, assistantCall, toolResultsMessage, LEGACY_OPTIONS } from './fixtures/helpers.js';
import type { FakeHost } from './fixtures/helpers.js';
import type { CompactTrigger, SessionMessage } from '../core/types.js';

type Handler = ($: FakeHost, event: unknown, next: (event: unknown) => Promise<unknown>) => Promise<unknown>;

function history(last: SessionMessage[]): SessionMessage[] {
  const old: SessionMessage[] = [];
  for (let i = 0; i < 40; i += 1) {
    const call = assistantCall('Read', { input: { file: `f${i}.ts` } });
    old.push(call, toolResultsMessage([{ toolUseId: call.toolUses[0].tool_use_id, options: { text: 'line '.repeat(400) } }]));
  }
  return [...old, humanPrompt('start the worker'), ...last];
}

async function compact(trigger: CompactTrigger, last: SessionMessage[]): Promise<SessionMessage[]> {
  const handlers: Record<string, Handler> = {};
  const on = (name: string, handler: Handler) => { handlers[name] = handler; return { catch: () => undefined }; };
  register(on as never, { ...LEGACY_OPTIONS, denseNotes: false, totalBudgetTokens: 13000 } as never);
  const host = fakeHost();
  const result = await handlers['session.compact'](host, { trigger, messages: history(last) }, async () => ({ fellBack: true })) as { messages?: SessionMessage[]; fellBack?: boolean };
  expect(result.fellBack, 'the plugin itself must build the compacted list').toBeUndefined();
  return result.messages!;
}

/**
 * Claude Code leaves a subagent report or a message from another session out of `event.messages`. An auto cut on
 * such a message kept a list ending with the assistant's last answer, and the API refused the next request:
 * "This model does not support assistant message prefill. The conversation must end with a user message."
 */
describe('an auto cut never ends the compacted list with an assistant message', () => {
  it('adds a user note after a kept assistant answer', async () => {
    const messages = await compact('auto', [assistantText('waiting for the worker')]);
    expect(messages.at(-2)).toMatchObject({ role: 'assistant', text: 'waiting for the worker' });
    expect(messages.at(-1)!.role).toBe('user');
    expect(messages.at(-1)!.text).toContain('not shown above');
  });

  it('the note is not taken for something the user typed', async () => {
    const messages = await compact('auto', [assistantText('waiting for the worker')]);
    expect(isCcCommandWrapperText(messages.at(-1)!.text)).toBe(true);
  });

  it('adds nothing when the kept list already ends with a user prompt', async () => {
    const messages = await compact('auto', [assistantText('done'), humanPrompt('next task')]);
    expect(messages.at(-1)).toMatchObject({ role: 'user', text: 'next task' });
  });

  it('adds nothing between a running tool call and its result', async () => {
    const messages = await compact('auto', [assistantCall('Bash')]);
    expect(messages.at(-1)!.toolUses.length).toBe(1);
  });

  it.each<CompactTrigger>(['manual', 'plugin'])('%s: the list may end with the answer, the next prompt follows it', async (trigger) => {
    const messages = await compact(trigger, [assistantText('all good')]);
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', text: 'all good' });
  });
});
