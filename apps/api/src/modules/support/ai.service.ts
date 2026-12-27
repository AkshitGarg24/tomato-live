import { types } from 'node:util';
import type { GoogleGenAI, Interactions } from '@google/genai';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../common/config/app-config';
import type { supportInteractions } from '../../database/schema/support';
import { checkAnswer } from './answer-check';
import { GEMINI } from './gemini-client';
import { instructionsFor, questionTypeOf } from './prompt';
import type { SupportFacts } from './support-facts';
import { templateAnswer } from './template-answer';
import { isToolName, resultOf, type ToolName, TOOLS } from './tools';

type Interaction = typeof supportInteractions.$inferSelect;

export interface SupportAnswer {
  answer: string;
  mode: Interaction['mode'];
  /** Null exactly when the model wrote the answer. */
  fallbackReason: Interaction['fallbackReason'];
  /** The tools whose data the answer uses. */
  sources: ToolName[];
  /** The tools that the model has really called, also if its answer was not used. */
  toolsCalled: ToolName[];
}

const MAX_TOOL_ROUNDS = 3;
// Thinking counts too. Three sentences need about 100.
const MAX_OUTPUT_TOKENS = 1_000;

/** The model has answered, but not with a complete text. */
class UnusableAnswerError extends Error {
  override name = 'UnusableAnswerError';

  constructor(readonly code: string) {
    super(`Unusable answer: ${code}`);
  }
}

/** Facts and question in, checked answer out. Knows no database (master plan §16.2). */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    @Inject(GEMINI) private readonly gemini: GoogleGenAI | null,
    private readonly config: AppConfig,
  ) {}

  /** Never throws. After the signal, or any other failure, our own answer is used. */
  async answer(facts: SupportFacts, question: string, signal: AbortSignal): Promise<SupportAnswer> {
    if (!this.gemini) return ownAnswer(facts, question, 'NO_API_KEY');

    const called = new Set<ToolName>();
    let answer: string;
    try {
      answer = await this.askGemini(this.gemini, facts, question, signal, called);
    } catch (error) {
      // The SDK has its own name for a time limit.
      this.logger.warn(describe(signal.aborted ? signal.reason : error), 'support.llm_failed');
      return ownAnswer(facts, question, 'LLM_ERROR', called);
    }

    const wrong = called.has('get_order') ? checkAnswer(answer, facts) : 'no call of get_order';
    if (wrong !== undefined) {
      this.logger.warn({ wrong, status: facts.status, answer }, 'support.guard_rejected');
      return ownAnswer(facts, question, 'GUARD_REJECTED', called);
    }
    return {
      answer,
      mode: 'llm',
      fallbackReason: null,
      sources: [...called],
      toolsCalled: [...called],
    };
  }

  /** The conversation of master plan §16.3. Adds each tool that the model calls. */
  private async askGemini(
    gemini: GoogleGenAI,
    facts: SupportFacts,
    question: string,
    signal: AbortSignal,
    called: Set<ToolName>,
  ): Promise<string> {
    // Nothing is stored at Google, so every request sends the whole conversation.
    const history: Interactions.Step[] = [
      { type: 'user_input', content: [{ type: 'text', text: question }] },
    ];
    for (let round = 1; ; round++) {
      const response = await gemini.interactions.create(
        {
          model: this.config.GEMINI_MODEL,
          store: false,
          system_instruction: instructionsFor(facts, questionTypeOf(question)),
          tools: TOOLS,
          input: history,
          generation_config: {
            thinking_level: 'minimal',
            max_output_tokens: MAX_OUTPUT_TOKENS,
            tool_choice: toolChoiceIn(round),
          },
          // Otherwise, the SDK can send more requests on its own.
          automatic_continuation: false,
        },
        // A repetition would rarely fit into the time, and uses up the free limit.
        { signal, maxRetries: 0 },
      );
      const calls = response.steps.filter((step) => step.type === 'function_call');
      if (calls.length === 0 || round > MAX_TOOL_ROUNDS) return textOf(response);

      // Google refuses the next request if a step comes back changed.
      history.push(...response.steps);
      for (const { id, name } of calls) {
        const isKnown = isToolName(name);
        if (isKnown) called.add(name);
        const result = isKnown ? resultOf(name, facts) : { error: 'unknown tool' };
        history.push({
          type: 'function_result',
          call_id: id,
          name,
          is_error: !isKnown,
          result: [{ type: 'text', text: JSON.stringify(result) }],
        });
      }
    }
  }
}

function toolChoiceIn(round: number): Interactions.GenerationConfig['tool_choice'] {
  if (round === 1) return { allowed_tools: { mode: 'any', tools: ['get_order'] } };
  return round <= MAX_TOOL_ROUNDS ? 'auto' : 'none';
}

function textOf({ status, output_text }: { status: string; output_text?: string }): string {
  if (status !== 'completed') throw new UnusableAnswerError(status);
  const text = output_text?.trim();
  if (!text) throw new UnusableAnswerError('empty');
  return text;
}

function ownAnswer(
  facts: SupportFacts,
  question: string,
  fallbackReason: Interaction['fallbackReason'],
  called = new Set<ToolName>(),
): SupportAnswer {
  return {
    answer: templateAnswer(facts, questionTypeOf(question)),
    mode: 'fallback',
    fallbackReason,
    sources: usesLocation(facts) ? ['get_order', 'get_rider_location'] : ['get_order'],
    toolsCalled: [...called],
  };
}

const usesLocation = ({ reason }: SupportFacts) =>
  reason === 'RIDER_OFFLINE' || reason === 'RIDER_STATIONARY';

/** Only these fields, because an error of the SDK contains the request. */
function describe(error: unknown) {
  const { name, status } = error as { name?: string; status?: number };
  return { error_name: name, error_status: status, error_code: codeOf(error) };
}

/** Of the error or its first cause that has one, such as ECONNREFUSED. */
function codeOf(error: unknown): string | undefined {
  for (let current = error; types.isNativeError(current); current = current.cause) {
    if ('code' in current && typeof current.code === 'string') return current.code;
  }
  return undefined;
}
