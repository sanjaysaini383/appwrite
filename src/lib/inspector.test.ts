import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Query } from 'appwrite';
import { clearLog, getStats, logEvent, percentile, prettyQuery, subscribeLog, track, type LogEntry, type Stats } from './inspector';

/** Snapshot of the log as the panel would see it right now. */
function snapshot(): { entries: LogEntry[]; stats: Stats } {
  let seen!: { entries: LogEntry[]; stats: Stats };
  const off = subscribeLog((entries, stats) => (seen = { entries, stats }));
  off();
  return seen;
}

/** Make the next `pairs` tracked calls take the given durations, in order. */
function stubDurations(...durations: number[]) {
  const ticks: number[] = [];
  let t = 0;
  for (const d of durations) {
    ticks.push(t, t + d);
    t += d + 1000;
  }
  const spy = vi.spyOn(performance, 'now');
  ticks.forEach((v) => spy.mockReturnValueOnce(v));
}

beforeEach(() => clearLog());
afterEach(() => vi.restoreAllMocks());

describe('prettyQuery', () => {
  it('renders a simple equality like the SDK call that built it', () => {
    expect(prettyQuery(Query.equal('status', 'open'))).toBe('Query.equal("status", "open")');
    expect(prettyQuery(Query.equal('status', ['open', 'claimed']))).toBe('Query.equal("status", "open", "claimed")');
  });

  it('unpacks geo queries and rounds the point to four decimals', () => {
    expect(prettyQuery(Query.distanceLessThan('location', [77.59461, 12.97162], 3000, true))).toBe(
      'Query.distanceLessThan("location", [77.5946, 12.9716], 3000, true)',
    );
  });

  it('nests logical queries', () => {
    expect(prettyQuery(Query.or([Query.equal('authorId', 'u1'), Query.equal('helperId', 'u1')]))).toBe(
      'Query.or([Query.equal("authorId", "u1"), Query.equal("helperId", "u1")])',
    );
  });

  it('accepts nested queries given as JSON strings', () => {
    const inner = JSON.stringify({ method: 'equal', attribute: 'a', values: [1] });
    expect(prettyQuery(JSON.stringify({ method: 'and', values: [inner] }))).toBe('Query.and([Query.equal("a", 1)])');
  });

  it('handles queries without an attribute or without values', () => {
    expect(prettyQuery(Query.limit(100))).toBe('Query.limit(100)');
    expect(prettyQuery(Query.select(['*', 'messages.*']))).toBe('Query.select("*", "messages.*")');
    expect(prettyQuery(Query.orderDesc('$createdAt'))).toBe('Query.orderDesc("$createdAt")');
  });

  it('passes through anything that is not a query', () => {
    expect(prettyQuery('rowId: abc')).toBe('rowId: abc');
    expect(prettyQuery({ foo: 1 })).toBe('{"foo":1}');
  });
});

describe('track', () => {
  it('returns the result and records the call as ok with its timing', async () => {
    stubDurations(250);
    const result = await track('listRows', 'posts', ['Query.limit(100)'], async () => 42, 'note');
    expect(result).toBe(42);
    const { entries } = snapshot();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ op: 'listRows', table: 'posts', detail: ['Query.limit(100)'], ok: true, ms: 250, note: 'note' });
  });

  it('records a failure with its message, counts it, and rethrows', async () => {
    await expect(track('getRow', 'posts', [], async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    const { entries, stats } = snapshot();
    expect(entries[0]).toMatchObject({ op: 'getRow', ok: false, error: 'boom' });
    expect(entries[0]!.ms).toBeTypeOf('number');
    expect(stats.errors).toBe(1);
  });

  it('stringifies a non-Error rejection', async () => {
    await expect(track('getRow', 'posts', [], async () => Promise.reject('plain string'))).rejects.toBe('plain string');
    expect(snapshot().entries[0]).toMatchObject({ ok: false, error: 'plain string' });
  });

  it('lists the newest entry first', async () => {
    await track('first', 'posts', [], async () => 1);
    await track('second', 'posts', [], async () => 2);
    expect(snapshot().entries.map((e) => e.op)).toEqual(['second', 'first']);
  });

  it('shows a pending entry before the call resolves', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const call = track('slow', 'posts', [], () => gate);
    const pending = snapshot().entries[0]!;
    expect(pending.op).toBe('slow');
    expect(pending.ok).toBeUndefined();
    expect(pending.ms).toBeUndefined();
    release();
    await call;
    expect(snapshot().entries[0]!.ok).toBe(true);
  });
});

describe('log window and subscriptions', () => {
  it('keeps only the latest 80 entries for the panel', () => {
    for (let i = 0; i < 100; i++) logEvent(`event ${i}`, 'posts');
    const { entries } = snapshot();
    expect(entries).toHaveLength(80);
    expect(entries[0]!.op).toBe('event 99');
    expect(entries[79]!.op).toBe('event 20');
  });

  it('calls a new subscriber immediately, on every change, and not after unsubscribing', async () => {
    const seen: number[] = [];
    const off = subscribeLog((entries) => seen.push(entries.length));
    expect(seen).toEqual([0]);
    logEvent('realtime:create', 'posts');
    await track('listRows', 'posts', [], async () => 1); // start + finish = two notifications
    expect(seen).toEqual([0, 1, 2, 2]);
    off();
    logEvent('realtime:update', 'posts');
    expect(seen).toEqual([0, 1, 2, 2]);
  });

  it('clearLog empties the panel and resets the session statistics', async () => {
    logEvent('realtime:create', 'posts');
    await track('listRows', 'posts', [], async () => 1);
    clearLog();
    const { entries, stats } = snapshot();
    expect(entries).toEqual([]);
    expect(stats).toEqual({ calls: 0, errors: 0, realtime: 0, p50: null, p95: null, max: null });
  });
});

describe('session statistics', () => {
  it('percentile uses nearest rank', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([3, 1, 2], 50)).toBe(2);
    const ten = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
    expect(percentile(ten, 50)).toBe(5);
    expect(percentile(ten, 95)).toBe(10);
    expect(percentile(ten, 100)).toBe(10);
  });

  it('aggregates completed calls, errors, realtime pushes and latency percentiles', async () => {
    stubDurations(10, 20, 30, 40, 50);
    for (let i = 0; i < 4; i++) await track('listRows', 'posts', [], async () => i);
    await track('getRow', 'posts', [], async () => Promise.reject(new Error('nope'))).catch(() => undefined);
    logEvent('realtime:create', 'posts');
    logEvent('realtime:update', 'messages');
    logEvent('updateTransaction', '—', ['rollback: true']); // not a push, not a timed call
    expect(getStats()).toEqual({ calls: 5, errors: 1, realtime: 2, p50: 30, p95: 50, max: 50 });
  });

  it('keeps the latency window bounded so a long session does not grow memory', async () => {
    const spy = vi.spyOn(performance, 'now');
    let t = 0;
    spy.mockImplementation(() => (t += 1)); // every call takes 1 ms, except the last
    for (let i = 0; i < 1000; i++) await track('listRows', 'posts', [], async () => i);
    spy.mockImplementation(() => (t += 500));
    await track('listRows', 'posts', [], async () => 'slow');
    const stats = getStats();
    expect(stats.calls).toBe(1001);
    expect(stats.max).toBe(500);
    expect(stats.p95).toBe(1); // the window holds the latest 1000 samples: 999 × 1 ms + one 500 ms
  });

  it('counts calls beyond the 80-entry panel window', async () => {
    for (let i = 0; i < 90; i++) await track('listRows', 'posts', [], async () => i);
    expect(snapshot().entries).toHaveLength(80);
    expect(getStats().calls).toBe(90);
  });
});
