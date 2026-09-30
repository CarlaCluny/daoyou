import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NPC_SETTINGS,
  NpcCreateSchema,
  npcDay,
  NpcSettingsSchema,
} from './npcActors';
import { npcBudgetAllows, npcCommandIsFresh, npcCounters } from './npcPolicy';
describe('autonomous actor limits', () => {
  const config = { ...DEFAULT_NPC_SETTINGS, enabled: true };
  const empty = { actionsToday: 0, listingsToday: 0, rankingsToday: 0 };
  it('stops all new dispatch when disabled', () =>
    expect(npcBudgetAllows(DEFAULT_NPC_SETTINGS, empty, 'mail')).toBe(false));
  it('caps all action kinds, including ongoing battles', () =>
    expect(
      npcBudgetAllows(config, { ...empty, actionsToday: 24 }, 'realm_battle'),
    ).toBe(false));
  it('caps auction and rank independently', () => {
    expect(
      npcBudgetAllows(config, { ...empty, listingsToday: 2 }, 'auction'),
    ).toBe(false);
    expect(
      npcBudgetAllows(config, { ...empty, rankingsToday: 2 }, 'ranking'),
    ).toBe(false);
    expect(
      npcBudgetAllows(config, { ...empty, listingsToday: 2 }, 'cultivate'),
    ).toBe(true);
  });
  it('allows a final budgeted action', () =>
    expect(
      npcBudgetAllows(
        config,
        { actionsToday: 23, listingsToday: 1, rankingsToday: 1 },
        'auction',
      ),
    ).toBe(true));
  it('disables entry while allowing existing realm continuation', () => {
    const s = { ...config, secretRealmEnabled: false };
    expect(npcBudgetAllows(s, empty, 'realm_start')).toBe(false);
    expect(npcBudgetAllows(s, empty, 'realm_continue')).toBe(true);
  });
  it('recovers an already reserved rank challenge without admitting a new one', () => {
    const settings = { ...config, rankingEnabled: false };
    const spent = { ...empty, rankingsToday: settings.rankingChallengesPerDay };
    expect(npcBudgetAllows(settings, spent, 'ranking')).toBe(false);
    expect(npcBudgetAllows(settings, spent, 'ranking_recover')).toBe(true);
    expect(
      npcBudgetAllows(
        { ...settings, enabled: false },
        spent,
        'ranking_recover',
      ),
    ).toBe(false);
    expect(
      npcBudgetAllows(
        settings,
        { ...spent, actionsToday: settings.actionsPerDay },
        'ranking_recover',
      ),
    ).toBe(false);
  });
  it('resets budgets at Shanghai midnight', () => {
    const before = new Date('2026-09-12T15:59:59Z'),
      after = new Date('2026-09-12T16:00:00Z');
    expect(npcDay(before)).toBe('2026-09-12');
    expect(npcDay(after)).toBe('2026-09-13');
    expect(
      npcCounters(npcDay(after), {
        day: npcDay(before),
        actionsToday: 24,
        listingsToday: 2,
        rankingsToday: 2,
      }),
    ).toEqual(empty);
  });
  it('does not reset budget within the same day', () =>
    expect(
      npcCounters('2026-09-12', {
        day: '2026-09-12',
        actionsToday: 24,
        listingsToday: 2,
        rankingsToday: 2,
      }),
    ).toEqual({ actionsToday: 24, listingsToday: 2, rankingsToday: 2 }));
  it('drops stale queued cron jobs after restart', () => {
    const now = new Date('2026-09-12T10:00:00Z');
    expect(npcCommandIsFresh(new Date(now.getTime() - 120001), now)).toBe(
      false,
    );
    expect(npcCommandIsFresh(new Date(now.getTime() - 60000), now)).toBe(true);
    expect(npcCommandIsFresh(new Date(now.getTime() + 31000), now)).toBe(false);
  });
  it('rejects unbounded creation and frequency', () => {
    expect(
      NpcCreateSchema.safeParse({ count: 21, requestId: crypto.randomUUID() })
        .success,
    ).toBe(false);
    expect(
      NpcSettingsSchema.safeParse({ ...config, intervalMinutes: 0 }).success,
    ).toBe(false);
    expect(
      NpcSettingsSchema.safeParse({ ...config, actionsPerDay: 49 }).success,
    ).toBe(false);
  });
});
