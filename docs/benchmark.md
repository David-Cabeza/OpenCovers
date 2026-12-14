# Latency benchmark

`pnpm bench` measures how long the API takes to answer the main reads and one write, in process (no network), with one sequential client. Use it before and after a change that claims to speed something up, and quote its JSON line in the pull request.

## Run it

```sh
docker compose up -d     # PostgreSQL on localhost:5432
pnpm install
pnpm bench
```

The script creates its own throwaway database (`opencovers_bench_<pid>_<time>`) on the server named by `BENCH_ADMIN_URL`, migrates it, seeds an invented venue (30 tables, two services, 560 bookings over 14 days), measures, and drops the database, also when it fails. It does not read `DATABASE_URL`, so it cannot touch the dev or test databases.

| Variable | Default | Meaning |
| --- | --- | --- |
| `BENCH_ADMIN_URL` | `postgres://postgres:postgres@localhost:5432/postgres` | Server where the throwaway database is created. The role needs `CREATEDB`. |
| `BENCH_RUNS` | 150 | Measured requests per read endpoint and pass; the 14-day calendar, about a second per request, gets a fifth. 5 warm-up requests come first, and one whole warm-up pass is run and discarded. |
| `BENCH_WRITES` | 30 | Bookings created per pass. |
| `BENCH_PASSES` | 3 | Passes in one run. |

## What it measures

Staff availability for 2 and 6 guests, public availability, the public 14-day calendar, and a booking write (`booking_write`). For each endpoint and pass: `p50` and `p95` wall time in ms, `cpuP50` (CPU time the API process spent per request), `limit`, `non200` and response `bytes`.

`limit` says what bounds the number: `cpu` when CPU time is at least 70% of wall time (the process is computing; making the code faster helps), `wait` otherwise (the request waits on PostgreSQL or the event loop; fewer queries or a better plan helps).

## Output

A table on stderr for people, and one JSON line on stdout for tools, schema `opencovers-bench/1`:

```json
{"schema":"opencovers-bench/1","passes":3,"runs":150,"writes":30,"non200":0,"stable":true,"loadAverage":0.4,"cores":8,"spread":{"public_days_14_p2":0.05},"results":[{"public_days_14_p2":{"n":40,"p50":0,"p95":0,"cpuP50":0,"limit":"cpu","non200":0,"bytes":0}}]}
```

`results` has one object per pass, keyed by endpoint. `spread` is `(max p50 - min p50) / min p50` across passes. The exit code is 1 when any answer has an unexpected status (200) or any `spread` is above 0.3, so a noisy machine fails loudly instead of giving a number to trust. Keys already in the schema keep their meaning; a change to them bumps the version in `schema`.

Compare two runs on the same machine with nothing else heavy running: absolute numbers depend on the machine and the load. `loadAverage` and `cores` are in the JSON, and the script warns when the load is above the core count; on a busy machine the `spread` check fails because the numbers are noise, not because the code changed. Run it again when the machine is quiet.
