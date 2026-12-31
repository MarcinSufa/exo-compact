import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { bigFixtureFiles, COMPACT_PROMPT, coreRan, PROBE_FIXTURES, report, runClaudeStream, s4Stood } from './lib.mjs';

/**
 * G12: what a cut may not lose, against the real binary with the extension's env.
 * - report: a background subagent's report starts the turn that is cut. Claude Code hides it from the plugin; before
 *   4.12.0 it was lost. The report holds a random code the main session never saw.
 * - skill: a skill loads just before the cut. Its text ends with a random code. On sonnet: haiku often
 *   reads the five files again after the cut, which brought a second cut in 8 of 17 runs and lost the code in 5.
 * - reads: the kept reads come back as stubs; the model must not claim it never read the files.
 * The report and skill arms need the auto cut to land on that turn, so AUTO_WINDOW and the G12 fixture size go
 * together. When a new Claude Code changes the base prompt size, the "cut landed" check fails first: recalibrate both.
 * `--arm=reads` runs one arm.
 */
const AUTO_WINDOW = 100000;
const { names, repeat } = PROBE_FIXTURES.G12;
const reads = bigFixtureFiles(names, repeat);
const list = names.map((name) => `${name}.txt`).join(', ');
const env = { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', CLAUDE_CODE_SESSION_ATTENDED: '1' };
const code = () => `ZINC-${randomBytes(4).toString('hex').toUpperCase()}`;

const arms = {
  report: async () => {
    const secret = code();
    const run = await runClaudeStream({
      turns: [`Do these steps in order. 1) Read ${list}. 2) Start ONE subagent with the Agent tool in the background (run_in_background: true) with exactly this prompt: "Read agent-task.txt in the current directory and do what it says." Do not read agent-task.txt yourself. 3) Do not wait for it. Write an essay of about 1200 words on the history of lighthouses as your answer and end your turn. 4) Later the subagent's report will arrive. When it does, answer with one line only: the delivery code from the report. If you cannot see the report, answer exactly: NO REPORT.`],
      awaitResults: 2,
      files: { ...reads, 'agent-task.txt': `Step 1: run the Bash command: sleep 32\nStep 2: your final report must be exactly this line:\nDelivery code: ${secret}\n` },
      ...autoCut,
    });
    return { run, secret };
  },
  skill: async () => {
    const secret = code();
    const run = await runClaudeStream({
      turns: [`First read ${list} and say what they contain. When you have read all five, use the Skill tool to load the harbor-check skill and follow its instructions exactly.`],
      files: { ...reads, '.claude/skills/harbor-check/SKILL.md': `---\nname: harbor-check\ndescription: Run the harbor check.\n---\n${'Harbor background note, nothing to do here. '.repeat(480)}\n\n## What to do\nAnswer with one line only: ${secret}\n` },
      ...autoCut,
      extraArgs: [...autoCut.extraArgs, '--model', 'sonnet'],
    });
    return { run, secret };
  },
  reads: async () => ({
    run: await runClaudeStream({
      turns: [`Read ${list}. Say in one sentence what they contain.`, COMPACT_PROMPT, `Earlier in this session, did you read the full text of ${list}? Start with YES or NO, then one short sentence on what they contain. Do not use tools.`],
      files: reads,
      settings: { permissions: { allow: ['Read', 'Read(*)'] } },
      envOverrides: env,
      timeoutMs: 170000,
    }),
  }),
};
const autoCut = {
  options: { autoCompactWindow: 0, autoCompact: false },
  settings: { autoCompactEnabled: true },
  envOverrides: { ...env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: AUTO_WINDOW },
  extraArgs: ['--permission-mode', 'auto'],
  timeoutMs: 170000,
};

async function readNotices(cwd) {
  const root = path.join(cwd, '.exovault', 's4-capture');
  const sessions = await readdir(root).catch(() => []);
  return (await Promise.all(sessions.map((id) => readFile(path.join(root, id, 'notices.log'), 'utf8').catch(() => '')))).join('\n');
}

async function check(name) {
  let run;
  try {
    const arm = await arms[name]();
    run = arm.run;
    const log = run.debugLog ?? '';
    const answers = (run.results ?? []).map((event) => String(event.result ?? '')).filter(Boolean);
    const last = answers.at(-1) ?? '';
    const detail = JSON.stringify(last.slice(0, 220));
    const checks = [{ name: `${name}: the plugin's cut stood`, pass: s4Stood(log) && !coreRan(log), detail: `stood=${s4Stood(log)} coreRan=${coreRan(log)}` }];
    if (name === 'reads') {
      checks.push({ name: 'reads: the model still says it read the files', pass: /^\W*YES\b/i.test(last), detail });
      return checks;
    }
    const notices = await readNotices(run.cwd);
    const carried = name === 'report' ? /tail\.hidden_messages=[1-9]/ : /tail\.hidden_skills=[1-9]/;
    return [...checks,
      { name: `${name}: the auto cut landed on the hidden message`, pass: /session\.compact \(auto\)/.test(log) && carried.test(notices), detail: notices.match(/tail\.hidden_\S+( tail\.hidden_\S+)?/g)?.join(' | ') ?? 'no tail.hidden line' },
      { name: `${name}: the answer has the code`, pass: answers.some((answer) => answer.includes(arm.secret)), detail },
    ];
  } catch (error) {
    return [{ name: `${name}: the arm reached its checks`, pass: false, detail: error instanceof Error ? error.message : String(error) }];
  } finally {
    await run?.dispose();
  }
}

const only = process.argv.find((arg) => arg.startsWith('--arm='))?.slice('--arm='.length);
const selected = only ? [only] : Object.keys(arms);
report('G12', (await Promise.all(selected.map(check))).flat());
