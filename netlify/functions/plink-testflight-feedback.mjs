// Receives App Store Connect webhooks for Plink's TestFlight feedback and files each one as a Linear issue in Triage, in the Plink project.
//
// Netlify env vars, besides the LINEAR_ ones in plink-feedback.mjs:
//   ASC_WEBHOOK_SECRET_PLINK  Secret of Plink's webhook in App Store Connect
//   ASC_ISSUER_ID             App Store Connect API issuer ID
//   ASC_KEY_ID                App Store Connect API key ID
//   ASC_PRIVATE_KEY           Contents of the .p8 key
import { createHmac, createPrivateKey, sign, timingSafeEqual } from 'node:crypto';
import { graphql, linearToken, PROJECT_ID, TEAM_ID, TIMEOUT_MS, TRIAGE_STATE_ID } from '../lib/linear.mjs';

const MAX_BODY_BYTES = 64 * 1024;
const LABEL_TESTFLIGHT = '1b20b7b9-93b2-4668-b6ae-8b55afe84cc0'; // Not secret.

const EVENTS = {
  betaFeedbackScreenshotSubmissionCreated: { resource: 'betaFeedbackScreenshotSubmissions', label: 'Screenshot feedback' },
  betaFeedbackCrashSubmissionCreated: { resource: 'betaFeedbackCrashSubmissions', label: 'Crash feedback' },
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const secret = process.env.ASC_WEBHOOK_SECRET_PLINK;
  if (!secret) return json({ error: 'Not configured' }, 500);

  // Reject a large body before reading it.
  if (Number(req.headers.get('content-length')) > MAX_BODY_BYTES) return json({ error: 'Too large' }, 413);
  const rawBody = await req.text();
  if (Buffer.byteLength(rawBody) > MAX_BODY_BYTES) return json({ error: 'Too large' }, 413);
  if (!isSigned(rawBody, req.headers.get('x-apple-signature'), secret)) return json({ error: 'Invalid signature' }, 401);

  let data;
  try {
    data = JSON.parse(rawBody)?.data;
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  const event = Object.hasOwn(EVENTS, data?.type ?? '') && EVENTS[data.type];
  if (!event) return json({ ignored: data?.type ?? 'unknown' }); // For example a ping.

  const instance = data.relationships?.instance?.data;
  // The ID goes into a URL, so accept only what looks like an App Store Connect ID.
  if (instance?.type !== event.resource || !/^[A-Za-z0-9_-]{8,64}$/.test(instance.id ?? '')) {
    return json({ error: 'Invalid instance' }, 400);
  }

  try {
    const token = await linearToken();
    // Apple sends a webhook again when it gets no 2xx answer.
    if (await issueExists(token, instance.id)) return json({ duplicate: true });
    // The webhook carries only the ID.
    const submission = await fetchSubmission(event.resource, instance.id);
    return json({ created: await createIssue(token, event.label, instance.id, submission) });
  } catch (err) {
    // Log the reason only, never the tester's text or a token.
    console.error('TestFlight feedback failed:', err?.message);
    return json({ error: 'Upstream failure' }, 502);
  }
};

// The header is "x-apple-signature: hmacsha256=<hex>", an HMAC of the raw body.
function isSigned(rawBody, header, secret) {
  const match = /^hmacsha256=([0-9a-f]{64})$/i.exec(header?.trim() ?? '');
  if (!match) return false;
  return timingSafeEqual(Buffer.from(match[1], 'hex'), createHmac('sha256', secret).update(rawBody).digest());
}

function ascToken() {
  // Pasted env vars can keep spaces or quotes, which make Apple answer 401.
  const clean = (s) => (s ?? '').trim().replace(/^["']|["']$/g, '').trim();
  const [iss, kid] = [clean(process.env.ASC_ISSUER_ID), clean(process.env.ASC_KEY_ID)];
  if (!iss || !kid || !process.env.ASC_PRIVATE_KEY) throw new Error('asc_not_configured');
  // They can also lose the PEM line breaks. Decode only the base64 body, so that does not matter.
  const der = process.env.ASC_PRIVATE_KEY.replace(/\\n|-----(BEGIN|END) PRIVATE KEY-----|[^A-Za-z0-9+/=]/g, '');
  const key = createPrivateKey({ key: Buffer.from(der, 'base64'), format: 'der', type: 'pkcs8' });

  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: 'ES256', kid, typ: 'JWT' })}.${encode({ iss, iat: now, exp: now + 300, aud: 'appstoreconnect-v1' })}`;
  return `${unsigned}.${sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function fetchSubmission(resource, id) {
  const res = await fetch(`https://api.appstoreconnect.apple.com/v1/${resource}/${id}`, {
    headers: { Authorization: `Bearer ${ascToken()}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`asc_${res.status}`);
  return (await res.json())?.data?.attributes ?? {};
}

const marker = (id) => `ASC submission: ${id}`;

async function issueExists(token, id) {
  const data = await graphql(
    token,
    `query ($teamId: ID!, $marker: String!) {
      issues(first: 1, filter: { team: { id: { eq: $teamId } }, description: { contains: $marker } }) { nodes { id } }
    }`,
    { teamId: TEAM_ID, marker: marker(id) },
  );
  return data.issues.nodes.length > 0;
}

async function createIssue(token, label, id, submission) {
  const clip = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
  const comment = clip(submission.comment, 4000).trim();
  // The tester's text is untrusted. Quote it so it reads as data.
  const quoted = comment ? comment.split('\n').map((line) => `> ${line}`).join('\n') : '_No comment._';
  const details = [
    ['Device', submission.deviceModel],
    ['OS', submission.osVersion],
    ['Locale', submission.locale],
    ['Tester', submission.email],
  ].flatMap(([name, value]) => (value ? [`- ${name}: ${clip(value, 120)}`] : []));
  const screenshots = (Array.isArray(submission.screenshots) ? submission.screenshots : [])
    .slice(0, 5)
    .flatMap(({ url }, i) => (/^https:\/\/[^\s()]+$/.test(url) ? [`[Screenshot ${i + 1}](${url})`] : []));

  const data = await graphql(
    token,
    'mutation ($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier } } }',
    {
      input: {
        teamId: TEAM_ID,
        projectId: PROJECT_ID,
        stateId: TRIAGE_STATE_ID,
        assigneeId: process.env.LINEAR_ASSIGNEE_ID || undefined,
        labelIds: [LABEL_TESTFLIGHT],
        title: `TestFlight: ${comment.split('\n')[0].slice(0, 80) || label.toLowerCase()}`,
        description: [
          `**${label}** from Plink's TestFlight.`,
          quoted,
          details.join('\n'),
          screenshots.length ? `${screenshots.join(' · ')}\n\n_Screenshot links expire. Save them if you need them._` : '',
          marker(id),
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    },
  );
  if (!data?.issueCreate?.success) throw new Error('linear_create_failed');
  return data.issueCreate.issue.identifier;
}

export const config = { path: '/api/plink/testflight-feedback' };
