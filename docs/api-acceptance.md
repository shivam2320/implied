# Read-only API acceptance

Run against an explicitly selected deployment origin with a valid API key:

```sh
export IMPLIED_ACCEPTANCE_URL='https://your-api.example'
export IMPLIED_ACCEPTANCE_KEY='your-operator-provided-key'
export IMPLIED_ACCEPTANCE_SOURCE='deribit'
pnpm acceptance:api
```

Supply credentials through your normal secret/environment tooling. The command
does not load `.env`, deploy changes, start workers, mutate data or force an
outage. It makes GET requests only (ordinary server access logs and rate-limit
counters still apply). Do not point it at a deployment unintentionally.

The URL must be an origin without a path, query, fragment or embedded credentials.
HTTPS is required except for loopback HTTP used in local checks. Redirects are
not followed; requests have a 15-second timeout. Use a source supported and
enabled on the target: `deribit` (default), `derive`, `delta-india`, `delta-global`
or `paradex`. This initial acceptance scope is BTC.

Set `IMPLIED_ACCEPTANCE_EXPIRY` to an exact ISO timestamp to check a particular
expiry. Otherwise the probe selects the first fresh, recorded snapshot returned
by the source's latest API and pins its ID, expiry, settlement and model for
subsequent checks. It obtains a cutoff from the server's health clock after that
selection; no client-clock waiting or silent fallback to an older row is used.

## Automated checks

1. Public health and PostgreSQL/Redis/schema readiness.
2. Missing and intentionally invalid credentials both return 401.
3. The supplied credential returns a fresh, recorded options snapshot.
4. Snapshot observation/recording times precede the server cutoff, observation
   age is within the three-minute quote window, and expiry is still future.
5. Historical lookup preserves snapshot identity and reports a usable, fresh
   risk-neutral positive-lognormal-basis distribution.
6. History is scoped to the exact source/expiry/model, excludes future records,
   and repeating the ID lookup at the same cutoff reproduces the record.
7. Above/below probabilities complement to one, agree with evaluation of the
   saved components, and repeat identically at the fixed cutoff.
8. The source has recent listed acceptance evidence.
9. Monitoring reports enabled collection, recent accepted/partial source
   outcome, fresh usable data and an unpaused queue.
10. An invalid threshold is rejected with the public validation error.

A full pass performs 15 sequential GET requests. There are no automatic retries
or pagination sweeps. Rate limiting is a failed check, not a reason to bypass
access controls. History examines one bounded page of up to 100 rows; this is not
a complete historical audit. Partial collection can pass when at least one series
is fresh; it does not guarantee full venue/expiry coverage.

## Evidence and limits

The command exits nonzero on a failed check and writes
`artifacts/api-acceptance/<run UUID>/report.json` (gitignored). Setup errors, such
as a missing origin/key or an unwritable report directory, can fail before a
report is available.

Reports include the origin, source, selected snapshot/cutoff, quality flags,
check outcomes and per-request HTTP status and elapsed milliseconds. Raw response
bodies, request headers, keys and exception messages are not written. Execution
stops at the first failed check; later checks were not performed. Preserve the
report alongside the release version and deployment identifier.

Recent receipt-only or unknown reference-price metadata remains visible through
quality flags and is not promoted into verified price-observation freshness.
Latency measurements are a small sequential sample, not a load test or SLA.
Numerical reconciliation uses the repository's existing probability evaluator;
it is a contract/reproducibility check, not an independent pricing-model audit.

Every report names gates it did **not** check:

- Forced stale/unavailable behavior during a real outage.
- Worker restart and recovery in the hosted environment.
- Hosted backup restoration and actual recoverable data age.
- Alert delivery and operator response.
- Load/capacity behavior and agreed service targets.

Use the [monitoring](options-monitoring.md) and
[backup/retention](backup-retention.md) runbooks for those operator-owned gates.
A passing probe is only read-only API acceptance; it does not complete the
roadmap's hosted Phase 2 exit criteria.

## Local verification

`test/apiAcceptance.test.ts` checks invalid origins/selectors, authentication
bypass detection, stale/empty data and sanitized network/response failures.
The collection integration suite runs the probe against the assembled
authenticated API with real isolated PostgreSQL/Redis, then corrupts a probability
response to verify that the probe fails. This local test uses injected HTTP
responses; hosted TLS, DNS and reverse-proxy behavior require an actual run.
