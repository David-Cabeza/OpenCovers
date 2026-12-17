# Exhaustive checks

Checks that run too long for a pull request and need no database live in `apps/api/test/exhaustive/` as `*.exhaustive.ts`. The default `vitest run` does not match that name, so `pnpm test` and the `test` job never run them. They have their own config (`apps/api/vitest.exhaustive.config.ts`) and script:

```sh
pnpm --filter @opencovers/api test:exhaustive
```

## Wall-clock times (N12)

`wall-clock.exhaustive.ts` compares `toTimestamp` (`apps/api/src/lib/time.ts`) with Temporal's `compatible` rule for every zone in `Intl.supportedValuesOf("timeZone")`, 2000 to 2040: a time the clock skips moves forward by the length of the jump, and a repeated time is its first instant. Temporal is the oracle, so the check shares no code with `time.ts`. It needs a Node that has Temporal (26 or later); on Node 22 it skips itself.

Every minute of every zone is days of work, so it checks every minute from 48 hours before to 48 hours after each offset change (the engine reads the offsets one day on each side, and offsets stay under 15 hours), and every 1009th minute of the whole period elsewhere. The header of the file gives the reasoning. `EXHAUSTIVE_SHARD=<i>/<n>` runs one slice of the zones.

The `nightly-wall-clock` workflow runs it each night on Node 26 in six shards, and by hand from the Actions tab (`workflow_dispatch`, or `gh workflow run nightly-wall-clock`). A failure opens or updates one issue labelled `nightly-wall-clock`, with the zone, the local time and both instants. The fix adds that case to `apps/api/test/clock-change.test.ts`.
