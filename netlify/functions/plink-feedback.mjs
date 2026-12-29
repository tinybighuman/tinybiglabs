// Files a feedback report from the Plink app or this site's /plink/feedback form as a Linear issue in Triage, in the Plink project.
//
// Netlify env vars:
//   LINEAR_CLIENT_ID      Client ID of the "Plink Feedback" Linear OAuth app
//   LINEAR_CLIENT_SECRET  Its client secret
//   LINEAR_ASSIGNEE_ID    Optional: who gets new reports

import { graphql, linearToken, PROJECT_ID, TEAM_ID, TIMEOUT_MS, TRIAGE_STATE_ID } from '../lib/linear.mjs';

const MAX_TITLE = 100;
const MAX_DESCRIPTION = 5000;
const MAX_EMAIL = 254;
const MAX_FILES = 3;
const MAX_FILES_BYTES = 5 * 1024 * 1024;
const JSON_TYPE = 'application/json';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Linear label IDs. These are not secret.
const LABEL_USER_SUGGESTION = 'b10deba0-6646-4cfe-ac61-6ae5690ab9f6';
const LABEL_BUG = 'eca8dfa7-145b-4384-b311-38c4eaa4b292';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  // Browsers always send an Origin header on a POST, so only a page on this site can use this.
  // The app sends no Origin, but its own header. Neither is a secret.
  const origin = req.headers.get('origin');
  const allowed = origin ? origin === new URL(req.url).origin : req.headers.get('x-plink-client') === 'ios';
  if (!allowed) return json({ error: 'Forbidden' }, 403);

  let form;
  try {
    form = await req.formData();
  } catch {
    return json({ error: 'Invalid request body' }, 400);
  }
  const text = (name) => (typeof form.get(name) === 'string' ? form.get(name) : '');
  const [type, title, description, email] = ['type', 'title', 'description', 'email'].map(text);
  const files = form.getAll('files').filter((f) => typeof f !== 'string' && f.size > 0);

  if (text('_honeypot')) return json({ ok: true });
  if (!['bug', 'enhancement'].includes(type)) return json({ error: 'Invalid type' }, 400);
  if (!title.trim() || title.length > MAX_TITLE) return json({ error: 'Invalid title' }, 400);
  if (description.length > MAX_DESCRIPTION) return json({ error: 'Description is too long' }, 400);
  if (email && (email.length > MAX_EMAIL || !EMAIL_RE.test(email))) return json({ error: 'Invalid email' }, 400);
  // The app sends screenshots as JPEG only, and at most one crash diagnostic as JSON. The website form sends no JSON.
  const diagnostics = files.filter((f) => f.type === JSON_TYPE);
  if (files.length > MAX_FILES || files.some((f) => f.type !== 'image/jpeg' && f.type !== JSON_TYPE)) {
    return json({ error: 'Attach up to 3 JPEG images' }, 400);
  }
  if (diagnostics.length > (origin ? 0 : 1)) return json({ error: 'Invalid crash diagnostic' }, 400);
  if (files.reduce((sum, f) => sum + f.size, 0) > MAX_FILES_BYTES) {
    return json({ error: 'Attachments must be under 5 MB in total' }, 400);
  }
  try {
    for (const file of diagnostics) JSON.parse(await file.text());
  } catch {
    return json({ error: 'Invalid crash diagnostic' }, 400);
  }

  try {
    const token = await linearToken();
    const attachments = [];
    for (const [index, file] of files.entries()) {
      const filename = file.type === JSON_TYPE ? 'crash-diagnostic.json' : `screenshot-${index + 1}.jpg`;
      attachments.push(await upload(token, file, filename));
    }
    await createIssue(token, { type, title: title.trim(), description, email, attachments, source: origin ? 'website' : 'app' });
  } catch (err) {
    console.error('Linear failed:', err?.message);
    return json({ error: 'Failed to create issue' }, 502);
  }
  return json({ ok: true }, 201);
};

// A failed upload is noted in the issue instead of dropping the whole report.
async function upload(token, file, filename) {
  try {
    const data = await graphql(
      token,
      `mutation ($contentType: String!, $filename: String!, $size: Int!) {
        fileUpload(contentType: $contentType, filename: $filename, size: $size) {
          uploadFile { uploadUrl assetUrl headers { key value } }
        }
      }`,
      { contentType: file.type, filename, size: file.size },
    );
    const { uploadUrl, assetUrl, headers } = data.fileUpload.uploadFile;
    const put = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': file.type,
        'Cache-Control': 'public, max-age=31536000',
        ...Object.fromEntries(headers.map(({ key, value }) => [key, value])),
      },
      body: await file.arrayBuffer(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!put.ok) throw new Error(`linear_upload_${put.status}`);
    return `${file.type === JSON_TYPE ? '' : '!'}[${filename}](${assetUrl})`;
  } catch (err) {
    console.error('Upload failed:', err?.message);
    return `- ${filename} (upload failed)`;
  }
}

async function createIssue(token, { type, title, description, email, attachments, source }) {
  // The person's text is untrusted. Quote it so it reads as data.
  const quoted = description.trim()
    ? description.trim().split('\n').map((line) => `> ${line}`).join('\n')
    : '_No description._';
  const body = [
    `**${type === 'bug' ? 'Bug report' : 'Feature request'}** from the Plink ${source}.`,
    quoted,
    attachments.length ? `**Attachments**\n\n${attachments.join('\n')}` : '',
    email ? `Email: ${email}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const data = await graphql(
    token,
    'mutation ($input: IssueCreateInput!) { issueCreate(input: $input) { success } }',
    {
      input: {
        teamId: TEAM_ID,
        projectId: PROJECT_ID,
        stateId: TRIAGE_STATE_ID,
        assigneeId: process.env.LINEAR_ASSIGNEE_ID || undefined,
        labelIds: type === 'bug' ? [LABEL_USER_SUGGESTION, LABEL_BUG] : [LABEL_USER_SUGGESTION],
        title,
        description: body,
      },
    },
  );
  if (!data?.issueCreate?.success) throw new Error('linear_create_failed');
}

export const config = {
  path: '/api/plink/feedback',
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
