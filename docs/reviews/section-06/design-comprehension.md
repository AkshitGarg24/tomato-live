# Design review — comprehension — docs/sections/06-locations.md

I read the design file, `docs/BRIEF.md`, `CLAUDE.md`, and these master plan parts: §3–§8 (of §8, only the intro and the §8.3 Redis keys), §10.1–10.4, §11.7–11.11, §12, §13, §14.1–14.2, §21–§28. I did not read any source code, so "not specified" means "not in these documents".

I could restate these parts without gaps: scope, request body rules, the ping command sequence, the definition of online, the search, the message shapes, the metrics and the batches.

## Findings

1. **Severity:** Major
   **Where:** Part 3, "Methods of `LocationService`" (`removeSilent`) vs "The offline sweeper"; Part 2, file table
   **Problem:** It is unclear who publishes `RIDER_OFFLINE`.
   - The method table says `removeSilent()` loops until no silent rider is left, then returns ids and times. It does not mention publishing, although the `recordPing` row does.
   - The run description publishes after each group of 1,000, inside that same loop.
   - The file table says `offline-sweeper.ts` only "calls `LocationService`, writes the log".

   The result of a failed publish is also missing. Part 4 covers only a crash at that point.
   **Why it matters:** If the caller publishes after the method returns, a crash loses the messages of every group, not just one. If the publish error is thrown, the remaining groups wait for the next run and the `riders.offline` log line may be lost. Two developers would build this differently.
   **Suggested fix:** State in the method table that `removeSilent()` publishes after each group, if that is the intent. Add a failure row for "removed, but publishing failed": whether it continues, and what it logs.

2. **Severity:** Major
   **Where:** Part 4, "Failures" (503 and 500 rows); Part 3, `recordPing` ("Throws if Redis did not store it")
   **Problem:** The design requires 503 for "not reachable, or no answer within 5 s" and 500 for a full Redis or a wrong key type. It does not say how the two are told apart, which layer does it (service, controller or global error filter), or what `recordPing` throws. The eval hook must keep its 500 for the same Redis outage, so a general rule in the global filter would be wrong, but the design does not say so.
   **Why it matters:** The status code is part of the endpoint contract and is tested. A developer has to invent the error classification and could change the eval hook by accident.
   **Suggested fix:** Name the layer that maps the error, and list which failures count as "unreachable" (connection closed, command refused while disconnected, command timeout). Everything else stays 500.

3. **Severity:** Major
   **Where:** Part 5, `location.int-spec.ts`
   **Problem:** The test setup contradicts itself and other documents.
   - The file runs "with a database that does not work", but one case is "False for a new eval rider". `POST /api/eval/actors` writes users to Postgres.
   - Master plan §23 says the app refuses to start if Postgres is unreachable. The design does not say how the test app starts.
   - The same file stops Redis, but only the data-loss test of the sweeper is said to use its own Redis container. Part 2 says all test files share one Redis.

   **Why it matters:** The file cannot be written as described, and stopping the shared Redis would break other test files.
   **Suggested fix:** Say how the app starts without a working database. Use `putOnline()` for the eval case or move that case to another file. Give the Redis outage cases their own container.

4. **Severity:** Major
   **Where:** Part 6, M1 to M13 ("Not decided yet, and nothing is changed"); Status line
   **Problem:** Thirteen mismatches are open, and several concern behaviour that this section builds: M1 (clock), M2 (transaction and `DEL`), M4 (Lua script), M5 (registering again) and M9 (latitude limits). M1 is a direct conflict: `CLAUDE.md` requires the database clock for all time comparisons except the webhook window, while the design and master plan §8 use the server clock.
   **Why it matters:** `CLAUDE.md` tells a developer to stop and ask when documents disagree. With only these files, the developer cannot tell whether the design or the older text applies.
   **Suggested fix:** Have the owner decide the mismatches before approval, update the affected documents, and record the result in the section file.

5. **Severity:** Major
   **Where:** Part 4, "The lost job"; Part 3, "The offline sweeper"; Part 2, `queue/queue.module.ts`
   **Problem:** The repeating job is described by its effect only. Missing are:
   - the BullMQ mechanism and the fixed scheduler id that make "registering twice changes nothing" true;
   - the event of the shared connection that triggers registering again;
   - what happens if that registration fails. BullMQ has its own connection, which may not be back when the shared one is;
   - the connection settings that make BullMQ "keep waiting".

   **Why it matters:** This is the only recovery path after Redis loses its data. If a registration fails without a retry, the sweeper stays off until the next reconnect or restart. Section 7 is told to copy this pattern.
   **Suggested fix:** Name the BullMQ call and scheduler id, the connection event, and the queue connection settings. State that a failed registration is logged and tried again.

6. **Severity:** Minor
   **Where:** Part 2, "New", "Changed" and "Three small modules instead of one"
   **Problem:** The text speaks of three modules, but the tables name only two new ones. The third, which provides `LocationService` to `eval` and later modules, is never named. The design also does not say which module imports `QueueModule`.
   **Why it matters:** The developer must guess the module wiring. Importing `QueueModule` in the wrong place would give the `api` role queue connections, which the design excludes.
   **Suggested fix:** Name the existing module, say that it stays unchanged, and list the imports of all three modules plus `QueueModule`.

7. **Severity:** Minor
   **Where:** Part 3, "Metrics and log"; Part 2, "Who calls whom"
   **Problem:** Nobody is named as the one who increments `rider_pings_total`. The diagram shows only `location-metrics` calling `location.service`, which fits the gauge but not the counter. The metrics are loaded only by the API, while the service also runs in the worker.
   **Why it matters:** Injecting the metrics into `LocationService` would fail in the `worker` role.
   **Suggested fix:** State that the controller increments the counter after `recordPing` succeeds, and add this arrow to the diagram.

8. **Severity:** Minor
   **Where:** Part 3, "Published messages"
   **Problem:** `at` is not defined for either message. For `location` it is probably the stored ping time. For `RIDER_OFFLINE` it could be the time of the sweep, the time of publishing, or the moment the rider reached 60 s.
   **Why it matters:** The tests expect "exactly the message of part 3", and Section 8 passes `at` on to customers.
   **Suggested fix:** Define `at` once for each message.

9. **Severity:** Minor
   **Where:** Part 5, "Proof that the races find mistakes"; Tasks table
   **Problem:** The `MONITOR` test, which checks that a ping runs between `MULTI` and `EXEC`, belongs to no test file and no task. It is described next to the sweeper proof (B3), but it tests the ping (B1).
   **Why it matters:** It is the only test for the atomicity of the ping and could be forgotten.
   **Suggested fix:** Assign it to a file and to task 6.1.

10. **Severity:** Minor
    **Where:** Part 3, `findNearby(place, radiusM, count)`; Part 4, "Search" and "Failures"
    **Problem:** The behaviour when Redis fails during the search is not specified. The design only covers places near the poles, which return empty and complete.
    **Why it matters:** If an outage were returned as an empty, complete result, Section 7 would read it as "no riders" and could mark orders `NO_RIDER_AVAILABLE`.
    **Suggested fix:** State that `findNearby()` throws on every Redis error, and add a test case.

## Decision concerns
- None

## Summary
A developer could build most of the section from these files, and I found no contradiction with `docs/BRIEF.md`. The gaps to close before approval are who publishes `RIDER_OFFLINE`, how 503 and 500 are told apart, how the repeating job is registered again, and the contradictory setup of `location.int-spec.ts`. The open mismatches in part 6 also need the owner's decision, above all the clock conflict with `CLAUDE.md`.
