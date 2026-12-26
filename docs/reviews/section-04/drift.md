# Drift report — 2026-12-26

## Contract mismatches (BRIEF.md)
- None. For the parts built in Sections 1 to 4, these match the brief:
  - the paths and the `Idempotency-Key` header
  - `id`, `status` and `total` in the Order JSON
  - the M2 transitions, and "accept only after payment"
  - the `/api/eval/actors` request and response shape
  - `/docs`
- The other contract endpoints (webhook, location, offers, track, support) are not built yet. The roadmap says so.

## Drift

1. **Doc:** OpenAPI, `OrderDto.eta`: "Null once a rider is assigned."  **Code:** `apps/api/src/modules/orders/orders.dto.ts:178`; behaviour in `apps/api/src/modules/orders/to-order-dto.ts:70`
   **Mismatch:** `eta` is also `null` for a CANCELLED order that never had a rider. That is the only kind of finished order the live server can produce today. The section file (Part 3, "Order JSON") has the full rule.
   **Fix in:** code (Swagger description). The behaviour is as designed; only the text is incomplete.

2. **Doc:** OpenAPI, `POST /api/orders/{id}/status`: "Requesting the current status changes nothing."  **Code:** `apps/api/src/modules/orders/orders.controller.ts:118`; behaviour in `apps/api/src/modules/orders/transitions.ts:49`
   **Mismatch:** Requesting `PLACED` for a PLACED order returns `409 INVALID_TRANSITION`, not an unchanged 200. Master plan §9.3 and the walkthrough state this exception; `/docs` does not.
   **Fix in:** code (Swagger description). Add the exception.

3. **Doc:** Master plan §10.5 (sample Order JSON, line 882), and the OpenAPI examples  **Code:** `apps/api/src/modules/orders/orders.dto.ts:75`, `:78` and `:139`; formula in `apps/api/src/modules/orders/pricing.ts:35`
   **Mismatch:** The examples show `delivery_fee: 40` and `total: 438`. The formula ₹20 + ₹8 × ceil(km) gives only 20, 28, 36, 44 and so on, so 40 is impossible. The coordinates in the §10.5 sample are about 0.9 km apart, which gives a fee of 28 and a total of 426.
   **Fix in:** both the plan sample and the Swagger examples. The formula is the decided rule, and a judge could check the example against it.

4. **Doc:** Master plan §10.5, `eta` in the same sample (line 886)  **Code:** `apps/api/src/modules/tracking/eta.ts:30-49`
   **Mismatch:** The sample is a READY order without a rider and shows `eta_seconds: 1140`. For READY, the code counts no preparation time. With the sample's coordinates it returns about 630 seconds.
   **Fix in:** doc. Correct it together with item 3.

5. **Doc:** Master plan §2.3 principle 3 ("Everything accepted is documented in OpenAPI") and the section file, Part 4 (an address as plain text)  **Code:** `apps/api/src/modules/orders/new-order.dto.ts:134-137` and `:219`
   **Mismatch:** The code accepts a location as plain text, such as `"dropoff": "12 Main St"`. It keeps the address and uses the default position. I confirmed this by running the parser. The OpenAPI description of `delivery` lists the other field names but not the text form, and the §11.3 table mentions it only indirectly.
   **Fix in:** code (Swagger description). One more sentence makes the principle true again.

6. **Doc:** OpenAPI, 401 of `POST /api/orders`: "The token is missing, invalid or expired."  **Code:** `apps/api/src/modules/orders/create-order.service.ts:159-165`
   **Mismatch:** A valid token whose customer no longer exists also gets 401. `GET /api/auth/me` documents this case; `POST /api/orders` does not.
   **Fix in:** code. `@ApiNeedsToken()` already takes a reason, as used for `me`.

7. **Doc:** Master plan §11.3 "Responses" (line 973) and §11.4 "Responses" (line 981)  **Code:** `apps/api/src/modules/orders/orders.controller.ts:76` and `:147`
   **Mismatch:** Both endpoints can return `503 SERVICE_UNAVAILABLE`, and `/docs` lists it. The two plan lists omit it, and §11.4 also omits 401. §10.3 and §10.4 do describe the 503.
   **Fix in:** doc. Complete the two lists.

8. **Doc:** Master plan §7, repository tree (line 446: `tracking/ # sse controller, eta.service`)  **Code:** `apps/api/src/modules/tracking/eta.ts`
   **Mismatch:** The ETA is a pure function in `eta.ts`, not a service. §5.5 of the same plan already says so.
   **Fix in:** doc. Change `eta.service` to `eta.ts`.

9. **Doc:** `docs/sections/02-database-schema.md`, "Additions to §8", index table (`order_items (order_id)`)  **Code:** `apps/api/src/database/schema/orders.ts:140`, migration `0005_order_lists.sql`
   **Mismatch:** Section 4 dropped this index and replaced it with UNIQUE `(order_id, position)`. Master plan §8.2 is correct; the Section 2 file still lists the old index.
   **Fix in:** doc. Add a short "replaced in Section 4" note, or accept it as history.

## Summary
There is no contract mismatch and no functional bug. All nine items are wording, examples or incomplete lists, and items 1, 2, 3 and 5 matter most because judges read `/docs`. The main design claims match the code: one transaction per change, lock order, time read after the lock, idempotency, 503 rules, and cancellation rules. So do the environment variables in `.env.example`, §24 and `AppConfig`, and the smoke check described in `docs/deployment.md`.

**How this was checked**
- I read the code and generated the OpenAPI document from a build outside the repository.
- Typecheck, format check, 534 API unit tests and 25 script tests pass.
- I did not run the integration and race tests, the README commands, or anything against the live URL. Claims about those rest on reading the code and tests.

**Not counted as drift**
- Work that the documents assign to later sections, such as starting dispatch after READY and scheduling the unpaid timeout.
- Places where Parts 2, 3 and 5 of `docs/sections/04-orders.md` differ from the code but the file's own notes record the deviation.
- `docs/PROGRESS.md` still says "B1 to B5 are done. Next: B6", while the section file has B6 ticked. Update it when closing the section.
