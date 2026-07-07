# Deploying `implied` with Kamal

Kamal ships this app to the VM as a Docker image over SSH (no cloud registry),
runs the API + worker + Redis, and fronts them with an auto-HTTPS proxy.

## Setup (once per machine)

Kamal is a Ruby gem. On macOS:

    gem install kamal          # or: brew install kamal
    kamal version

Needs, locally: **Docker Desktop running** (builds the amd64 image + runs the
local registry) and **SSH access** to the server (`ssh implied` works).

## How this repo is wired

- `config/deploy.yml` — service `implied`, two roles: `web` (Fastify API) and
  `worker` (BullMQ). Redis is an accessory. Image ships via `registry: localhost:5555`
  (local registry over SSH). Build is `arch: amd64` for the Linux VM.
- Secrets: `env.secret` in deploy.yml → resolved from `.kamal/secrets` → which reads
  `DATABASE_URL` / `API_KEYS` from your shell (`.env.deploy`).
- Schema: Prisma migrations in `prisma/migrations/`, applied with `migrate deploy`.

Always load secrets before any command that boots containers:

    set -a; source .env.deploy; set +a

## First deploy

    set -a; source .env.deploy; set +a
    kamal setup                                   # installs Docker, boots proxy + redis + app
    kamal app exec --reuse "npx prisma migrate deploy"

## Everyday deploy

    set -a; source .env.deploy; set +a
    kamal deploy                                  # build → ship → zero-downtime swap

## Schema changes / migrations

Migration files ship *inside* the image, so `migrate deploy` must run **after**
`kamal deploy` — running it before would exec against the old image and skip the
new migration.

    # 1. locally: create + commit the migration
    npx prisma migrate dev --name your_change
    git add -A && git commit -m "migration: your_change"

    # 2. ship the new image (carries the new migration + code)
    kamal deploy

    # 3. apply pending migrations against the now-live image
    kamal app exec --reuse "npx prisma migrate deploy"

`migrate deploy` is idempotent — safe on every deploy (a no-op when nothing is
pending). Keep migrations additive (new table/column/index) so new code never
meets an old schema; for destructive changes (drop/rename) use expand-and-contract
across two deploys.

## Rollback

Instant — reboots a previously built release, no rebuild:

    kamal app containers            # list running/available versions (git SHAs)
    kamal rollback <VERSION>        # e.g. kamal rollback a1b2c3d

## Releases / versions

Each deploy is tagged with the git commit SHA. Deploy from a clean tree so the
tag matches the code. Inspect what's live:

    kamal details                   # everything: app roles, accessories, proxy
    kamal app version

## Locks (concurrent-deploy guard)

Kamal auto-takes a deploy lock. If a run crashes and leaves it held:

    kamal lock status
    kamal lock release

## Logs

    kamal app logs -f               # follow web + worker
    kamal app logs -r worker -f     # worker only
    kamal app logs -n 200           # last 200 lines
    kamal accessory logs redis -f

## Run commands / shell

    kamal app exec --reuse "node -v"
    kamal app exec -i --reuse "sh"          # interactive shell in a fresh container
    kamal app exec --reuse "npx prisma migrate status"

## Secrets & env changes

- Non-secret values live in `deploy.yml` under `env.clear`.
- Secrets are listed in `env.secret` and pulled from `.kamal/secrets` at boot.
- Change either → `kamal deploy` (or `kamal env push` to update env without a full deploy).

## Accessories (Redis)

    kamal accessory boot redis
    kamal accessory reboot redis
    kamal accessory logs redis -f
    kamal accessory remove redis            # deletes the container (keeps the data volume unless pruned)

## Proxy / TLS

kamal-proxy terminates HTTPS for `implied.osirislabs.xyz` and auto-provisions the
Let's Encrypt cert. Needs ports 80 + 443 open and DNS pointing at the VM.

    kamal proxy reboot
    kamal proxy logs -f

## Lifecycle

    kamal app boot | stop | start | restart
    kamal remove                    # tears down app + accessories + proxy on the server

## Observability (separate, not Kamal-managed)

The LGTM stack runs from `monitoring/docker-compose.observability.yml` on the same
VM (it joins Kamal's `kamal` network). Deploy/update it with:

    spush implied ./monitoring /home/deploy
    /usr/bin/ssh implied 'cd ~/monitoring && docker compose -f docker-compose.observability.yml up -d'
