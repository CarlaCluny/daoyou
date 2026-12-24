import { type NpcActionKind, type NpcSettings } from './npcActors.js';
export function npcBudgetAllows(
  settings: NpcSettings,
  counters: {
    actionsToday: number;
    listingsToday: number;
    rankingsToday: number;
  },
  kind: NpcActionKind,
): boolean {
  if (!settings.enabled || counters.actionsToday >= settings.actionsPerDay)
    return false;
  // Finishing a previously reserved V6 challenge spends no new ranking quota.
  // It still obeys the world switch and total action budget checked above.
  if (kind === 'ranking_recover') return true;
  if (kind === 'auction')
    return (
      settings.auctionEnabled &&
      counters.listingsToday < settings.listingsPerDay
    );
  if (kind === 'ranking')
    return (
      settings.rankingEnabled &&
      counters.rankingsToday < settings.rankingChallengesPerDay
    );
  if (kind === 'yield') return settings.explorationEnabled;
  if (kind === 'realm_start') return settings.secretRealmEnabled;
  return true;
}
export function npcCounters(
  day: string,
  current: {
    day: string;
    actionsToday: number;
    listingsToday: number;
    rankingsToday: number;
  },
) {
  return current.day === day
    ? {
        actionsToday: current.actionsToday,
        listingsToday: current.listingsToday,
        rankingsToday: current.rankingsToday,
      }
    : { actionsToday: 0, listingsToday: 0, rankingsToday: 0 };
}
export function npcCommandIsFresh(requestedAt: Date, now: Date) {
  const age = now.getTime() - requestedAt.getTime();
  return Number.isFinite(age) && age >= -30_000 && age <= 120_000;
}
