// The feed's pure logic: how the map's filters become a TablesDB query, and
// how a realtime row event is folded into the list already on screen.
// No SDK calls here, so every rule is unit-tested in feed.test.ts.

import { Query } from 'appwrite';
import { distanceKm } from './format';
import type { Category, Kind, LngLat, Post } from './types';

/** What the map is currently asking for. */
export type Filters = {
  center: LngLat;
  radiusKm: number;
  kind: Kind | 'all';
  category: Category | 'all';
  search: string;
  showDone: boolean;
};

export type RowAction = 'create' | 'update' | 'delete';

/** Appwrite full-text search needs at least this many characters. */
export const MIN_SEARCH = 3;
/** Rows per feed query. */
export const FEED_LIMIT = 100;

/** The trimmed search term, or null when it is too short to send to the database. */
export function searchTerm(f: Filters): string | null {
  const s = f.search.trim();
  return s.length >= MIN_SEARCH ? s : null;
}

/** The TablesDB query for "open posts near here, newest first", with the active filters applied. */
export function nearbyQueries(f: Filters): string[] {
  const queries = [
    // Spatial index on `location` → radius search done by the database, not the browser.
    Query.distanceLessThan('location', f.center, f.radiusKm * 1000, true),
    Query.equal('status', f.showDone ? ['open', 'claimed', 'done'] : ['open', 'claimed']),
    Query.orderDesc('$createdAt'),
    Query.limit(FEED_LIMIT),
  ];
  if (f.kind !== 'all') queries.push(Query.equal('kind', f.kind));
  if (f.category !== 'all') queries.push(Query.equal('category', f.category));
  const term = searchTerm(f);
  // Full-text index on `title`.
  if (term) queries.push(Query.search('title', term));
  return queries;
}

/** Client-side mirror of nearbyQueries, used to decide whether a pushed row belongs on screen. */
export function matches(p: Post, f: Filters): boolean {
  if (distanceKm(f.center, p.location) > f.radiusKm) return false;
  if (!f.showDone && p.status === 'done') return false;
  if (f.kind !== 'all' && p.kind !== f.kind) return false;
  if (f.category !== 'all' && p.category !== f.category) return false;
  const term = searchTerm(f);
  if (term && !p.title.toLowerCase().includes(term.toLowerCase())) return false;
  return true;
}

/**
 * Fold one realtime row event into the feed:
 *  - delete → the row is removed
 *  - create/update that fits the filters → inserted at the top, or merged in place
 *  - create/update that no longer fits → removed (marked done, moved out of radius, …)
 * Never produces duplicates and never reorders rows that were already there.
 */
export function applyRowEvent(list: Post[], action: RowAction, row: Post, f: Filters): Post[] {
  if (action === 'delete') return list.filter((x) => x.$id !== row.$id);
  const exists = list.some((x) => x.$id === row.$id);
  const fits = matches(row, f);
  if (exists) return fits ? list.map((x) => (x.$id === row.$id ? { ...x, ...row } : x)) : list.filter((x) => x.$id !== row.$id);
  return fits ? [row, ...list] : list;
}
