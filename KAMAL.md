# Managing `implied` with Kamal

Everything on the VM (`implied.osirislabs.xyz` / `35.200.174.138`) is Kamal-managed:
the **app** (3 roles) and **9 accessories**, all on the `kamal` Docker network,
fronted by `kamal-proxy` (auto-HTTPS).

- **App roles:** `web` (Next.js dashboard, :3000) · `api` (Fastify, :4000) · `worker` (BullMQ)
- **Accessories:** `redis` · `prometheus` · `loki` · `tempo` · `grafana` ·
  `alloy` · `node-exporter` · `cadvisor` · `redis-exporter`
- Kamal runs on your **Mac only**; the server needs just Docker. Install: `gem install kamal`.

Always load secrets first (any command that boots a container needs them):

    set -a; source .env.deploy; set +a

`.kamal/secrets` contains references to those exported variables. Start from
`.kamal/secrets.example` if the ignored local file is missing.

---

## Dashboard + API + worker (`kamal app` / `kamal deploy`)

`kamal deploy` builds the amd64 image, ships it over SSH, and does a zero-downtime
swap of all three roles. It does **not** touch accessories.

    kamal deploy                         # build → migrate → swap dashboard + API + worker
    kamal rollback <SHA>                  # revert to a previous release (no rebuild)
    kamal app details                     # what's running
    kamal app logs -f                     # follow dashboard + API + worker
    kamal app logs -r api -n 200          # API only, last 200 lines
    kamal app logs -r worker -n 200       # worker only, last 200 lines
    kamal app exec --reuse "npx prisma migrate status"
    kamal app exec -i --reuse "sh"        # shell in a fresh app container
    kamal app boot | stop | start | restart

First-time only (installs Docker, boots proxy + all accessories + app):

    kamal setup

## Schema migrations

Migrations ship inside the image. The `.kamal/hooks/pre-app-boot` hook runs
`prisma migrate deploy` before the new API role boots and aborts deployment if a
migration fails. The command remains available manually and is idempotent:

    npx prisma migrate dev --name change   # locally, then commit
    kamal deploy
    kamal migrate                           # manual/idempotent

## Accessories (`kamal accessory <cmd> <name|all>`)

    kamal accessory boot all              # boot every accessory (first run)
    kamal accessory reboot grafana        # re-pull image + re-upload config, recreate
    kamal accessory restart prometheus    # restart in place
    kamal accessory stop loki             # stop / start without removing
    kamal accessory start loki
    kamal accessory logs alloy -f         # follow one accessory
    kamal accessory details redis
    kamal accessory remove cadvisor       # delete container (named volume survives)

**Changing an accessory** (new image tag in `deploy.yml`, or edited config under
`monitoring/`) → `kamal accessory reboot <name>`. That re-uploads its `files:` and
recreates the container. `kamal deploy` will **not** do this.

Examples:
- New Grafana dashboard JSON in `monitoring/grafana/dashboards/` → `kamal accessory reboot grafana`
- Edited `monitoring/prometheus/prometheus.yml` → `kamal accessory reboot prometheus`

## Rollback / releases / locks

    kamal app containers                  # list available versions (git SHAs)
    kamal rollback <SHA>                  # instant revert
    kamal lock status                     # a crashed deploy left a lock?
    kamal lock release

Deploy from a **clean git tree** so the release SHA matches the code.

## Proxy / TLS

`kamal-proxy` terminates HTTPS and auto-provisions Let's Encrypt certs.
Routes on `implied.osirislabs.xyz`:

- `/` → Next.js dashboard
- `/v1`, `/ws`, `/health`, `/ready`, `/metrics`, `/docs`, `/system` → Fastify API
- `grafana.implied.osirislabs.xyz` → Grafana

    kamal proxy logs -f
    kamal proxy reboot
    # Grafana route (accessory, registered once — not auto-managed by kamal):
    /usr/bin/ssh implied 'docker exec kamal-proxy kamal-proxy deploy grafana \
      --target implied-grafana:3000 --host grafana.implied.osirislabs.xyz --tls'

## Health & dashboards

- Dashboard: `https://implied.osirislabs.xyz/`
- API: `https://implied.osirislabs.xyz/health` · `/ready` · `/metrics` · `/docs`
- Grafana: `https://grafana.implied.osirislabs.xyz` (admin) — dashboards: API, Host,
  Containers, Redis, Logs (auto-provisioned).

## Secrets & env

- Non-secret env: `deploy.yml` → `env.clear`. Secrets: `env.secret` / builder secrets
  ← `.kamal/secrets` ← your shell (`.env.deploy`: `DATABASE_URL`, `API_KEYS`,
  `NEXT_PUBLIC_API_KEY`, `GF_SECURITY_ADMIN_PASSWORD`). `NEXT_PUBLIC_API_KEY`
  must be a dedicated public/free-tier key because Next.js embeds it in browser
  JavaScript; never use an institutional or administrative credential.
- Change env → `kamal deploy` (app) or `kamal accessory reboot <name>` (accessory).

## Tear down

    kamal remove                          # removes app + accessories + proxy
