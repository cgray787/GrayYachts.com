import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const directory=new URL('../supabase/migrations/',import.meta.url);
const files=readdirSync(directory).filter(name=>name.endsWith('.sql')).sort();
const source=name=>readFileSync(new URL(name,directory),'utf8');
const clean=sql=>sql.replace(/--[^\n]*/g,'').replace(/\/\*[\s\S]*?\*\//g,'');
const publicRead=new Set(['service_providers','seo_keywords','seo_performance']);
const readOnly=new Set(['seo_keywords','seo_performance']);
// Client Portal tables (Phase 1, Listing Performance and monthly Marketing): clients may only read; writes are broker/service work.
const readOnlyAuthenticated=new Set(['portal_vessel_members','portal_vessel_documents','portal_listing_status','portal_listing_stats','portal_marketing_monthly_metrics','portal_marketing_monthly_showings','portal_marketing_monthly_notes']);
const serviceOnly=new Set(['seo_strategy_log','valuation_lead_messages','booked_calls','portal_marketing_showings_log']);
const stubs=['blog_posts','valuation_leads'];

// Replay actual table DDL and grants, with no automatic table grants. External
// shared blog_posts and dashboard-created valuation_leads are foreign-key stubs,
// not a claim to replay all migrations.
async function database(includeGrants=true){
 const db=new PGlite();
 await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create schema auth; create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as
 $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 grant usage on schema auth,public to anon,authenticated,service_role;
 create table public.blog_posts(id uuid primary key);
 create table public.valuation_leads(id uuid primary key);
 create function public.portal_is_admin() returns boolean language sql as $$ select false $$;
 create function public.portal_is_vessel_owner(p_yacht_id uuid) returns boolean language sql as $$ select false $$;`);
 for(const file of files){
  const sql=clean(source(file));
  for(const statement of sql.match(/\bcreate\s+table(?:\s+if\s+not\s+exists)?\s+[\w.]+\s*\([\s\S]*?\n\);/gi)||[])await db.exec(statement);
  for(const statement of sql.match(/\bcreate\s+or\s+replace\s+view\b[^;]+;/gi)||[])await db.exec(statement);
  if(includeGrants)for(const statement of sql.match(/\b(?:grant|revoke)\s+(?:all|select|insert|update|delete)[^;]*\bon\s+(?!function\b)(?:table\s+)?[^;]+;/gi)||[])await db.exec(statement);
 }
 return db;
}

test('fresh tables grant exactly the intended role/operation matrix',async()=>{
 const db=await database();
 try{
  const {rows}=await db.query(`select relname as name from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='public' and c.relkind='r' and relname <> all($1) order by relname`,[stubs]);
  assert.equal(rows.length,21);
  for(const {name} of rows){
   for(const role of ['anon','authenticated','service_role'])for(const operation of ['SELECT','INSERT','UPDATE','DELETE']){
    const userAllowed=name==='profiles'?['SELECT','DELETE'].includes(operation):name==='activity_log'?['SELECT','INSERT'].includes(operation):readOnlyAuthenticated.has(name)?operation==='SELECT':!serviceOnly.has(name)&&(!readOnly.has(name)||operation==='SELECT');
    const expected=role==='service_role'||(role==='anon'?publicRead.has(name)&&operation==='SELECT':userAllowed);
    const result=await db.query('select has_table_privilege($1,$2,$3) as allowed',[role,`public.${name}`,operation]);
    assert.equal(result.rows[0].allowed,expected,`${role} ${operation} ${name}`);
   }
  }
  // The only view: signed-in owners read monthly showing counts through it, and nobody writes.
  const views=(await db.query(`select relname as name from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='v'`)).rows;
  assert.deepEqual(views,[{name:'portal_marketing_monthly_showing_counts'}]);
  for(const role of ['anon','authenticated','service_role'])for(const operation of ['SELECT','INSERT','UPDATE','DELETE']){
   const result=await db.query('select has_table_privilege($1,$2,$3) as allowed',[role,`public.${views[0].name}`,operation]);
   assert.equal(result.rows[0].allowed,role==='authenticated'&&operation==='SELECT',`${role} ${operation} ${views[0].name}`);
  }
  await db.exec('set role authenticated');
  await assert.rejects(db.query('select * from public.seo_strategy_log'),/permission denied/);
  await assert.rejects(db.query('select * from public.valuation_lead_messages'),/permission denied/);
  await assert.rejects(db.query('select * from public.booked_calls'),/permission denied/);
  await db.exec('reset role; set role anon');
  await assert.rejects(db.query('select * from public.prospects'),/permission denied/);
  assert.equal((await db.query('select * from public.service_providers')).rows.length,0);
 }finally{await db.close();}
});

test('real yacht owner policy still hides another owners records after grants',async()=>{
 const db=await database();
 try{
  const own='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
  await db.exec(`insert into auth.users values ('${own}'),('${other}');
  insert into profiles(id,email) values ('${own}','one@example.invalid'),('${other}','two@example.invalid');
  insert into yachts(user_id,name) values ('${own}','mine'),('${other}','theirs');
  alter table yachts enable row level security;`);
  await db.exec(source('002_fix_rls_policies.sql').match(/create policy "Users can access own yachts"[^;]+;/i)[0]);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[own]);
  await db.exec('set role authenticated');
  assert.deepEqual((await db.query('select name from yachts')).rows,[{name:'mine'}]);
 }finally{await db.close();}
});

test('negative control: omitting grants denies authenticated table access',async()=>{
 const db=await database(false);
 try{
  await db.exec('set role authenticated');
  await assert.rejects(db.query('select * from yachts'),/permission denied/);
 }finally{await db.close();}
});

// Column privileges protect role even if a future RLS policy permits the row.
test('self-profile writes cannot elevate role and activity history is not editable',async()=>{
 const db=await database();
 try{
  const id='00000000-0000-4000-8000-000000000001';
  await db.exec(`insert into auth.users values ('${id}'); set role authenticated;`);
  await db.query('insert into profiles(id,email) values ($1,$2)',[id,'test@example.invalid']);
  await db.query('update profiles set full_name=$1 where id=$2',['Updated',id]);
  assert.equal((await db.query('select full_name,role from profiles')).rows[0].full_name,'Updated');
  await assert.rejects(db.query("update profiles set role='admin' where id=$1",[id]),/permission denied/);
  await assert.rejects(db.query("insert into profiles(id,email,role) values ($1,'test@example.invalid','admin')",[id]),/permission denied/);
  await assert.rejects(db.query("update activity_log set action='rewritten'"),/permission denied/);
  await assert.rejects(db.query('delete from activity_log'),/permission denied/);
 }finally{await db.close();}
});

test('migration 011 revokes Supabase default write grants on portal phase 1 tables',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth; create table auth.users(id uuid primary key);
  grant usage on schema auth,public to anon,authenticated,service_role;
  create table public.profiles(id uuid primary key);
  create table public.yachts(id uuid primary key);
  create table public.portal_vessel_members(id uuid primary key);
  create table public.portal_vessel_documents(id uuid primary key);
  create function public.portal_is_vessel_member(p_yacht_id uuid) returns boolean language sql as $$ select false $$;
  create function public.portal_has_vessel_access(p_yacht_id uuid) returns boolean language sql as $$ select false $$;
  create function public.portal_is_admin() returns boolean language sql as $$ select false $$;
  grant all on table public.portal_vessel_members, public.portal_vessel_documents to anon, authenticated, service_role;
  grant execute on function public.portal_is_vessel_member(uuid), public.portal_has_vessel_access(uuid), public.portal_is_admin() to public, anon, authenticated, service_role;`);
  await db.exec(source('011_portal_phase1_grants_hardening.sql'));
  for(const tbl of ['public.portal_vessel_members','public.portal_vessel_documents']){
   for(const op of ['SELECT','INSERT','UPDATE','DELETE']){
    assert.equal((await db.query('select has_table_privilege($1,$2,$3) as a',['anon',tbl,op])).rows[0].a,false,`anon ${op} ${tbl}`);
    assert.equal((await db.query('select has_table_privilege($1,$2,$3) as a',['authenticated',tbl,op])).rows[0].a,op==='SELECT',`authenticated ${op} ${tbl}`);
    assert.equal((await db.query('select has_table_privilege($1,$2,$3) as a',['service_role',tbl,op])).rows[0].a,true,`service_role ${op} ${tbl}`);
   }
  }
  for(const fn of ['public.portal_is_vessel_member(uuid)','public.portal_has_vessel_access(uuid)','public.portal_is_admin()']){
   assert.equal((await db.query('select has_function_privilege($1,$2,$3) as a',['anon',fn,'EXECUTE'])).rows[0].a,false,`anon exec ${fn}`);
   assert.equal((await db.query('select has_function_privilege($1,$2,$3) as a',['authenticated',fn,'EXECUTE'])).rows[0].a,true,`authenticated exec ${fn}`);
   assert.equal((await db.query('select has_function_privilege($1,$2,$3) as a',['service_role',fn,'EXECUTE'])).rows[0].a,true,`service_role exec ${fn}`);
  }
 }finally{await db.close();}
});
