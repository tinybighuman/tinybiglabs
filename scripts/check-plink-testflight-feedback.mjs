// Checks plink-testflight-feedback.mjs with Apple and Linear mocked out. Run: node scripts/check-plink-testflight-feedback.mjs
import assert from 'node:assert';
import { createHmac, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
Object.assign(process.env, {
  LINEAR_CLIENT_ID: 'id',
  LINEAR_CLIENT_SECRET: 'secret',
  ASC_WEBHOOK_SECRET_PLINK: 'plink-test',
  ASC_ISSUER_ID: ' "issuer" ',
  ASC_KEY_ID: 'key',
  // One line with literal \n, as env var editors can leave it.
  ASC_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).replaceAll('\n', '\\n'),
});

const created = [];
let appleStatus = 200;
globalThis.fetch = async (url, opts) => {
  if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'tok', expires_in: 3600 });
  if (url.startsWith('https://api.appstoreconnect.apple.com/')) {
    const [head, body, signature] = opts.headers.Authorization.replace('Bearer ', '').split('.');
    const key = { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' };
    assert(verify('sha256', Buffer.from(`${head}.${body}`), key, Buffer.from(signature, 'base64url')), 'Apple token');
    assert.equal(JSON.parse(Buffer.from(body, 'base64url')).iss, 'issuer');
    const screenshots = [{ url: 'https://a/x.jpg' }, { url: 'javascript:alert(1)' }];
    const attributes = { comment: 'line one\nline two', deviceModel: 'iPhone18,1', screenshots };
    return Response.json({ data: { attributes } }, { status: appleStatus });
  }
  const { query, variables } = JSON.parse(opts.body);
  if (query.includes('issueCreate')) {
    created.push(variables.input);
    return Response.json({ data: { issueCreate: { success: true, issue: { identifier: 'TINY-1' } } } });
  }
  const nodes = created.filter((issue) => issue.description.includes(variables.marker));
  return Response.json({ data: { issues: { nodes } } });
};

const { default: handler } = await import('../netlify/functions/plink-testflight-feedback.mjs');
const feedback = (id) => ({
  type: 'betaFeedbackScreenshotSubmissionCreated',
  relationships: { instance: { data: { type: 'betaFeedbackScreenshotSubmissions', id } } },
});
const post = (data, secret = 'plink-test') => {
  const body = JSON.stringify({ data });
  const signature = `hmacsha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  return handler(new Request('https://x/', { method: 'POST', body, headers: { 'x-apple-signature': signature } }));
};

assert.equal((await post(feedback('submission-1'), 'wrong')).status, 401, 'wrong secret');
assert.equal((await handler(new Request('https://x/', { method: 'POST', body: '{}' }))).status, 401, 'no signature');
assert.equal((await post({ type: 'webhookPings' })).status, 200, 'ping');
assert.equal((await post({ type: 'constructor' })).status, 200, 'unknown type');
assert.equal((await post(feedback('../../v1/apps'))).status, 400, 'bad ID');
assert.equal(created.length, 0);

appleStatus = 500;
assert.equal((await post(feedback('submission-1'))).status, 502, 'Apple is down, so Apple sends it again');
appleStatus = 200;
assert.deepEqual(await (await post(feedback('submission-1'))).json(), { created: 'TINY-1' });
assert.deepEqual(await (await post(feedback('submission-1'))).json(), { duplicate: true });
assert.equal(created.length, 1);
const [issue] = created;
assert.equal(issue.projectId, 'e6dbbd87-dd83-433f-88f8-e649a27b0aac');
assert.equal(issue.title, 'TestFlight: line one');
assert.match(issue.description, /> line one\n> line two[\s\S]*iPhone18,1[\s\S]*\[Screenshot 1\]\(https:\/\/a\/x\.jpg\)/);
assert.doesNotMatch(issue.description, /javascript:/);

delete process.env.ASC_WEBHOOK_SECRET_PLINK;
assert.equal((await post(feedback('submission-2'), 'undefined')).status, 500, 'not configured');
console.log('all checks pass');
