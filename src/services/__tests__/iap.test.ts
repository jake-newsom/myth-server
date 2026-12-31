import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import dotenv from 'dotenv';
dotenv.config();
const source = process.env.IAP_TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!source) throw new Error('Set IAP_TEST_DATABASE_URL to a local Postgres database');
const url = new URL(source);
if (!['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('IAP tests only run against localhost');
const schema = `iap_test_${randomUUID().replace(/-/g,'')}`;
const admin = new Pool({ connectionString:source });
let db: any, service: any, model: any, cache: any;
const userId=randomUUID();
let time=100000;
function event(type='NON_RENEWING_PURCHASE', overrides: any={}) {
  return { id:randomUUID(), type, app_id:'app_test', environment:'SANDBOX',store:'APP_STORE',
    app_user_id:userId, product_id:'com.myth.gems.100', transaction_id:randomUUID(),event_timestamp_ms:++time, ...overrides };
}
async function send(e:any) { await model.receive(e); return service.process(e.id); }
async function user(id=userId) { return (await db.query('SELECT * FROM users WHERE user_id=$1',[id])).rows[0]; }
async function reset() {
  await db.query('TRUNCATE iap_movements,iap_purchases,iap_events,iap_admin_audit,mail,users CASCADE');
  await db.query('INSERT INTO users(user_id) VALUES($1)',[userId]);
}
before(async()=>{
  await admin.query(`CREATE SCHEMA ${schema}`);
  url.searchParams.set('options',`-c search_path=${schema},public`);
  process.env.DATABASE_URL=url.toString();
  process.env.IAP_ENABLED='true'; process.env.IAP_ENVIRONMENT='SANDBOX'; process.env.REVENUECAT_APP_IDS='app_test';
  db=require('../../config/db.config').default;
  await db.query(`CREATE TABLE users(user_id uuid PRIMARY KEY,gems integer NOT NULL DEFAULT 0 CHECK(gems>=0),
    username text,email text,facebook_id text,apple_id text,google_id text,auth_provider text,role text,
    in_game_currency int,fate_coins int,echoes int,embers_last_regen_at timestamptz,total_xp int,
    win_streak_multiplier int,tower_floor int,tutorial_completed_at timestamptz,completed_feature_tutorials text,
    username_chosen_at timestamptz,equipped_title_id uuid,equipped_frame_id uuid,equipped_avatar_id uuid,
    created_at timestamptz,last_login timestamptz,banned_by uuid,
    pack_count integer DEFAULT 0,embers integer DEFAULT 0,
    card_fragments integer NOT NULL DEFAULT 0,banned_at timestamptz,banned_reason text);
    CREATE TABLE mail(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), is_claimed boolean DEFAULT false,
      user_id uuid,mail_type text,subject text,content text,sender_id uuid,sender_name text,
      reward_border_id uuid,expires_at timestamptz,created_at timestamptz DEFAULT now(),has_rewards boolean, reward_gold int,reward_gems int,reward_packs int,reward_fate_coins int,
      reward_card_ids uuid[],reward_card_back_id uuid);
    CREATE TABLE card_backs(back_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),code_key text UNIQUE,
      name text,description text,image_url text,is_active boolean);
    CREATE TABLE user_owned_card_backs(user_id uuid REFERENCES users,back_id uuid REFERENCES card_backs,PRIMARY KEY(user_id,back_id));
    CREATE TABLE decks(user_id uuid REFERENCES users,equipped_card_back_id uuid,last_updated timestamptz)`);
  const sql:string[]=[];
  for(const migration of ['1799000000014_iap-ledger','1799000000015_expand-iap-catalog','1800000000050_iap-refunds'])
    require('../../../migrations/'+migration).up({sql:(s:string)=>sql.push(s)});
  for(const s of sql) await db.query(s);
  service=require('../iap.service').IapService; model=require('../../models/iap.model').IapModel;
  cache=require('../cache.invalidation.service').cacheInvalidation;
  cache.invalidateUserProfile=async()=>{};
});
after(async()=>{
  if(db) await db.pool.end();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
});
test('duplicate and concurrent delivery grants exactly once',async()=>{
  await reset();const e=event();await model.receive(e);
  await Promise.all([service.process(e.id),service.process(e.id),send({...e,id:randomUUID()})]);
  assert.equal((await user()).gems,100);
  assert.equal((await db.query('SELECT * FROM iap_movements')).rowCount,1);
});
test('two concurrent purchases add both grants',async()=>{
  await reset();await Promise.all([send(event()),send(event())]);assert.equal((await user()).gems,200);
});
test('all seven active currency bundles grant the configured amounts',async()=>{
  await reset();for(const p of await model.catalog(userId)) if(p.product_kind==="currency") await send(event('NON_RENEWING_PURCHASE',{product_id:p.product_id}));
  assert.equal((await user()).gems,5350);assert.equal((await user()).card_fragments,4400);
});
test('clean refund, duplicate refund, reversal and stale refund',async()=>{
  await reset();const e=event();await send(e);const refund=event('CANCELLATION',{transaction_id:e.transaction_id});
  await send(refund);await send({...refund,id:randomUUID()});assert.equal((await user()).gems,0);assert.equal((await user()).iap_refund_strikes,0);
  await send(event('REFUND_REVERSED',{transaction_id:e.transaction_id}));assert.equal((await user()).gems,100);
  await send({...refund,id:randomUUID()});assert.equal((await user()).gems,100);
});
test('spent refunds block then require review; reversal restores only deducted currency and own strike',async()=>{
  await reset();const a=event(),b=event();await send(a);await send(b);
  await db.query('UPDATE users SET gems=30');
  await send(event('CANCELLATION',{transaction_id:a.transaction_id}));
  assert.equal((await user()).gems,0);assert.ok((await user()).iap_blocked_at);assert.equal((await user()).banned_at,null);
  await send(event('CANCELLATION',{transaction_id:b.transaction_id}));assert.equal((await user()).banned_at,null);
  assert.equal((await model.refundReviews()).length,1);
  await send(event('REFUND_REVERSED',{transaction_id:a.transaction_id}));
  assert.equal((await model.refundReviews()).length,0);
  assert.equal((await user()).gems,30);assert.equal((await user()).iap_refund_strikes,1);assert.equal((await user()).banned_at,null);
});
test('refund before purchase creates no credit or strike; reversal then credits',async()=>{
  await reset();const e=event();const r=event('CANCELLATION',{transaction_id:e.transaction_id});
  assert.equal(await send(r),'review');await send(e);assert.equal((await user()).gems,0);assert.equal((await user()).iap_refund_strikes,0);
  assert.equal((await db.query('SELECT status FROM iap_purchases')).rows[0].status,'refunded');
  await send(event('REFUND_REVERSED',{transaction_id:e.transaction_id}));assert.equal((await user()).gems,100);
});
test('blocked users receive paid grants; banned users enter review and refund without a strike',async()=>{
  await reset();await db.query('UPDATE users SET iap_blocked_at=now()');await send(event());assert.equal((await user()).gems,100);
  await db.query("UPDATE users SET banned_at=now(),banned_reason='other'");const e=event();assert.equal(await send(e),'review');
  await send(event('CANCELLATION',{transaction_id:e.transaction_id}));assert.equal((await user()).gems,100);assert.equal((await user()).iap_refund_strikes,0);
});
test('banned purchase can be replayed after account review without double credit',async()=>{
  await reset();await db.query('UPDATE users SET banned_at=now()');const e=event();await send(e);
  await db.query('UPDATE users SET banned_at=NULL');await service.process(e.id);await service.process(e.id);assert.equal((await user()).gems,100);
});
test('environment, app, unknown SKU, missing transaction and user failures are durable',async()=>{
  await reset();for(const overrides of [{environment:'PRODUCTION'},{app_id:'other'},{product_id:'unknown'},{transaction_id:null},{app_user_id:randomUUID()}]) {
    assert.equal(await send(event('NON_RENEWING_PURCHASE',overrides)),'review');
  }
  assert.equal((await user()).gems,0);assert.equal((await db.query("SELECT * FROM iap_events WHERE state='review'")).rowCount,5);
});
test('deactivated products honor paid purchases',async()=>{
  await reset();await db.query("UPDATE iap_products SET active=false WHERE product_id='com.myth.gems.100'");
  await send(event());assert.equal((await user()).gems,100);
  await db.query('UPDATE iap_products SET active=true WHERE product_id=$1',["com.myth.gems.100"]);
});
test('transfers do not change refund recipient; deletion preserves transaction tombstones',async()=>{
  await reset();const other=randomUUID();await db.query('INSERT INTO users(user_id) VALUES($1)',[other]);const e=event();await send(e);
  await send(event('TRANSFER',{transferred_from:[userId],transferred_to:[other]}));
  await send(event('CANCELLATION',{transaction_id:e.transaction_id,app_user_id:other}));assert.equal((await user()).gems,0);assert.equal((await user(other)).gems,0);
  await model.scrubUser(db,userId);await db.query('DELETE FROM users WHERE user_id=$1',[userId]);
  await send({...e,id:randomUUID()});assert.equal((await db.query('SELECT * FROM iap_purchases')).rowCount,1);
});
test('integer overflow rolls back ledger and remains retryable',async()=>{
  await reset();await db.query('UPDATE users SET gems=2147483640');const e=event();await assert.rejects(send(e));
  assert.equal((await db.query('SELECT * FROM iap_purchases')).rowCount,0);
  await db.query('UPDATE users SET gems=0');await service.process(e.id);assert.equal((await user()).gems,100);
});
test('webhook auth fails closed and accepts only an exact header',()=>{
  const {authorizedIapHeader}=require('../../api/controllers/iap.controller');
  assert.equal(authorizedIapHeader(undefined,''),false);assert.equal(authorizedIapHeader('wrong','secret'),false);
  assert.equal(authorizedIapHeader('secret','secret'),true);
});
test('flag-off hides catalog but does not discard paid transactions',async()=>{
  await reset();const flags=require('../featureFlag.service').default;const original=flags.isEnabled;
  flags.isEnabled=async()=>false;
  try {assert.deepEqual(await service.catalog(userId),[]);await send(event());assert.equal((await user()).gems,100);}
  finally {flags.isEnabled=original;}
});
test('catalog and status enforce account eligibility and purchase ownership',async()=>{
  await reset();const e=event();await send(e);
  assert.equal((await model.catalog(userId)).length,9);
  await db.query('UPDATE users SET iap_blocked_at=now()');assert.deepEqual(await model.catalog(userId),[]);
  assert.equal((await model.status(randomUUID(),e.transaction_id,'APP_STORE')).status,'pending');
  assert.equal((await model.status(userId,e.transaction_id,'APP_STORE')).status,'granted');
});
test('refund uses recorded grant; reversing it preserves an unrelated ban',async()=>{
  await reset();const e=event();await send(e);
  await db.query("UPDATE iap_products SET grant_gems=500 WHERE product_id='com.myth.gems.100'");
  await db.query("UPDATE users SET gems=10,banned_at=now(),banned_reason='manual moderation'");
  await send(event('CANCELLATION',{transaction_id:e.transaction_id}));
  await send(event('REFUND_REVERSED',{transaction_id:e.transaction_id}));
  assert.equal((await user()).gems,10);assert.equal((await user()).banned_reason,'manual moderation');assert.ok((await user()).banned_at);
  await db.query("UPDATE iap_products SET grant_gems=100 WHERE product_id='com.myth.gems.100'");
});
test('HTTP webhook rejects unauthorized payloads before persistence and returns 500 on DB failure',async()=>{
  await reset();const express=require('express');const app=express();app.use(express.json());
  const {revenuecatWebhook}=require('../../api/controllers/iap.controller');app.post('/webhook',revenuecatWebhook);
  app.use((_e:any,_req:any,res:any,_next:any)=>res.sendStatus(500));
  const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
  const address=server.address();const target=`http://127.0.0.1:${address.port}/webhook`;
  process.env.REVENUECAT_WEBHOOK_AUTH='test-auth-value';
  try {
    const body=JSON.stringify({event:event()});
    const denied=await fetch(target,{method:'POST',headers:{'content-type':'application/json',authorization:'wrong'},body});assert.equal(denied.status,401);
    assert.equal((await db.query('SELECT * FROM iap_events')).rowCount,0);
    const good=await fetch(target,{method:'POST',headers:{'content-type':'application/json',authorization:'test-auth-value'},body});assert.equal(good.status,200);
    await db.query('UPDATE users SET gems=2147483640');
    const failed=await fetch(target,{method:'POST',headers:{'content-type':'application/json',authorization:'test-auth-value'},body:JSON.stringify({event:event()})});assert.equal(failed.status,500);
    assert.equal((await db.query("SELECT * FROM iap_events WHERE state='received'")).rowCount,1);
  } finally {await new Promise<void>(r=>server.close(()=>r()));}
});

function followup(e:any,type:string) {
  return event(type,{product_id:e.product_id,transaction_id:e.transaction_id});
}
test('starter refund unequips the back, keeps the purchase limit and reverses only actual deductions',async()=>{
  await reset();
  const e=event(undefined,{product_id:'com.myth.starter.pack'});
  await send(e);
  await db.query('INSERT INTO decks(user_id,equipped_card_back_id) SELECT user_id,back_id FROM user_owned_card_backs');
  await db.query('UPDATE users SET pack_count=3,embers=17');
  await send(followup(e,'CANCELLATION'));
  assert.equal((await db.query('SELECT * FROM user_owned_card_backs')).rowCount,0);
  assert.equal((await db.query('SELECT * FROM decks')).rows[0].equipped_card_back_id,null);
  assert.equal((await db.query('SELECT * FROM iap_product_ownership')).rowCount,1);
  const refunded=await user();
  assert.deepEqual([refunded.gems,refunded.pack_count,refunded.embers,refunded.iap_refund_strikes],[0,0,0,1]);
  await send(followup(e,'REFUND_REVERSED'));
  await send(followup(e,'REFUND_REVERSED'));
  const restored=await user();
  assert.deepEqual([restored.gems,restored.pack_count,restored.embers,restored.iap_refund_strikes],[1000,3,17,0]);
  assert.equal((await db.query('SELECT * FROM user_owned_card_backs')).rowCount,1);
});
test('starter refund leaves a previously owned cosmetic alone',async()=>{
  await reset();
  await db.query('INSERT INTO user_owned_card_backs SELECT $1,back_id FROM card_backs',[userId]);
  const e=event(undefined,{product_id:'com.myth.starter.pack'});
  await send(e);
  await send(followup(e,'CANCELLATION'));
  assert.equal((await db.query('SELECT * FROM user_owned_card_backs')).rowCount,1);
});
test('blessing refund recovers deleted claimed mail, restores unclaimed mail and pauses unused time',async()=>{
  await reset();
  const e=event(undefined,{product_id:'com.myth.blessing.30day'});
  await send(e);
  await db.query("UPDATE iap_blessings SET starts_at=now()-interval '23 days',expires_at=now()+interval '7 days'");
  const {sendBlessingDailyMail}=require('../blessing.service');
  const mail=require('../mail.service').default;
  await sendBlessingDailyMail(new Date(Date.now()-86400000));
  const id=(await db.query('SELECT id FROM mail')).rows[0].id;
  const claim=await mail.claimRewards(id,userId);
  assert.ok(claim.success,claim.error);
  assert.equal((await user()).gems,50);
  await db.query('DELETE FROM mail WHERE is_claimed');
  await sendBlessingDailyMail();
  await db.query('UPDATE users SET embers=4');
  await send(followup(e,'CANCELLATION'));
  const refunded=await user();
  assert.deepEqual([refunded.gems,refunded.embers,refunded.iap_refund_strikes],[0,0,1]);
  assert.equal((await db.query('SELECT * FROM mail')).rowCount,0);
  await db.query("UPDATE iap_purchases SET refunded_at=refunded_at-interval '2 days'");
  await db.query("UPDATE iap_blessings SET expires_at=expires_at-interval '2 days'");
  await send(followup(e,'REFUND_REVERSED'));
  const restored=await user();
  assert.deepEqual([restored.gems,restored.embers,restored.iap_refund_strikes],[50,4,0]);
  assert.equal((await db.query("SELECT * FROM iap_blessings WHERE status='active' AND abs(extract(epoch FROM expires_at-now())-604800)<10")).rowCount,1);
  assert.equal((await db.query('SELECT * FROM mail WHERE NOT is_claimed')).rowCount,1);
  assert.equal(await sendBlessingDailyMail(),0);
});

test('bulk claim racing a refund cannot leave free rewards or a false strike',async()=>{
  await reset();
  const e=event(undefined,{product_id:'com.myth.blessing.30day'});
  await send(e);
  await db.query("UPDATE iap_blessings SET starts_at=now()-interval '2 days'");
  const {sendBlessingDailyMail}=require('../blessing.service');
  const mail=require('../mail.service').default;
  await sendBlessingDailyMail();
  const claim=await mail.claimAllRewards(userId);
  assert.ok(claim.success,claim.error);
  assert.equal((await user()).gems,50);
  await sendBlessingDailyMail(new Date(Date.now()-86400000));
  await Promise.all([mail.claimAllRewards(userId),send(followup(e,'CANCELLATION'))]);
  const u=await user();
  assert.deepEqual([u.gems,u.embers,u.iap_refund_strikes],[0,0,0]);
  assert.equal((await db.query("SELECT * FROM mail WHERE NOT is_claimed")).rowCount,0);
});
test('overlapping blessing reversal requires review and can be replayed after expiry',async()=>{
  await reset();
  const e=event(undefined,{product_id:'com.myth.blessing.30day'});
  await send(e);
  await send(followup(e,'CANCELLATION'));
  await send(event(undefined,{product_id:e.product_id}));
  const reversal=followup(e,'REFUND_REVERSED');
  assert.equal(await send(reversal),'review');
  await db.query("UPDATE iap_blessings SET expires_at=now()-interval '1 day' WHERE status='active'");
  assert.equal(await service.process(reversal.id),'processed');
  assert.equal((await db.query("SELECT * FROM iap_blessings WHERE status='active'")).rowCount,1);
});
