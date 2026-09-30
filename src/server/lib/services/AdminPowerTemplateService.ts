import { QI_MAX } from '@shared/config/qiSystem';
import { getRedisClient } from '@server/lib/redis';
import { BATTLE_ONLINE_ALL_MATCHES_KEY, battleOnlineMatchKey } from './BattleOnlineRedisKeys';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { db, type DbExecutor, type DbTransaction } from '@server/lib/drizzle/db';
import * as schema from '@server/lib/drizzle/schema';
import { invalidateActiveCultivatorRef } from '@server/lib/hono/middleware';
import { playerCommandExecutor } from './CommandExecutors';
import { buildAdminPowerTemplateGrowth } from '@shared/config/adminPowerTemplateGrowth';
import { MAX_OWNED_CREATION_PRODUCTS_PER_TYPE } from '@shared/config/creationProductLimits';
import { REALM_VALUES, REALM_STAGE_VALUES, type RealmType, type RealmStage } from '@shared/types/constants';
import type { CultivatorCondition } from '@shared/types/condition';
import type { PreHeavenFate } from '@shared/types/cultivator';
import type { ResourceChangeDescriptor } from '@shared/contracts/resources';
import type { AdminPowerTemplateApply, AdminPowerTemplateCatalog, AdminPowerTemplateHistoryItem, AdminPowerTemplatePlayer, AdminPowerTemplatePreview, AdminPowerTemplateRestore, AdminPowerTemplateSelection } from '@shared/contracts/adminPowerTemplates';
import { generateAdminPowerTemplateProducts, type AdminPowerTemplateProduct } from './AdminPowerTemplateProducts';
import { applyAdminPowerTemplateSect, loadAdminPowerTemplateSect, type AdminPowerTemplateSectSnapshot } from './AdminPowerTemplateSect';
import { ConditionService } from './ConditionService';
import { mapLoadoutFromProducts } from './cultivator/CultivatorLoadoutReader';
import { buildFallbackFateName, buildFateEffectEntry, buildPresetFateDescription, getFateRollVersion, getPositiveFateEffects } from './FateFragmentRegistry';
import { stripExpCapForStorage } from '@server/utils/cultivationUtils';

const VERSION = 'rules-legal-balanced-v1';
const NOTES = [
  '均衡模板使用境界六维总预算，不能同时把每项属性都加到单项极限。',
  '单雷变异灵根、三种不重复的神品正面气运；采用当前规则上限。',
  '原装备和功法保留在背包；相同模板物品优先复用，缺失部分新增，容量不足时不执行。',
  '不增加灵石、声望、宗门公共设施或无明确有限上限的生活资源。',
  '寿元可通过灵果持续增长，没有境界满级值，保留原寿元和年龄。',
  '恢复要求角色相关数据仍与套用后完全一致；修炼、换装或交易后请重新预览，避免覆盖后续进度。',
];
const PROFILE_KEYS = ['realm', 'realm_stage', 'vitality', 'strength', 'spirit', 'endurance', 'speed', 'willpower', 'unallocatedAttributePoints', 'qi', 'condition', 'cultivation_progress'] as const;
type Profile = Pick<typeof schema.cultivators.$inferSelect, typeof PROFILE_KEYS[number]>;
type Root = Pick<typeof schema.spiritualRoots.$inferSelect, 'id' | 'element' | 'strength' | 'marrowWashBonus' | 'grade'>;
type Fate = Pick<typeof schema.preHeavenFates.$inferSelect, 'id' | 'name' | 'quality' | 'details' | 'description'>;
type Product = Omit<typeof schema.creationProducts.$inferSelect, 'createdAt'>;
type Snapshot = { profile: Profile; roots: Root[]; fates: Fate[]; products: Product[]; sect: AdminPowerTemplateSectSnapshot };
type AuditSnapshot = { version: typeof VERSION; before: Snapshot; generatedIds: string[] };
export class AdminPowerTemplateError extends Error {
  constructor(public readonly status: 400 | 404 | 409, message: string) { super(message); }
}
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([,v]) => v !== undefined).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => [k, stable(v)]));
  return value;
}
function fingerprint(value: unknown) { return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex'); }
function profileFrom(row: typeof schema.cultivators.$inferSelect): Profile {
  return Object.fromEntries(PROFILE_KEYS.map((key) => [key, row[key]])) as Profile;
}
function invalidations(): ResourceChangeDescriptor[] {
  return (['player.profile','player.condition','player.progress','player.loadout','player.currency','inventory.artifacts','sect.membership','sect.progression'] as const).map((resourceTopic) => ({ resourceTopic, eventType: 'player.configuration.changed', operation: 'invalidate' }));
}
async function loadSnapshot(cultivatorId: string, realm: RealmType, stage: RealmStage, q: DbExecutor) {
  const [row] = await q.select().from(schema.cultivators).where(eq(schema.cultivators.id, cultivatorId)).limit(1);
  if (!row || row.status !== 'active') throw new AdminPowerTemplateError(404, '未找到可操作的在世角色');
  const roots = await q.select({ id: schema.spiritualRoots.id, element: schema.spiritualRoots.element, strength: schema.spiritualRoots.strength, marrowWashBonus: schema.spiritualRoots.marrowWashBonus, grade: schema.spiritualRoots.grade }).from(schema.spiritualRoots).where(eq(schema.spiritualRoots.cultivatorId,cultivatorId)).orderBy(asc(schema.spiritualRoots.id));
  const fates = await q.select({ id:schema.preHeavenFates.id,name:schema.preHeavenFates.name,quality:schema.preHeavenFates.quality,details:schema.preHeavenFates.details,description:schema.preHeavenFates.description }).from(schema.preHeavenFates).where(eq(schema.preHeavenFates.cultivatorId,cultivatorId)).orderBy(asc(schema.preHeavenFates.id));
  const storedProducts = await q.select().from(schema.creationProducts).where(eq(schema.creationProducts.cultivatorId,cultivatorId)).orderBy(asc(schema.creationProducts.id));
  const products = storedProducts.map((product) => { const { createdAt: _createdAt, ...rest } = product; void _createdAt; return rest; });
  const sect = await loadAdminPowerTemplateSect(cultivatorId,realm,stage,q);
  const snapshot: Snapshot = { profile: profileFrom(row), roots, fates, products, sect: sect.before };
  return { row, snapshot, sect };
}
function templateFates(): Omit<Fate,'id'>[] {
  return ['natural-recovery','breakthrough-bonus','toxicity-mitigation'].map((id) => {
    const effect = getPositiveFateEffects().find((entry) => entry.id === id);
    if (!effect) throw new Error('模板气运配置缺失');
    const entry = buildFateEffectEntry(effect,'神品',() => effect.valueKind === 'multiplier_down' ? 0 : 1);
    const fate: PreHeavenFate = { name: buildFallbackFateName(effect,'神品'), quality:'神品',description:buildPresetFateDescription(effect,'神品',entry),effects:[entry],
      generationModel:{version:getFateRollVersion(),rollVersion:getFateRollVersion(),quality:'神品',effectIds:[id],compositionHash:createHash('sha1').update(JSON.stringify({quality:'神品',category:'single_positive',effectIds:[id]})).digest('hex').slice(0,12),category:'single_positive'} };
    return {name:fate.name,quality:'神品',description:fate.description ?? null,details:{effects:fate.effects,generationModel:fate.generationModel}};
  });
}
function productRecords(products: AdminPowerTemplateProduct[], cultivatorId: string): typeof schema.creationProducts.$inferSelect[] {
  return products.map((product,index) => ({...product,id:`template-${index}`,cultivatorId,createdAt:new Date(0),updatedAt:new Date(0)}));
}

async function mutationBlockers(cultivatorId: string, userId: string, q: DbExecutor): Promise<string[]> {
  const [run] = await q.select({id:schema.dungeonRuns.id}).from(schema.dungeonRuns)
    .where(and(eq(schema.dungeonRuns.cultivatorId,cultivatorId),sql`${schema.dungeonRuns.status} <> 'FINISHED'`)).limit(1);
  if (run) return ['角色正在历练或秘境中，请先结束本次历练。'];
  const client = getRedisClient();
  let cursor = '0';
  let visited = 0;
  let pages = 0;
  do {
    const page = await client.sscan(BATTLE_ONLINE_ALL_MATCHES_KEY,cursor,'COUNT',100);
    cursor = page[0];
    visited += page[1].length;
    if (visited > 1000 || ++pages > 20) return ['在线战斗检查达到安全上限，请稍后重试。'];
    for (let offset=0;offset<page[1].length;offset+=20) {
      const states = await Promise.all(page[1].slice(offset,offset+20).map((id)=>client.hmget(battleOnlineMatchKey(id),'status','participants')));
      for (const [status,raw] of states) {
        if (!status || status === 'finished' || status === 'cancelled') continue;
        if (!raw || raw.length > 128000) return ['在线战斗状态暂时不可确认，请稍后重试。'];
        let participants: unknown;
        try { participants = JSON.parse(raw); } catch { return ['在线战斗状态暂时不可确认，请稍后重试。']; }
        if (!Array.isArray(participants)) return ['在线战斗状态暂时不可确认，请稍后重试。'];
        if (participants.some((entry: unknown) => {
          if (!entry || typeof entry !== 'object') return false;
          const participant=entry as {userId?:unknown;cultivatorIds?:unknown};
          return participant.userId===userId || (Array.isArray(participant.cultivatorIds) && participant.cultivatorIds.includes(cultivatorId));
        })) return ['角色有进行中或待确认的在线战斗，请先结束或取消。'];
      }
    }
  } while(cursor !== '0');
  return [];
}

async function prepare(input: AdminPowerTemplateSelection, q: DbExecutor) {
  const current = await loadSnapshot(input.cultivatorId,input.realm,input.stage,q);
  const growth = buildAdminPowerTemplateGrowth(input.realm,input.stage);
  const products = await generateAdminPowerTemplateProducts(input.realm,input.stage,'雷');
  const usedProductIds = new Set<string>();
  const productPlan = products.map((product) => {
    const existing = current.snapshot.products.find((row) => !usedProductIds.has(row.id) && row.productType === product.productType && row.name === product.name && row.quality === product.quality && row.element === product.element && row.slot === product.slot && fingerprint(row.productModel) === fingerprint(product.productModel));
    if (existing) usedProductIds.add(existing.id);
    return { product, existingId: existing?.id };
  });
  const blockers = [...current.sect.blockers,...await mutationBlockers(input.cultivatorId,current.row.userId,q)];
  for (const kind of ['gongfa','artifact'] as const) {
    const count = current.snapshot.products.filter((row) => row.productType === kind).length;
    const additional = productPlan.filter((row) => row.product.productType === kind && !row.existingId).length;
    if (count + additional > MAX_OWNED_CREATION_PRODUCTS_PER_TYPE) blockers.push(`${kind === 'gongfa' ? '功法' : '法宝'}库存 ${count} 件，新增 ${additional} 件会超过上限 ${MAX_OWNED_CREATION_PRODUCTS_PER_TYPE}，请先整理背包。`);
  }
  const loadout = mapLoadoutFromProducts([productRecords(products,input.cultivatorId)]);
  const rawCondition = structuredClone(current.snapshot.profile.condition) as CultivatorCondition;
  const initial = ConditionService.normalizeCondition({id:input.cultivatorId,name:current.row.name,realm:input.realm,realm_stage:input.stage,attributes:growth.attributes,sect:current.sect.after.state ?? undefined,cultivations:loadout.cultivations,equipped:loadout.equipped,inventory:{artifacts:loadout.artifacts},condition:rawCondition},rawCondition,new Date(0));
  initial.tracks.bodyCultivation = growth.bodyCultivation;
  initial.tracks.marrowWash = growth.marrowWash;
  const display = {id:input.cultivatorId,name:current.row.name,realm:input.realm,realm_stage:input.stage,attributes:growth.attributes,sect:current.sect.after.state ?? undefined,cultivations:loadout.cultivations,equipped:loadout.equipped,inventory:{artifacts:loadout.artifacts},condition:initial};
  const condition = ConditionService.normalizeCondition(display,initial,new Date(0));
  const maxima = ConditionService.getMaxResources(display,condition);
  condition.resources = {hp:{current:maxima.maxHp,max:maxima.maxHp},mp:{current:maxima.maxMp,max:maxima.maxMp}};
  const nextProfile: Profile = {...growth.attributes,realm:input.realm,realm_stage:input.stage,unallocatedAttributePoints:0,qi:Math.max(QI_MAX,current.row.qi),condition,cultivation_progress:stripExpCapForStorage(growth.cultivationProgress)};
  const roots: Omit<Root,'id'>[] = [{element:'雷',strength:100,marrowWashBonus:growth.marrowWash.breakthroughs,grade:'变异灵根'}];
  const fates = templateFates();
  const token = fingerprint({version:VERSION, selection:input,before:current.snapshot,nextProfile,roots,fates,products,sect:current.sect.after});
  const rows = [
    {label:'天地灵气',before:String(current.row.qi),after:String(nextProfile.qi)},
    {label:'境界',before:`${current.row.realm}·${current.row.realm_stage}`,after:`${input.realm}·${input.stage}`},
    ...(['vitality','strength','spirit','endurance','speed','willpower'] as const).map((key,index) => ({label:['体魄','力量','灵力','耐力','速度','意志'][index],before:String(current.row[key]),after:String(growth.attributes[key])})),
    {label:'修为',before:String((current.row.cultivation_progress as {cultivation_exp?:number})?.cultivation_exp ?? 0),after:String(growth.cultivationProgress.cultivation_exp)},
    {label:'洗髓',before:String(rawCondition?.tracks?.marrowWash?.level ?? 0),after:`Lv.${growth.marrowWash.level} / ${growth.marrowWash.breakthroughs}重`},
    {label:'炼体',before:rawCondition?.tracks?.bodyCultivation?.realm ?? '未炼体',after:`${growth.bodyCultivation.realm}，五项 Lv.${growth.bodyTrackCap}`},
    {label:'灵根',before:current.snapshot.roots.map((root)=>`${root.element} ${root.strength+root.marrowWashBonus}`).join('、') || '无',after:`雷变异灵根 ${100+growth.marrowWash.breakthroughs}`},
    {label:'气运',before:current.snapshot.fates.map((fate)=>fate.name).join('、') || '无',after:fates.map((fate)=>fate.name).join('、')},
  ];
  const preview: AdminPowerTemplatePreview = {cultivatorId:input.cultivatorId,playerName:current.row.name,realm:input.realm,stage:input.stage,previewToken:token,sections:[{title:'根基与修炼',rows},{title:'宗门个人修炼',rows:current.sect.rows}],blockers,notes:[...NOTES,...current.sect.notes],products:products.map(({name,productType,quality,slot})=>({name,productType,quality,slot}))};
  return {current,growth,products,productPlan,nextProfile,roots,fates,preview};
}
export function getAdminPowerTemplateCatalog(): AdminPowerTemplateCatalog {
  return {templates:REALM_VALUES.flatMap((realm)=>REALM_STAGE_VALUES.map((stage)=>{ const g=buildAdminPowerTemplateGrowth(realm,stage);return{id:g.id,label:g.label,realm,stage};})),notes:NOTES};
}
export async function searchAdminPowerTemplatePlayers(query:string):Promise<AdminPowerTemplatePlayer[]> {
  const search = query.replace(/[\\%_]/g,'\\$&');
  return db.select({id:schema.cultivators.id,userId:schema.cultivators.userId,name:schema.cultivators.name,realm:schema.cultivators.realm,stage:schema.cultivators.realm_stage}).from(schema.cultivators).where(and(eq(schema.cultivators.status,'active'),query ? or(ilike(schema.cultivators.name,`%${search}%`),sql`${schema.cultivators.id}::text = ${query}`,sql`${schema.cultivators.userId}::text = ${query}`) : undefined)).orderBy(desc(schema.cultivators.updatedAt)).limit(20);
}
export async function previewAdminPowerTemplate(input:AdminPowerTemplateSelection) { return (await prepare(input,db)).preview; }
async function writeProfile(cultivatorId:string,profile:Profile,roots:Omit<Root,'id'>[] | Root[],fates:Omit<Fate,'id'>[] | Fate[],tx:DbTransaction) {
  await tx.update(schema.cultivators).set(profile).where(eq(schema.cultivators.id,cultivatorId));
  await tx.delete(schema.spiritualRoots).where(eq(schema.spiritualRoots.cultivatorId,cultivatorId));
  if(roots.length) await tx.insert(schema.spiritualRoots).values(roots.map((row)=>({...row,cultivatorId})));
  await tx.delete(schema.preHeavenFates).where(eq(schema.preHeavenFates.cultivatorId,cultivatorId));
  if(fates.length) await tx.insert(schema.preHeavenFates).values(fates.map((row)=>({...row,cultivatorId})));
}
export async function applyAdminPowerTemplate(input:AdminPowerTemplateApply,actorUserId:string) {
  // Warm deterministic product generation outside the transaction and player lock.
  await generateAdminPowerTemplateProducts(input.realm,input.stage,'雷');
  const [owner] = await db.select({userId:schema.cultivators.userId}).from(schema.cultivators).where(eq(schema.cultivators.id,input.cultivatorId));
  if(!owner) throw new AdminPowerTemplateError(404,'角色不存在');
  const committed=await playerCommandExecutor.executeWithLock({userId:owner.userId,cultivatorId:input.cultivatorId,source:'admin_power_template_apply',requestId:input.requestId,idempotency:{key:input.requestId,fingerprint:fingerprint({input,actorUserId})},command:async(tx)=>{
    const prepared=await prepare({cultivatorId:input.cultivatorId,realm:input.realm,stage:input.stage},tx);
    if(prepared.preview.previewToken!==input.previewToken) throw new AdminPowerTemplateError(409,'角色或规则已变化，请重新预览后套用');
    if(prepared.preview.blockers.length) throw new AdminPowerTemplateError(409,prepared.preview.blockers.join('；'));
    const historyId=crypto.randomUUID();
    await writeProfile(input.cultivatorId,prepared.nextProfile,prepared.roots,prepared.fates,tx);
    await tx.update(schema.creationProducts).set({isEquipped:false}).where(and(eq(schema.creationProducts.cultivatorId,input.cultivatorId),or(eq(schema.creationProducts.productType,'gongfa'),eq(schema.creationProducts.productType,'artifact'))));
    const missingProducts = prepared.productPlan.filter((row)=>!row.existingId).map(({product})=>({...product,cultivatorId:input.cultivatorId}));
    const generated = missingProducts.length ? await tx.insert(schema.creationProducts).values(missingProducts).returning({id:schema.creationProducts.id}) : [];
    for (const plan of prepared.productPlan) if (plan.existingId) await tx.update(schema.creationProducts).set({isEquipped:true}).where(and(eq(schema.creationProducts.id,plan.existingId),eq(schema.creationProducts.cultivatorId,input.cultivatorId)));
    await applyAdminPowerTemplateSect(input.cultivatorId,prepared.current.sect.after,tx);
    const after=await loadSnapshot(input.cultivatorId,input.realm,input.stage,tx);
    await tx.insert(schema.adminPowerTemplateHistory).values({id:historyId,requestId:input.requestId,actorUserId,cultivatorId:input.cultivatorId,action:'apply',realm:input.realm,stage:input.stage,beforeSnapshot:{version:VERSION,before:prepared.current.snapshot,generatedIds:generated.map((r)=>r.id)} satisfies AuditSnapshot,afterFingerprint:fingerprint(after.snapshot)});
    return{result:{historyId,cultivatorId:input.cultivatorId},resourceChanges:invalidations()};
  }});
  await invalidateActiveCultivatorRef(owner.userId);
  return {...committed.result,replayed:committed.state.replayed ?? false};
}
export async function restoreAdminPowerTemplate(input:AdminPowerTemplateRestore,actorUserId:string) {
  const [entry]=await db.select().from(schema.adminPowerTemplateHistory).where(eq(schema.adminPowerTemplateHistory.id,input.historyId));
  if(!entry||entry.action!=='apply') throw new AdminPowerTemplateError(404,'未找到可恢复的套用记录');
  const [owner]=await db.select({userId:schema.cultivators.userId}).from(schema.cultivators).where(eq(schema.cultivators.id,entry.cultivatorId));
  if(!owner) throw new AdminPowerTemplateError(404,'角色不存在');
  const committed=await playerCommandExecutor.executeWithLock({userId:owner.userId,cultivatorId:entry.cultivatorId,source:'admin_power_template_restore',requestId:input.requestId,idempotency:{key:input.requestId,fingerprint:fingerprint({input,actorUserId})},command:async(tx)=>{
    const [previousRestore]=await tx.select({id:schema.adminPowerTemplateHistory.id}).from(schema.adminPowerTemplateHistory).where(eq(schema.adminPowerTemplateHistory.restoredFrom,entry.id)).limit(1);
    if(previousRestore) throw new AdminPowerTemplateError(409,'该记录已经恢复');
    const blockers=await mutationBlockers(entry.cultivatorId,owner.userId,tx);
    if(blockers.length) throw new AdminPowerTemplateError(409,blockers.join('；'));
    const current=await loadSnapshot(entry.cultivatorId,entry.realm as RealmType,entry.stage as RealmStage,tx);
    if(fingerprint(current.snapshot)!==entry.afterFingerprint) throw new AdminPowerTemplateError(409,'套用后角色已修炼、换装或物品发生变化，不能覆盖后续进度');
    const audit=entry.beforeSnapshot as AuditSnapshot;
    if(audit.version!==VERSION) throw new AdminPowerTemplateError(409,'历史快照版本不兼容');
    await writeProfile(entry.cultivatorId,audit.before.profile,audit.before.roots,audit.before.fates,tx);
    await tx.update(schema.creationProducts).set({isEquipped:false}).where(eq(schema.creationProducts.cultivatorId,entry.cultivatorId));
    // Keep newly generated possessions, but restore only original equipped state.
    for(const product of audit.before.products) if(product.isEquipped) await tx.update(schema.creationProducts).set({isEquipped:true}).where(and(eq(schema.creationProducts.id,product.id),eq(schema.creationProducts.cultivatorId,entry.cultivatorId)));
    await applyAdminPowerTemplateSect(entry.cultivatorId,audit.before.sect,tx);
    const after=await loadSnapshot(entry.cultivatorId,audit.before.profile.realm as RealmType,audit.before.profile.realm_stage as RealmStage,tx);
    const historyId=crypto.randomUUID();
    await tx.insert(schema.adminPowerTemplateHistory).values({id:historyId,requestId:input.requestId,actorUserId,cultivatorId:entry.cultivatorId,action:'restore',restoredFrom:entry.id,realm:audit.before.profile.realm,stage:audit.before.profile.realm_stage,beforeSnapshot:{version:VERSION,before:current.snapshot,generatedIds:[]} satisfies AuditSnapshot,afterFingerprint:fingerprint(after.snapshot)});
    return{result:{historyId,cultivatorId:entry.cultivatorId},resourceChanges:invalidations()};
  }});
  await invalidateActiveCultivatorRef(owner.userId);
  return {...committed.result,replayed:committed.state.replayed ?? false};
}
export async function listAdminPowerTemplateHistory(cultivatorId:string):Promise<AdminPowerTemplateHistoryItem[]> {
  const rows=await db.select({id:schema.adminPowerTemplateHistory.id,action:schema.adminPowerTemplateHistory.action,realm:schema.adminPowerTemplateHistory.realm,stage:schema.adminPowerTemplateHistory.stage,createdAt:schema.adminPowerTemplateHistory.createdAt,actorUserId:schema.adminPowerTemplateHistory.actorUserId,restoredFrom:schema.adminPowerTemplateHistory.restoredFrom}).from(schema.adminPowerTemplateHistory).where(eq(schema.adminPowerTemplateHistory.cultivatorId,cultivatorId)).orderBy(desc(schema.adminPowerTemplateHistory.createdAt)).limit(30);
  return rows.map((row)=>({...row,createdAt:row.createdAt.toISOString()}));
}
