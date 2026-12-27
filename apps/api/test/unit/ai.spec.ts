import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { AppConfig } from '../../src/common/config/app-config';
import { AiService } from '../../src/modules/support/ai.service';
import { ANSWER_LIMIT_MS, createGemini } from '../../src/modules/support/gemini-client';
import { questionTypeOf } from '../../src/modules/support/prompt';
import type { SupportFacts } from '../../src/modules/support/support-facts';
import { templateAnswer } from '../../src/modules/support/template-answer';
import {
  callOf,
  calls,
  cutsConnection,
  fails,
  FakeGemini,
  isSilent,
  says,
  sendsNoJson,
  steps,
  thought,
  toolResults,
} from '../support/fake-gemini';
import { factsOf, lateSituations, rowsOf, SCENARIOS, states } from '../support/support-scenarios';

// The real SDK talks to a local server in place of Google.

const KEY = 'SECRET-key';
const QUESTION = 'Where is my SECRET order?';
const COOKING = 'Your order is being prepared.';

const gemini = new FakeGemini();
const logLines: { fields: Record<string, unknown>; message: string }[] = [];
const config = new AppConfig();
let url: string;
let service: AiService;

beforeAll(async () => {
  url = await gemini.listen();
  service = new AiService(createGemini(KEY, url), config);
  const write = (fields: Record<string, unknown>, message: string) =>
    void logLines.push({ fields, message });
  Logger.overrideLogger({ log: write, warn: write, error: write });
});
beforeEach(() => {
  logLines.length = 0;
});
afterAll(() => gemini.close());

const ask = (facts: SupportFacts, question = QUESTION, limitMs = 2_000) =>
  service.answer(facts, question, AbortSignal.timeout(limitMs));
const accepted = () => factsOf(states.accepted());
const ownAnswer = (facts: SupportFacts, question = QUESTION) =>
  templateAnswer(facts, questionTypeOf(question));

describe('an answer of the model', () => {
  it.each(SCENARIOS)('$name', async ({ facts, question }) => {
    const answer = ownAnswer(facts, question);
    gemini.willReply(calls('get_order'), calls('get_rider_location'), says(` ${answer}\n`));

    expect(await ask(facts, question)).toEqual({
      answer,
      mode: 'llm',
      fallbackReason: null,
      sources: ['get_order', 'get_rider_location'],
      toolsCalled: ['get_order', 'get_rider_location'],
    });
    const results = toolResults(gemini.requests[2]!);
    expect(results.get_order).toMatchObject({
      status: facts.status,
      payment_status: facts.paymentStatus,
      restaurant: facts.restaurant,
      items: facts.items,
      eta_minutes: facts.etaMinutes,
      promised_in_minutes: facts.etaMinutes === null ? null : facts.promisedInMinutes,
      is_late: facts.isLate,
      minutes_late: facts.minutesLate,
      cancel_reason: facts.systemCancelReason,
    });
    const reason = facts.isLate
      ? { code: facts.reason, explanation: expect.any(String) as string }
      : null;
    expect(results.get_order).toHaveProperty('delay_reason', reason);
  });

  it('names a tool once, although it was called twice', async () => {
    gemini.willReply(calls('get_order', 'get_order'), says(COOKING));

    expect(await ask(accepted())).toMatchObject({ mode: 'llm', toolsCalled: ['get_order'] });
  });
});

it('the place of the rider', async () => {
  const placeOf = async (situation: Parameters<typeof factsOf>[0]) => {
    gemini.willReply(calls('get_order', 'get_rider_location'), says('?'));
    await ask(factsOf(situation));
    return toolResults(gemini.requests[1]!).get_rider_location;
  };

  expect(await placeOf(states.pickedUp())).toEqual({
    distance_to_restaurant_m: expect.closeTo(777, -1) as number,
    distance_to_customer_m: expect.closeTo(777, -1) as number,
    seconds_since_last_ping: 3,
    online: true,
  });
  expect(await placeOf(lateSituations.RIDER_OFFLINE)).toMatchObject({ online: false });
  expect(await placeOf({ ...states.pickedUp(), position: 'NONE' })).toEqual({
    note: 'The location of the rider is not known.',
  });
  expect(await placeOf(states.searching())).toEqual({ note: 'No rider is assigned yet.' });
  expect(await placeOf(states.delivered())).toEqual({ note: 'The order has ended.' });
});

describe('the requests', () => {
  it('have the settings of the design', async () => {
    gemini.willReply(calls('get_order'), says(COOKING));
    await ask(accepted());

    expect(gemini.calls).toEqual(
      Array.from({ length: 2 }, () => ({ path: '/v1beta/interactions', key: KEY })),
    );
    for (const request of gemini.requests) {
      expect(request).toMatchObject({ model: 'gemini-3.5-flash-lite', store: false });
      expect(request.tools.map(({ name }) => name)).toEqual(['get_order', 'get_rider_location']);
      for (const tool of request.tools) expect(tool).not.toHaveProperty('parameters');
    }
    const settings = { thinking_level: 'minimal', max_output_tokens: 1_000 };
    expect(gemini.requests.map((request) => request.generation_config)).toEqual([
      { ...settings, tool_choice: { allowed_tools: { mode: 'any', tools: ['get_order'] } } },
      { ...settings, tool_choice: 'auto' },
    ]);
    expect(ANSWER_LIMIT_MS).toBe(8_000);
  });

  it('repeat all steps of the model unchanged', async () => {
    // Also a field that the SDK does not know.
    const first = [{ ...thought('signature 1'), new_field: { a: 1 } }, callOf('get_order', 'id 1')];
    const second = [thought('signature 2'), callOf('get_rider_location', 'id 2')];
    gemini.willReply(
      steps('requires_action', ...first),
      steps('requires_action', ...second),
      says(COOKING),
    );
    await ask(accepted());

    const question = { type: 'user_input', content: [{ type: 'text', text: QUESTION }] };
    const result = (name: string, call_id: string) =>
      expect.objectContaining({ type: 'function_result', name, call_id }) as object;
    expect(gemini.requests.map(({ input }) => input)).toEqual([
      [question],
      [question, ...first, result('get_order', 'id 1')],
      [
        question,
        ...first,
        result('get_order', 'id 1'),
        ...second,
        result('get_rider_location', 'id 2'),
      ],
    ]);
  });

  it('contain no id, place, address, note, reason of a person or name of the rider', async () => {
    const situation = states.pickedUp({
      dropoffAddress: 'HIDDEN ADDRESS',
      notes: 'HIDDEN NOTE',
      cancelReason: 'HIDDEN REASON',
      cancelledBy: 'customer',
    });
    const { order } = rowsOf(situation);
    const facts = factsOf({ ...situation, rows: { riderName: 'Zebulon Quux' } });
    gemini.willReply(calls('get_order', 'get_rider_location'), says('?'));
    await ask(facts);

    const text = JSON.stringify(gemini.requests);
    expect(text).toContain('distance_to_customer_m');
    const places = [order.pickupLat, order.pickupLng, order.dropoffLat, 12.975];
    for (const secret of ['HIDDEN', 'Zebulon', 'Quux', order.riderId!, ...places]) {
      expect(text).not.toContain(String(secret));
    }
    // No other ids either.
    expect(text).not.toMatch(/[\da-f]{8}-[\da-f]{4}-/);
  });

  it('call it "the order" for a restaurant', async () => {
    for (const [role, words] of [
      ['customer', 'Say "your order"'],
      ['restaurant', 'Say "the order"'],
      ['admin', 'Say "the order"'],
    ] as const) {
      gemini.willReply(says('?'));
      await ask({ ...accepted(), role });
      expect(gemini.requests[0]!.system_instruction).toContain(words);
    }
  });
});

describe('a rejected answer', () => {
  it.each([
    ['a wrong status', [calls('get_order'), says('Your order was delivered.')], 'delivered'],
    ['wrong minutes', [calls('get_order'), says('It arrives in 99 minutes.')], '99 minutes'],
    ['no call of get_order', [says(COOKING)], 'no call of get_order'],
  ])('has %s', async (_name, replies, wrong) => {
    gemini.willReply(...replies);
    const facts = accepted();
    const answer = await ask(facts);

    expect(answer).toMatchObject({
      answer: ownAnswer(facts),
      mode: 'fallback',
      fallbackReason: 'GUARD_REJECTED',
      sources: ['get_order'],
      toolsCalled: replies.length === 2 ? ['get_order'] : [],
    });
    expect(logLines).toMatchObject([
      { message: 'support.guard_rejected', fields: { wrong, status: 'ACCEPTED' } },
    ]);
  });
});

describe('a failure of Gemini', () => {
  it.each([
    ['401', fails(401), { error_status: 401 }],
    ['404', fails(404), { error_status: 404 }],
    ['429', fails(429, { 'retry-after': '30' }), { error_status: 429 }],
    ['500', fails(500), { error_status: 500 }],
    ['503', fails(503), { error_status: 503 }],
    ['a cut connection', cutsConnection, { error_name: 'APIConnectionError' }],
    ['no JSON', sendsNoJson, {}],
    ['no steps', steps('completed'), { error_code: 'empty' }],
    ['an empty text', says(' '), { error_code: 'empty' }],
    ['a cut text', says(COOKING, 'incomplete'), { error_code: 'incomplete' }],
    ['a refusal', steps('failed'), { error_code: 'failed' }],
  ])('%s: our own answer after one request', async (_name, reply, fields) => {
    gemini.willReply(reply);
    const facts = accepted();
    const startedAt = performance.now();

    expect(await ask(facts)).toEqual({
      answer: ownAnswer(facts),
      mode: 'fallback',
      fallbackReason: 'LLM_ERROR',
      sources: ['get_order'],
      toolsCalled: [],
    });
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(gemini.requests).toHaveLength(1);
    expect(logLines).toMatchObject([{ message: 'support.llm_failed', fields }]);
    expect(JSON.stringify(logLines)).not.toContain('SECRET');
  });

  it('is an unreachable address, with the code of the network', async () => {
    const closed = new FakeGemini();
    const closedUrl = await closed.listen();
    closed.close();
    const other = new AiService(createGemini(KEY, closedUrl), config);

    const answer = await other.answer(accepted(), QUESTION, AbortSignal.timeout(2_000));
    expect(answer.fallbackReason).toBe('LLM_ERROR');
    expect(logLines).toMatchObject([{ fields: { error_code: 'ECONNREFUSED' } }]);
  });

  it.each([
    ['first', [isSilent], 1],
    ['second', [calls('get_order'), isSilent], 2],
  ])('is silence in the %s request, which is cancelled', async (_name, replies, count) => {
    gemini.willReply(...replies);
    const startedAt = performance.now();
    const answer = await ask(accepted(), QUESTION, 300);

    expect(performance.now() - startedAt).toBeLessThan(700);
    expect(answer.fallbackReason).toBe('LLM_ERROR');
    expect(answer.toolsCalled).toHaveLength(count - 1);
    expect(logLines).toMatchObject([{ fields: { error_name: 'TimeoutError' } }]);
    for (let i = 0; i < 50 && gemini.cancelled === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(gemini.cancelled).toBe(1);
    expect(gemini.requests).toHaveLength(count);
  });

  it('is one time limit for all requests, not one for each', async () => {
    const slowly: typeof isSilent = (response, request) =>
      void setTimeout(() => calls('get_order')(response, request), 200);
    gemini.willReply(slowly);

    expect((await ask(accepted(), QUESTION, 500)).fallbackReason).toBe('LLM_ERROR');
    expect(gemini.requests).toHaveLength(3);
  });
});

describe('the rounds', () => {
  it('end after three, then the model must answer', async () => {
    gemini.willReply(...Array.from({ length: 3 }, () => calls('get_order')), says(COOKING));

    expect((await ask(accepted())).mode).toBe('llm');
    expect(gemini.requests.map((request) => request.generation_config.tool_choice)).toEqual([
      { allowed_tools: { mode: 'any', tools: ['get_order'] } },
      'auto',
      'auto',
      'none',
    ]);
  });

  it('end also if it still calls tools', async () => {
    gemini.willReply(calls('get_order'));

    expect((await ask(accepted())).fallbackReason).toBe('LLM_ERROR');
    expect(gemini.requests).toHaveLength(4);
  });

  it('go on after an unknown tool', async () => {
    gemini.willReply(calls('get_order', 'cancel_order'), says(COOKING));

    expect(await ask(accepted())).toMatchObject({ mode: 'llm', toolsCalled: ['get_order'] });
    expect(toolResults(gemini.requests[1]!).cancel_order).toEqual({ error: 'unknown tool' });
  });
});

describe('the client', () => {
  it.each([undefined, ''])('is missing without a key (%j)', async (key) => {
    gemini.willReply(says(COOKING));
    const other = new AiService(createGemini(key, url), config);
    const facts = accepted();

    expect(await other.answer(facts, QUESTION, AbortSignal.timeout(2_000))).toMatchObject({
      answer: ownAnswer(facts),
      fallbackReason: 'NO_API_KEY',
      toolsCalled: [],
    });
    expect(gemini.requests).toHaveLength(0);
    expect(logLines).toEqual([]);
  });

  it('ignores the variables that the SDK would read', async () => {
    const names = {
      GOOGLE_API_KEY: 'another-key',
      GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:1',
      GOOGLE_GENAI_API_VERSION: 'v9',
      GOOGLE_GENAI_USE_ENTERPRISE: 'true',
      GOOGLE_GENAI_USE_VERTEXAI: 'true',
      GOOGLE_CLOUD_PROJECT: 'another-project',
      GOOGLE_CLOUD_LOCATION: 'another-place',
    };
    const before = { ...process.env };
    Object.assign(process.env, names);
    try {
      gemini.willReply(calls('get_order'), says(COOKING));
      const other = new AiService(createGemini(KEY, url), config);
      const answer = await other.answer(accepted(), QUESTION, AbortSignal.timeout(2_000));

      expect(answer.mode).toBe('llm');
      expect(gemini.calls[0]).toEqual({ path: '/v1beta/interactions', key: KEY });
    } finally {
      for (const name of Object.keys(names)) delete process.env[name];
      Object.assign(process.env, before);
    }
  });
});
