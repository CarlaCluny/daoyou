import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, like } from 'drizzle-orm';
import { db } from '../src/server/lib/drizzle/db';
import * as schema from '../src/server/lib/drizzle/schema';
import { playerCommandExecutor } from '../src/server/lib/services/CommandExecutors';
import { loadAdminPowerTemplateSect } from '../src/server/lib/services/AdminPowerTemplateSect';
import { getAdminPowerProductPresentation } from '../src/server/lib/services/AdminPowerTemplatePresentation';
import { REALM_VALUES,REALM_STAGE_VALUES,ELEMENT_VALUES } from '../src/shared/types/constants';
const dryRun=!process.argv.includes('--apply');
assert.ok(process.env.DATABASE_URL);
function stable(v:any):any{if(Array.isArray(v))return v.map(stable);if(v instanceof Date)return v.toISOString();if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).filter(([,x])=>x!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,stable(x)]));return v;}
const hash=(v:any)=>createHash('sha256').update(JSON.stringify(stable(v))).digest('hex');
function rename(product:any){
 const m=/^craft-v2-(gongfa|artifact)-admin-full-build:v1:([^:]+):([^:]+):([^:]+):(\d+):(\d+)$/.exec(product.productModel?.slug??'');
 if(!m)return product;
 const [,kind,realm,stage,element,position]=m;
 assert.ok(REALM_VALUES.includes(realm as any)&&REALM_STAGE_VALUES.includes(stage as any)&&ELEMENT_VALUES.includes(element as any));
 assert.equal(kind,product.productType);
 const result=structuredClone(product),display=getAdminPowerProductPresentation(realm as any,stage as any,element as any,Number(position));
 Object.assign(result,display);Object.assign(result.productModel,display);
 if(result.productModel.productType==='artifact'&&result.productModel.metadata)result.productModel.metadata.creatorName='佚名';
 const combat=(x:any)=>{const v=structuredClone(x);delete v.name;delete v.description;delete v.productModel.name;delete v.productModel.description;if(v.productModel.metadata)delete v.productModel.metadata.creatorName;return v;};
 assert.equal(hash(combat(product)),hash(combat(result)),'presentation-only invariant');
 return result;
}
async function snapshot(id:string,q:any){
 const [row]=await q.select().from(schema.cultivators).where(eq(schema.cultivators.id,id));
 const keys=['realm','realm_stage','vitality','strength','spirit','endurance','speed','willpower','unallocatedAttributePoints','qi','condition','cultivation_progress'];
 const roots=await q.select({id:schema.spiritualRoots.id,element:schema.spiritualRoots.element,strength:schema.spiritualRoots.strength,marrowWashBonus:schema.spiritualRoots.marrowWashBonus,grade:schema.spiritualRoots.grade}).from(schema.spiritualRoots).where(eq(schema.spiritualRoots.cultivatorId,id)).orderBy(asc(schema.spiritualRoots.id));
 const fates=await q.select({id:schema.preHeavenFates.id,name:schema.preHeavenFates.name,quality:schema.preHeavenFates.quality,details:schema.preHeavenFates.details,description:schema.preHeavenFates.description}).from(schema.preHeavenFates).where(eq(schema.preHeavenFates.cultivatorId,id)).orderBy(asc(schema.preHeavenFates.id));
 const products=(await q.select().from(schema.creationProducts).where(eq(schema.creationProducts.cultivatorId,id)).orderBy(asc(schema.creationProducts.id))).map(({createdAt,...rest}:any)=>rest);
 const sect=await loadAdminPowerTemplateSect(id,row.realm,row.realm_stage,q);
 return {profile:Object.fromEntries(keys.map(k=>[k,row[k]])),roots,fates,products,sect:sect.before};
}
const candidates=await db.select({cultivatorId:schema.creationProducts.cultivatorId}).from(schema.creationProducts).where(like(schema.creationProducts.name,'%满配%'));
let changed=0;
for(const id of new Set(candidates.map(x=>x.cultivatorId))){
 const [owner]=await db.select({userId:schema.cultivators.userId}).from(schema.cultivators).where(eq(schema.cultivators.id,id));assert.ok(owner);
 async function command(tx:any){
  const before=await snapshot(id,tx),edits=before.products.map((p:any)=>({before:p,after:rename(p)})).filter((x:any)=>hash(x.before)!==hash(x.after));
  console.log('presentation_changes',edits.map((x:any)=>({before:x.before.name,after:x.after.name})));
  if(dryRun)return {result:edits.length,resourceChanges:[]};
  const history=await tx.select().from(schema.adminPowerTemplateHistory).where(eq(schema.adminPowerTemplateHistory.cultivatorId,id));
  for(const edit of edits)await tx.update(schema.creationProducts).set({name:edit.after.name,description:edit.after.description,productModel:edit.after.productModel}).where(and(eq(schema.creationProducts.id,edit.before.id),eq(schema.creationProducts.cultivatorId,id)));
  const after=await snapshot(id,tx);
  assert.equal(hash(before.profile),hash(after.profile));assert.equal(hash(before.roots),hash(after.roots));assert.equal(hash(before.fates),hash(after.fates));assert.equal(hash(before.sect),hash(after.sect));
  for(const entry of history){
   const audit=structuredClone(entry.beforeSnapshot) as any;
   if(audit?.before?.products) audit.before.products=audit.before.products.map(rename);
   await tx.update(schema.adminPowerTemplateHistory).set({beforeSnapshot:audit,...(entry.afterFingerprint===hash(before)?{afterFingerprint:hash(after)}:{})}).where(eq(schema.adminPowerTemplateHistory.id,entry.id));
  }
  return {result:edits.length,resourceChanges:[{resourceTopic:'player.loadout',eventType:'creation_product.updated',operation:'invalidate'},{resourceTopic:'inventory.artifacts',eventType:'creation_product.updated',operation:'invalidate'},{resourceTopic:'player.profile',eventType:'creation_product.updated',operation:'invalidate'}] as any};
 }
 if(dryRun)changed+=(await command(db)).result;
 else changed+=(await playerCommandExecutor.executeWithLock({userId:owner.userId,cultivatorId:id,source:'admin_product_presentation_update',requestId:randomUUID(),command})).result;
}
console.log(JSON.stringify({dryRun,changed,combatUnchanged:true}));
await new Promise(r=>setTimeout(r,500));process.exit(0);
