import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app.exception';
import { withTimeout } from '../../common/with-timeout';
import { DATABASE, type Database } from '../../database/connect-database';
import { supportInteractions } from '../../database/schema/support';
import { type FoundOrder, orderNotFound, OrdersService } from '../orders/orders.service';
import { toEtaDto } from '../orders/to-order-dto';
import { AiService, type SupportAnswer } from './ai.service';
import { DelayService } from './delay.service';
import { ANSWER_LIMIT } from './gemini-client';
import { questionTypeOf } from './prompt';
import { toSupportFacts } from './support-facts';
import { SupportMetrics } from './support-metrics';
import type { QuestionDto, SupportResponse } from './support.dto';
import { NO_ORDER_ANSWER } from './template-answer';

// The answer is ready, so the caller does not wait longer for the row.
const SAVE_LIMIT_MS = 1_000;

const NO_ORDER: SupportAnswer = {
  answer: NO_ORDER_ANSWER,
  mode: 'fallback',
  fallbackReason: 'NO_ORDER',
  sources: [],
  toolsCalled: [],
};

/** Answers questions about orders (master plan §16.2). */
@Injectable()
export class SupportService {
  private readonly logger = new Logger(SupportService.name);

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly orders: OrdersService,
    private readonly delays: DelayService,
    private readonly ai: AiService,
    private readonly metrics: SupportMetrics,
    @Inject(ANSWER_LIMIT) private readonly answerLimitMs: number,
  ) {}

  /** No database connection is in use while the answer is written. */
  async ask(user: AuthUser, { question, order_id }: QuestionDto): Promise<SupportResponse> {
    const startedAt = performance.now();
    const found = await this.findOrder(user, order_id);
    const { answer, about } = found
      ? await this.answerAbout(user, found, question)
      : { answer: NO_ORDER, about: { order_id: null, status: null, eta: null, delay: null } };
    const latencyMs = Math.round(performance.now() - startedAt);

    this.metrics.count(answer);
    this.logger.log(
      {
        order_id: about.order_id,
        question_type: questionTypeOf(question),
        mode: answer.mode,
        fallback_reason: answer.fallbackReason,
        duration_ms: latencyMs,
      },
      'support.answered',
    );
    await this.save({
      userId: user.id,
      orderId: about.order_id,
      question,
      answer: answer.answer,
      mode: answer.mode,
      fallbackReason: answer.fallbackReason,
      toolsCalled: answer.toolsCalled,
      delayReason: about.delay?.reason_code,
      latencyMs,
    });
    return {
      answer: answer.answer,
      ...about,
      sources: answer.sources,
      mode: answer.mode,
      fallback_reason: answer.fallbackReason,
    };
  }

  /** Nothing if the user has no order at all. A foreign order gets the 404 of a missing one (D2). */
  private async findOrder(user: AuthUser, id?: string): Promise<FoundOrder | undefined> {
    if (id !== undefined) {
      const found = await this.orders.findVisible(user, id);
      if (!found) throw orderNotFound();
      return found;
    }
    // Every order is visible to an admin, so none is "theirs".
    if (user.role === 'admin') {
      throw new AppException('VALIDATION_FAILED', 'Request validation failed.', {
        fields: [{ field: 'order_id', issue: 'is required for an admin' }],
      });
    }
    return this.orders.findNewest(user);
  }

  private async answerAbout(user: AuthUser, { rows, now }: FoundOrder, question: string) {
    // Also for the position of the rider.
    const signal = AbortSignal.timeout(this.answerLimitMs);
    const checked = await this.delays.classify(rows, now);
    const facts = toSupportFacts(rows, checked, user.role, now);
    return {
      answer: await this.ai.answer(facts, question, signal),
      about: {
        order_id: rows.order.id,
        status: facts.status,
        eta: checked.eta && toEtaDto(checked.eta),
        delay: {
          is_late: facts.isLate,
          minutes_late: facts.minutesLate,
          reason_code: facts.reason,
        },
      },
    };
  }

  /**
   * Never throws. The row refers to the order, so it can wait for a change that has locked the order.
   * It is then usually stored a moment later.
   */
  private async save(row: typeof supportInteractions.$inferInsert): Promise<void> {
    try {
      await withTimeout(
        this.database
          .insert(supportInteractions)
          .values(row)
          .then(() => undefined),
        SAVE_LIMIT_MS,
      );
    } catch (error) {
      this.logger.warn({ err: error, order_id: row.orderId }, 'support.save_failed');
    }
  }
}
