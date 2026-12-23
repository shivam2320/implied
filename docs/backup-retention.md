# Backup, retention and restoration

## Repeatable local restore drill

Prerequisites: Node 24+, pnpm dependencies and generated Prisma client, and a
running Podman engine with access to `docker.io/library/postgres:16-alpine`.
From the repository root:

```sh
pnpm prisma:generate
pnpm test:restore
```

The drill takes no arguments and does not use the configured `DATABASE_URL`.
It creates a randomly named, loopback-only PostgreSQL container and two dedicated
test databases. It applies all migrations to the source, inserts synthetic
options snapshots and collection evidence, takes a full custom-format logical
dump, and restores into the empty target with `--exit-on-error` and
`--single-transaction`. It does not run migrations on the target before restoring.

Verification includes:

- Exact equality of snapshot/audit rows, IDs, JSON payloads, timestamps and
  migration names/checksums, including legacy null recording times.
- Reproduction of a threshold probability and quality metadata at the same cutoff.
- Snapshot immutability and legacy-backfill protection after restoration.
- Unique snapshot identity and collection-status constraints.
- Working database-generated recording times for new audit rows.
- Unchanged source evidence and restored evidence after the negative checks.

The container, its volumes and synthetic archive are removed in `finally`,
including on handled interruption. SIGKILL or a host/engine failure can prevent
cleanup; the container name starts with `implied-restore-` and includes the run UUID.
Only remove a leftover container after identifying its run.

The JSON report is written to `artifacts/restore-drill/<run UUID>/report.json`
(gitignored). It records PostgreSQL version, migration checksums, measured
dump/restore durations, fixed cutoff and verification results. Preserve it as
release evidence if needed. A nonzero command exit means the drill did not
complete successfully, even if a report was written before a cleanup failure.

This uses representative options data and the complete migrated schema on one
disposable server. It does not validate production-scale capacity, remote backup
storage, infrastructure loss, PITR/WAL continuity, production roles/extensions,
or application authentication after a hosted restore. Synthetic timings are not
service recovery commitments. Production backups require separate operator-owned
storage and restore acceptance.

## Current retention policy

No automated deletion is introduced.

### Approved pilot baseline — 19 December 2026

The owner approved daily backups retained for 30 days, an internal RPO of at
most 24 hours and RTO of at most 4 hours. Distribution history remains preserved
without automatic deletion; collection evidence must be retained for at least
90 days. Existing indefinite audit retention satisfies the minimum until a
separate pruning policy is implemented.

These are approved targets, not evidence of a configured backup schedule or a
published SLA. The hosted backup provider/location, scheduled job, restore test
and measured recovery results still need to be established and recorded.

| Data | Current handling | Decision required before pruning |
| --- | --- | --- |
| Distribution snapshots, parameters, provenance | Preserve history; corrections use new model versions | Contractual history horizon, research reproducibility and referenced snapshot IDs |
| Collection audit rows | Append and retain | Diagnostic horizon, incident investigations and audit export strategy |
| Legacy unknown recording/provenance fields | Preserve null/unknown | Never backfill with invented times |
| Pilot records and API credentials | Existing lifecycle rules | Customer/account lifecycle and access requirements |
| Redis job history | Existing count-based retention (200 completed, 500 failed) | Operational history needs; PostgreSQL remains the distribution/audit source |
| Backups and archived logs | Deployment-owner policy, not configured here | Storage location, encryption/access, expiration, recovery window and deletion propagation |

Database snapshots and historical API records are separate from rolling queue
history. A backup expiration policy must not silently become an application-data
deletion policy. Snapshot IDs may be referenced in pilot/research records even
where a database foreign key does not enforce the relationship.

Before approving a retention change, inventory consumers and references, record
the oldest supported `as_of`, export or archive required evidence, verify its
restoration, and test deletion effects on history/cursors/pilot records in an
isolated copy. Document what an expired-history query returns. Do not automatically
prune distribution history to resolve a disk alert.

### Read-only storage inventory

Run on the intended database through the operator's normal database tooling:

```sql
SELECT relname,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
       n_live_tup AS estimated_rows
FROM pg_stat_user_tables
WHERE relname IN ('OptionsDistributionSnapshot',
                  'ImpliedDistributionSnapshot', 'OptionsCollectionAttempt')
ORDER BY pg_total_relation_size(relid) DESC;

SELECT min("recordedAt") AS oldest_recorded,
       max("recordedAt") AS newest_recorded
FROM "OptionsCollectionAttempt";
```

Record size samples over time to estimate growth and storage runway. Statistics
are estimates; avoid interpreting them as verified row counts. Alert thresholds
depend on actual provisioned capacity and the operator's response time.

## Hosted backup and restore acceptance

The deployment owner must record the backup location, responsible operator,
schedule, retention, restoration credentials, and agreed recovery-point/time
objectives. Use the provider's managed backups/PITR where available and verify
that backups are accessible independently of the application host.

For each acceptance exercise:

1. Record database/PostgreSQL versions, migration state, backup identifier and
   recovery cutoff; confirm the backup completed successfully.
2. Provision an isolated destination with compatible roles/extensions and no
   production workers, outbound delivery or customer traffic. Restore using the
   deployment's documented backup/PITR procedure; capture all errors.
3. Compare representative real snapshot IDs, payloads, timestamps, collection
   evidence, key/customer records and schema constraints against the agreed
   cutoff. For a snapshot available at that cutoff, reproduce its historical
   probability using the same application/model version.
4. Start the API with isolated credentials and Redis. Verify authentication,
   `/ready`, history, explicit stale/unavailable states and monitoring. A restored
   database may be healthy while market data is stale; these are distinct checks.
5. Start one compatible worker/scheduler only after validating the destination.
   Recreate recurring jobs through normal startup; do not blindly replay an old
   Redis backlog into the restored database. Confirm new collection evidence,
   fresh snapshots, stable identities and single-flight processing.
6. Measure actual recoverable data age and end-to-end restoration time, including
   provisioning and application checks. Record gaps against the agreed targets.
7. Store the evidence and operator sign-off, then remove the isolated resources.
   Production cutover is a separate, explicit operational action.

Rehearse after changes to schema, PostgreSQL version or backup infrastructure.
Hosted acceptance remains pending until this procedure succeeds against the
actual deployment and backup mechanism.
