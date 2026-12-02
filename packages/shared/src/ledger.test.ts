import { describe, expect, it } from 'vitest';
import { allocatePromises, daysBetween, headlinePromise } from './ledger';

const d = (s: string) => new Date(s);

describe('allocatePromises', () => {
  const p1 = { id: 'p1', amount: 1500, date: '2026-12-05', createdAt: d('2026-11-30T05:00:00Z'), cancelled: false };

  it('nothing paid yet: waiting, whole amount pending', () => {
    expect(allocatePromises([p1], [], '2026-12-01').get('p1')).toEqual({ paid: 0, remaining: 1500, state: 'pending', keptAt: null });
  });
  it('part payment leaves the rest pending', () => {
    const r = allocatePromises([p1], [{ amount: 1000, at: d('2026-12-01T06:00:00Z') }], '2026-12-02').get('p1')!;
    expect(r).toMatchObject({ paid: 1000, remaining: 500, state: 'partial' });
  });
  it('several payments add up to keep it', () => {
    const r = allocatePromises([p1], [{ amount: 1000, at: d('2026-12-01T06:00:00Z') }, { amount: 500.004, at: d('2026-12-03T06:00:00Z') }], '2026-12-04').get('p1')!;
    expect(r).toMatchObject({ paid: 1500, remaining: 0, state: 'kept' });
    expect(r.keptAt?.toISOString()).toBe('2026-12-03T06:00:00.000Z');
  });
  it('date passed with money pending: broken (still shows what was paid)', () => {
    expect(allocatePromises([p1], [{ amount: 200, at: d('2026-12-01T06:00:00Z') }], '2026-12-06').get('p1')).toMatchObject({ paid: 200, remaining: 1300, state: 'broken' });
  });
  it('paying on the promised day keeps it; the day after without payment breaks it', () => {
    expect(allocatePromises([p1], [], '2026-12-05').get('p1')!.state).toBe('pending');
    expect(allocatePromises([p1], [], '2026-12-06').get('p1')!.state).toBe('broken');
  });
  it('payments made before the promise do not count', () => {
    expect(allocatePromises([p1], [{ amount: 5000, at: d('2026-11-29T06:00:00Z') }], '2026-12-01').get('p1')).toMatchObject({ paid: 0, state: 'pending' });
  });
  it('money goes to the oldest promise first, then the next', () => {
    const p2 = { id: 'p2', amount: 1000, date: '2026-12-20', createdAt: d('2026-12-02T05:00:00Z'), cancelled: false };
    const r = allocatePromises([p2, p1], [{ amount: 2000, at: d('2026-12-03T06:00:00Z') }], '2026-12-04');
    expect(r.get('p1')).toMatchObject({ paid: 1500, state: 'kept' });
    expect(r.get('p2')).toMatchObject({ paid: 500, remaining: 500, state: 'partial' });
  });
  it('cancelled promises take no money', () => {
    const r = allocatePromises([{ ...p1, cancelled: true }], [{ amount: 2000, at: d('2026-12-03T06:00:00Z') }], '2026-12-10');
    expect(r.get('p1')).toMatchObject({ paid: 0, state: 'cancelled' });
  });
  it('older promises without an amount are kept by any later payment, without using the money', () => {
    const old = { id: 'old', amount: null, date: '2026-12-05', createdAt: d('2026-11-30T04:00:00Z'), cancelled: false };
    const r = allocatePromises([old, p1], [{ amount: 1500, at: d('2026-12-01T06:00:00Z') }], '2026-12-02');
    expect(r.get('old')).toMatchObject({ state: 'kept', remaining: 0 });
    expect(r.get('p1')).toMatchObject({ state: 'kept', paid: 1500 });
  });
});

describe('helpers', () => {
  it('daysBetween', () => {
    expect(daysBetween('2026-11-30', '2026-12-05')).toBe(5);
    expect(daysBetween('2026-12-05', '2026-12-01')).toBe(-4);
  });
  it('headline promise: broken beats the nearest open one, kept ones ignored', () => {
    const list = [
      { id: 'a', state: 'pending' as const, date: '2026-12-02' },
      { id: 'b', state: 'broken' as const, date: '2026-11-20' },
      { id: 'c', state: 'kept' as const, date: '2026-11-01' },
    ];
    expect(headlinePromise(list)?.id).toBe('b');
    expect(headlinePromise(list.filter((x) => x.id !== 'b'))?.id).toBe('a');
    expect(headlinePromise([list[2]])).toBeNull();
  });
});
