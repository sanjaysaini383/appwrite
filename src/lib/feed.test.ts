import { describe, expect, it } from 'vitest';
import { applyRowEvent, FEED_LIMIT, matches, nearbyQueries, searchTerm, type Filters } from './feed';
import type { LngLat, Post } from './types';

const CENTER: LngLat = [77.5946, 12.9716];
/** About 5 km north of CENTER: outside a 3 km radius, inside 20 km. */
const FAR: LngLat = [77.5946, 12.9716 + 0.045];

const base: Filters = { center: CENTER, radiusKm: 3, kind: 'all', category: 'all', search: '', showDone: false };

type RawQuery = { method: string; attribute?: string; values?: unknown[] };
const parse = (q: string | object): RawQuery => (typeof q === 'string' ? JSON.parse(q) : q) as RawQuery;
const find = (qs: string[], method: string, attribute?: string) =>
  qs.map(parse).find((q) => q.method === method && (attribute === undefined || q.attribute === attribute));

let seq = 0;
function post(over: Partial<Post> = {}): Post {
  seq += 1;
  return {
    $id: `p${seq}`,
    $sequence: seq,
    $createdAt: '2026-12-18T10:00:00.000Z',
    $updatedAt: '2026-12-18T10:00:00.000Z',
    $permissions: [],
    $databaseId: 'hearth',
    $tableId: 'posts',
    kind: 'request',
    category: 'tools',
    title: 'Need a ladder for 10 minutes',
    body: null,
    location: CENTER,
    status: 'open',
    urgency: 'normal',
    authorId: 'u1',
    authorName: 'Asha',
    helperId: null,
    helperName: null,
    hearts: 0,
    replies: 0,
    expiresAt: null,
    ...over,
  } as Post;
}

describe('searchTerm', () => {
  it('needs at least three characters after trimming', () => {
    expect(searchTerm({ ...base, search: '' })).toBeNull();
    expect(searchTerm({ ...base, search: ' la ' })).toBeNull();
    expect(searchTerm({ ...base, search: ' lad ' })).toBe('lad');
  });
});

describe('nearbyQueries', () => {
  it('always sends a spatial radius, an open/claimed status filter, newest-first order and a limit', () => {
    const qs = nearbyQueries(base);
    expect(qs.map((q) => parse(q).method)).toEqual(['distanceLessThan', 'equal', 'orderDesc', 'limit']);
    expect(find(qs, 'distanceLessThan')?.values?.[0]).toEqual([CENTER, 3000, true]);
    expect(find(qs, 'equal', 'status')?.values).toEqual(['open', 'claimed']);
    expect(find(qs, 'orderDesc')?.attribute).toBe('$createdAt');
    expect(find(qs, 'limit')?.values).toEqual([FEED_LIMIT]);
  });

  it('converts the radius from kilometres to metres', () => {
    expect(find(nearbyQueries({ ...base, radiusKm: 0.5 }), 'distanceLessThan')?.values?.[0]).toEqual([CENTER, 500, true]);
    expect(find(nearbyQueries({ ...base, radiusKm: 20 }), 'distanceLessThan')?.values?.[0]).toEqual([CENTER, 20000, true]);
  });

  it('includes completed posts only when asked', () => {
    expect(find(nearbyQueries({ ...base, showDone: true }), 'equal', 'status')?.values).toEqual(['open', 'claimed', 'done']);
  });

  it('adds kind and category filters only when they are not "all"', () => {
    expect(find(nearbyQueries(base), 'equal', 'kind')).toBeUndefined();
    expect(find(nearbyQueries(base), 'equal', 'category')).toBeUndefined();
    const qs = nearbyQueries({ ...base, kind: 'offer', category: 'food' });
    expect(find(qs, 'equal', 'kind')?.values).toEqual(['offer']);
    expect(find(qs, 'equal', 'category')?.values).toEqual(['food']);
  });

  it('only sends a full-text search once the term is long enough', () => {
    expect(find(nearbyQueries({ ...base, search: 'la' }), 'search')).toBeUndefined();
    expect(find(nearbyQueries({ ...base, search: '  ladder  ' }), 'search')?.values).toEqual(['ladder']);
  });
});

describe('matches', () => {
  it('accepts an open post inside the radius', () => {
    expect(matches(post(), base)).toBe(true);
  });

  it('rejects a post outside the radius and accepts it when the radius grows', () => {
    expect(matches(post({ location: FAR }), base)).toBe(false);
    expect(matches(post({ location: FAR }), { ...base, radiusKm: 20 })).toBe(true);
  });

  it('hides completed posts unless showDone is on', () => {
    expect(matches(post({ status: 'done' }), base)).toBe(false);
    expect(matches(post({ status: 'done' }), { ...base, showDone: true })).toBe(true);
    expect(matches(post({ status: 'claimed' }), base)).toBe(true);
  });

  it('applies kind and category filters', () => {
    expect(matches(post({ kind: 'offer' }), { ...base, kind: 'request' })).toBe(false);
    expect(matches(post({ kind: 'offer' }), { ...base, kind: 'offer' })).toBe(true);
    expect(matches(post({ category: 'food' }), { ...base, category: 'tools' })).toBe(false);
  });

  it('matches the search term case-insensitively and ignores short terms', () => {
    expect(matches(post(), { ...base, search: 'LADDER' })).toBe(true);
    expect(matches(post(), { ...base, search: 'drill' })).toBe(false);
    expect(matches(post(), { ...base, search: 'zz' })).toBe(true);
  });
});

describe('applyRowEvent', () => {
  it('removes a deleted row and leaves the rest untouched', () => {
    const [a, b, c] = [post(), post(), post()];
    expect(applyRowEvent([a, b, c], 'delete', b, base)).toEqual([a, c]);
  });

  it('ignores a delete for a row that is not on screen', () => {
    const [a, b] = [post(), post()];
    expect(applyRowEvent([a, b], 'delete', post(), base)).toEqual([a, b]);
  });

  it('puts a new matching row at the top', () => {
    const [a, b] = [post(), post()];
    const fresh = post();
    expect(applyRowEvent([a, b], 'create', fresh, base)).toEqual([fresh, a, b]);
  });

  it('drops a new row that does not fit the current filters', () => {
    const [a] = [post()];
    expect(applyRowEvent([a], 'create', post({ location: FAR }), base)).toEqual([a]);
    expect(applyRowEvent([a], 'create', post({ kind: 'offer' }), { ...base, kind: 'request' })).toEqual([a]);
  });

  it('merges an update into the existing row without reordering', () => {
    const [a, b, c] = [post(), post(), post()];
    const updated = { ...b, status: 'claimed', helperId: 'u2', helperName: 'Rohan', replies: 1 } as Post;
    const next = applyRowEvent([a, b, c], 'update', updated, base);
    expect(next.map((p) => p.$id)).toEqual([a.$id, b.$id, c.$id]);
    expect(next[1]).toMatchObject({ status: 'claimed', helperName: 'Rohan', replies: 1 });
  });

  it('removes a row once an update makes it stop matching (e.g. marked done)', () => {
    const [a, b] = [post(), post()];
    expect(applyRowEvent([a, b], 'update', { ...a, status: 'done' } as Post, base)).toEqual([b]);
  });

  it('keeps a row that was marked done when completed posts are shown', () => {
    const [a, b] = [post(), post()];
    const next = applyRowEvent([a, b], 'update', { ...a, status: 'done' } as Post, { ...base, showDone: true });
    expect(next.map((p) => p.status)).toEqual(['done', 'open']);
  });

  it('inserts an updated row that was not on screen but now fits', () => {
    const [a] = [post()];
    const movedIn = post({ location: CENTER });
    expect(applyRowEvent([a], 'update', movedIn, base)).toEqual([movedIn, a]);
  });

  it('never duplicates a row that is created twice', () => {
    const a = post();
    const once = applyRowEvent([], 'create', a, base);
    const twice = applyRowEvent(once, 'create', a, base);
    expect(twice).toHaveLength(1);
  });
});
