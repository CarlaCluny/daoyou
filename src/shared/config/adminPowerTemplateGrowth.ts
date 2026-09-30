import { EXP_CAP_TABLE } from './cultivationProgress';
import {
  getRealmStageAttributeBudget,
  getRealmStageNaturalAttributeValue,
  getRealmStageUnallocatedAttributeBudget,
} from './realmProgression';
import {
  BODY_CULTIVATION_REALM_ORDER,
  BODY_CULTIVATION_REALM_REQUIREMENTS,
  BODY_CULTIVATION_TRACK_KEYS,
  isCultivationRealmAtLeast,
} from '@shared/lib/bodyCultivation/config';
import { createDefaultBodyCultivationState } from '@shared/lib/bodyCultivation/normalize';
import {
  getMarrowWashLevelCapByCultivationRealm,
  MARROW_WASH_BREAKTHROUGH_LEVEL_STEP,
} from '@shared/lib/marrowWash';
import { REALM_VALUES, REALM_STAGE_VALUES, type RealmType, type RealmStage } from '@shared/types/constants';
import type { Attributes, CultivationProgress } from '@shared/types/cultivator';
import type { MarrowWashState } from '@shared/types/condition';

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

  const eligibleRealms = BODY_CULTIVATION_REALM_ORDER.filter((bodyRealm) =>
    isCultivationRealmAtLeast(realm, BODY_CULTIVATION_REALM_REQUIREMENTS[bodyRealm].minCultivationRealm),
  );
  const bodyRealm = eligibleRealms[eligibleRealms.length - 1];
  const bodyCultivation = createDefaultBodyCultivationState();
  bodyCultivation.realm = bodyRealm;
  // Despite its name, PillOperationExecutor enforces softTrackCap as a hard player cap.
  const bodyTrackCap = BODY_CULTIVATION_REALM_REQUIREMENTS[bodyRealm].softTrackCap;
  for (const key of BODY_CULTIVATION_TRACK_KEYS) {
    bodyCultivation.tracks[key] = { level: bodyTrackCap, progress: 0 };
  }
  for (const unlockedRealm of eligibleRealms) {
    if (unlockedRealm !== 'mortal_body') bodyCultivation.milestones[`realm.${unlockedRealm}`] = true;
  }

  const breakthroughs = Math.floor(marrowWashLevelCap / MARROW_WASH_BREAKTHROUGH_LEVEL_STEP);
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
