import { sql } from 'drizzle-orm';
import { check, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './actors';
import { orders } from './orders';

// Master plan §8.2, §11.12 and §16.

/** Every question to the AI assistant with its answer. */
export const supportInteractions = pgTable(
  'support_interactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    // Null when the caller has no order at all.
    orderId: uuid('order_id').references(() => orders.id),
    question: text('question').notNull(),
    answer: text('answer').notNull(),
    mode: text('mode', { enum: ['llm', 'fallback'] }).notNull(),
    // Null when the model's answer was used.
    fallbackReason: text('fallback_reason', {
      enum: ['NO_API_KEY', 'LLM_ERROR', 'GUARD_REJECTED', 'NO_ORDER'],
    }),
    toolsCalled: jsonb('tools_called').notNull(),
    delayReason: text('delay_reason'),
    latencyMs: integer('latency_ms').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('support_interactions_mode', sql`${table.mode} IN ('llm', 'fallback')`),
    check(
      'support_interactions_fallback_reason',
      sql`${table.fallbackReason} IN ('NO_API_KEY', 'LLM_ERROR', 'GUARD_REJECTED', 'NO_ORDER')`,
    ),
    check(
      'support_interactions_reason_only_for_fallback',
      sql`(${table.mode} = 'fallback') = (${table.fallbackReason} IS NOT NULL)`,
    ),
  ],
);
