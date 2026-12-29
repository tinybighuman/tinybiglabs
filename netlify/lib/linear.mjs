// Linear access shared by the Plink functions. Env vars: see plink-feedback.mjs.

export const TIMEOUT_MS = 8000;

// Linear IDs for the Tiny Big Labs team. These are not secret.
export const TEAM_ID = 'b0f2b592-582e-44df-a0dc-e7699d2939ad';
export const PROJECT_ID = 'e6dbbd87-dd83-433f-88f8-e649a27b0aac';
export const TRIAGE_STATE_ID = '3cf15d56-127f-4bc1-8383-e1eaa7ba72dc';

let cached = null; // reused while the function instance stays warm

// Acting as the OAuth app makes Linear record it as the creator, so the assignee is notified.
export async function linearToken() {
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const { LINEAR_CLIENT_ID, LINEAR_CLIENT_SECRET } = process.env;
  if (!LINEAR_CLIENT_ID || !LINEAR_CLIENT_SECRET) throw new Error('linear_not_configured');
  const res = await fetch('https://api.linear.app/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: LINEAR_CLIENT_ID.trim(),
      client_secret: LINEAR_CLIENT_SECRET.trim(),
      scope: 'read,write',
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`linear_token_${res.status}`);
  const body = await res.json();
  if (!body.access_token) throw new Error('linear_token_missing');
  // Refresh a minute early so a request never uses a token that expires mid-flight.
  const lifetimeMs = (Number(body.expires_in) || 3600) * 1000;
  cached = { token: body.access_token, expiresAt: Date.now() + lifetimeMs - 60_000 };
  return cached.token;
}

export async function graphql(token, query, variables) {
  const res = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`linear_${res.status}`);
  const body = await res.json();
  if (body.errors?.length) throw new Error('linear_query_failed');
  return body.data;
}
