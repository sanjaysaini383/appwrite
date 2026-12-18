import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { distanceKm, formatDistance, hueFor, initials, timeAgo, timeLeft } from './format';
import type { LngLat } from './types';

const BENGALURU: LngLat = [77.5946, 12.9716];
const CHENNAI: LngLat = [80.2707, 13.0827];

describe('distanceKm', () => {
  it('is zero for the same point', () => {
    expect(distanceKm(BENGALURU, BENGALURU)).toBe(0);
  });

  it('matches the known Bengaluru → Chennai great-circle distance (about 290 km)', () => {
    const km = distanceKm(BENGALURU, CHENNAI);
    expect(km).toBeGreaterThan(285);
    expect(km).toBeLessThan(295);
  });

  it('is symmetric', () => {
    expect(distanceKm(BENGALURU, CHENNAI)).toBeCloseTo(distanceKm(CHENNAI, BENGALURU), 9);
  });

  it('treats 0.009° of latitude as about one kilometre', () => {
    expect(distanceKm([0, 0], [0, 0.009])).toBeCloseTo(1.0, 1);
  });
});

describe('formatDistance', () => {
  it('never shows less than 50 m', () => {
    expect(formatDistance(0.001)).toBe('50 m');
    expect(formatDistance(0.02)).toBe('50 m');
  });

  it('rounds sub-kilometre distances to 50 m steps', () => {
    expect(formatDistance(0.37)).toBe('350 m');
    expect(formatDistance(0.5)).toBe('500 m');
  });

  it('shows one decimal under 10 km and whole numbers above', () => {
    expect(formatDistance(1)).toBe('1.0 km');
    expect(formatDistance(2.345)).toBe('2.3 km');
    expect(formatDistance(12.6)).toBe('13 km');
  });
});

describe('relative time', () => {
  const NOW = new Date('2026-12-18T12:00:00Z');
  const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000).toISOString();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('timeAgo steps from "just now" through minutes, hours and days', () => {
    expect(timeAgo(at(-10))).toBe('just now');
    expect(timeAgo(at(-44))).toBe('just now');
    expect(timeAgo(at(-45))).toBe('1m ago');
    expect(timeAgo(at(-5 * 60))).toBe('5m ago');
    expect(timeAgo(at(-90 * 60))).toBe('2h ago');
    expect(timeAgo(at(-3 * 86400))).toBe('3d ago');
  });

  it('timeLeft handles missing, expired and future deadlines', () => {
    expect(timeLeft(null)).toBeNull();
    expect(timeLeft(at(-1))).toBe('expired');
    expect(timeLeft(at(30 * 60))).toBe('30m left');
    expect(timeLeft(at(5 * 3600))).toBe('5h left');
    expect(timeLeft(at(47 * 3600))).toBe('47h left');
    expect(timeLeft(at(3 * 86400))).toBe('3d left');
  });

  it('timeLeft never shows "0m left" for a deadline seconds away', () => {
    expect(timeLeft(at(5))).toBe('1m left');
  });
});

describe('initials', () => {
  it('takes the first letter of up to two words, upper-cased', () => {
    expect(initials('Asha Rao')).toBe('AR');
    expect(initials('dev')).toBe('D');
    expect(initials('  Priya   Nair Kumar ')).toBe('PN');
  });

  it('is empty for an empty name', () => {
    expect(initials('')).toBe('');
  });
});

describe('hueFor', () => {
  it('is deterministic and stays inside the colour wheel', () => {
    for (const id of ['a', 'seed-asha', '64f1c2a9b7e3d', '']) {
      const h = hueFor(id);
      expect(h).toBe(hueFor(id));
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(360);
    }
  });

  it('gives neighbouring ids different hues', () => {
    expect(hueFor('a')).toBe(97);
    expect(hueFor('b')).toBe(98);
    expect(hueFor('seed-asha')).not.toBe(hueFor('seed-rohan'));
  });
});
