// Checks plink-feedback.mjs with Linear mocked out. Run: node scripts/check-plink-feedback.mjs
import assert from 'node:assert';

process.env.LINEAR_CLIENT_ID = 'id';
process.env.LINEAR_CLIENT_SECRET = 'secret';
let input;
let uploads = 0;
let uploadStatus = 200;
let uploadRequest;
globalThis.fetch = async (url, opts) => {
  if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'tok', expires_in: 3600 });
  if (url === 'https://up/x') {
    uploads++;
    return new Response(null, { status: uploadStatus });
  }
  const { query, variables } = JSON.parse(opts.body);
  assert.equal(opts.headers.Authorization, 'Bearer tok');
  if (query.includes('fileUpload')) {
    uploadRequest = variables;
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

// The crash diagnostic. The client's filename must not reach Linear.
const diagnostic = (content = '{"secret":"stack"}') => new File([content], 'client](x).json', { type: 'application/json' });
const site = { origin: 'https://x' };
uploads = 0;
assert.equal((await post({}, app, [diagnostic()])).status, 201, 'JSON from the app');
assert.equal(uploads, 1);
assert.equal(uploadRequest.filename, 'crash-diagnostic.json');
assert.equal(uploadRequest.contentType, 'application/json');
assert.match(input.description, /(?<!!)\[crash-diagnostic\.json\]\(https:\/\/a\/x\)/, 'a file link, not an image');
assert.doesNotMatch(input.description, /client|stack/);
assert.equal((await post({}, app, [jpeg(), jpeg(), diagnostic()])).status, 201, 'JSON with screenshots');
assert.match(input.description, /!\[screenshot-1\.jpg\][\s\S]*!\[screenshot-2\.jpg\][\s\S]*\n\[crash-diagnostic\.json\]/);

uploads = 0;
input = undefined;
assert.equal((await post({}, site, [diagnostic()])).status, 400, 'JSON from the website');
assert.equal((await post({}, { ...app, ...site }, [diagnostic()])).status, 400, 'JSON from the website with the app header');
assert.equal((await post({}, app, [diagnostic('{oops')])).status, 400, 'invalid JSON');
assert.equal((await post({}, app, [diagnostic(), diagnostic()])).status, 400, 'two diagnostics');
assert.equal((await post({}, app, [diagnostic(JSON.stringify('x'.repeat(5 * 1024 * 1024)))])).status, 400, 'too large');
assert.equal((await post({}, app, [new File(['{}'], 'crash-diagnostic.json', { type: 'text/plain' })])).status, 400, 'another type');
assert.equal(uploads, 0, 'refused files are not uploaded');
assert.equal(input, undefined, 'refused reports file no issue');

uploadStatus = 500;
assert.equal((await post({}, app, [diagnostic(), jpeg()])).status, 201, 'a failed upload still files the issue');
assert.match(input.description, /- crash-diagnostic\.json \(upload failed\)\n- screenshot-2\.jpg \(upload failed\)/);
console.log('all checks pass');
