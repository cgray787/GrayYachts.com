import {afterEach,expect,it,vi} from 'vitest';
const ID='3f2b8c1e-9a4d-4e7b-8c2a-5d6f7a8b9c0d';
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.resetModules();});
it.each(['bad-id','3f2b8c1e9a4d4e7b8c2a5d6f7a8b9c0d',`${ID} `,`x${ID}`,`${ID}0`])('does not count the row id %j as saved',async(id)=>{
 vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://example.supabase.co');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','test-only');
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json([{id}])));
 const {insertLead}=await import('./valuation-store');
 await expect(insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{}})).rejects.toThrow('unexpected reply');
});
it('accepts an upper-case uuid',async()=>{
 vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://example.supabase.co');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','test-only');
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json([{id:ID.toUpperCase()}])));
 const {insertLead}=await import('./valuation-store');
 expect(await insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{}})).toBe(ID.toUpperCase());
});
it('keeps a lead held until photos are attached, including a lead without photos',async()=>{
 vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://example.supabase.co');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','test-only');
 const calls:any[]=[];vi.stubGlobal('fetch',vi.fn(async(url,opts)=>{calls.push(JSON.parse(opts.body));return new Response(JSON.stringify([{id:ID}]),{status:200});}));
 const {insertLead,attachPhotos}=await import('./valuation-store');
 const id=await insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{}});
 expect(id).toBe(ID);expect(calls[0].status).toBe('held');
 expect(calls[0].parsed).toBeNull();
 await attachPhotos(id!,[]);expect(calls[1]).toEqual({photos:[],status:'new'});
});

it('writes the parsed price-goal object into the insert body when provided, and null when absent',async()=>{
 vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://example.supabase.co');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','test-only');
 const calls:Record<string,unknown>[]=[];vi.stubGlobal('fetch',vi.fn(async(url:string,opts:{body:string})=>{calls.push(JSON.parse(opts.body));return new Response(JSON.stringify([{id:ID}]),{status:200});}));
 const {insertLead}=await import('./valuation-store');
 const parsed={price_goal:{answer:'$285,000',kind:'typed',amount:285000,asked_at:'2026-12-01T00:00:00.000Z'}};
 await insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{},parsed});
 expect(calls[0].parsed).toEqual(parsed);

 await insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{},parsed:null});
 expect(calls[1].parsed).toBeNull();

 await insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{}});
 expect(calls[2].parsed).toBeNull();
});
