import assert from 'node:assert/strict';
import { generateAdminPowerTemplateProducts as current } from '../src/server/lib/services/AdminPowerTemplateProducts';
import { generateAdminPowerTemplateProducts as previous } from '../output/naming-original-products';
import {REALM_VALUES,REALM_STAGE_VALUES} from '../src/shared/types/constants';
const clean=(x:any)=>{const v=structuredClone(x);delete v.name;delete v.description;delete v.productModel.name;delete v.productModel.description;if(v.productModel.metadata)delete v.productModel.metadata.creatorName;return v;};
const names=new Set<string>();let count=0;
for(const realm of REALM_VALUES)for(const stage of REALM_STAGE_VALUES){
 const old=await previous(realm,stage,'雷'),now=await current(realm,stage,'雷');
 assert.equal(now.length,8);
 for(let i=0;i<8;i++){
  assert.deepEqual(clean(now[i]),clean(old[i]),'combat model must not change');
  assert.ok(!/满配|模板|规则|上限/.test(now[i].name+' '+now[i].description+' '+((now[i].productModel.metadata as any)?.creatorName??'')));
  assert.ok(!names.has(now[i].name));names.add(now[i].name);count++;
 }
}
console.log(JSON.stringify({passed:true,products:count,uniqueNames:names.size,combatModelsUnchanged:true}));
