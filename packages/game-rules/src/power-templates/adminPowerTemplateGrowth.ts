import { EXP_CAP_TABLE } from '@daoyou/game-content/cultivation';
import { getRealmStageAttributeBudget, getRealmStageNaturalAttributeValue, getRealmStageUnallocatedAttributeBudget } from '../progression/attributes.js';
import { getBodyCultivationLevelCapByCultivationRealm } from '../body-cultivation/config.js';
import { BODY_CULTIVATION_TRACK_KEYS } from '@daoyou/game-content/body-cultivation';
import { createDefaultBodyCultivationState, normalizeBodyCultivationState } from '../body-cultivation/normalize.js';
import { getMarrowWashLevelCapByCultivationRealm } from '../body-cultivation/marrow-wash.js';
import { REALM_VALUES, REALM_STAGE_VALUES, type RealmType, type RealmStage } from '@daoyou/constants/realms';
import type { Attributes, CultivationProgress } from '@daoyou/game-domain/character';
import type { CultivatorCondition, MarrowWashState } from '@daoyou/game-domain/condition';

const ATTRIBUTE_KEYS = ['vitality', 'strength', 'spirit', 'endurance', 'speed', 'willpower'] as const;

/** Current-rule growth only. This does not grant items, alter identity, or persist data. */
export function buildAdminPowerTemplateGrowth(realm: RealmType, stage: RealmStage) {
  if (!REALM_VALUES.includes(realm) || !REALM_STAGE_VALUES.includes(stage)) {
    throw new Error('未知境界或阶段');
  }
  const natural = getRealmStageNaturalAttributeValue(realm, stage);
  const marrowWashLevelCap = getMarrowWashLevelCapByCultivationRealm(realm);
  // PillOperationExecutor grants one allocatable point for every marrow-wash level.
  const points = getRealmStageUnallocatedAttributeBudget(realm, stage) + marrowWashLevelCap;
  const attributes = {} as Attributes;
  ATTRIBUTE_KEYS.forEach((key, index) => {
    attributes[key] = natural + Math.floor(points / ATTRIBUTE_KEYS.length) +
      (index < points % ATTRIBUTE_KEYS.length ? 1 : 0);
  });

  const trackedBody = createDefaultBodyCultivationState();
  const bodyTrackCap = getBodyCultivationLevelCapByCultivationRealm(realm);
  for (const key of BODY_CULTIVATION_TRACK_KEYS) {
    trackedBody.tracks[key] = { level: bodyTrackCap, progress: 0 };
  }
  // The body title is now derived from total track levels rather than breakthroughs.
  const bodyCultivation = normalizeBodyCultivationState({
    version: 1,
    tracks: { bodyCultivation: trackedBody },
  } as CultivatorCondition);

  // One historical breakthrough per ten levels; retained as display metadata.
  const breakthroughs = Math.floor(marrowWashLevelCap / 10);
  const marrowWash: Required<MarrowWashState> = {
    version: 1, level: marrowWashLevelCap, progress: 0,
    realm: breakthroughs, breakthroughs,
  };
  const expCap = EXP_CAP_TABLE[realm][stage];
  const cultivationProgress: CultivationProgress = {
    cultivation_exp: expCap,
    exp_cap: expCap,
    comprehension_insight: 100,
    breakthrough_failures: 0,
    bottleneck_state: true,
    inner_demon: false,
    deviation_risk: 0,
  };
  return {
    id: `balanced:${realm}:${stage}`,
    label: `${realm}·${stage}均衡方案`,
    realm, stage,
    attributes,
    unallocatedAttributePoints: 0,
    attributeBudget: getRealmStageAttributeBudget(realm, stage) + marrowWashLevelCap,
    marrowWashAttributePoints: marrowWashLevelCap,
    bodyCultivation,
    bodyTrackCap,
    marrowWash,
    marrowWashLevelCap,
    cultivationProgress,
  };
}

/** Derived from the same live rule tables; no second copy of realm caps. */
export function listAdminPowerTemplateGrowthCaps() {
  return REALM_VALUES.map((realm) => {
    const growth = buildAdminPowerTemplateGrowth(realm, REALM_STAGE_VALUES[0]);
    return {
      realm,
      bodyRealm: growth.bodyCultivation.realm,
      bodyTrackCap: growth.bodyTrackCap,
      marrowWashLevelCap: growth.marrowWashLevelCap,
      marrowWashBreakthroughs: growth.marrowWash.breakthroughs,
    };
  });
}
