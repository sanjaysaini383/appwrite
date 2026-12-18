// A tiny in-memory log of every TablesDB call the app makes, so the
// Query Inspector panel can show exactly how Hearth uses the database,
// plus running statistics for the session (call count, p50/p95 latency,
// errors, realtime pushes).

export type LogEntry = {
  id: number;
  at: number;
  op: string;
  table: string;
  detail: string[];
  ms?: number;
  ok?: boolean;
  error?: string;
  note?: string;
};

export type Stats = {
  /** Tracked TablesDB calls that have finished, ok or not. */
  calls: number;
  errors: number;
  /** Rows pushed over the Realtime websocket. */
  realtime: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
};

type Listener = (entries: LogEntry[], stats: Stats) => void;

/** Entries kept for the panel. */
const WINDOW = 80;
/** Latency samples kept for the percentiles. */
const SAMPLES = 1000;

let seq = 0;
let entries: LogEntry[] = [];
let samples: number[] = [];
let calls = 0;
let errors = 0;
let realtime = 0;
const listeners = new Set<Listener>();

/** Nearest-rank percentile of an unsorted sample, or null when there is none. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank]!;
}

export function getStats(): Stats {
  return {
    calls,
    errors,
    realtime,
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    max: samples.length ? Math.max(...samples) : null,
  };
}

const emit = () => {
  const stats = getStats();
  listeners.forEach((l) => l(entries, stats));
};

export function subscribeLog(listener: Listener) {
  listeners.add(listener);
  listener(entries, getStats());
  return () => void listeners.delete(listener);
}

export function clearLog() {
  entries = [];
  samples = [];
  calls = errors = realtime = 0;
  emit();
}

/** Appwrite queries are JSON strings; render them like the SDK call that built them. */
export function prettyQuery(raw: string | object): string {
  try {
    const q = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { method: string; attribute?: string; values?: unknown[] };
    const args: string[] = [];
    if (q.attribute) args.push(JSON.stringify(q.attribute));
    // Geo queries pack [point, distance, meters] into a single value; unpack for readability.
    if (q.method.startsWith('distance') && Array.isArray(q.values?.[0])) {
      const [point, distance, meters] = q.values[0] as [number[], number, boolean];
      args.push(`[${point.map((n) => n.toFixed(4)).join(', ')}]`, String(distance), String(meters));
    } else if (q.values?.length) {
      // Logical queries (or/and) nest whole queries, as JSON strings or objects.
      const isQuery = (v: unknown) => (typeof v === 'string' && v.startsWith('{')) || (typeof v === 'object' && v !== null && 'method' in v);
      const nested = q.values.every(isQuery);
      args.push(nested ? `[${(q.values as (string | object)[]).map(prettyQuery).join(', ')}]` : q.values.map((v) => JSON.stringify(v)).join(', '));
    }
    return `Query.${q.method}(${args.join(', ')})`;
  } catch {
    return typeof raw === 'string' ? raw : JSON.stringify(raw);
  }
}

/** Record something that is not a timed call: a realtime push, a rollback, a note. */
export function logEvent(op: string, table: string, detail: string[] = [], note?: string) {
  if (op.startsWith('realtime')) realtime += 1;
  entries = [{ id: ++seq, at: Date.now(), op, table, detail, ok: true, note }, ...entries].slice(0, WINDOW);
  emit();
}

/** Wrap a TablesDB call so it is timed, recorded and counted. */
export async function track<T>(op: string, table: string, detail: string[], fn: () => Promise<T>, note?: string): Promise<T> {
  const entry: LogEntry = { id: ++seq, at: Date.now(), op, table, detail, note };
  entries = [entry, ...entries].slice(0, WINDOW);
  emit();
  const start = performance.now();
  try {
    const result = await fn();
    entry.ok = true;
    return result;
  } catch (err) {
    entry.ok = false;
    entry.error = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    entry.ms = Math.round(performance.now() - start);
    calls += 1;
    if (entry.ok === false) errors += 1;
    samples.push(entry.ms);
    if (samples.length > SAMPLES) samples.shift();
    entries = [...entries];
    emit();
  }
}
