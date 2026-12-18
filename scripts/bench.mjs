// Latency and concurrency benchmark for Hearth's TablesDB workload.
//
//   npm run bench                     # 20 timed runs per query, 25 concurrent claims
//   npm run bench -- --runs 50        # more samples per query
//   npm run bench -- --claims 50      # more neighbours racing for one post
//   npm run bench -- --write          # also write the report to docs/benchmarks.md
//
// Every number is a wall-clock round trip from this machine to Appwrite Cloud,
// so it includes network latency. Run it a couple of times and quote p50/p95.
// Uses the server API key like setup/seed/smoke; nothing here ships to the browser.

import { writeFileSync } from 'node:fs';
import { Client, TablesDB, Query, ID, Operator } from 'node-appwrite';

const endpoint = process.env.VITE_APPWRITE_ENDPOINT;
const projectId = process.env.VITE_APPWRITE_PROJECT_ID;
const apiKey = process.env.APPWRITE_API_KEY;
const databaseId = process.env.VITE_APPWRITE_DATABASE_ID || 'hearth';
const center = [Number(process.env.VITE_DEFAULT_LNG ?? 77.5946), Number(process.env.VITE_DEFAULT_LAT ?? 12.9716)];

if (!endpoint || !projectId || !apiKey) {
  console.error('Missing VITE_APPWRITE_ENDPOINT, VITE_APPWRITE_PROJECT_ID or APPWRITE_API_KEY in .env');
  process.exit(1);
}

const argv = process.argv.slice(2);
const numberFlag = (name, fallback) => {
  const i = argv.indexOf(name);
  const v = i >= 0 ? Number(argv[i + 1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const RUNS = numberFlag('--runs', 20);
const CLAIMS = numberFlag('--claims', 25);
const WRITE = argv.includes('--write');
const WARMUP = 2;

const db = new TablesDB(new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey));
const list = (tableId, queries, extra = {}) => db.listRows({ databaseId, tableId, queries, ...extra });
const posts = (rowId) => ({ databaseId, tableId: 'posts', rowId });

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Nearest-rank percentile. */
const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
const ms = (v) => `${Math.round(v)} ms`;
const n = (v) => v.toLocaleString('en-US');

const results = [];

/** Time `fn` RUNS times after WARMUP untimed runs. `before` runs untimed ahead of each attempt. */
async function timed(name, fn, { before } = {}) {
  process.stdout.write(`  ${name.padEnd(58)}`);
  const samples = [];
  for (let i = 0; i < WARMUP + RUNS; i++) {
    if (before) await before(i);
    const t0 = performance.now();
    await fn(i);
    const took = performance.now() - t0;
    if (i >= WARMUP) samples.push(took);
  }
  const row = { name, n: samples.length, p50: pct(samples, 50), p95: pct(samples, 95), min: Math.min(...samples), max: Math.max(...samples) };
  results.push(row);
  console.log(`p50 ${ms(row.p50).padStart(8)}   p95 ${ms(row.p95).padStart(8)}`);
  return row;
}

const BENCH = { id: 'bench-author', name: 'Bench' };
const HELPER = { id: 'bench-helper', name: 'Bench Helper' };

async function createFixturePost(title) {
  return db.createRow({
    ...posts(ID.unique()),
    data: { kind: 'request', category: 'other', title, body: 'created by scripts/bench.mjs', location: center, authorId: BENCH.id, authorName: BENCH.name },
  });
}

async function cleanup(ids) {
  for (const id of ids) await db.deleteRow(posts(id)).catch(() => undefined); // cascades messages
  for (;;) {
    const { rows } = await list('kudos', [Query.equal('fromId', BENCH.id), Query.limit(100), Query.select(['$id'])]);
    if (!rows.length) break;
    await Promise.all(rows.map((r) => db.deleteRow({ databaseId, tableId: 'kudos', rowId: r.$id }).catch(() => undefined)));
  }
}

/** The same claim flow the browser runs (src/lib/api.ts claimPost), as one helper racing for `postId`. */
async function claimOnce(postId, i) {
  const tx = await db.createTransaction({ ttl: 60 });
  try {
    const fresh = await db.getRow({ ...posts(postId), transactionId: tx.$id });
    if (fresh.status !== 'open') {
      await db.updateTransaction({ transactionId: tx.$id, rollback: true }).catch(() => undefined);
      return 'already-claimed';
    }
    const helperId = `bench-h${i}`;
    await db.updateRow({
      ...posts(postId),
      data: { status: 'claimed', helperId, helperName: `Helper ${i}`, replies: Operator.increment(1) },
      transactionId: tx.$id,
    });
    await db.createRow({
      databaseId,
      tableId: 'messages',
      rowId: ID.unique(),
      data: { post: postId, authorId: helperId, authorName: `Helper ${i}`, body: `Helper ${i} offered to help`, system: true },
      transactionId: tx.$id,
    });
    await db.updateTransaction({ transactionId: tx.$id, commit: true });
    return 'committed';
  } catch (err) {
    await db.updateTransaction({ transactionId: tx.$id, rollback: true }).catch(() => undefined);
    return err?.code === 409 ? 'conflict' : `error ${err?.code ?? ''} ${err?.message ?? err}`;
  }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

const host = new URL(endpoint).host;
const startedAt = new Date();
console.log(`Hearth benchmark against ${host} · database "${databaseId}"`);
console.log(`${RUNS} timed runs per query after ${WARMUP} warm-ups · ${CLAIMS} concurrent claims\n`);

const totalPosts = (await list('posts', [Query.limit(1), Query.select(['$id'])])).total;
const totalMessages = (await list('messages', [Query.limit(1), Query.select(['$id'])])).total;
const totalKudos = (await list('kudos', [Query.limit(1), Query.select(['$id'])])).total;
console.log(`Dataset: ${n(totalPosts)} posts · ${n(totalMessages)} messages · ${n(totalKudos)} kudos\n`);

const fixtureIds = [];
let concurrency;

try {
  // A post with one message, so the relationship read has something to load.
  const fixture = await createFixturePost('bench: fixture post');
  fixtureIds.push(fixture.$id);
  await db.createRow({
    databaseId,
    tableId: 'messages',
    rowId: ID.unique(),
    data: { post: fixture.$id, authorId: HELPER.id, authorName: HELPER.name, body: 'hello from the bench', system: false },
  });

  console.log('Reads');
  const feed = (meters) => [
    Query.distanceLessThan('location', center, meters, true),
    Query.equal('status', ['open', 'claimed']),
    Query.orderDesc('$createdAt'),
    Query.limit(100),
  ];
  await timed('Radius feed, 3 km (spatial + status + order + limit)', () => list('posts', feed(3000)));
  await timed('Radius feed, 20 km', () => list('posts', feed(20000)));
  await timed('Full-text search on title ("ladder")', () => list('posts', [Query.search('title', 'ladder'), Query.limit(100)]));
  await timed('Pulse: groupBy category + count inside 3 km', () =>
    list('posts', [Query.distanceLessThan('location', center, 3000, true), Query.equal('status', 'open'), Query.groupBy(['category']), Query.count('$id', 'n')], { total: false }),
  );
  await timed('Heroes: groupBy helper + sum + count', () =>
    list('kudos', [Query.groupBy(['toId', 'toName']), Query.sum('points', 'points'), Query.count('$id', 'helps')], { total: false }),
  );
  await timed('Post + thread in one call (select messages.*)', () => db.getRow({ ...posts(fixture.$id), queries: [Query.select(['*', 'messages.*'])] }));
  await timed('My activity: Query.or on two indexed columns', () =>
    list('posts', [Query.or([Query.equal('authorId', BENCH.id), Query.equal('helperId', BENCH.id)]), Query.orderDesc('$updatedAt'), Query.limit(50)]),
  );
  await timed('Count only: done this week (limit 1, select $id)', () =>
    list('posts', [Query.equal('status', 'done'), Query.updatedAfter(new Date(Date.now() - 7 * 86400_000).toISOString()), Query.limit(1), Query.select(['$id'])]),
  );

  console.log('Writes');
  await timed('Atomic heart (incrementRowColumn)', () => db.incrementRowColumn({ ...posts(fixture.$id), column: 'hearts', value: 1 }));
  await timed(
    'Claim transaction (create → read → 2 staged writes → commit)',
    (i) => claimOnce(fixture.$id, i).then((r) => r === 'committed' || Promise.reject(new Error(`claim ${r}`))),
    { before: () => db.updateRow({ ...posts(fixture.$id), data: { status: 'open', helperId: null, helperName: null } }) },
  );
  await timed(
    'Complete: createOperations ×4 across 3 tables + commit',
    async () => {
      const tx = await db.createTransaction({ ttl: 60 });
      await db.createOperations({
        transactionId: tx.$id,
        operations: [
          { action: 'update', databaseId, tableId: 'posts', rowId: fixture.$id, data: { status: 'done' } },
          { action: 'create', databaseId, tableId: 'kudos', rowId: ID.unique(), data: { post: fixture.$id, fromId: BENCH.id, fromName: BENCH.name, toId: HELPER.id, toName: HELPER.name, points: 5 } },
          { action: 'create', databaseId, tableId: 'messages', rowId: ID.unique(), data: { post: fixture.$id, authorId: BENCH.id, authorName: BENCH.name, body: 'thanks', system: true } },
          { action: 'increment', databaseId, tableId: 'posts', rowId: fixture.$id, data: { column: 'replies', value: 1 } },
        ],
      });
      await db.updateTransaction({ transactionId: tx.$id, commit: true });
    },
    { before: () => db.updateRow({ ...posts(fixture.$id), data: { status: 'claimed', helperId: HELPER.id, helperName: HELPER.name } }) },
  );

  // ---- the race: CLAIMS helpers tap "I can help" on one open post at the same instant ----
  console.log(`\nConcurrency: ${CLAIMS} simultaneous claims on one post`);
  const target = await createFixturePost('bench: concurrent claim');
  fixtureIds.push(target.$id);
  const t0 = performance.now();
  const outcomes = await Promise.all(Array.from({ length: CLAIMS }, (_, i) => claimOnce(target.$id, i)));
  const wall = performance.now() - t0;
  const after = await db.getRow({ ...posts(target.$id), queries: [Query.select(['*', 'messages.*'])] });
  const count = (o) => outcomes.filter((x) => x === o).length;
  const errors = outcomes.filter((x) => String(x).startsWith('error'));
  const winner = after.helperId ? Number(String(after.helperId).replace('bench-h', '')) : null;
  concurrency = {
    claims: CLAIMS,
    committed: count('committed'),
    conflicts: count('conflict'),
    skipped: count('already-claimed'),
    errors,
    wall,
    helperId: after.helperId,
    replies: after.replies,
    messages: after.messages?.length ?? 0,
  };
  concurrency.consistent =
    concurrency.committed === 1 &&
    concurrency.errors.length === 0 &&
    concurrency.messages === 1 &&
    concurrency.replies === 1 &&
    winner !== null &&
    outcomes[winner] === 'committed';
  console.log(`  committed ${concurrency.committed} · conflict (409) ${concurrency.conflicts} · saw it taken ${concurrency.skipped} · errors ${errors.length} · ${ms(wall)} wall clock`);
  console.log(`  post after the race: helper ${after.helperId ?? 'none'} · replies ${after.replies} · messages ${concurrency.messages}`);
  console.log(concurrency.consistent ? '  ✓ exactly one claim applied, no orphaned writes' : '  ✗ INCONSISTENT STATE');
  if (errors.length) console.log(`  errors: ${[...new Set(errors)].join(' | ')}`);
} finally {
  await cleanup(fixtureIds);
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const lines = [
  `# Hearth benchmark`,
  ``,
  `Measured ${startedAt.toISOString().slice(0, 10)} against \`${host}\` from a home connection, using \`npm run bench -- --runs ${RUNS} --claims ${CLAIMS}\`.`,
  `Each figure is a full client round trip (network included), ${RUNS} runs after ${WARMUP} warm-ups, nearest-rank percentiles.`,
  ``,
  `Dataset at the time: **${n(totalPosts)} posts**, ${n(totalMessages)} messages, ${n(totalKudos)} kudos.`,
  ``,
  `| Operation | p50 | p95 | min | max |`,
  `| --- | ---: | ---: | ---: | ---: |`,
  ...results.map((r) => `| ${r.name} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.min)} | ${ms(r.max)} |`),
  ``,
  `## ${concurrency.claims} concurrent claims on one post`,
  ``,
  `${concurrency.claims} helpers ran the claim transaction at the same instant (\`Promise.all\`):`,
  ``,
  `- **${concurrency.committed} committed**, ${concurrency.conflicts} rejected with a 409 conflict on commit and rolled back, ${concurrency.skipped} read the row after it was taken and backed off`,
  `- post afterwards: 1 helper, replies = ${concurrency.replies}, system messages = ${concurrency.messages} (so ${concurrency.messages - 1} orphaned writes)`,
  `- all ${concurrency.claims} finished in ${ms(concurrency.wall)} wall clock`,
  `- invariant check: ${concurrency.consistent ? '**passed**' : '**FAILED**'}`,
  ``,
];
const report = lines.join('\n');

console.log(`\n${report}`);
if (WRITE) {
  writeFileSync(new URL('../docs/benchmarks.md', import.meta.url), report);
  console.log('Written to docs/benchmarks.md');
}
process.exit(concurrency.consistent ? 0 : 1);
