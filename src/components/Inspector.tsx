import { useEffect, useState } from 'react';
import { ChevronDown, Database } from 'lucide-react';
import { clearLog, getStats, subscribeLog, type LogEntry, type Stats } from '../lib/inspector';

const ms = (v: number | null) => (v === null ? '–' : `${v} ms`);

export function Inspector({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [stats, setStats] = useState<Stats>(getStats);
  useEffect(
    () =>
      subscribeLog((e, s) => {
        setEntries(e);
        setStats(s);
      }),
    [],
  );
  const latest = entries[0];

  return (
    <div className={`inspector ${open ? 'inspector--open' : ''}`}>
      <button className="inspector__toggle" onClick={onToggle} aria-expanded={open}>
        <Database size={14} className="inspector__bolt" />
        <span>TablesDB</span>
        <span className="inspector__count" title="TablesDB calls this session">
          {stats.calls}
        </span>
        {open && <ChevronDown size={14} />}
        {latest && !open && (
          <span className="inspector__peek">
            {latest.op} <em>{latest.table}</em>
          </span>
        )}
      </button>
      {open && (
        <div className="inspector__panel">
          <div className="inspector__head">
            <div>
              <strong>Query Inspector</strong>
              <span>Every Appwrite TablesDB call this page makes, live.</span>
            </div>
            <button className="btn btn--ghost btn--sm" onClick={clearLog}>
              Clear
            </button>
          </div>
          <dl className="inspector__stats" aria-label="Session statistics">
            <div>
              <dt>calls</dt>
              <dd>{stats.calls}</dd>
            </div>
            <div>
              <dt>p50</dt>
              <dd>{ms(stats.p50)}</dd>
            </div>
            <div>
              <dt>p95</dt>
              <dd>{ms(stats.p95)}</dd>
            </div>
            <div>
              <dt>slowest</dt>
              <dd>{ms(stats.max)}</dd>
            </div>
            <div className={stats.errors ? 'is-err' : ''}>
              <dt>errors</dt>
              <dd>{stats.errors}</dd>
            </div>
            <div>
              <dt>realtime</dt>
              <dd>{stats.realtime}</dd>
            </div>
          </dl>
          <ol className="inspector__list">
            {entries.map((e) => (
              <li key={e.id} className={`log ${e.ok === false ? 'log--err' : ''} ${e.op.startsWith('realtime') ? 'log--rt' : ''}`}>
                <div className="log__line">
                  <code className="log__op">{e.op}</code>
                  <span className="log__table">{e.table}</span>
                  <span className="log__ms">{e.ms === undefined ? (e.ok ? '' : '…') : `${e.ms} ms`}</span>
                </div>
                {e.detail.map((d, i) => (
                  <code key={i} className="log__detail">
                    {d}
                  </code>
                ))}
                {e.note && <div className="log__note">{e.note}</div>}
                {e.error && <div className="log__note log__note--err">{e.error}</div>}
              </li>
            ))}
            {!entries.length && <li className="log log--empty">Interact with the map to see queries.</li>}
          </ol>
        </div>
      )}
    </div>
  );
}
