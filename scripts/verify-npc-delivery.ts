import assert from 'node:assert/strict';
import {eq} from 'drizzle-orm';
assert.equal(process.env.NODE_ENV,'test');
assert.equal(new URL(process.env.DATABASE_URL!).hostname,'admin-test-db');
assert.equal(new URL(process.env.DATABASE_URL!).pathname,'/admin_ui_test');
assert.equal(new URL(process.env.REDIS_URL!).hostname,'admin-test-redis');
for(const value of process.env.NATS_SERVERS!.split(','))assert.equal(new URL(value).hostname,'admin-test-nats');
const {db}=await import('../src/server/lib/drizzle/db');
const s=await import('../src/server/lib/drizzle/schema');
const {ensureMessageTopology}=await import('../src/server/lib/mq/natsTopology');
const {startBackgroundCommandConsumer,stopBackgroundCommandConsumer}=await import('../src/server/lib/mq/backgroundCommandConsumer');
const {publishScheduledBackgroundCommand}=await import('../src/server/lib/mq/backgroundCommandPublisher');
const {DEFAULT_NPC_SETTINGS,npcDay}=await import('../src/shared/contracts/npcActors');
try{
 const [actor]=await db.select().from(s.npcActors);assert.ok(actor);
 await db.update(s.npcActors).set({enabled:false});
 await db.update(s.npcActors).set({enabled:true,actionsToday:0,listingsToday:0,rankingsToday:0,day:npcDay(new Date()),currentActionId:null,leaseUntil:null,nextActionAt:new Date(0)}).where(eq(s.npcActors.id,actor.id));
 await db.update(s.npcWorldSettings).set({lastTickAt:null,config:{...DEFAULT_NPC_SETTINGS,enabled:true,secretRealmEnabled:false,explorationEnabled:false,auctionEnabled:false,rankingEnabled:false}}).where(eq(s.npcWorldSettings.id,'world'));
 const before=(await db.select().from(s.npcActionLogs)).length;
 await ensureMessageTopology();await startBackgroundCommandConsumer();
 await Promise.all([publishScheduledBackgroundCommand('npc.tick'),publishScheduledBackgroundCommand('npc.tick')]);
 let done=false;
 for(let i=0;i<80;i++){
  const logs=await db.select().from(s.npcActionLogs);
  if(logs.length===before+1&&logs.filter(x=>x.status==='running').length===0){done=true;break;}
  await new Promise(resolve=>setTimeout(resolve,200));
 }
 assert.equal(done,true);
 await stopBackgroundCommandConsumer();
 assert.equal((await db.select().from(s.npcActionLogs)).length,before+1);
 await db.update(s.npcWorldSettings).set({config:DEFAULT_NPC_SETTINGS}).where(eq(s.npcWorldSettings.id,'world'));
 await Bun.write('output/npc-actors/delivery-verification.json',JSON.stringify({passed:true,checks:['NATS publisher-consumer-scheduler real dispatch','duplicate delivery one action'],at:new Date().toISOString()},null,2));
 console.log('NPC_DELIVERY_PASS');
 process.exit(0);
}catch(error){console.error(error);await Bun.write('output/npc-actors/delivery-verification.json',JSON.stringify({passed:false,error:String(error)}));process.exit(1);}
