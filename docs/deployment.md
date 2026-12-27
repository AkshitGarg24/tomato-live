# Deployment (Railway)

How to deploy Tomato Live on Railway step by step, and how to check it. Decision D30 in the master plan. Railway's limits, prices and menu names were read from its documentation on 2026-12-24.

**Live URL:** <https://api-production-30caa016.up.railway.app> (first deploy: 2026-12-24)

**Contents**
- [How it fits together](#how-it-fits-together)
- [Railway words used here](#railway-words-used-here)
- [Where every value goes](#where-every-value-goes)
- First deploy: [Step 1 Account](#step-1-account-and-project) · [2 Secrets](#step-2-generate-the-three-secrets) · [3 Postgres](#step-3-postgres) · [4 Redis](#step-4-redis) · [5 Shared variables](#step-5-shared-variables) · [6 `api`](#step-6-api) · [7 `worker`](#step-7-worker) · [8 Live checks](#step-8-live-checks)
- [Problems](#problems)
- [Later: new versions, live database, plan upgrade, uptime monitor](#later)

## How it fits together

One Railway project in Singapore, with four services:

| Service | Runs | Reachable from the internet |
|---|---|---|
| `Postgres` | Docker image `postgres:16-bookworm` | No |
| `Redis` | Docker image `redis:7-bookworm` | No |
| `api` | This repository's `Dockerfile` | Yes, over HTTPS |
| `worker` | This repository's `Dockerfile` | No |

The order of the steps matters: the pre-deploy command, `api` and `worker` all fail if the databases do not exist yet.

## Railway words used here

| Word | Meaning |
|---|---|
| Project canvas | The page that opens when you click a project. Each service is a box on it |
| Service | One running program. **Click its box** to open a panel with the tabs **Deployments**, **Variables** and **Settings** |
| Variables tab | Settings passed to **this one service**. This is where passwords go |
| Project settings | The **Settings** button at the **top right of the canvas**. Not the same as the Settings tab of a service |
| Shared variable | A value stored once in the project settings and used by several services |
| Volume | A disk that keeps its files when a service restarts |
| Pre-deploy command | A command that Railway runs in a separate container after the build and before the new version starts. Ours creates or updates the tables, and creates the first admin |
| Staged changes | Railway collects your changes and shows their number in a banner on the canvas. They take effect only after you click **Deploy** in the banner. **Details** shows them |
| `${{Name.VARIABLE}}` | "Use the value of `VARIABLE` from the service `Name`". Type it exactly like this; Railway fills in the value |

Some field names below are marked with *: Railway's documentation does not give their exact name, so the dashboard may use slightly different words.

## Where every value goes

`<secret 1>` to `<secret 3>` are the values that you generate in step 2.

| Variable | Value | Enter it in | Step |
|---|---|---|---|
| `POSTGRES_PASSWORD` | `<secret 1>` | `Postgres` service → **Variables** | 3 |
| `REDIS_PASSWORD` | `<secret 2>` | `Redis` service → **Variables** | 4 |
| `JWT_SECRET` | `<secret 3>` | **Project settings** → **Shared Variables** | 5 |
| `WEBHOOK_SECRET` | `whsec_aiopen_r2_test` | **Project settings** → **Shared Variables** | 5 |
| `NODE_ENV` | `production` | **Project settings** → **Shared Variables** | 5 |
| `EVAL_HOOKS_ENABLED` | `true` | **Project settings** → **Shared Variables** | 5 |
| `PROCESS_ROLE` | `api` or `worker` | `api` and `worker` services → **Variables** | 6, 7 |
| `PORT` | `3000` | `api` service → **Variables** | 6 |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | your choice | `api` service → **Variables**, not `worker` | 6 |
| `GEMINI_API_KEY` | your key from Google AI Studio (free tier) | `api` service → **Variables**, not `worker` | 6 |

You enter each secret **once**. `api` and `worker` receive the passwords through references such as `${{Postgres.DATABASE_URL}}`, so you never type a database password into them.

---

## Step 1: Account and project

1. Log out of any other GitHub account in the browser, and log in with the **personal** one.
2. Open <https://railway.com> and log in with GitHub.
3. When GitHub asks which repositories Railway may access, choose **Only select repositories*** and select `tomato-live`. This question may appear only in step 6, when you connect the repository.
4. Look at the type of trial. **A "Limited Trial" is fine for this deploy.**
   - It restricts connections from our app to other servers on the internet. Only the AI support needs one, to reach Gemini. Without it, our own code writes the answers.
   - Open <https://railway.com/verify> once to try to get the full trial. It is free and automatic, and depends on the GitHub account.
   - If it stays limited, continue. Upgrading to Hobby also removes the restriction.
5. Open the account settings and set the **preferred region*** to Singapore, also shown as "Southeast Asia". New services then start there.
6. Open the dashboard → **New Project** → **Empty project**. The project canvas opens.
7. Click **Settings** at the top right of the canvas → **General**, and change the name to `tomato-live`.

**Result:** an empty canvas in a project named `tomato-live`.

## Step 2: Generate the three secrets

In a terminal on your computer, run this command **three times**:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Each run prints one line of 64 letters and digits. Save them in a password manager under these names:

| Run | Save as | Used in |
|---|---|---|
| 1 | `POSTGRES_PASSWORD` | Step 3 |
| 2 | `REDIS_PASSWORD` | Step 4 |
| 3 | `JWT_SECRET` | Step 5 |

- Use a different value for each.
- Never put them in a file of this repository, in `.env.example`, in a commit or in a chat.
- `WEBHOOK_SECRET` is not generated. The competition brief publishes its value, and the judges need exactly that one.

**Result:** three saved values. Nothing has been entered in Railway yet.

## Step 3: Postgres

**3a. Create the service**
1. On the canvas, click **Add a Service**, or **New** at the top right → **Docker Image**.
2. In **Image name**, type `postgres:16-bookworm` and press Enter. Do not choose **Database**: that installs another version.
3. A new box appears. If it starts now and fails, ignore that: its settings are still missing.

**3b. Name it `Postgres`**
1. Click the box → **Settings** tab, and change the service name* to `Postgres`, with a capital P.

The name must be exact, because step 6 uses it in `${{Postgres.DATABASE_URL}}`.

**3c. Add the disk**
1. Right-click an empty place on the canvas and choose the option to create a **volume**. The same option is in the command menu (`Cmd + K`, on Windows `Ctrl + K`).
2. Select the service `Postgres`.
3. Mount path: `/var/lib/postgresql/data`

**3d. Add the variables**
1. Click the `Postgres` box → **Variables** tab → **RAW Editor**.
2. Paste this, and replace `<secret 1>` with your `POSTGRES_PASSWORD`, without the `<` and `>`:

```text
POSTGRES_USER=tomato
POSTGRES_DB=tomato
POSTGRES_PASSWORD=<secret 1>
PGDATA=/var/lib/postgresql/data/pgdata
DATABASE_URL=postgres://${{POSTGRES_USER}}:${{POSTGRES_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:5432/${{POSTGRES_DB}}
```

3. Do not change anything else. The `${{...}}` parts stay as they are, also in the last line: do not type the password there.
4. Save.

`PGDATA` is a folder inside the disk. Postgres refuses to start in a folder that is not empty, and a new disk can already contain a folder named `lost+found`.

**3e. Check and deploy**
1. **Settings** tab: the region is Singapore. Do not add a public domain or **Public Access**.
2. Click **Deploy** in the banner on the canvas.
3. Click the `Postgres` box → **Deployments** tab → the newest deployment, to see its log.

**Result:** the log contains `database system is ready to accept connections`, and the service keeps running.

## Step 4: Redis

**4a. Create the service**
1. **New** → **Docker Image** → `redis:7-bookworm` → Enter. Do not use Railway's Redis template: it installs Redis 8, and Redis 7 cannot read its data files.

**4b. Name it `Redis`**
1. Click the box → **Settings** tab → change the service name* to `Redis`, with a capital R.

**4c. Add the disk**
1. Create a volume as in step 3c, and select the service `Redis`.
2. Mount path: `/data`

**4d. Add the variables**
1. Click the `Redis` box → **Variables** tab → **RAW Editor**.
2. Paste this, and replace only `<secret 2>` with your `REDIS_PASSWORD`:

```text
REDIS_PASSWORD=<secret 2>
REDIS_URL=redis://default:${{REDIS_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:6379
```

**4e. Set the start command**
1. **Settings** tab → **Custom Start Command**.
2. Paste this line **unchanged**. `$REDIS_PASSWORD` stays as it is: it is filled in when Redis starts.

```text
/bin/sh -c 'exec docker-entrypoint.sh redis-server --requirepass "$REDIS_PASSWORD" --maxmemory 400mb --maxmemory-policy noeviction --appendonly yes --dir /data'
```

| Part | Why |
|---|---|
| `/bin/sh -c` | `$REDIS_PASSWORD` is filled in only inside a shell |
| `exec docker-entrypoint.sh` | The image's own start script: Redis runs without root rights and receives `SIGTERM` |
| `--maxmemory 400mb` | Redis counts as full at 400 MB. Without a limit it would grow until the container is killed (1 GB on the trial). The rest is spare memory for rewriting the data file |
| `--maxmemory-policy noeviction` | A full Redis refuses new data instead of deleting queued jobs |
| `--appendonly yes` | Every change is written to a file. A crash loses about 1 s of data at most |

**4f. Check and deploy**
1. **Settings** tab: the region is Singapore. No public domain, no **Public Access**.
2. Click **Deploy** in the banner.

**Result:** the log contains `Ready to accept connections`, and the service keeps running.

## Step 5: Shared variables

These four values must be the same in `api` and `worker`, so they are stored once.

1. Click **Settings** at the **top right of the canvas**. This is the project's settings page, not the Settings tab of a service.
2. Open **Shared Variables** and choose the environment `production`.
3. Add these one by one: enter the name and the value, then click **Add**.

| Name | Value |
|---|---|
| `NODE_ENV` | `production` |
| `EVAL_HOOKS_ENABLED` | `true` |
| `WEBHOOK_SECRET` | `whsec_aiopen_r2_test` |
| `JWT_SECRET` | your `<secret 3>` |

Do not add quotes or spaces. You do not need the **Share** button here, because steps 6 and 7 add references to these values.

**Result:** the list shows four shared variables. No service uses them yet.

## Step 6: `api`

**6a. Create the service**
1. Back on the canvas: **New** → **GitHub Repo*** → select `tomato-live`.
2. If the repository is not in the list, open the GitHub settings of the Railway app from there, and give it access to `tomato-live` only.
3. If you can choose between **Deploy Now** and **Add variables**, choose **Add variables**. If it deploys anyway and fails with `Invalid configuration`, ignore that for now.
4. **Settings** tab: change the service name* to `api`, in small letters.

**6b. Add the variables**
1. **Variables** tab → **RAW Editor**.
2. Paste this **unchanged**. There is nothing to replace:

```text
PROCESS_ROLE=api
PORT=3000
NODE_ENV=${{shared.NODE_ENV}}
EVAL_HOOKS_ENABLED=${{shared.EVAL_HOOKS_ENABLED}}
WEBHOOK_SECRET=${{shared.WEBHOOK_SECRET}}
JWT_SECRET=${{shared.JWT_SECRET}}
DATABASE_URL=${{Postgres.DATABASE_URL}}
REDIS_URL=${{Redis.REDIS_URL}}
```

3. Add two more variables for the first admin. The pre-deploy command creates this account if it does not exist yet (D37):

| Name | Value |
|---|---|
| `ADMIN_EMAIL` | Your email address. It must not belong to a user who is already registered in the app |
| `ADMIN_PASSWORD` | A new password of 8 to 128 characters, from your password manager. Use only letters and digits, so that Railway changes nothing in it |

Set both or neither, and only on `api`. Never put them in the repository or in a chat. To add them to a service that already runs: add them in the same place, then click **Deploy** in the banner.

4. Add the key for the AI support. This step is optional: without the key, every question still gets an answer, written by our own code.

| Name | Value |
|---|---|
| `GEMINI_API_KEY` | A key of your **personal** Google account from <https://aistudio.google.com>, in a project without billing. Its free limits then cannot cost money |

Only `api` answers questions, so `worker` does not need the key. The laptop and the live server share the limits if they use keys of the same Google project.

**6c. Change the settings**

All of these are in the **Settings** tab of `api`. Scroll through the whole page.

| Setting | Value | Why |
|---|---|---|
| Branch* | `main` | Only tested code is deployed |
| **Wait for CI** | on | Railway deploys only after the tests on GitHub have passed |
| Region* | Singapore | Same place as the databases |
| Custom Start Command | leave empty | The `Dockerfile` contains it |
| Pre-deploy command* | `node apps/api/dist/migrate.js` | Creates or updates the tables before the new version starts (D36) |
| **Pre-Deploy Timeout** | `300` seconds | A stuck migration fails the deploy instead of blocking it. The field appears only after the command is entered |
| Healthcheck path* | `/health/live` | The new version gets traffic only after this returns 200 |
| **Serverless** (under Deploy) | off | The app must never sleep |
| Restart policy* | On Failure, 10 | "Always" needs a paid plan |
| Draining time* | 30 seconds | Time to finish open requests during a deploy. The default is 0 |

- **Draining time not found?** Add the variable `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30` in the **Variables** tab instead.
- **"Wait for CI" not found?** Check that the service is connected to the branch `main`. If it is still missing, stop and decide before continuing.

**6d. Deploy**
1. Click **Deploy** in the banner. The first build takes a few minutes.
2. Open **Deployments** → the newest deployment. **Build Logs** shows how the image is built. The deploy log shows the running app.

**6e. Create the public address**
1. **Settings** tab → **Networking** → **Public Networking** → **Generate Domain**.
2. If it asks for a port, enter `3000`. To check it later, click the edit icon next to the domain.
3. Copy the address, such as `https://something.up.railway.app`. This is the live URL.

**Result:** the log of the pre-deploy command contains `Migrations applied` and `First admin created`, the deploy log contains `Connected to Postgres`, `Connected to Redis` and `Process started`, and `<live URL>/health/ready` shows `"status":"ok"` in the browser.

## Step 7: `worker`

1. **New** → **GitHub Repo*** → `tomato-live` again. It is the same repository; only the settings differ.
2. **Settings** tab: change the service name* to `worker`.
3. **Variables** tab → **RAW Editor**. Paste this **unchanged**:

```text
PROCESS_ROLE=worker
NODE_ENV=${{shared.NODE_ENV}}
EVAL_HOOKS_ENABLED=${{shared.EVAL_HOOKS_ENABLED}}
WEBHOOK_SECRET=${{shared.WEBHOOK_SECRET}}
JWT_SECRET=${{shared.JWT_SECRET}}
DATABASE_URL=${{Postgres.DATABASE_URL}}
REDIS_URL=${{Redis.REDIS_URL}}
```

4. **Settings** tab: the same values as in step 6c, with one difference: leave the **healthcheck path empty**. The worker has no web server, so a health check would always fail. The pre-deploy command is the same: whichever service comes first migrates, and the other one waits and finds nothing to do.
5. Do **not** generate a domain.
6. Click **Deploy** in the banner.

**Result:** the deploy log contains `Process started` with `"role":"worker"`, and the service keeps running.

## Step 8: Live checks

In a terminal in this repository:

```bash
npm run smoke -- https://api-production-30caa016.up.railway.app
```

It must print nine lines that start with `ok`. Each run leaves a rider, a restaurant, a customer and two orders in the live database, at a random place in an empty part of the Atlantic. One order is delivered, and the check follows it through its tracking stream: every event must arrive within 5 s, before the next step starts. So it also proves that Railway does not hold events back. The other is paid and then cancelled, and the worker refunds it within an hour.

The check also asks the AI support twice about the delivered order, and prints two lines such as `info    AI support, PICKED_UP: llm`. `fallback` is no failure; the reason is next to it. Both questions together use about 4 to 6 of the 500 free requests per day. Then check by hand:

| Check | Where |
|---|---|
| [ ] `EVAL_HOOKS_ENABLED` is `true` and `WEBHOOK_SECRET` is `whsec_aiopen_r2_test` | `api` → **Variables**, and `worker` → **Variables** |
| [ ] The `Process started` line has the right `role`, `eval_hooks_enabled: true` and `webhook_secret_sha256: 3842e289` | Deploy log of `api`, and of `worker` |
| [ ] Postgres is version 16. Redis is version 7 with `maxmemory_policy: noeviction` | Deploy log of `api`, lines `Connected to ...` |
| [ ] The migration ended with `Migrations applied` or `Database is up to date` | Log of the pre-deploy command of `api`, and of `worker` |
| [ ] The 12 tables exist | [Look at the live database](#look-at-the-live-database) |
| [ ] `worker` is still running after 5 minutes | Canvas |
| [ ] `/docs` opens | Chrome: `<live URL>/docs` |
| [ ] The admin can log in: `POST /api/auth/login` returns 200. Then click **Authorize**, paste the `token` from the response, and `GET /api/auth/me` shows the role `admin` | Chrome: `<live URL>/docs` |
| [ ] The eval hook creates 220 actors at once: status 201 | The command below |
| [ ] `npm run sign-webhook` exits without `FAILED` for an unpaid order, without an option and with `--forge`, `--stale` and `--replay`. Cancel the order afterwards | Terminal; the [API guide](api-guide.md#try-the-api) shows how to create an order |
| [ ] A customer pays their own order with `POST /api/mock-provider/pay`: 200 with `"result": "processed"`, and a second click gets `409 DUPLICATE_EVENT`. Cancel the order afterwards | Chrome: `<live URL>/docs`, with the token of the customer |
| [ ] A rider goes offline: create a rider with `POST /api/eval/actors` and send one location with `POST /api/riders/{id}/location` (202). 60 to about 65 s later, the line `riders.offline` has the id of this rider. Not right after the command for 220 actors, because the line names at most 20 riders | Chrome: `<live URL>/docs`, with the token of the rider. Then the deploy log of `worker` |
| [ ] An offer moves to the next rider: create two riders, a restaurant and a customer with `POST /api/eval/actors`, and bring a paid order to READY, as in the [API guide](api-guide.md#try-the-api). Send a location of both riders first. One of them has the offer in `GET /api/riders/{id}/offers`. Do not answer it. About 15 s after READY, send the location of the other rider again, because riders go offline 60 s after their last location. After 30 s the other one has the offer, and an accept of the first one gets `409 OFFER_EXPIRED`. Accept as the second rider, then PICKED_UP and DELIVERED | Terminal or Chrome: `<live URL>/docs` |
| [ ] The same check left the lines `offer.created` (twice) and `offer.expired`, and there is no line `job.failed` | Deploy log of `worker` |
| [ ] `dispatch_time_to_assign_seconds_count` is above 0, and `dispatch_offers` and `queue_jobs` show numbers, not `NaN`. The first one starts at 0 with every deploy | `<live URL>/metrics` |
| [ ] `riders_overdue` is 0: the worker takes silent riders offline | `<live URL>/metrics` |
| [ ] A stream stays open: open the stream of an order that is not delivered, with the `curl -N` command of the [API guide](api-guide.md#try-the-api) and the live URL. `: ping` appears every 15 s. Leave it open for more than 15 minutes, which is the limit of Railway for one request, and note what happens. Then open it again with `-H "Last-Event-ID: <last id>"`. The order is cancelled 15 minutes after it was created if it is not paid, and 30 minutes after READY without a rider, so pay it and leave it ACCEPTED | Terminal |
| [ ] `sse_connections` is 1 while this stream is open, and 0 after you have closed it, unless other streams are open | `<live URL>/metrics` |
| [ ] A deploy ends an open stream without the event `end`, and opening it again works. Do it together with the check of the clean shutdown below | Terminal |
| [ ] Without `GEMINI_API_KEY`, the smoke check prints `fallback (NO_API_KEY)` twice. With the key, it prints `llm` twice: Railway reaches Google | Terminal |
| [ ] A late order gets its reason: create an order and do not pay it. After about 5 to 6 minutes, its stream sends the event `delay` with `PAYMENT_PENDING`. The order is then in `GET /api/admin/delays`, which needs the token of the admin | Terminal, and Chrome: `<live URL>/docs` |
| [ ] `support_answers_total` counts the questions by `mode` and `fallback_reason`. It starts again with every deploy | `<live URL>/metrics` |
| [ ] No line `job.register_failed` | Deploy log of `worker` |
| [ ] No secrets in the log: `eyJ`, the start of every access token, is not found, and neither are the admin password and the start of the Gemini key | Logs of `api`, including its pre-deploy command |
| [ ] Clean shutdown: the old version logs `Shutting down`, and not `Shutdown took longer` | `api` → **Deployments** → three dots → **Redeploy**. Then open the log of the **previous** deployment, or search in **Observability** at the top of the project |

The command for the 220 actors. It prints the status and the time in seconds, but not the response, because that contains tokens:

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' -X POST https://api-production-30caa016.up.railway.app/api/eval/actors -H 'Content-Type: application/json' -d '{"riders": 100, "restaurants": 20, "customers": 100, "near": {"lat": 0, "lng": 0}}'
```

Write down the day the trial ends: ____

After every later deploy, the smoke check alone is enough. Repeat the whole table after a change of variables or plan.

`METRICS_TOKEN` is not set on purpose: `/metrics` is public and contains no secret data. `GEMINI_MODEL` is not set either, so the default model is used. All other variables in `.env.example` keep their default values.

---

## Problems

Look at the log of the pre-deploy command of the failing service first, then at its deploy log. The pre-deploy command checks all settings and connects to Postgres, so those errors appear there and the app does not start.

| What you see | Cause and solution |
|---|---|
| `Invalid configuration:` and a list | The listed variables are missing or wrong in this service's **Variables** tab. If a shared one is listed, check its name in step 5 |
| `ADMIN_EMAIL belongs to a user who is not an admin` | Someone registered with this email. Set another `ADMIN_EMAIL`: an existing account is never promoted |
| The admin password was changed in Railway, but only the old one works | An existing admin is left unchanged. If the old password is lost, set another `ADMIN_EMAIL` together with a new password: this creates a second admin |
| `Cannot connect to Postgres (DATABASE_URL)` | `Postgres` is not running, or its name is not exactly `Postgres` |
| `Cannot connect to Redis (REDIS_URL)` | `Redis` is not running, or its name is not exactly `Redis` |
| `Cannot register the job <name> (REDIS_URL)` | Only `worker`. The name is one of its repeating jobs, such as `offline-riders` or `stuck-orders`. The first connection to Redis worked, but the one for background jobs did not. The reason is at the end of the line. Check that `Redis` is still running, then redeploy `worker` |
| `riders_overdue` in `/metrics` stays above 0 | Nobody takes silent riders offline. Check that `worker` is running, and look for `job.failed` and `job.register_failed` in its log. Silent riders are still not found by the search for nearby riders |
| Both databases run and have the right names, but the connection still fails | The Limited Trial might block it. Stop, and decide about the upgrade to Hobby |
| `Migration failed: waited longer than 60000 ms for a lock` | Another migration or a long transaction is still running. Wait until it has ended, then redeploy |
| `Migration failed:` and another reason | The SQL does not fit the live data. Nothing was changed, because all migrations run in one transaction. Correct **the failing migration itself** in a new commit: a new migration after it would not help, because the failing one runs first again. This is allowed only because it was never applied to the live database. A local database that already applied the old file does not notice the change; recreate it with `docker compose down --volumes` (deletes all local data), `docker compose up -d --wait` and `npm run db:migrate` |
| `Migrations older than the newest applied one would be skipped` | Two branches each added a migration, and the newer one was applied first. In `apps/api/src/database/migrations`, delete the named migration: its `.sql` file, its snapshot in `meta/` and its entry in `meta/_journal.json`. Then run `npm run db:generate -- --name <name>`. This is allowed only because the named migration was never applied to the live database |
| `Pre-deploy command timed out` | A migration took longer than 300 s. Find out why before you raise the limit |
| Postgres: `directory ... exists but is not empty` | `PGDATA` is missing (step 3d) |
| Postgres: `password authentication failed` | `POSTGRES_PASSWORD` was changed after the first start. Postgres reads it only when it creates the database. **While there is no important data:** open the volume's settings → **Wipe Volume** (deletes everything in it), and Postgres starts again with the new password |
| Redis: `Can't handle RDB format version` | The disk contains data from Redis 8. While there is no important data, use **Wipe Volume** |
| The health check fails, but the log contains `Process started` | `PORT` is not `3000`, or the path is not `/health/live`. For `worker`: remove the health check |
| The browser shows an error page from Railway | The domain uses another port. Set it to `3000` (step 6e) |
| A change has no effect | It is still staged. Click **Deploy** in the banner |
| The deploy is waiting or was skipped | The tests on GitHub are still running or have failed |
| Smoke check: `Send a forged webhook` fails with `SIGNATURE_EXPIRED` | The clock of your computer or of the server is wrong by more than 5 minutes |
| Smoke check: `Pay the order` fails with `INVALID_SIGNATURE` | The secrets differ. `WEBHOOK_SECRET` of `api` must be the value of step 8. If your own shell sets `WEBHOOK_SECRET`, the smoke check uses that value |
| Smoke check: `Wait for the offer` fails with `no offer within 10 s` | Usually `worker` is not running, or it cannot reach Redis. Look for `job.failed` in its log. If `queue_jobs{queue="dispatch",state="waiting"}` in `/metrics` stays above 0, nobody takes the jobs. The order of the check is cancelled after 30 minutes, once a worker runs |
| Smoke check: `Wait for the event ...` fails with `nothing within 5 s` | The event was not sent, or something between the server and you holds it back. Open the stream with `curl -N` and change the status of the order. If the event comes only after about 30 s, the messages through Redis are missing: look for `order.publish_failed` and `redis.listener_lost` in the log of `api`. For a missing event, also look for `tracking.read_failed` |
| Every answer of the AI support has `fallback_reason: "NO_API_KEY"` | `GEMINI_API_KEY` is missing on `api`, or the change is still staged |
| Answers of the AI support have `fallback_reason: "LLM_ERROR"` | They are still correct, because our own code writes them. Look for `support.llm_failed` in the log of `api`. `error_status` 429: the free limit is reached; it ends by itself. 503: Google is overloaded. 400, 401 or 403: the key is wrong. 404: `GEMINI_MODEL` is wrong |
| The same, but every answer takes about 8 s and the log line has no `error_status` | Gemini does not answer in time, or Railway blocks the connection. If it never works, the Limited Trial is the likely cause: [upgrade to Hobby](#upgrade-to-hobby). Until then, remove `GEMINI_API_KEY`, and the answers are fast again |
| Smoke check: `Ask about the order ...` fails | `wrong status` is a mistake in the code, because the status never comes from the model. `got 503`: Postgres is busy or not reachable |
| `dispatch_offers` or `queue_jobs` is `NaN` | Postgres (`dispatch_offers`) or Redis (`queue_jobs`) did not answer within 5 s. Check `/health/ready` |
| Everything stopped at once | The trial ended or the credit is spent. Upgrade to Hobby |

## Later

### New versions

After a push to `main`, nothing needs to be done in Railway:

1. GitHub Actions runs `ci.yml`. Railway waits, and skips the deploy if it fails.
2. Railway builds `api` and `worker` from the same commit.
3. The pre-deploy command of each service applies the missing migrations; on `api`, it also creates the first admin if it is missing. If it fails, the new version does not start. Railway does not document whether the old version keeps running then, and we have not tested it. After such a failure, run the smoke check at once.
4. Railway starts the new versions. The app exits if Postgres or Redis is not reachable.
5. `api` receives traffic only after `/health/live` returns 200.
6. The old version gets `SIGTERM`, closes the tracking streams, whose clients then connect again, finishes its other open requests and exits. It has 30 s; the app itself stops after at most 15 s.

Between steps 3 and 6 the old version runs on the new tables. Migrations therefore only add things; removing or renaming takes two deploys. Deploying an older version again is possible, but it does not undo migrations.

### Look at the live database

Postgres is not reachable from the internet. `railway ssh` opens a shell inside its container. These steps come from Railway's documentation and have not been tried yet.

1. Install Railway's command line tool from the public npm registry: `npm install -g @railway/cli --allow-scripts=@railway/cli --registry=https://registry.npmjs.org/`. The package downloads the program in an install script, which npm blocks without `--allow-scripts`.
2. `railway login`, with the **personal** account.
3. On the canvas, right-click `Postgres` → **Copy SSH Command**, and run it in a terminal. The first time, it asks to register an SSH key.
4. In the container: `psql -U tomato -d tomato -c '\dt'` lists the tables.

Only read data this way. Tables are changed by migrations.

### Upgrade to Hobby

| | Trial (now) | Hobby (from judging) |
|---|---|---|
| Price | Free, $5 credit once | $5 a month, includes $5 of usage |
| Ends | After 30 days **or** when the credit is spent. **All services stop** | When cancelled |
| Restart policy | "On Failure", at most 10 restarts | "Always" |

Check the usage once a week at <https://railway.com/workspace/usage>. **Upgrade at the first of these:**
1. before the final load test and judging;
2. 5 days before the trial ends;
3. when less than $1.50 of credit is left.

After the upgrade:
1. In the **Settings** tab of all four services, set the restart policy to "Always". Click **Deploy** in the banner.
2. On the usage page, click **Set Usage Limits** and set **Custom email alert** to $10 for compute usage. Leave **Hard limit** for compute usage empty, because it would stop the services.
3. Repeat step 8.

Cancel only after the results are known: cancelling stops all services. Trial data is deleted 30 days after the trial ends.

### Uptime monitor

Railway checks only `/health/live`, so it does **not** notice a Postgres or Redis outage. This is intended: Railway restarts a service whose check fails, and restarting the app does not repair a database.

An external uptime monitor must therefore call `https://<live URL>/health/ready` and alert on **any response other than 200**. It is switched on for judging (master plan §29).
