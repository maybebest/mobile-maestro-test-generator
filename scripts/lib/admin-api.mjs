// PsychicBook admin API client — reusable methods for test setup against the staging
// admin API (https://api.stage.psychicbook.net by default):
//
//   getToken()           -> admin login (by uuid OR email) -> Bearer admin token
//   resolveAdminUuid()   -> admin email -> uuid (the admin login's first step)
//   login()              -> email/code user login (passwordless); returns a USER-scoped token
//   registerNewUser()    -> self-contained signup from just an email (Firebase anon -> PB anon -> register)
//   registerUser()       -> register/confirm with a known anonymUuid (/profile/user/web/registration/code)
//   firebaseAnonymousSignIn() / createAnonymousUser() -> the two steps registerNewUser chains
//   incBalance()         -> credits a user's balance (admin-v3 .../balance/inc)
//   assignChat()         -> assign a user's chat to an expert / take it on yourself (agent PUT .../assign)
//   unassignChat()       -> the inverse of assignChat (agent DELETE .../agent/{agentUuid}/assign)
//   sendAgentMessage()   -> send a chat message AS the agent (talk POST /talk/chat/{chatId}/message)
//   addBalance()    -> one call: login + credit (target by userId or email/nickname/phone)
//   listUsers()     -> one page of users from /profile/user/all (Spring Page)
//   findUsers()     -> all users matching email/nickname/phone (bounded client-side scan)
//   findUserUuid()  -> a single user's uuid; ambiguity-safe (throws on 0 or >1 matches)
//
// Dependency-free (node: builtins + web globals fetch/FormData/Buffer only) and styled
// after scripts/ai/lib/ai-client.mjs: an injectable `fetchImpl` keeps it unit-testable,
// 429/5xx are retried with backoff, and non-2xx responses throw with a body snippet.
//
// SECURITY (ai/policies/security-policy.md): credentials come from the git-ignored
// `.env`, never hardcoded. Set PB_ADMIN_USERNAME / PB_ADMIN_PASSWORD there. Secrets
// (password, token) are never logged or returned in error text.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { resolveEnv } from './env.mjs';

const DEFAULT_API_BASE = 'https://api.stage.psychicbook.net';
// Default per-request timeout (override via PB_API_TIMEOUT_MS). Without it a stalled
// connection would hang the CLI forever — mirrors scripts/ai/lib/ai-client.mjs.
const DEFAULT_TIMEOUT_MS = 30000;
// Well-known OAuth client used by the admin panel (the `client:clientsecret` seen in the
// captured Basic header). Public client creds, overridable via env — not the admin secret.
const DEFAULT_CLIENT_ID = 'client';
const DEFAULT_CLIENT_SECRET = 'clientsecret';
// Defaults captured from the admin panel's balance/inc request. Override per call via opts.
const DEFAULT_INC_FIELDS = { paymentType: 'CARD_STORE', chatType: 'CURRENCY', googlePay: 'YES', storeReview: 'NO' };
// Client metadata captured from the signup HAR's registration/code request. The variable
// parts (email, code, deviceId, anonymUuid) are supplied per call; override any via `fields`.
const DEFAULT_REG_FIELDS = { appVersion: '5.0-dev', brand: 'PB', device: 'PC', deviceModel: 'Chrome - 149', deviceType: 'PC', os: 'MacOS', locale: 'en' };
// Universal staging verification code (same as TEST_LOGIN_CODE) — bypasses real email OTP.
const DEFAULT_REG_CODE = '1234';
// The registration endpoint validates the requesting app by Origin (rejects others with
// "Invalid application requested"), so we must send the user-app origin. Override via PB_USER_ORIGIN.
const DEFAULT_USER_ORIGIN = 'https://user.stage.psychicbook.net';
// Public Firebase web API key (project psychicbook-2020) — embedded client-side in the user
// app, used for anonymous sign-in to mint the idToken that creates a PB anonymous user.
// Public by design (not a secret); override via PB_FIREBASE_API_KEY.
const DEFAULT_FIREBASE_API_KEY = 'AIzaSyBm63wzEm9vE2WydV4FQPaREjWzvtuDVsI';
const FIREBASE_SIGNUP_URL = 'https://identitytoolkit.googleapis.com/v1/accounts:signUp';

const MAX_HTTP_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 30000;

// Resolves base URL + OAuth client + admin credentials from the environment, merging
// the git-ignored .env UNDER the real environment (the real environment always wins).
// Returns config only — callers can also pass username/password/token directly per call.
export function adminConfig(env = process.env) {
  const { env: merged } = resolveEnv(env);
  const base = (merged.PB_API_BASE ?? '').trim() || DEFAULT_API_BASE;
  const timeout = Number.parseInt(String(merged.PB_API_TIMEOUT_MS ?? '').trim(), 10);
  return {
    baseUrl: base.replace(/\/+$/, ''),
    clientId: (merged.PB_OAUTH_CLIENT_ID ?? '').trim() || DEFAULT_CLIENT_ID,
    clientSecret: (merged.PB_OAUTH_CLIENT_SECRET ?? '').trim() || DEFAULT_CLIENT_SECRET,
    username: (merged.PB_ADMIN_USERNAME ?? '').trim(),
    // Admin email — resolved to the admin uuid for login (GET .../administrator/{email}/uuid),
    // so helpers can log in by email instead of a hard-coded uuid.
    adminEmail: (merged.PB_ADMIN_EMAIL ?? '').trim(),
    // Password is NOT trimmed — trailing/leading spaces could be significant.
    password: merged.PB_ADMIN_PASSWORD ?? '',
    // Optional default target user for balance ops + chat assignment.
    defaultUserId: (merged.PB_DEFAULT_USER_ID ?? '').trim(),
    // Optional default expert/advisor for assignChat().
    defaultExpertUuid: (merged.PB_DEFAULT_EXPERT_UUID ?? '').trim(),
    // Agent/helpdesk auth (separate from the admin client) — for assignChat().
    agentToken: (merged.PB_AGENT_TOKEN ?? '').trim(),
    agentUsername: (merged.PB_AGENT_USERNAME ?? '').trim(),
    agentPassword: merged.PB_AGENT_PASSWORD ?? '',
    agentUuid: (merged.PB_AGENT_UUID ?? '').trim(),
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS
  };
}

// Reads (without verifying) a JWT's payload claims — used to derive the agent's own uuid
// from its token. Returns the claims object, or null if the token isn't a parseable JWT.
function decodeJwtClaims(token) {
  try {
    const segment = String(token ?? '').split('.')[1];
    if (!segment) {
      return null;
    }
    const json = Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function basicAuthHeader(clientId, clientSecret) {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

// Resolves an administrator EMAIL to its uuid via GET /admin-v3/profile/administrator/{email}/uuid
// (unauthenticated; returns { uuid, email, role }). Lets the admin log in by email, not a
// hard-coded uuid — the first step of the admin-panel login.
export async function resolveAdminUuid({ email, env = process.env, fetchImpl = fetch, signal } = {}) {
  const cfg = adminConfig(env);
  const address = String(email ?? cfg.adminEmail ?? '').trim();
  if (!address) {
    throw new Error('resolveAdminUuid: email is required (pass it or set PB_ADMIN_EMAIL in .env).');
  }
  const effectiveSignal = signal ?? AbortSignal.timeout(cfg.timeoutMs);
  const url = `${cfg.baseUrl}/admin-v3/profile/administrator/${encodeURIComponent(address)}/uuid`;
  const response = await fetchWithRetry(url, {
    method: 'GET',
    headers: { accept: '*/*' },
    signal: effectiveSignal
  }, { provider: 'administrator/uuid', fetchImpl, signal: effectiveSignal });

  await assertOk(response, 'administrator/uuid');
  const data = await readBody(response);
  const uuid = (data && typeof data === 'object') ? data.uuid : (typeof data === 'string' ? data.trim() : null);
  if (!uuid) {
    throw new Error(`resolveAdminUuid: no uuid returned for ${address}.`);
  }
  return uuid;
}

// METHOD 1 — login. POST /auth/oauth/token as multipart/form-data (grant_type=password)
// with HTTP Basic client auth. Identify the admin by `username` (uuid) OR `email` (resolved
// to the uuid via resolveAdminUuid). Defaults: PB_ADMIN_EMAIL (preferred) -> PB_ADMIN_USERNAME,
// password PB_ADMIN_PASSWORD. Returns { accessToken, tokenType, expiresIn, scope, raw }.
// `raw` is the full OAuth payload and may carry further secrets (refresh_token) — don't log it.
export async function getToken({ username, email, password, env = process.env, fetchImpl = fetch, signal, sleep = defaultSleep } = {}) {
  const cfg = adminConfig(env);
  let user = String(username ?? '').trim();
  // No explicit uuid -> resolve from an admin email (arg or PB_ADMIN_EMAIL); else PB_ADMIN_USERNAME.
  if (!user) {
    const loginEmail = String(email ?? cfg.adminEmail ?? '').trim();
    if (loginEmail) {
      user = await resolveAdminUuid({ email: loginEmail, env, fetchImpl, signal });
    }
  }
  if (!user) {
    user = String(cfg.username ?? '').trim();
  }
  const pass = password ?? cfg.password;
  if (!user) {
    throw new Error('getToken: no username/email. Pass { username } or { email }, or set PB_ADMIN_EMAIL / PB_ADMIN_USERNAME in .env.');
  }
  if (!pass) {
    throw new Error('getToken: no password. Pass { password } or set PB_ADMIN_PASSWORD in .env.');
  }

  // FormData makes fetch emit `multipart/form-data` with a generated boundary — do NOT
  // set content-type manually or the boundary is lost and the server rejects the body.
  const form = new FormData();
  form.set('grant_type', 'password');
  form.set('username', user);
  form.set('password', pass);

  // No caller signal -> apply a default timeout so a hung server can't block forever.
  const effectiveSignal = signal ?? AbortSignal.timeout(cfg.timeoutMs);
  const url = `${cfg.baseUrl}/auth/oauth/token`;
  const response = await fetchWithRetry(url, {
    method: 'POST',
    headers: { accept: '*/*', authorization: basicAuthHeader(cfg.clientId, cfg.clientSecret) },
    body: form,
    signal: effectiveSignal
  }, { provider: 'oauth/token', fetchImpl, signal: effectiveSignal, sleep });

  await assertOk(response, 'oauth/token');
  const data = await response.json();
  const accessToken = data?.access_token;
  if (!accessToken) {
    throw new Error(`oauth/token: response contained no access_token (keys: ${Object.keys(data ?? {}).join(', ') || 'none'}).`);
  }

  return {
    accessToken,
    tokenType: data.token_type ?? 'bearer',
    expiresIn: data.expires_in ?? null,
    scope: data.scope ?? null,
    raw: data
  };
}

// METHOD — register/confirm a user. POST /profile/user/web/registration/code as JSON
// (UNAUTHENTICATED — the user app's signup endpoint, not admin-v3). `code` defaults to the
// universal staging code '1234' (real email OTP bypassed). `deviceId` defaults to a fresh
// UUID; `fields` overrides any client-metadata default (brand, os, locale, …). The full
// browser header set (sec-ch-ua / sec-fetch-* / user-agent) is sent — the live endpoint
// 400s without it. Returns { userUuid, exist, accessToken, tokenType, email, anonymUuid, deviceId, raw }.
//
// `anonymUuid` IS REQUIRED and MUST be a real, server-issued anonymous-user id (created by
// the app-boot anonymous session). Verified live: a random / empty / omitted anonymUuid is
// rejected with HTTP 400 "Invalid application requested". When the anonymUuid already maps
// to a registered user the response has exist:true and simply returns that user's token.
export async function registerUser({ email, code = DEFAULT_REG_CODE, anonymUuid, deviceId, origin, fields = {}, env = process.env, fetchImpl = fetch, signal } = {}) {
  const cfg = adminConfig(env);
  const address = String(email ?? '').trim();
  if (!address) {
    throw new Error('registerUser: email is required.');
  }
  const resolvedAnonymUuid = String(anonymUuid ?? '').trim();
  if (!resolvedAnonymUuid) {
    throw new Error('registerUser: anonymUuid is required — it must be a server-issued anonymous-user id from the app-boot anonymous session. A random/absent one is rejected with HTTP 400 "Invalid application requested".');
  }
  const { env: merged } = resolveEnv(env);
  const userOrigin = (origin ?? merged.PB_USER_ORIGIN ?? '').trim() || DEFAULT_USER_ORIGIN;

  const resolvedDeviceId = String(deviceId ?? '').trim() || randomUUID();
  const body = {
    ...DEFAULT_REG_FIELDS,
    ...fields,
    code: String(code),
    email: address,
    deviceId: resolvedDeviceId,
    anonymUuid: resolvedAnonymUuid
  };

  const effectiveSignal = signal ?? AbortSignal.timeout(cfg.timeoutMs);
  const url = `${cfg.baseUrl}/profile/user/web/registration/code`;
  const response = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      accept: '*/*',
      'accept-language': 'en-US,en;q=0.9',
      'content-type': 'application/json',
      origin: userOrigin,
      referer: `${userOrigin}/`,
      'sec-ch-ua': '"Google Chrome";v="149", "Chromium";v="149", "Not)A;Brand";v="24"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"macOS"',
      'sec-fetch-dest': 'empty',
      'sec-fetch-mode': 'cors',
      'sec-fetch-site': 'same-site',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36'
    },
    body: JSON.stringify(body),
    signal: effectiveSignal
  }, { provider: 'registration/code', fetchImpl, signal: effectiveSignal });

  await assertOk(response, 'registration/code');
  const data = await readBody(response);
  const tokenObj = (data && typeof data === 'object' && data.token && typeof data.token === 'object') ? data.token : {};
  const accessToken = tokenObj.accessToken ?? (data && typeof data === 'object' ? (data.access_token ?? data.accessToken ?? null) : null);
  return {
    userUuid: data?.userUuid ?? null,
    exist: data?.exist ?? null,
    accessToken,
    tokenType: tokenObj.tokenType ?? null,
    email: address,
    anonymUuid: resolvedAnonymUuid,
    deviceId: resolvedDeviceId,
    raw: data
  };
}

// STEP 1 of self-contained signup — Firebase anonymous sign-in. POST Google Identity
// Toolkit accounts:signUp with returnSecureToken; returns the anonymous { idToken, refreshToken,
// localId }. Uses the app's public Firebase web key (override via PB_FIREBASE_API_KEY).
export async function firebaseAnonymousSignIn({ apiKey, env = process.env, fetchImpl = fetch, signal } = {}) {
  const cfg = adminConfig(env);
  const { env: merged } = resolveEnv(env);
  const key = (apiKey ?? merged.PB_FIREBASE_API_KEY ?? '').trim() || DEFAULT_FIREBASE_API_KEY;
  const effectiveSignal = signal ?? AbortSignal.timeout(cfg.timeoutMs);
  const response = await fetchWithRetry(`${FIREBASE_SIGNUP_URL}?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnSecureToken: true }),
    signal: effectiveSignal
  }, { provider: 'firebase/signUp', fetchImpl, signal: effectiveSignal });

  await assertOk(response, 'firebase/signUp');
  const data = await response.json();
  if (!data?.idToken) {
    throw new Error(`firebase/signUp: response had no idToken (keys: ${Object.keys(data ?? {}).join(', ') || 'none'}).`);
  }
  return { idToken: data.idToken, refreshToken: data.refreshToken ?? null, localId: data.localId ?? null, raw: data };
}

// STEP 2 — exchange a Firebase idToken for a PB anonymous user. POST
// /profile/user/web/firebase/registration; returns { anonymUuid, accessToken, deviceId }.
// Mints its own Firebase idToken when one isn't passed. `anonymUuid` (the PB userUuid here)
// is what registerUser() then needs.
export async function createAnonymousUser({ idToken, deviceId, origin, fields = {}, env = process.env, fetchImpl = fetch, signal } = {}) {
  const cfg = adminConfig(env);
  const { env: merged } = resolveEnv(env);
  const token = String(idToken ?? '').trim() || (await firebaseAnonymousSignIn({ env, fetchImpl, signal })).idToken;
  const userOrigin = (origin ?? merged.PB_USER_ORIGIN ?? '').trim() || DEFAULT_USER_ORIGIN;
  const resolvedDeviceId = String(deviceId ?? '').trim() || randomUUID();
  const { locale = 'en', ...metaFields } = fields;
  const body = { brand: 'PB', deviceModel: 'Chrome - 149', os: 'MacOS', deviceType: 'PC', ...metaFields, deviceId: resolvedDeviceId, idToken: token };

  const effectiveSignal = signal ?? AbortSignal.timeout(cfg.timeoutMs);
  const url = `${cfg.baseUrl}/profile/user/web/firebase/registration?call=false&locale=${encodeURIComponent(locale)}`;
  const response = await fetchWithRetry(url, {
    method: 'POST',
    headers: { accept: '*/*', 'content-type': 'application/json', origin: userOrigin, referer: `${userOrigin}/` },
    body: JSON.stringify(body),
    signal: effectiveSignal
  }, { provider: 'firebase/registration', fetchImpl, signal: effectiveSignal });

  await assertOk(response, 'firebase/registration');
  const data = await readBody(response);
  const anonymUuid = data?.userUuid ?? data?.uuid ?? data?.anonymUuid ?? null;
  const tokenObj = (data && typeof data === 'object' && data.token && typeof data.token === 'object') ? data.token : {};
  return { anonymUuid, deviceId: resolvedDeviceId, accessToken: tokenObj.accessToken ?? null, idToken: token, raw: data };
}

// CONVENIENCE — register a brand-new user from just an email, fully self-contained:
// firebaseAnonymousSignIn() -> createAnonymousUser() -> registerUser(). Returns registerUser()'s
// result ({ userUuid, exist, accessToken, tokenType, email, anonymUuid, deviceId, raw }).
export async function registerNewUser({ email, code = DEFAULT_REG_CODE, deviceId, fields = {}, env = process.env, fetchImpl = fetch, signal } = {}) {
  const address = String(email ?? '').trim();
  if (!address) {
    throw new Error('registerNewUser: email is required.');
  }
  const sharedDeviceId = String(deviceId ?? '').trim() || randomUUID();
  const { idToken } = await firebaseAnonymousSignIn({ env, fetchImpl, signal });
  const anon = await createAnonymousUser({ idToken, deviceId: sharedDeviceId, fields, env, fetchImpl, signal });
  if (!anon.anonymUuid) {
    throw new Error(`registerNewUser: firebase/registration returned no user uuid (keys: ${Object.keys(anon.raw ?? {}).join(', ') || 'none'}).`);
  }
  return registerUser({ email: address, code, anonymUuid: anon.anonymUuid, deviceId: sharedDeviceId, fields, env, fetchImpl, signal });
}

// METHOD — email/code login (the user-app passwordless login). Same flow as registerNewUser
// (Firebase anon -> createAnonymousUser -> /profile/user/web/registration/code); for an
// existing email it returns exist:true with that user's token. email/code default to
// TEST_EMAIL / TEST_LOGIN_CODE from .env. Returns { accessToken, tokenType, userUuid, exist, anonymUuid, raw }.
//
// SCOPE: the returned token is USER-scoped (e.g. UserBalance, lobby_chat) — it does NOT carry
// admin (/admin-v3) or agent (assign_agent) authorities, so it cannot authorize incBalance/
// addBalance/listUsers/assignChat. Those need the admin password grant (getToken) / agent token.
export async function login({ email, code, env = process.env, fetchImpl = fetch, signal } = {}) {
  const { env: merged } = resolveEnv(env);
  const address = (email ?? merged.TEST_EMAIL ?? '').trim();
  const loginCode = String(code ?? merged.TEST_LOGIN_CODE ?? DEFAULT_REG_CODE);
  if (!address) {
    throw new Error('login: email is required (pass it or set TEST_EMAIL in .env).');
  }
  const result = await registerNewUser({ email: address, code: loginCode, env, fetchImpl, signal });
  return {
    accessToken: result.accessToken,
    tokenType: result.tokenType,
    userUuid: result.userUuid,
    exist: result.exist,
    anonymUuid: result.anonymUuid,
    raw: result.raw
  };
}

// METHOD 2 — credit a user's balance. POST /admin-v3/user/{userId}/balance/inc as JSON
// with a Bearer token (from getToken). `amount` accepts a number or string (sent as a
// string, matching the panel). `fields` overrides paymentType/chatType/googlePay/storeReview.
// Returns the parsed JSON response (or raw text / null when the body is empty).
export async function incBalance({ userId, amount, token, fields = {}, env = process.env, fetchImpl = fetch, signal, sleep = defaultSleep } = {}) {
  const cfg = adminConfig(env);
  const id = String(userId ?? cfg.defaultUserId ?? '').trim();
  const bearer = String(token ?? '').trim();
  if (!id) {
    throw new Error('incBalance: userId is required (pass { userId } or set PB_DEFAULT_USER_ID in .env).');
  }
  if (amount === undefined || amount === null || String(amount).trim() === '') {
    throw new Error('incBalance: amount is required.');
  }
  // This credits real (test) balance — reject junk/negative/NaN/Infinity before it ships.
  const amountNumber = Number(amount);
  if (!Number.isFinite(amountNumber) || amountNumber <= 0) {
    throw new Error(`incBalance: amount must be a positive number (got ${JSON.stringify(amount)}).`);
  }
  if (!bearer) {
    throw new Error('incBalance: token is required — call getToken() first and pass its accessToken.');
  }

  // amount is spread LAST so caller-supplied `fields` can never override the validated,
  // string-coerced value that the endpoint requires.
  const body = { ...DEFAULT_INC_FIELDS, ...fields, amount: String(amount) };
  const effectiveSignal = signal ?? AbortSignal.timeout(cfg.timeoutMs);
  const url = `${cfg.baseUrl}/admin-v3/user/${encodeURIComponent(id)}/balance/inc`;
  const response = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      accept: '*/*',
      authorization: `Bearer ${bearer}`,
      'content-type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify(body),
    signal: effectiveSignal
  }, { provider: 'balance/inc', fetchImpl, signal: effectiveSignal, sleep });

  await assertOk(response, 'balance/inc');
  return readBody(response);
}

// METHOD — assign a user's chat to an expert/advisor (helpdesk/agent action). PUT
// /profile/agent/{agentUuid}/assign?userUuid=..&expertUuid.. with the AGENT's Bearer token
// and an empty body. NOTE: this uses agent/helpdesk auth, NOT the admin client — resolve the
// token from (in order) the `token` arg, PB_AGENT_TOKEN, or an agent password-grant login
// (PB_AGENT_USERNAME/PB_AGENT_PASSWORD). agentUuid defaults to PB_AGENT_UUID, else the token's
// own `uuid` claim (the agent assigns on its own behalf). Returns { agentUuid, userUuid, expertUuid, response }.
export async function assignChat({ agentUuid, userUuid, expertUuid, token, username, password, env = process.env, fetchImpl = fetch, signal } = {}) {
  const cfg = adminConfig(env);
  // userUuid / expertUuid default to PB_DEFAULT_USER_ID / PB_DEFAULT_EXPERT_UUID. `||` so an
  // empty env value (trimmed to '') falls through to the required-field error.
  const user = String(userUuid || cfg.defaultUserId || '').trim();
  const expert = String(expertUuid || cfg.defaultExpertUuid || '').trim();
  if (!user) {
    throw new Error('assignChat: userUuid is required (pass it or set PB_DEFAULT_USER_ID in .env).');
  }
  if (!expert) {
    throw new Error('assignChat: expertUuid is required (pass it or set PB_DEFAULT_EXPERT_UUID in .env).');
  }

  // `||` (not `??`) so an explicit empty-string token falls through to PB_AGENT_TOKEN / creds.
  let bearer = String(token || cfg.agentToken || '').trim();
  if (!bearer) {
    const agentUser = (username ?? cfg.agentUsername ?? '').trim();
    const agentPass = password ?? cfg.agentPassword;
    if (!agentUser || !agentPass) {
      throw new Error('assignChat: no agent token — pass { token }, set PB_AGENT_TOKEN, or set PB_AGENT_USERNAME/PB_AGENT_PASSWORD in .env (agent login differs from the admin client).');
    }
    bearer = (await getToken({ username: agentUser, password: agentPass, env, fetchImpl, signal })).accessToken;
  }

  // Path agent uuid. The endpoint requires the agent's OWN token (path uuid == token uuid),
  // so the token's `uuid` claim is authoritative — it wins over a (possibly stale) PB_AGENT_UUID.
  // Order: explicit arg -> token claim -> PB_AGENT_UUID.
  const agent = String(agentUuid || decodeJwtClaims(bearer)?.uuid || cfg.agentUuid || '').trim();
  if (!agent) {
    throw new Error('assignChat: agentUuid is required — pass it, set PB_AGENT_UUID, or use a token whose uuid claim identifies the agent.');
  }

  const params = new URLSearchParams({ userUuid: user, expertUuid: expert });
  const effectiveSignal = signal ?? AbortSignal.timeout(cfg.timeoutMs);
  const url = `${cfg.baseUrl}/profile/agent/${encodeURIComponent(agent)}/assign?${params.toString()}`;
  const response = await fetchWithRetry(url, {
    method: 'PUT',
    headers: { accept: 'application/json, text/plain, */*', authorization: `Bearer ${bearer}` },
    signal: effectiveSignal
  }, { provider: 'agent/assign', fetchImpl, signal: effectiveSignal });

  await assertOk(response, 'agent/assign');
  return { agentUuid: agent, userUuid: user, expertUuid: expert, response: await readBody(response) };
}

// Resolve an AGENT/helpdesk Bearer token (separate from the admin client), in order: the
// `token` arg, PB_AGENT_TOKEN, then an agent password-grant login (PB_AGENT_USERNAME/
// PB_AGENT_PASSWORD). `||` (not `??`) so an explicit empty-string token falls through.
async function resolveAgentBearer({ token, username, password, cfg, env, fetchImpl, signal, who }) {
  let bearer = String(token || cfg.agentToken || '').trim();
  if (!bearer) {
    const agentUser = (username ?? cfg.agentUsername ?? '').trim();
    const agentPass = password ?? cfg.agentPassword;
    if (!agentUser || !agentPass) {
      throw new Error(`${who}: no agent token — pass { token }, set PB_AGENT_TOKEN, or set PB_AGENT_USERNAME/PB_AGENT_PASSWORD in .env (agent login differs from the admin client).`);
    }
    bearer = (await getToken({ username: agentUser, password: agentPass, env, fetchImpl, signal })).accessToken;
  }
  return bearer;
}

// METHOD — send a chat message AS THE AGENT into a user's chat (helpdesk action). POST
// /talk/chat/{chatId}/message?reqId=.. with the AGENT's Bearer token and JSON body
// { mid, text, sourceLang }. `mid` (client message id) and `reqId` default to fresh uuids;
// `sourceLang` defaults to 'EN'. Auth resolves like assignChat (token / PB_AGENT_TOKEN / agent
// login). NOTE: this needs the CHAT uuid (not the user uuid) — the chat the agent is assigned to.
// Returns { chatId, mid, response }.
export async function sendAgentMessage({ chatId, text, sourceLang = 'EN', mid, reqId, token, username, password, env = process.env, fetchImpl = fetch, signal } = {}) {
  const cfg = adminConfig(env);
  const chat = String(chatId || '').trim();
  if (!chat) {
    throw new Error('sendAgentMessage: chatId is required (the talk chat uuid the agent is assigned to).');
  }
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('sendAgentMessage: text is required (a non-empty message string).');
  }
  const bearer = await resolveAgentBearer({ token, username, password, cfg, env, fetchImpl, signal, who: 'sendAgentMessage' });

  const messageId = String(mid || randomUUID());
  const requestId = String(reqId || randomUUID());
  const effectiveSignal = signal ?? AbortSignal.timeout(cfg.timeoutMs);
  const url = `${cfg.baseUrl}/talk/chat/${encodeURIComponent(chat)}/message?reqId=${encodeURIComponent(requestId)}`;
  const response = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json',
      authorization: `Bearer ${bearer}`
    },
    body: JSON.stringify({ mid: messageId, text, sourceLang }),
    signal: effectiveSignal
  }, { provider: 'talk/message', fetchImpl, signal: effectiveSignal });

  await assertOk(response, 'talk/message');
  return { chatId: chat, mid: messageId, response: await readBody(response) };
}

// METHOD — UNassign a user's chat from an expert (the inverse of assignChat; helpdesk action).
// DELETE /profile/agent/agent/{agentUuid}/assign?userUuid=..&expertUuid.. with the AGENT's Bearer
// token. NOTE the doubled `/agent/agent/` path segment — that's exactly what the helpdesk UI
// sends (captured, HTTP 200); the PUT assign uses a single `/agent/`. Same auth + agentUuid
// resolution as assignChat. Returns { agentUuid, userUuid, expertUuid, response }.
export async function unassignChat({ agentUuid, userUuid, expertUuid, token, username, password, env = process.env, fetchImpl = fetch, signal } = {}) {
  const cfg = adminConfig(env);
  const user = String(userUuid || cfg.defaultUserId || '').trim();
  const expert = String(expertUuid || cfg.defaultExpertUuid || '').trim();
  if (!user) {
    throw new Error('unassignChat: userUuid is required (pass it or set PB_DEFAULT_USER_ID in .env).');
  }
  if (!expert) {
    throw new Error('unassignChat: expertUuid is required (pass it or set PB_DEFAULT_EXPERT_UUID in .env).');
  }
  const bearer = await resolveAgentBearer({ token, username, password, cfg, env, fetchImpl, signal, who: 'unassignChat' });
  const agent = String(agentUuid || decodeJwtClaims(bearer)?.uuid || cfg.agentUuid || '').trim();
  if (!agent) {
    throw new Error('unassignChat: agentUuid is required — pass it, set PB_AGENT_UUID, or use a token whose uuid claim identifies the agent.');
  }

  const params = new URLSearchParams({ userUuid: user, expertUuid: expert });
  const effectiveSignal = signal ?? AbortSignal.timeout(cfg.timeoutMs);
  const url = `${cfg.baseUrl}/profile/agent/agent/${encodeURIComponent(agent)}/assign?${params.toString()}`;
  const response = await fetchWithRetry(url, {
    method: 'DELETE',
    headers: { accept: 'application/json, text/plain, */*', authorization: `Bearer ${bearer}` },
    signal: effectiveSignal
  }, { provider: 'agent/unassign', fetchImpl, signal: effectiveSignal });

  await assertOk(response, 'agent/unassign');
  return { agentUuid: agent, userUuid: user, expertUuid: expert, response: await readBody(response) };
}

// METHOD — fetch one page of users from /admin-v3/profile/user/all (a Spring `Page`).
// Each user carries { uuid, email, nickname, phoneNumber, status, ... }. `filters` is a map
// of raw query params the endpoint understands (e.g. { 'testUser.in': false, 'phisher.in': false }).
// Auto-logs in when no token is passed. Returns a normalized page result.
export async function listUsers({ page = 0, size = 100, sort = 'registrationDate,desc', direction, filters = {}, token, env = process.env, fetchImpl = fetch, signal } = {}) {
  const cfg = adminConfig(env);
  const bearer = String(token ?? '').trim() || (await getToken({ env, fetchImpl, signal })).accessToken;

  const params = new URLSearchParams();
  params.set('page', String(page));
  params.set('size', String(size));
  if (sort) params.set('sort', sort);
  if (direction) params.set('direction', direction);
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }

  const effectiveSignal = signal ?? AbortSignal.timeout(cfg.timeoutMs);
  const url = `${cfg.baseUrl}/admin-v3/profile/user/all?${params.toString()}`;
  const response = await fetchWithRetry(url, {
    method: 'GET',
    headers: { accept: '*/*', authorization: `Bearer ${bearer}` },
    signal: effectiveSignal
  }, { provider: 'profile/user/all', fetchImpl, signal: effectiveSignal });

  await assertOk(response, 'profile/user/all');
  const data = await response.json();
  const users = Array.isArray(data) ? data : (data.content ?? []);
  return {
    users,
    page: data.number ?? page,
    size: data.size ?? size,
    totalElements: data.totalElements ?? users.length,
    totalPages: data.totalPages ?? 1,
    first: data.first ?? (page === 0),
    last: data.last ?? true,
    raw: data
  };
}

// METHOD — find ALL users matching the given fields (email / nickname / phoneNumber).
// IMPORTANT: /profile/user/all has NO server-side text search (it ignores unknown filter
// params), so this is a BOUNDED CLIENT-SIDE SCAN over the sorted list (newest first by
// default). It stops after maxPages so it can't hammer the full ~400k-row table — so it
// only sees users within the scanned window. All provided criteria must match (case-/space-
// insensitive). Returns { matches, scanned, totalElements, pagesScanned, reachedEnd }.
export async function findUsers({ email, nickname, phoneNumber, filters = {}, maxPages = 10, pageSize = 100, sort = 'registrationDate,desc', token, env = process.env, fetchImpl = fetch, signal } = {}) {
  const normText = (v) => String(v).trim().toLowerCase();
  const normPhone = (v) => String(v).replace(/[\s()-]/g, '');
  const criteria = [];
  if (email) criteria.push(['email', normText(email), normText]);
  if (nickname) criteria.push(['nickname', normText(nickname), normText]);
  if (phoneNumber) criteria.push(['phoneNumber', normPhone(phoneNumber), normPhone]);
  if (!criteria.length) {
    throw new Error('findUsers: provide at least one of email, nickname, or phoneNumber.');
  }
  const isMatch = (user) => criteria.every(([field, want, norm]) => user?.[field] != null && norm(user[field]) === want);

  const bearer = String(token ?? '').trim() || (await getToken({ env, fetchImpl, signal })).accessToken;
  const matches = [];
  let scanned = 0;
  let totalElements = 0;
  let pagesScanned = 0;
  let reachedEnd = false;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await listUsers({ page, size: pageSize, sort, filters, token: bearer, env, fetchImpl, signal });
    totalElements = result.totalElements;
    scanned += result.users.length;
    pagesScanned += 1;
    for (const user of result.users) {
      if (isMatch(user)) matches.push(user);
    }
    if (result.last || result.users.length === 0) {
      reachedEnd = true;
      break;
    }
  }
  return { matches, scanned, totalElements, pagesScanned, reachedEnd, criteria: criteria.map(([f, v]) => `${f}=${v}`).join(', ') };
}

// METHOD — resolve a user's UUID by email / nickname / phoneNumber. Ambiguity-safe: throws
// if NO user matches, AND throws if MORE THAN ONE matches (these identifiers are NOT unique
// in this system — e.g. several test users share one email), so it never silently returns
// the wrong user. For the multi-match case, inspect findUsers() and disambiguate. Note: a
// single match is unique only WITHIN the scanned window; raise maxPages for more certainty.
export async function findUserUuid(options = {}) {
  const { matches, scanned, totalElements, pagesScanned, reachedEnd, criteria } = await findUsers(options);
  const window = reachedEnd ? `all ${scanned}` : `${scanned}/${totalElements}`;
  if (matches.length === 0) {
    throw new Error(`findUserUuid: no user matched (scanned ${window} users across ${pagesScanned} page(s)). No server-side search — raise maxPages or refine criteria. Criteria: ${criteria}.`);
  }
  if (matches.length > 1) {
    throw new Error(`findUserUuid: ambiguous — ${matches.length} users match within the scanned ${scanned} users (${criteria}). Candidates: ${matches.map((u) => u.uuid).join(', ')}. Add criteria or use the uuid directly.`);
  }
  return matches[0].uuid;
}

// CONVENIENCE — one call that logs in then credits the balance. This is the "pass an
// amount and it does the whole API flow" entry point: getToken() + incBalance() chained.
// Accepts either a bare amount or an options object:
//   addBalance(9)                            // userId from PB_DEFAULT_USER_ID, creds from .env
//   addBalance(9, { userId })                // explicit user
//   addBalance({ amount: 9, userId })        // full options
//   addBalance({ amount: 9, email })         // resolve target via findUserUuid (bounded scan)
// Extra opts (userId/email/nickname/phoneNumber, fields, username, password, env, …) forwarded.
// Returns the incBalance() response (parsed JSON / raw text / null).
export async function addBalance(amountOrOptions, extraOptions = {}) {
  const options = (amountOrOptions !== null && typeof amountOrOptions === 'object')
    ? amountOrOptions
    : { ...extraOptions, amount: amountOrOptions };
  const { amount, userId, email, nickname, phoneNumber, fields, username, password, env = process.env, fetchImpl = fetch, signal } = options;

  const { accessToken } = await getToken({ username, password, env, fetchImpl, signal });
  const targetUserId = userId
    || ((email || nickname || phoneNumber)
      ? await findUserUuid({ email, nickname, phoneNumber, token: accessToken, env, fetchImpl, signal })
      : undefined);
  return incBalance({ userId: targetUserId, amount, token: accessToken, fields, env, fetchImpl, signal });
}

function isRetryableStatus(status) {
  return status === 429 || status >= 500;
}

function retryDelayMs(response, attempt) {
  const retryAfter = response.headers?.get?.('retry-after');
  if (retryAfter) {
    const seconds = Number.parseInt(String(retryAfter).trim(), 10);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
    }
  }
  return 1000 * 2 ** attempt;
}

async function fetchWithRetry(url, init, { provider, fetchImpl, signal, sleep = defaultSleep }) {
  let attempt = 0;
  for (;;) {
    const response = await fetchImpl(url, init);
    if (response.ok || !isRetryableStatus(response.status) || attempt >= MAX_HTTP_RETRIES) {
      return response;
    }
    const delayMs = retryDelayMs(response, attempt);
    console.error(`[admin-api] ${provider} returned HTTP ${response.status}; retry ${attempt + 1}/${MAX_HTTP_RETRIES} in ${delayMs}ms.`);
    // Abort-aware: a timeout/abort during backoff rejects the sleep promptly.
    await sleep(delayMs, { signal });
    attempt += 1;
  }
}

function defaultSleep(ms, { signal } = {}) {
  return delay(ms, undefined, { signal });
}

async function assertOk(response, provider) {
  if (response.ok) {
    return;
  }
  let snippet = '';
  try {
    snippet = redactSecrets((await response.text()).slice(0, 500));
  } catch {
    // Ignore body read failures; the status alone is still actionable.
  }
  throw new Error(`${provider} request failed with HTTP ${response.status}${snippet ? `: ${snippet}` : ''}.`);
}

// The error snippet is upstream-controlled — a misbehaving gateway could echo our
// Authorization header / credentials back in the body. Strip token-shaped material so it
// can never reach logs or thrown errors.
function redactSecrets(text) {
  return String(text)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 <redacted>')
    .replace(/\beyJ[A-Za-z0-9._-]{20,}/g, '<redacted-jwt>');
}

async function readBody(response) {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
