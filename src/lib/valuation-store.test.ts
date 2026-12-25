import {afterEach,describe,expect,it,vi} from 'vitest';
const cf=vi.hoisted(()=>({env:{} as Record<string,unknown>}));
vi.mock('@opennextjs/cloudflare',()=>({getCloudflareContext:async()=>({env:cf.env})}));
afterEach(()=>{cf.env={};vi.unstubAllGlobals();vi.unstubAllEnvs();vi.resetModules();vi.restoreAllMocks();});
it('keeps a lead held until photos are attached, including a lead without photos',async()=>{
 vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://example.supabase.co');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','test-only');
 const calls:any[]=[];vi.stubGlobal('fetch',vi.fn(async(url,opts)=>{calls.push(JSON.parse(opts.body));return new Response(JSON.stringify([{id:'fixture'}]),{status:200});}));
 const {insertLead,attachPhotos}=await import('./valuation-store');
 const id=await insertLead({name:'Owner',email:'owner@example.com',phone:'4255550100',answers:{},attribution:{}});
 expect(id).toBe('fixture');expect(calls[0].status).toBe('held');
 expect(calls[0].parsed).toBeNull();
 await attachPhotos(id!,[]);expect(calls[1]).toEqual({photos:[],status:'new'});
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

const lead = { name: 'Owner', email: 'owner@example.com', phone: '4255550100', answers: {}, attribution: {} };
const JPEG = '/9j/4AAQSkZJRg==';

describe('legacy Supabase path', () => {
  it('keeps its URLs, service key headers and Storage upload when the Website DB is not configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only');
    // Half a configuration must not switch anything.
    cf.env = { WEBSITE_DB_VPC: { fetch: vi.fn() } };
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify([{ id: 'lead-1' }])));
    vi.stubGlobal('fetch', fetchMock);
    const { storageConfigured, insertLead, uploadPhoto, attachPhotos } = await import('./valuation-store');

    expect(await storageConfigured()).toBe(true);
    await insertLead(lead);
    const photo = await uploadPhoto('lead-1', 0, JPEG);
    await attachPhotos('lead-1', [photo!]);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://example.supabase.co/rest/v1/valuation_leads',
      'https://example.supabase.co/storage/v1/object/valuation-photos/lead-1/1.jpg',
      'https://example.supabase.co/rest/v1/valuation_leads?id=eq.lead-1',
    ]);
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'POST', 'PATCH']);
    expect(JSON.parse(String(fetchMock.mock.calls[2][1].body))).toEqual({ photos: [photo], status: 'new' });
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ apikey: 'test-only', Authorization: 'Bearer test-only' });
    expect(photo?.url).toBe('https://example.supabase.co/storage/v1/object/public/valuation-photos/lead-1/1.jpg');
  });

  it('reports storage as unconfigured when neither database is set', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    const { storageConfigured } = await import('./valuation-store');
    expect(await storageConfigured()).toBe(false);
  });
});

describe('Website DB path', () => {
  const TOKEN = 'a77ac4';
  const json = (body: unknown) => new Response(JSON.stringify(body));
  const saved = () => json({ id: 'lead-9', attach_token: TOKEN });

  /** Both databases configured, so any call to global fetch is a wrong turn. */
  async function setup(answer: () => Promise<Response>) {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only');
    const supabase = vi.fn();
    vi.stubGlobal('fetch', supabase);
    const db = vi.fn((_url: string, _init: RequestInit) => answer());
    const put = vi.fn(async (_key: string, _value: ArrayBuffer, _options: unknown) => ({}));
    cf.env = { WEBSITE_DB_VPC: { fetch: db }, WEBSITE_DB_JWT: 'website-jwt', YACHT_PHOTOS: { put } };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    return { store: await import('./valuation-store'), supabase, db, put, errors };
  }

  it('is configured without any Supabase variables', async () => {
    const { store } = await setup(async () => new Response('[]'));
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    vi.resetModules();
    const fresh = await import('./valuation-store');
    expect(await fresh.storageConfigured()).toBe(true);
    expect(await store.storageConfigured()).toBe(true);
  });

  it('inserts the lead through the function, with the same fields as the Supabase insert', async () => {
    const { store, db, supabase } = await setup(async () => saved());
    const timeout = vi.spyOn(AbortSignal, 'timeout');

    expect(await store.insertLead(lead)).toBe('lead-9');

    expect(db).toHaveBeenCalledTimes(1);
    const [url, init] = db.mock.calls[0];
    expect(url).toBe('http://grayyachts-web-pgrst/rpc/gy_web_insert_valuation_lead');
    expect(init.method).toBe('POST');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledWith(20000);
    const headers = new Headers(init.headers);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('Authorization')).toBe('Bearer website-jwt');
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body)).toEqual(['payload']);
    expect(body.payload).toMatchObject({ status: 'held', name: 'Owner', email: 'owner@example.com', phone: '4255550100' });
    expect(Object.keys(body.payload).sort()).toEqual([
      'attribution', 'brand', 'condition', 'email', 'engine_hours', 'existing_listing_url', 'intent', 'length',
      'location', 'name', 'parsed', 'phone', 'status', 'timeframe', 'year_make_model',
    ]);
    expect(supabase).not.toHaveBeenCalled();
  });

  it('returns null when the duplicate-lead trigger dropped the insert', async () => {
    const { store, db, supabase } = await setup(async () => json(null));
    expect(await store.insertLead(lead)).toBeNull();
    expect(db).toHaveBeenCalledTimes(1);
    expect(supabase).not.toHaveBeenCalled();
  });

  it("attaches photos with that lead's own token, once", async () => {
    const { store, db, supabase, errors } = await setup(async () => json(true));
    const photos = [{ url: 'https://grayyachts.com/x.jpg', path: 'x.jpg', bytes: 3 }];
    db.mockResolvedValueOnce(json({ id: 'lead-8', attach_token: 'other-token' })).mockResolvedValueOnce(saved());
    await store.insertLead(lead);
    await store.insertLead(lead);
    const timeout = vi.spyOn(AbortSignal, 'timeout');

    await store.attachPhotos('lead-9', photos);

    const [url, init] = db.mock.calls[2];
    expect(url).toBe('http://grayyachts-web-pgrst/rpc/gy_web_attach_lead_photos');
    expect(init.method).toBe('POST');
    expect(timeout).toHaveBeenCalledWith(20000);
    expect(JSON.parse(String(init.body))).toEqual({ p_id: 'lead-9', p_token: TOKEN, p_photos: photos });
    expect(errors).not.toHaveBeenCalled();

    // The token is spent, so a second attach sends nothing.
    await store.attachPhotos('lead-9', photos);
    expect(db).toHaveBeenCalledTimes(3);
    expect(errors).toHaveBeenCalledTimes(1);

    await store.attachPhotos('lead-8', []);
    expect(JSON.parse(String(db.mock.calls[3][1].body))).toEqual({ p_id: 'lead-8', p_token: 'other-token', p_photos: [] });
    expect(supabase).not.toHaveBeenCalled();
  });

  it('logs and sends nothing when the lead has no known token', async () => {
    const { store, db, supabase, errors } = await setup(async () => json({ id: 'lead-9' }));
    await expect(store.attachPhotos('lead-unknown', [])).resolves.toBeUndefined();
    expect(db).not.toHaveBeenCalled();

    // A reply without a token still counts as a stored lead.
    expect(await store.insertLead(lead)).toBe('lead-9');
    await store.attachPhotos('lead-9', []);
    expect(db).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledTimes(2);
    expect(supabase).not.toHaveBeenCalled();
  });

  it('logs a refused attach without the token', async () => {
    const { store, db, errors } = await setup(async () => json(false));
    db.mockResolvedValueOnce(saved());
    await store.insertLead(lead);
    await expect(store.attachPhotos('lead-9', [])).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls.flat().join(' ')).not.toContain(TOKEN);
  });

  it('puts photos in R2 and returns the public listing-photo URL', async () => {
    const { store, db, put, supabase } = await setup(async () => new Response('[]'));

    const photo = await store.uploadPhoto('lead-9', 1, JPEG);

    const expected = Buffer.from(JPEG, 'base64');
    expect(photo).toEqual({
      url: 'https://grayyachts.com/api/listings/photos/valuation-photos/lead-9/2.jpg',
      path: 'lead-9/2.jpg',
      bytes: expected.byteLength,
    });
    const [key, value, options] = put.mock.calls[0];
    expect(key).toBe('valuation-photos/lead-9/2.jpg');
    expect(Buffer.from(value).equals(expected)).toBe(true);
    expect(options).toEqual({ httpMetadata: { contentType: 'image/jpeg' } });
    expect(db).not.toHaveBeenCalled();
    expect(supabase).not.toHaveBeenCalled();
  });

  it('returns null when R2 fails, is not bound, or the photo cannot be decoded', async () => {
    const { store, put, errors } = await setup(async () => new Response('[]'));
    put.mockRejectedValueOnce(new Error('R2 down'));
    expect(await store.uploadPhoto('lead-9', 0, JPEG)).toBeNull();
    expect(await store.uploadPhoto('lead-9', 0, '%%%')).toBeNull();
    delete cf.env.YACHT_PHOTOS;
    expect(await store.uploadPhoto('lead-9', 0, JPEG)).toBeNull();
    expect(errors).toHaveBeenCalledTimes(3);
  });

  it('gives up on an R2 upload that never answers', async () => {
    const { store, put, errors } = await setup(async () => json(null));
    put.mockImplementation(() => new Promise(() => {}));
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);

    const upload = store.uploadPhoto('lead-9', 0, JPEG);
    await vi.waitFor(() => expect(timeout).toHaveBeenCalledWith(20000));
    limit.abort(new DOMException('timed out', 'TimeoutError'));

    expect(await upload).toBeNull();
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an error status', async () => new Response(`Failing row contains (owner@example.com, ${TOKEN})`, { status: 400 })],
    ['a timeout', async () => { throw new DOMException('The operation timed out.', 'TimeoutError'); }],
    ['an error quoting the JWT', async () => { throw new Error('bad header: Bearer website-jwt'); }],
    ['a body that is not JSON', async () => new Response(`${TOKEN} owner@example.com`)],
  ])('swallows %s without logging the seller, the token or the JWT, or trying Supabase', async (_name, answer: () => Promise<Response>) => {
    const { store, db, supabase, errors } = await setup(answer);

    expect(await store.insertLead(lead)).toBeNull();
    db.mockResolvedValueOnce(saved());
    await store.insertLead(lead);
    await expect(store.attachPhotos('lead-9', [])).resolves.toBeUndefined();

    expect(db).toHaveBeenCalledTimes(3);
    expect(errors).toHaveBeenCalledTimes(2);
    const logged = errors.mock.calls.flat().join(' ');
    expect(logged).not.toContain('owner@example.com');
    expect(logged).not.toContain('website-jwt');
    expect(logged).not.toContain(TOKEN);
    expect(supabase).not.toHaveBeenCalled();
  });
});
