<p align="center"><img src="public/hearth.svg" width="72" alt="Hearth logo" /></p>

<h1 align="center">Hearth</h1>
<p align="center"><b>Your neighbourhood on a live map.</b><br/>Ask for a hand or lend one: a ladder, a ride, a meal, ten minutes of tech help.</p>
<p align="center"><a href="docs/Hearth-pitch-deck.pptx">Pitch deck (.pptx)</a></p>
<p align="center">Built solo for the <a href="https://hackathon.appwrite.io">Appwrite Databases Hackathon</a> on <b>Appwrite TablesDB</b>.</p>
<p align="center">
  <a href="https://github.com/sanjaysaini383/appwrite/actions/workflows/ci.yml"><img src="https://github.com/sanjaysaini383/appwrite/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <img src="https://img.shields.io/badge/coverage-100%25%20lines-16a34a" alt="100% line coverage, enforced in CI" />
  <img src="https://img.shields.io/badge/license-MIT-2563eb" alt="MIT license" />
</p>

<p align="center"><img src="docs/screenshot-map.png" alt="Hearth: nearby posts on a live map with the neighbourhood pulse" width="100%" /></p>

---

## Why Hearth

Most people would help a neighbour if they knew someone needed it. Most people needing help would rather not post in a 400-person WhatsApp group. Hearth sits in between. You drop a pin with a small ask ("need a drill for 20 minutes") or an offer ("extra biryani, 3 portions"). Neighbours inside your radius see it appear live. One taps **I can help**, you chat, and when it's done you send them kudos. Kudos add up to a neighbourhood **Heroes** board.

No email, no feed algorithm, no followers. Just a first name and a map.

## What makes it interesting technically

Hearth is built to use as much of **Appwrite TablesDB** as a real product would, not just CRUD:

| TablesDB feature | Where Hearth uses it |
| --- | --- |
| **Point column + spatial index** | Every post has a `location` point. The feed is a `Query.distanceLessThan('location', center, meters, true)` radius search, computed by the database. |
| **Full-text index** | Title search uses `Query.search('title', …)` on a `fulltext` index. |
| **Enums, varchar, text, datetime, integer columns** | Typed schema for kind / category / status / urgency, plus expiry timestamps and counters with `min: 0`. |
| **Compound key index** | `status + $createdAt` backs the main "open posts, newest first" query. |
| **One-to-many relationships** | `posts → messages` (cascade delete, so a post never leaves an orphaned thread) and `posts → kudos` (set-null: kudos outlive a post). Threads load in a single call via `Query.select(['*', 'messages.*'])`. |
| **Transactions** | **Claiming** reads the post inside a transaction, stages the claim and a system message, then commits. If two neighbours tap *I can help* at the same moment, the second commit hits a conflict and nothing is applied, so the UI says "someone beat you to it". |
| **Batch operations (`createOperations`)** | **Completing** a post stages four writes across three tables (post → `done`, a kudos row, a thank-you message, a counter increment) and commits them atomically. |
| **Atomic counters & operators** | Hearts use `incrementRowColumn`; reply counts use `Operator.increment(1)` inside `updateRow`. No read-modify-write races. |
| **Aggregations** | The **Neighbourhood Pulse** is `groupBy(['category']) + count()` within the radius. **Heroes** is `groupBy(['toId','toName']) + sum('points') + count()`. Your karma is a filtered `sum`. Both fall back to a narrow `select` + client tally on servers without aggregation. |
| **Logical queries** | *My activity* is `Query.or([equal('authorId'), equal('helperId')])` on two indexed columns. |
| **Cheap counts** | "Helped this week" is `equal('status','done') + updatedAfter(7 days) + limit(1)`, which reads only `total`. |
| **Row security + permissions** | Anyone can read; signed-in users create/claim; only the author holds `delete` on their own post row, and only until a neighbour has replied. Other people's messages are never deletable by the author. |
| **Realtime** | One websocket subscribes to `tablesdb.hearth.tables.{posts,messages,kudos}.rows`. New pins drop onto the map, threads update, and the pulse/heroes refresh live. |

### 🔍 The Query Inspector

Click ** TablesDB** in the corner of the map. Every database call the page makes (queries rendered as the SDK calls that built them, timings, transaction stages, rollbacks, and Realtime pushes) streams into a live panel. A stats strip at the top keeps a running count of calls, p50 and p95 latency, the slowest call, errors and Realtime pushes for your session. This is how you can verify the table above while using the app.

<p align="center"><img src="docs/screenshot-inspector.png" alt="Heroes leaderboard with the Query Inspector open" width="100%" /></p>

<p align="center"><img src="docs/screenshot-dark.png" alt="A completed post and its conversation in dark mode" width="100%" /></p>

## Tests, CI and benchmarks

Hackathon code, held to production habits.

| Layer | What runs | Command |
| --- | --- | --- |
| **Unit tests** | 52 Vitest cases over the pure modules: how the map's filters become TablesDB queries, the Realtime merge rules (insert at top, update in place, drop a row that stops matching, never duplicate), inspector timing and percentiles, distance and time formatting. **100% line coverage**, enforced as a CI threshold. | `npm test` |
| **Smoke test** | 13 end-to-end checks against a live project: spatial, full-text, relationships, both aggregations, `Query.or`, cheap counts, atomic operators, a transaction commit, a **forced transaction conflict**, a 4-operation batch and cascade delete. | `npm run smoke` |
| **Benchmark** | p50 / p95 / min / max round-trip latency for the 11 query and write shapes Hearth uses, then a **race**: N neighbours claim the same post at the same instant. The script checks that exactly one transaction committed, every other one was rejected with a 409 and rolled back, and no orphaned message was written. Exit code 1 if the invariant breaks. | `npm run bench` |
| **CI** | Typecheck → tests with coverage → production build, on every push and pull request. | [`ci.yml`](.github/workflows/ci.yml) |

```bash
npm run seed -- --bulk 1000                       # grow the table to 1,000+ posts for scale numbers
npm run bench -- --runs 50 --claims 50 --write    # 50 samples per query, 50 racers, report to docs/benchmarks.md
```

## Architecture

```
Browser (React + Leaflet)
  │  appwrite web SDK
  ├── Account ............ anonymous session + display name
  ├── TablesDB ........... listRows / getRow / createRow / updateRow /
  │                        incrementRowColumn / transactions / createOperations
  └── Realtime ........... rows channel for posts, messages, kudos
                               │
                      Appwrite Cloud · TablesDB "hearth"
                      ┌──────────────┐ 1   * ┌──────────────┐
                      │    posts     │──────▶│   messages   │  (cascade)
                      │ location:pt  │       └──────────────┘
                      │ status/kind… │ 1   * ┌──────────────┐
                      │ hearts/replies│─────▶│    kudos     │  (set null)
                      └──────────────┘       └──────────────┘
```

There is no custom backend. Everything is the Appwrite client SDK talking to TablesDB with permissions enforced by Appwrite. The server SDK is only used by the scripts in `scripts/` (setup, seed, smoke, bench), which run with an API key on your machine.

## Run it yourself

**Requirements:** Node 20.6+ (for `--env-file`) and an [Appwrite Cloud](https://cloud.appwrite.io) project.

1. **Create a project** in Appwrite Cloud. Under *Overview → Add platform → Web*, add `localhost` (and later your Sites domain).
2. **Create an API key** (*Overview → API keys*) with the `databases`, `tables`, `columns`, `indexes` and `rows` scopes. It is only used by the setup/seed scripts and never shipped to the browser.
3. **Configure:**
   ```bash
   cp .env.example .env    # fill in endpoint, project ID and API key
   npm install
   ```
4. **Create the schema** (idempotent, safe to re-run):
   ```bash
   npm run setup
   ```
5. **Verify** every TablesDB feature against your project (spatial, full-text, relationships, aggregations, transactions incl. a forced conflict, batch ops, cascade):
   ```bash
   npm run smoke
   ```
6. **Seed a neighbourhood** around `VITE_DEFAULT_LAT/LNG`:
   ```bash
   npm run seed                  # ~45 posts with threads, claims and kudos
   npm run seed -- --live-only   # optional: a new neighbour posts every few seconds
   npm run seed -- --bulk 1000   # optional: 1,000 extra posts within 20 km, for scale tests
   npm run seed -- --reset       # wipe and reseed
   ```
7. **Start:**
   ```bash
   npm run dev
   ```

Make sure *Auth → Settings → Anonymous* is enabled (it is by default).

### Deploy on Appwrite Sites

*Sites → Create site → Import from GitHub*, select this repo, then set:

| Setting | Value |
| --- | --- |
| Framework | Vite (React) |
| Install command | `npm install` |
| Build command | `npm run build` |
| Output directory | `dist` |
| Env vars | `VITE_APPWRITE_ENDPOINT`, `VITE_APPWRITE_PROJECT_ID`, `VITE_APPWRITE_DATABASE_ID`, `VITE_DEFAULT_LAT`, `VITE_DEFAULT_LNG` |

Then add the Sites domain as a Web platform in the project.

## Tech stack

All open source:

- [Appwrite](https://appwrite.io): TablesDB, Realtime and Auth via [`appwrite`](https://www.npmjs.com/package/appwrite) (web) and [`node-appwrite`](https://www.npmjs.com/package/node-appwrite) (scripts)
- [React 19](https://react.dev) + [Vite](https://vite.dev) + TypeScript, tested with [Vitest](https://vitest.dev)
- [Leaflet](https://leafletjs.com) + [react-leaflet](https://react-leaflet.js.org) with [OpenStreetMap](https://www.openstreetmap.org) tiles (no API key), themed for light/dark with CSS filters
- [Lucide](https://lucide.dev) icons
- Fonts: [Geist and Geist Mono](https://vercel.com/font)

No AI APIs and no paid map APIs.

## Project layout

```
.github/workflows/ci.yml   typecheck, tests with coverage, build on every push
scripts/setup.mjs          schema: tables, columns, relationships, indexes
scripts/seed.mjs           demo neighbourhood, --bulk N for scale, live activity simulator
scripts/smoke.mjs          13 end-to-end checks of every TablesDB feature used
scripts/bench.mjs          latency percentiles + the concurrent-claim race
src/lib/feed.ts            filters → TablesDB query, Realtime merge rules (pure, unit-tested)
src/lib/api.ts             every TablesDB call, transaction and aggregate
src/lib/inspector.ts       call log + session stats behind the Query Inspector
src/lib/*.test.ts          unit tests (Vitest)
src/hooks/                 session (anonymous auth) and Realtime subscription
src/components/            map, feed, drawer, compose sheet, heroes, inspector, error boundary
```

## License

MIT
