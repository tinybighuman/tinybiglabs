// Checks plink-feedback.mjs with Linear mocked out. Run: node scripts/check-plink-feedback.mjs
import assert from 'node:assert';

process.env.LINEAR_CLIENT_ID = 'id';
process.env.LINEAR_CLIENT_SECRET = 'secret';
let input;
let uploads = 0;
globalThis.fetch = async (url, opts) => {
  if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'tok', expires_in: 3600 });
  if (url === 'https://up/x') {
    uploads++;
    return new Response(null);
  }
  const { query, variables } = JSON.parse(opts.body);
  assert.equal(opts.headers.Authorization, 'Bearer tok');
  if (query.includes('fileUpload')) {
    const uploadFile = { uploadUrl: 'https://up/x', assetUrl: 'https://a/x', headers: [] };
    return Response.json({ data: { fileUpload: { uploadFile } } });
  }
  input = variables.input;
  return Response.json({ data: { issueCreate: { success: true } } });
};

const { default: handler } = await import('../netlify/functions/plink-feedback.mjs');
const app = { 'x-plink-client': 'ios' };
const post = (fields, headers = app, files = []) => {
  const form = new FormData();
  for (const [name, value] of Object.entries({ type: 'bug', title: 'Crash', ...fields })) form.append(name, value);
  for (const file of files) form.append('files', file);
  return handler(new Request('https://x/api/plink/feedback', { method: 'POST', headers, body: form }));
};
const jpeg = () => new File(['x'], 's.jpg', { type: 'image/jpeg' });

assert.equal((await post({}, {})).status, 403, 'no app header');
assert.equal((await post({}, { ...app, origin: 'https://evil.com' })).status, 403, 'a website');
assert.equal((await post({ title: ' ' })).status, 400, 'no title');
assert.equal((await post({}, app, [new File(['x'], 'a.exe')])).status, 400, 'not an image');
assert.equal((await post({}, app, [jpeg(), jpeg(), jpeg(), jpeg()])).status, 400, 'too many');
assert.equal((await post({ description: 'line one' }, app, [jpeg()])).status, 201);
assert.equal(uploads, 1);
assert.equal(input.projectId, 'e6dbbd87-dd83-433f-88f8-e649a27b0aac');
assert.match(input.description, /the Plink app[\s\S]*> line one[\s\S]*!\[screenshot-1\.jpg\]/);
assert.equal((await post({}, { origin: 'https://evil.com' })).status, 403, 'another site without the app header');
assert.equal((await post({}, { origin: 'https://x' })).status, 201, 'the form on this site');
assert.equal(input.projectId, 'e6dbbd87-dd83-433f-88f8-e649a27b0aac');
assert.match(input.description, /the Plink website/);
console.log('all checks pass');
