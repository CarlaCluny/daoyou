/** One-time operator-requested initialization; never authenticates as a player. */
import assert from 'node:assert/strict';
import {eq} from 'drizzle-orm';
assert.equal(process.env.NODE_ENV,'production');
assert.equal(new URL(process.env.DATABASE_URL!).pathname,'/daoyou');
const {db}=await import('../src/server/lib/drizzle/db');
const {npcAdminAudit,npcActors}=await import('../src/server/lib/drizzle/schema');
const {createNpcActors,getNpcDashboard,updateNpcSettings}=await import('../src/server/lib/services/npc/NpcAdminService');
const {runNpcTickJob}=await import('../src/server/lib/services/npc/NpcScheduler');
const requestId='b07d541c-5584-42ab-803a-e46c7d468f60';
const operator='server-operator:user-requested-npc-setup';
try{
 const [receipt]=await db.select().from(npcAdminAudit).where(eq(npcAdminAudit.requestId,requestId));
 const existing=await db.select({id:npcActors.id}).from(npcActors);
 if(!receipt){assert.equal(existing.length,0,'Existing NPCs require separate deliberate management');await createNpcActors(operator,5,requestId);}
 let data=await getNpcDashboard();
 // Preserve any newer operator settings on retry.
 if(data.settings.version===1)await updateNpcSettings(operator,{enabled:true,intervalMinutes:10,actionsPerDay:24,listingsPerDay:2,rankingChallengesPerDay:2,secretRealmEnabled:true,explorationEnabled:true,auctionEnabled:true,rankingEnabled:true},1);
 const first=await runNpcTickJob();
 data=await getNpcDashboard();
 const result={enabled:data.settings.enabled,actorCount:data.actors.length,actors:data.actors.map(({name,realm,realmStage,enabled,lastSummary})=>({name,realm,realmStage,enabled,lastSummary})),initialTick:first,at:new Date().toISOString()};
 await Bun.write('output/npc-actors/initialization.json',JSON.stringify(result,null,2));
 console.log('NPC_INITIALIZED',JSON.stringify(result));
 process.exit(0);
}catch(error){console.error('NPC_INITIALIZATION_FAILED',error);process.exit(1);}
