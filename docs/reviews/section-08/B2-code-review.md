# Code review — docs/sections/08-tracking-eta.md — B2

## Checks run
- `npm run typecheck`: pass
- `npm run lint`: pass
- `npm run format:check`: pass
- `npm run check:registry`: pass (every package comes from the public npm registry)
- `npm run check:migrations`: pass
- `npm test`: pass (37 script tests, 768 unit tests)
- `npm run test:integration`: pass (39 suites, 711 tests, 81 s)
- `channel-listener`, `order-status` and `payment-webhook` integration files, 5 more runs: pass each time (138 tests per run). No flakiness, and no listener-leak or open-handle warnings.
- `git diff --check`: clean

## Findings

No Blocker or Major findings.

1. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/test/integration/payment-webhook.int-spec.ts`, "can fail without an effect on the payment"
   **Problem:** The test covers only a disconnected Redis, where commands fail at once. It does not cover a Redis that is connected but does not answer. The section file promises that the webhook then answers "at most 1 s later than today".
   **Why it matters:** Waiting for Redis after the commit is new behaviour in the webhook. The limit does hold in the code: `AfterStatusChange.run()` uses `afterCommit()`, and `after-commit.spec.ts` tests its 1 s limit. If someone later awaits the publish outside that helper, no webhook test would notice. The webhook could then take up to 5 s, and the provider might retry.
   **Suggested fix:** Add one case with the existing `RedisProxy` and `timeWhileSilent()`. Expect a 200, a saved payment and a duration below about 1.5 s.

2. **Severity:** Minor
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/src/redis/channel-listener.ts`, `deliver()` and the `onBack` loop in `restore()`
   **Problem:** Both loops run over a copy of the listeners. If one callback synchronously stops another listener of the same channel, the stopped listener still gets that one call.
   **Why it matters:** Nothing in this batch does this, so nothing is broken today. The streams in B3 may assume that nothing arrives after `stop()`.
   **Suggested fix:** Check `listeners.has(listener)` just before each call. Otherwise, state in the comment on `listen()` that one last call is possible, and have B3 ignore calls after closing.

3. **Severity:** Minor (test code only)
   **Where:** `/Users/anjgarg/Desktop/Akshit/tomato-live/apps/api/test/integration/setup/test-redis.ts`, `recordMessages().about()`
   **Problem:** Each call adds a `pmessage` handler that is never removed.
   **Why it matters:** The current files stay below Node's default limit of 10 handlers. A few more calls in one file would print `MaxListenersExceededWarning`, which looks like a leak in the app.
   **Suggested fix:** Remove the handler once the marker has arrived.

### Checked, no problem found
- **Task 8.3, coverage:** All callers of the status change publish after the commit: the HTTP change, the paid webhook, and both system cancellations. Repeated requests, refused or rolled-back changes, duplicate events, late payments and unknown orders publish nothing.
- **Task 8.3, content:** Channels and fields match the section file. For a payment, `event_id` is the id of `STATUS_CHANGED`. The time is the database time of the event.
- **Task 8.3, retries:** The webhook takes the change from the result of the transaction, so a retried transaction does not publish twice.
- **Task 8.4, compared with the installed ioredis source:**
  - Subscribing and unsubscribing run one after the other for each channel.
  - A failed first connection recovers.
  - `onBack` comes only after all channels are subscribed again.
  - A connection lost during `restore()` is handled by the next `ready`.
  - A dead socket is destroyed by the ioredis disconnect timeout.
  - A command left over from an old connection cannot close the new one, because of the `closes` counter.
  - Shutdown clears the timer and the connection, and a worker never opens it.
- **Design rules:** No Postgres write was added to the ping path. No lock is held while waiting for Redis. Dispatch correctness does not depend on the new messages.
- **Independence, security, cross-platform:** No company resource, secret or new dependency. No bash-only script and no wrong file-name case.

## Summary
The batch does what tasks 8.3 and 8.4 ask, with no unrequested features and no deviation from the brief. The tests cover the important failure cases: lost, silent and stopped Redis, overlapping subscriptions, and rollback. **It is ready to commit.** The three minor findings are optional; finding 2 is best decided before B3 builds on the listener.
