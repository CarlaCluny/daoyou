import { MAX_EQUIPPED_GONGFA } from '@shared/config/creationProductLimits';
import { CreationOrchestrator } from '@shared/engine/creation-v2/CreationOrchestrator';
import { ProductComposerRegistry } from '@shared/engine/creation-v2/composers/ProductComposerRegistry';
import {
  CREATION_INPUT_CONSTRAINTS,
  CREATION_ROLL_POLICY,
} from '@shared/engine/creation-v2/config/CreationBalance';
import { getAllowedMaterialTypesForProduct } from '@shared/engine/creation-v2/config/CreationCraftPolicy';
import { serializeProductModel } from '@shared/engine/creation-v2/persistence/ProductPersistenceMapper';
import { calculateProductScore } from '@shared/engine/creation-v2/persistence/ScoreCalculator';
import {
  ELEMENT_VALUES,
  EQUIPMENT_SLOT_VALUES,
  REALM_STAGE_VALUES,
  REALM_VALUES,
  type ElementType,
  type EquipmentSlot,
  type Quality,
  type RealmStage,
  type RealmType,
} from '@shared/types/constants';
import type { Material } from '@shared/types/cultivator';
import { getAdminPowerProductPresentation } from './AdminPowerTemplatePresentation';

export interface AdminPowerTemplateProduct {
  productType: 'gongfa' | 'artifact';
  name: string;
  description: string | null;
  element: ElementType;
  quality: Quality;
  slot: EquipmentSlot | null;
  score: number;
  isEquipped: true;
  productModel: Record<string, unknown>;
}

const CACHE_LIMIT = REALM_VALUES.length * REALM_STAGE_VALUES.length;
const cache = new Map<string, AdminPowerTemplateProduct[]>();
let pendingGenerations = 0;
let generationTail: Promise<void> = Promise.resolve();

function recipe(type: 'gongfa' | 'artifact', element: ElementType): Material[] {
  const allowed = getAllowedMaterialTypesForProduct(type);
  return Array.from(
    { length: CREATION_INPUT_CONSTRAINTS.maxMaterialKinds },
    (_, index) => ({
      name: `模板校验材料·${element}·${type}·${index + 1}`,
      type: allowed[index % allowed.length],
      description: '蕴含充沛灵气，适于凝聚法力、护体养生及狂烈锋刃炼器。',
      rank: '神品',
      quantity: CREATION_INPUT_CONSTRAINTS.maxQuantityPerMaterial,
      element,
    }),
  );
}

async function generate(
  realm: RealmType,
  stage: RealmStage,
  element: ElementType,
): Promise<AdminPowerTemplateProduct[]> {
  const deadline = Date.now() + 5_000;
  const result: AdminPowerTemplateProduct[] = [];
  const requests: Array<{ type: 'gongfa' | 'artifact'; slot?: EquipmentSlot }> =
    [
      ...Array.from({ length: MAX_EQUIPPED_GONGFA }, () => ({
        type: 'gongfa' as const,
      })),
      ...EQUIPMENT_SLOT_VALUES.map((slot) => ({
        type: 'artifact' as const,
        slot,
      })),
    ];
  const composer = new ProductComposerRegistry();
  for (const [index, request] of requests.entries()) {
    // Yield between bounded crafting operations; never run a combat-search loop here.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    let completed = false;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (Date.now() > deadline) throw new Error('战力模板生成超时，请重试');
      const key = `admin-full-build:v1:${realm}:${stage}:${element}:${index}:${attempt}`;
      const orchestrator = new CreationOrchestrator();
      const session = orchestrator.createSession({
        slugSeed: key,
        realm,
        realmStage: stage,
        cultivatorId: 'admin-power-template',
        creatorName: '战力模板',
        productType: request.type,
        requestedSlot: request.slot,
        materials: recipe(request.type, element),
      });
      session.state.intentCraftMeta = {
        selectionSeed: key,
        suppressLogs: true,
      };
      try {
        orchestrator.runEventDrivenWorkflow(session, {
          materialAnalysisMode: 'sync',
          namingMode: 'skip',
          autoMaterialize: false,
        });
        await orchestrator.waitForWorkflowCompletion(session.id);
        if (!session.state.blueprint || !session.state.recipeMatch?.valid) {
          throw new Error(
            session.state.failureReason ?? '战力模板造物校验失败',
          );
        }
        // Preserve the legal selector's budget, affix identities and incompatibility checks.
        // Only choose the attainable maximum roll from the ordinary roll policy.
        session.state.rolledAffixes = session.state.rolledAffixes.map(
          (affix) => ({
            ...affix,
            rollEfficiency: 1,
            finalMultiplier: CREATION_ROLL_POLICY.globalVarianceRange[1],
            isPerfect: true,
          }),
        );
        const model = composer.compose(session).productModel;
        if (
          model.productType === 'skill' ||
          model.projectionQuality !== '神品'
        ) {
          throw new Error('当前造物规则无法生成预期的造物方案');
        }
        if (model.affixes.length !== 5) continue;
        Object.assign(
          model,
          getAdminPowerProductPresentation(realm, stage, element, index),
        );
        if (model.productType === 'artifact' && model.metadata) {
          // Cached templates must be deterministic; application may stamp real grant time.
          model.metadata.craftedAt = '2026-01-01T00:00:00.000Z';
          model.metadata.creatorName = '佚名';
        }
        result.push({
          productType: model.productType,
          name: model.name,
          description: model.description ?? null,
          element,
          quality: model.projectionQuality,
          slot:
            model.productType === 'artifact'
              ? (model.artifactConfig.slot ?? null)
              : null,
          score: calculateProductScore(model.balanceMetrics, model.affixes),
          isEquipped: true,
          productModel: serializeProductModel(model),
        });
        completed = true;
        break;
      } finally {
        orchestrator.clearSession(session.id);
      }
    }
    if (!completed)
      throw new Error('当前材料组合未生成完整词缀模板，请调整模板配方');
  }
  return result;
}

/** Produces detached storage-ready rows; no database writes or player state mutations. */
export async function generateAdminPowerTemplateProducts(
  realm: RealmType,
  stage: RealmStage,
  element: ElementType = '火',
): Promise<AdminPowerTemplateProduct[]> {
  if (
    !REALM_VALUES.includes(realm) ||
    !REALM_STAGE_VALUES.includes(stage) ||
    !ELEMENT_VALUES.includes(element)
  ) {
    throw new Error('无效的战力模板境界或元素');
  }
  const key = `${realm}:${stage}:${element}`;
  const existing = cache.get(key);
  if (existing) return structuredClone(existing);
  if (pendingGenerations >= 8) throw new Error('战力模板生成繁忙，请稍后重试');
  pendingGenerations += 1;
  // Serialize cache misses to bound synchronous creation work across concurrent requests.
  const operation = generationTail.then(async () => {
    const cached = cache.get(key);
    if (cached) return cached;
    const rows = await generate(realm, stage, element);
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    cache.set(key, rows);
    return rows;
  });
  generationTail = operation.then(
    () => undefined,
    () => undefined,
  );
  try {
    return structuredClone(await operation);
  } finally {
    pendingGenerations -= 1;
  }
}
