# Deployment (Railway)

How Tomato Live is deployed, and how to check it. Decision D30 in the master plan. Railway's limits and prices were read on 2026-12-24.

**Live URL:** not deployed yet

## Overview

One Railway project in Singapore, with four services:

| Service | Source | Reachable from the internet |
|---|---|---|
| `Postgres` | Docker image `postgres:16-bookworm` | No |
| `Redis` | Docker image `redis:7-bookworm` | No |
| `api` | This repository's `Dockerfile` | Yes, over HTTPS |
| `worker` | This repository's `Dockerfile` | No |

The database images are the ones used in `docker-compose.yml` and in the tests. Railway builds `api` and `worker` separately, but from the same commit and the same `Dockerfile`.

What happens after a push to `main`:

1. GitHub Actions runs `ci.yml`. Railway waits, and skips the deploy if it fails.
2. Railway builds the image and starts the new version. The app exits if Postgres or Redis is not reachable.
3. `api` receives traffic only after `/health/live` returns 200.
4. The old version gets `SIGTERM`, finishes its open requests and exits. It has 30 s; the app itself stops after at most 15 s.

## Railway plan

| | Trial (now) | Hobby (from judging) |
|---|---|---|
| Price | Free, $5 credit once | $5 a month, includes $5 of usage |
| Ends | After 30 days **or** when the credit is spent. **All services stop** | When cancelled |
| Restart policy | "On Failure", at most 10 restarts | "Always" |

**Upgrade to Hobby at the first of these:**
1. before the final load test and judging;
2. 5 days before the trial ends;
3. when less than $1.50 of credit is left.

After the upgrade:
- Set the restart policy of all four services to "Always".
- Set a usage **email alert** at $10. Set **no hard limit**, because it would stop the services.
- Run the live checks again.

Cancel only after the results are known: cancelling stops all services. Trial data is deleted 30 days after the trial ends.

**Trial ends on:** fill in · **Credit left:** check weekly in Railway's usage page

## First setup

### 1. Account and project

1. Log in to Railway with the **personal** GitHub account. Check that the browser is not logged in to GitHub with another account.
2. When Railway asks for access to repositories, choose **only** `tomato-live`.
3. Check that the account has the full trial. A "Limited Trial" restricts outgoing connections, which the AI support feature needs later. It can be verified at `railway.com/verify`.
4. Set the preferred region to Singapore (Southeast Asia) in the account settings.
5. Create an empty project named `tomato-live`.

### 2. Secrets

Three values are secret: `POSTGRES_PASSWORD`, `REDIS_PASSWORD` and `JWT_SECRET`. Run this once for **each** of them:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Type each value directly into Railway. Do not commit it, send it in a chat or reuse it elsewhere. The values contain only letters and digits, so they are safe inside a URL.

`WEBHOOK_SECRET` is not secret: the competition brief publishes it.

Railway collects changes and applies them only when you press **Deploy**. For each database below, enter **all** settings first and then deploy.

### 3. Postgres

1. Add a service from the Docker image `postgres:16-bookworm`. Name it exactly `Postgres`, because other variables use this name.
2. Add a volume with the mount path `/var/lib/postgresql/data`.
3. Add the variables:

```text
POSTGRES_USER=tomato
POSTGRES_DB=tomato
POSTGRES_PASSWORD=<generated>
PGDATA=/var/lib/postgresql/data/pgdata
DATABASE_URL=postgres://${{POSTGRES_USER}}:${{POSTGRES_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:5432/${{POSTGRES_DB}}
```

`PGDATA` is a folder inside the volume, because Postgres refuses to start in a folder that is not empty, and a new disk can already contain `lost+found`.

4. Check that the region is Singapore. Do not add public access.
5. Deploy. The log must end with `database system is ready to accept connections`.

### 4. Redis

1. Add a service from the Docker image `redis:7-bookworm`. Name it exactly `Redis`. Do not use Railway's Redis template: it installs Redis 8, and Redis 7 cannot read its data files.
2. Add a volume with the mount path `/data`.
3. Add the variables:

```text
REDIS_PASSWORD=<generated>
REDIS_URL=redis://default:${{REDIS_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:6379
```

4. Set the custom start command:

```text
/bin/sh -c 'exec docker-entrypoint.sh redis-server --requirepass "$REDIS_PASSWORD" --maxmemory 400mb --maxmemory-policy noeviction --appendonly yes --dir /data'
```

| Part | Why |
|---|---|
| `/bin/sh -c` | Railway replaces `$REDIS_PASSWORD` only inside a shell |
| `exec docker-entrypoint.sh` | The image's own start script: Redis runs without root rights and receives `SIGTERM` |
| `--maxmemory 400mb` | Redis counts as full at 400 MB. Without a limit it would grow until the container is killed (1 GB on the trial). The rest is spare memory for rewriting the data file |
| `--maxmemory-policy noeviction` | A full Redis refuses new data instead of deleting queued jobs |
| `--appendonly yes` | Every change is written to a file. A crash loses about 1 s of data at most |

5. Check that the region is Singapore. Do not add public access.
6. Deploy. The log must contain `Ready to accept connections`.

### 5. Shared variables

In the project settings, add these shared variables, without quotes or spaces:

```text
NODE_ENV=production
EVAL_HOOKS_ENABLED=true
WEBHOOK_SECRET=whsec_aiopen_r2_test
JWT_SECRET=<generated>
```

They are shared so that `api` and `worker` always have the same values.

### 6. `api` and `worker`

Add two services from the GitHub repository `tomato-live`, branch `main`. Name them `api` and `worker`.

Variables for both. A shared variable reaches a service only through a reference like these:

```text
NODE_ENV=${{shared.NODE_ENV}}
EVAL_HOOKS_ENABLED=${{shared.EVAL_HOOKS_ENABLED}}
WEBHOOK_SECRET=${{shared.WEBHOOK_SECRET}}
JWT_SECRET=${{shared.JWT_SECRET}}
DATABASE_URL=${{Postgres.DATABASE_URL}}
REDIS_URL=${{Redis.REDIS_URL}}
```

Settings:

| Setting | `api` | `worker` |
|---|---|---|
| `PROCESS_ROLE` (variable) | `api` | `worker` |
| `PORT` (variable) | `3000` | not set |
| Region | Singapore | Singapore |
| Wait for CI | on | on |
| Health check path | `/health/live` | none (it has no HTTP server) |
| Draining time | 30 s | 30 s |
| Serverless | off | off |
| Restart policy | "On Failure", 10 | "On Failure", 10 |
| Public domain | generate one, target port 3000 | none |

- **If "Wait for CI" or the draining time is not available on the trial, stop** and decide before continuing.
- The draining time is 0 s by default, which would end open requests during every deploy.
- If the draining time is not in the settings, set the variable `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30` instead.
- All other variables in `.env.example` keep their default values. `METRICS_TOKEN` is not set on purpose: `/metrics` is public and contains no secret data.

## Live checks

After every deploy:

```bash
npm run smoke -- https://<live URL>
```

After the first deploy, and after a change of variables or plan:

- [ ] The smoke check passes.
- [ ] The Variables tab of **both** `api` and `worker` shows `EVAL_HOOKS_ENABLED=true` and `WEBHOOK_SECRET=whsec_aiopen_r2_test`.
- [ ] The log of **both** services has a `Process started` line with the right `role`, `eval_hooks_enabled: true` and `webhook_secret_sha256: 3842e289`.
- [ ] The log of `api` shows Postgres 16, and Redis 7 with `maxmemory_policy: noeviction`.
- [ ] `worker` is still running after a few minutes.
- [ ] After a redeploy, the log of the old version shows `Shutting down` and no `Shutdown took longer` message.
- [ ] `/docs` opens in Chrome.

## Uptime monitor

Railway checks only `/health/live`, so it does **not** notice a Postgres or Redis outage. This is intended: Railway restarts a service whose check fails, and restarting the app does not repair a database.

An external uptime monitor must therefore call `https://<live URL>/health/ready` and alert on **any response other than 200**. It is switched on for judging (master plan §29).

## Problems

| What you see | Likely cause |
|---|---|
| `Invalid configuration:` and a list | The named variables are missing or wrong |
| `Cannot connect to Postgres (DATABASE_URL)` or `Cannot connect to Redis (REDIS_URL)` | The database is not running, or a service is not named exactly `Postgres` or `Redis` |
| Postgres: `directory ... exists but is not empty` | `PGDATA` is missing |
| `password authentication failed` after changing `POSTGRES_PASSWORD` | Postgres uses this variable only when it creates the database. Change the password in Postgres too |
| The health check fails, but the log shows `Process started` | `PORT` or the health check path is wrong |
| Deploy is waiting or was skipped | CI is still running or has failed on GitHub |
| Everything stopped at once | The trial ended or the credit is spent. Upgrade to Hobby |
