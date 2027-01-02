import {afterEach,expect,it,vi} from 'vitest';
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.resetModules();});
it('keeps a lead held until photos are attached, including a lead without photos',async()=>{
 vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://example.supabase.co');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','test-only');
 const calls:any[]=[];vi.stubGlobal('fetch',vi.fn(async(url,opts)=>{calls.push(JSON.parse(opts.body));return new Response(JSON.stringify([{id:'fixture'}]),{status:200});}));
 const {insertLead,attachPhotos}=await import('./valuation-store');
 const id=await insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{}});
 expect(id).toBe('fixture');expect(calls[0].status).toBe('held');expect(calls[0].last_error).toBe('sell_release_pending');
 expect(calls[0].parsed).toBeNull();
 await attachPhotos(id!,[]);expect(calls[1]).toEqual({photos:[],status:'new',last_error:null});
});

it('writes the parsed price-goal object into the insert body when provided, and null when absent',async()=>{
 vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://example.supabase.co');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','test-only');
 const calls:Record<string,unknown>[]=[];vi.stubGlobal('fetch',vi.fn(async(url:string,opts:{body:string})=>{calls.push(JSON.parse(opts.body));return new Response(JSON.stringify([{id:'fixture'}]),{status:200});}));
 const {insertLead}=await import('./valuation-store');
 const parsed={price_goal:{answer:'$285,000',kind:'typed',amount:285000,asked_at:'2026-12-01T00:00:00.000Z'}};
 await insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{},parsed});
 expect(calls[0].parsed).toEqual(parsed);

 await insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{},parsed:null});
 expect(calls[1].parsed).toBeNull();

 await insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{}});
 expect(calls[2].parsed).toBeNull();
});

it('saves a lead under a chosen id once: a repeat is ignored by the database and still returns the id',async()=>{
 vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://example.supabase.co');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','test-only');
 const fetch=vi.fn(async(_url:string,_opts:{body:string;headers:Record<string,string>})=>new Response('[]',{status:201}));vi.stubGlobal('fetch',fetch);
 const {insertLead}=await import('./valuation-store');
 const id='00000000-0000-4000-8000-000000000001';
 expect(await insertLead({id,name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{}})).toBe(id);
 expect(JSON.parse(fetch.mock.calls[0][1].body).id).toBe(id);
 expect(fetch.mock.calls[0][1].headers.Prefer).toContain('resolution=ignore-duplicates');
});
