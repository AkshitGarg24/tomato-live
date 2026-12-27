import { Injectable } from '@nestjs/common';
import { supportInteractions } from '../../database/schema/support';
import { questionTypeOf } from './prompt';
import type { SupportFacts } from './support-facts';
import { templateAnswer } from './template-answer';

type Interaction = typeof supportInteractions.$inferSelect;

export type ToolName = 'get_order' | 'get_rider_location';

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

/** Facts and question in, answer out. Knows no database (master plan §16.2). */
@Injectable()
export class AiService {
  /** Until the model is connected, our own answer is the only one. */
  answer(facts: SupportFacts, question: string): SupportAnswer {
    return {
      answer: templateAnswer(facts, questionTypeOf(question)),
      mode: 'fallback',
      fallbackReason: 'NO_API_KEY',
      sources: usesLocation(facts) ? ['get_order', 'get_rider_location'] : ['get_order'],
      toolsCalled: [],
    };
  }
}

const usesLocation = ({ reason }: SupportFacts) =>
  reason === 'RIDER_OFFLINE' || reason === 'RIDER_STATIONARY';
