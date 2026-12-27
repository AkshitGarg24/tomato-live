import 'reflect-metadata';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import type { GoogleGenAI } from '@google/genai';
import { AppConfig } from '../../src/common/config/app-config';
import { AiService } from '../../src/modules/support/ai.service';
import { ANSWER_LIMIT_MS, createGemini } from '../../src/modules/support/gemini-client';
import { type Scenario, SCENARIOS } from '../support/support-scenarios';

// The scenarios with the real model (master plan §16.6). A part of them:
// npm run evaluate:support -- -t "why late"

const REPETITIONS = 3;
const TARGET = 0.9;
// The free tier allows 15 requests per minute, and a question needs up to 4.
const PAUSE_MS = 16_000;

interface Result {
  problems: string[];
  milliseconds: number;
}

const envFile = join(__dirname, '../../../../.env');
const env = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const config = new AppConfig();
if (env.GEMINI_MODEL) config.GEMINI_MODEL = env.GEMINI_MODEL;

const results: Result[] = [];
const lines: string[] = [];
let requests = 0;
let maxOutputTokens = 0;
let isLimitReached = false;
let nextStart = 0;

/** The real client, which also counts. */
function countingGemini(): GoogleGenAI {
  const gemini = createGemini(env.GEMINI_API_KEY);
  if (!gemini) throw new Error('GEMINI_API_KEY is not set in .env');
  const create = gemini.interactions.create.bind(gemini.interactions) as (
    ...args: unknown[]
  ) => Promise<{ usage?: { total_output_tokens?: number; total_thought_tokens?: number } }>;
  const counting = async (...args: unknown[]) => {
    requests++;
    try {
      const response = await create(...args);
      const { total_output_tokens = 0, total_thought_tokens = 0 } = response.usage ?? {};
      maxOutputTokens = Math.max(maxOutputTokens, total_output_tokens + total_thought_tokens);
      return response;
    } catch (error) {
      if ((error as { status?: number }).status === 429) isLimitReached = true;
      throw error;
    }
  };
  return { interactions: { create: counting } } as unknown as GoogleGenAI;
}

const service = new AiService(countingGemini(), config);

async function evaluate({ name, facts, question, must, mustNot }: Scenario): Promise<void> {
  await sleep(Math.max(0, nextStart - Date.now()));
  nextStart = Date.now() + PAUSE_MS;
  const startedAt = performance.now();
  const { answer, fallbackReason, toolsCalled } = await service.answer(
    facts,
    question,
    AbortSignal.timeout(ANSWER_LIMIT_MS),
  );
  // Not a wrong answer: the question was not answered at all.
  if (isLimitReached) throw new Error('The limit of the free tier is reached (429)');

  const problems = [
    // The minutes in an answer of the model are already checked.
    fallbackReason,
    ...must.filter((pattern) => !pattern.test(answer)).map((pattern) => `misses ${pattern}`),
    ...mustNot.filter((pattern) => pattern.test(answer)).map((pattern) => `contains ${pattern}`),
    (answer.match(/[.!?]+(?=\s|$)/g)?.length ?? 0) > 3 && 'more than 3 sentences',
  ].filter((problem) => typeof problem === 'string');
  results.push({ problems, milliseconds: performance.now() - startedAt });
  const verdict = problems.length === 0 ? 'ok  ' : `FAIL (${problems.join('; ')})`;
  lines.push(`${verdict} ${name} [${toolsCalled.join(', ')}]\n     ${answer}`);
}

it.each(SCENARIOS)('$name', async (scenario) => {
  for (let i = 0; i < REPETITIONS; i++) {
    if (isLimitReached) throw new Error('Not asked, because the limit is reached');
    await evaluate(scenario);
  }
});

afterAll(() => {
  const times = results.map(({ milliseconds }) => milliseconds).sort((a, b) => a - b);
  const passed = results.filter(({ problems }) => problems.length === 0).length;
  const rate = results.length === 0 ? 0 : passed / results.length;
  process.stdout.write(
    [
      '',
      ...lines,
      '',
      `Model: ${config.GEMINI_MODEL}`,
      `Passed: ${passed} of ${results.length} (${(rate * 100).toFixed(1)} %)`,
      `Time: median ${Math.round(times[Math.floor(times.length / 2)] ?? 0)} ms, longest ${Math.round(times.at(-1) ?? 0)} ms`,
      `Requests: ${requests}, most output tokens in one: ${maxOutputTokens}`,
      ...(isLimitReached ? ['STOPPED: the limit of the free tier is reached (429).'] : []),
      '',
    ].join('\n'),
  );
  expect(rate).toBeGreaterThanOrEqual(TARGET);
});
