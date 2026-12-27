# API guide

Brings one order from the customer to the door with `curl`, against the local server. For the live server, use its URL. All endpoints with their fields and errors are in `/docs`.

**Contents:** [Try the API](#try-the-api) · [Rate limits](#rate-limits) · [Ask the AI support](#ask-the-ai-support) · [Other ways to get a token](#other-ways-to-get-a-token)

## Try the API

Almost every endpoint needs an access token. The quickest way to get some is the test hook, which works while `EVAL_HOOKS_ENABLED` is `true`, as in `.env.example`:

```bash
curl -X POST http://localhost:3000/api/eval/actors \
  -H 'Content-Type: application/json' \
  -d '{"riders": 1, "restaurants": 1, "customers": 1, "near": {"lat": 12.97, "lng": 77.59}}'
```

It creates a rider, a restaurant with a menu, and a customer, each with an `id` and a `token`. Send a token as `Authorization: Bearer <token>`. In `/docs`, click **Authorize** and paste the token without `Bearer`; `GET /api/auth/me` then shows whose token it is.

To order something, copy the `id` of the restaurant and the `token` of the customer from that response, and read the menu:

```bash
RESTAURANT_ID='<id of the restaurant>'
TOKEN='<token of the customer>'
curl http://localhost:3000/api/restaurants/$RESTAURANT_ID/menu -H "Authorization: Bearer $TOKEN"
```

Copy the `id` of an item, and create an order:

```bash
ITEM_ID='<id of the item>'
curl -i -X POST http://localhost:3000/api/orders \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: my-first-order' \
  -d "{\"restaurant_id\": \"$RESTAURANT_ID\", \"items\": [{\"menu_item_id\": \"$ITEM_ID\", \"quantity\": 2}]}"
```

Without a `delivery` position, the order goes to the default position of the customer. Send the same request again: the response has the same order and the header `Idempotent-Replayed: true`.

Only a payment accepts the order. The payment provider reports it with a signed webhook, and `npm run sign-webhook` plays the provider. First send two webhooks that the server must reject, one with a wrong signature and one that is 10 minutes old. Then send a valid one twice: the first pays the order, the second gets `409 DUPLICATE_EVENT`.

```bash
ORDER_ID='<id of the order>'
TOTAL='<total of the order>'
npm run sign-webhook -- http://localhost:3000 --order $ORDER_ID --amount $TOTAL --forge
npm run sign-webhook -- http://localhost:3000 --order $ORDER_ID --amount $TOTAL --stale
npm run sign-webhook -- http://localhost:3000 --order $ORDER_ID --amount $TOTAL --replay
```

Without a terminal, use `POST /api/mock-provider/pay` in `/docs` with the token of the customer: it signs a payment for the order and sends it to the same webhook. It works only while `EVAL_HOOKS_ENABLED` is `true`.

`GET /api/orders/{id}` now shows the status `ACCEPTED`. The next steps bring the order to the customer, who can watch them live. Open a second terminal, set `ORDER_ID` and `TOKEN` there too, and leave this command running:

```bash
curl -N http://localhost:3000/api/orders/$ORDER_ID/track -H "Authorization: Bearer $TOKEN"
```

It is a stream of server-sent events (SSE). Without `-N`, `curl` would hold the events back.

| Event        | Sent                                                                                  |
| ------------ | ------------------------------------------------------------------------------------- |
| `snapshot`   | Once per connection: the whole order, and the location of the rider                   |
| `status`     | For each new status                                                                   |
| `dispatch`   | The search for a rider: an offer was made, declined or has expired, or nobody is free |
| `assignment` | A rider has accepted                                                                  |
| `location`   | For each location of the rider, with the new ETA                                      |
| `eta`        | The ETA has changed without a new location                                            |
| `delay`      | The order is late, or late for another reason: `reason_code`                          |
| `end`        | After DELIVERED or CANCELLED. Then the server closes the stream                       |

Each event has an `id`. To get everything that happened after a lost connection, open the stream again with the last `id` in the header `Last-Event-ID: <id>`. The missed events come first, then a new `snapshot`. Most SSE libraries do this by themselves. They also connect again after the last event, so a client must close its stream when it gets `end`. The token goes only into the `Authorization` header, never into the URL. The `EventSource` of browsers cannot send this header; use `fetch` or a library there.

Back in the first terminal, copy the `token` of the restaurant, and the `id` and the `token` of the rider, from the first response:

```bash
RESTAURANT_TOKEN='<token of the restaurant>'
RIDER_ID='<id of the rider>'
RIDER_TOKEN='<token of the rider>'
```

A rider sends their location every 5 seconds. Only riders whose last location is less than 60 seconds old get offers, so send one location, and mark the order as READY right after it:

```bash
curl -X POST http://localhost:3000/api/riders/$RIDER_ID/location \
  -H "Authorization: Bearer $RIDER_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"lat": 12.971, "lng": 77.591}'
curl -X POST http://localhost:3000/api/orders/$ORDER_ID/status \
  -H "Authorization: Bearer $RESTAURANT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"status": "READY"}'
```

The worker now offers the order to the nearest free rider. Read the offers of the rider, and accept the offer within 30 seconds:

```bash
curl http://localhost:3000/api/riders/$RIDER_ID/offers -H "Authorization: Bearer $RIDER_TOKEN"
OFFER_ID='<offer_id from the response>'
curl -X POST http://localhost:3000/api/riders/$RIDER_ID/offers/$OFFER_ID/accept \
  -H "Authorization: Bearer $RIDER_TOKEN"
```

After 30 seconds, the accept gets `409 OFFER_EXPIRED`, and the order goes to the next rider. If there is no other rider, the same one gets a new offer after about 10 to 20 seconds, or up to about a minute once the order has been READY for 2 minutes. They must be online for this: send another location, and read the offers again.

After the accept, every new location of the rider appears in the stream. Send one with other coordinates to try it.

The rider picks up the order and delivers it:

```bash
for STATUS in PICKED_UP DELIVERED; do
  curl -X POST http://localhost:3000/api/orders/$ORDER_ID/status \
    -H "Authorization: Bearer $RIDER_TOKEN" \
    -H 'Content-Type: application/json' \
    -d "{\"status\": \"$STATUS\"}"
done
```

<http://localhost:3000/metrics> shows the time from READY to the accept (`dispatch_time_to_assign_seconds`), the offers by status (`dispatch_offers`), the waiting jobs (`queue_jobs`) and the riders who are online (`riders_online`). If the rider sends no more locations, they go offline after 60 seconds: the log of `npm run dev` shows `riders.offline` with their id. The next location brings them back.

A customer can cancel an order until it is READY. To try it, create another order with a new `Idempotency-Key`, copy its `id` to `ORDER_ID`, and cancel it. If you pay it first, its `payment_status` becomes `REFUND_PENDING`, and the worker marks it as `REFUNDED` within an hour:

```bash
curl -X POST http://localhost:3000/api/orders/$ORDER_ID/status \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"status": "CANCELLED"}'
```

## Rate limits

Every user can send a limited number of requests per minute to each endpoint. The answer shows it in the headers `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`. Above the limit, it is `429 RATE_LIMITED`, with the seconds to wait in `Retry-After`.

| Endpoint                                       | Requests per minute                          |
| ---------------------------------------------- | -------------------------------------------- |
| Orders, tracking, locations, offers            | 1,500 per user                               |
| `POST /api/support/ask`                        | 10 per user                                  |
| `POST /api/auth/login`                         | 10 per address and email                     |
| `POST /api/auth/register`                      | 5 per address                                |
| Payment webhook, `/api/eval/actors`, `/health` | not limited                                  |
| Everything else                                | 600 per user, or per address without a token |

To see it, ask the AI support 11 times within a minute.

## Ask the AI support

A customer can ask about their order at any time:

```bash
curl -X POST http://localhost:3000/api/support/ask \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"question": "Where is my order?"}'
```

Without an `order_id`, the question is about the newest order that has not ended, otherwise about the newest one. A restaurant can ask about its orders, and an admin about every order, but an admin must send the `order_id`.

| Field                    | Meaning                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------- |
| `answer`                 | One to three sentences in English                                                                         |
| `status`, `eta`, `delay` | Always from the database, never from the AI model. `delay.reason_code` says why the order is late         |
| `mode`                   | `llm`: the AI model wrote the answer. `fallback`: our own code did                                        |
| `fallback_reason`        | `NO_API_KEY`, `LLM_ERROR`, `GUARD_REJECTED` (the answer of the model did not fit the facts) or `NO_ORDER` |
| `sources`                | The tools whose data the answer uses                                                                      |

It works without any setup: our own code then writes the answers from the same facts. To let Gemini write them, create a key in [Google AI Studio](https://aistudio.google.com), set `GEMINI_API_KEY` in `.env`, and restart `npm run dev`.

**What Google gets:** the question as it was typed, and the facts about the order without ids, addresses, coordinates, notes and names of persons. In the free tier, Google uses this content for its products, and people may read it. So nobody should type personal data into a question. For users in the EU, the UK and Switzerland, Google's terms require the paid tier.

**Limits:** the free tier allows 15 requests per minute and 500 per day for the whole project, and a question needs 2 or 3. Above that, our own answers take over. The check of an answer finds a wrong status, wrong minutes, and a wrong "late" or "on time". It does not find a wrong reason in other words; `delay.reason_code` is still right then.

**Evaluation with the real model:** on 2026-12-27, `gemini-3.5-flash-lite` answered 32 questions, each asked once. **28 of 32 passed (87.5 %)**, which misses our target of 90 %. No answer named a wrong status. Three failures were questions that Gemini did not answer (twice a 503 of Google, once more than 8 seconds), so our own code answered them correctly. The fourth was a true sentence, "Your order has not been delivered", which the pattern of the scenario forbids. The median time was 3.3 seconds. An earlier run on the same day, before the last change of the prompt, passed 30 of 32.

`npm run evaluate:support` repeats it with your key. It asks each scenario 3 times, which takes about 26 minutes and about 210 requests.

Rules in our code, not the model, decide why an order is late. The worker checks all active orders every 30 seconds. An admin sees the late orders with their reasons in `GET /api/admin/delays`.

## Other ways to get a token

- **Own account:** `POST /api/auth/register` creates a customer and returns a token.
- **Admin:** set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`, stop `npm run dev` and run `npm run db:migrate`. Then log in with `POST /api/auth/login`. An admin creates users of any role with `POST /api/admin/users`.
