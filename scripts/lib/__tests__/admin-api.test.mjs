// Hermetic unit tests for the admin-api client. No network: a stub fetchImpl captures
// the outgoing request and returns a canned response. Pins the request shape to the
// captured admin-panel curl. Run: node --test scripts/lib/__tests__/admin-api.test.mjs

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { adminConfig, getToken, resolveAdminUuid, login, registerUser, registerNewUser, incBalance, addBalance, assignChat, unassignChat, sendAgentMessage, listUsers, findUsers, findUserUuid } from '../admin-api.mjs';

// Minimal unsigned JWT (header.payload.sig) carrying the given claims, for agentUuid derivation.
function fakeJwt(claims) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.sig`;
}

// Builds a Spring `Page` response (status 200) for the user-list endpoint.
function userPage(users, extra = {}) {
  return {
    status: 200,
    json: {
      content: users,
      number: extra.number ?? 0,
      size: extra.size ?? users.length,
      totalElements: extra.totalElements ?? users.length,
      totalPages: extra.totalPages ?? 1,
      first: extra.first ?? true,
      last: extra.last ?? true
    }
  };
}
const TOKEN_OK = { status: 200, json: { access_token: 'tok', token_type: 'bearer', expires_in: 60 } };

// AI_DOTENV_PATH points at a nonexistent file so the real .env is never merged in —
// keeps these tests hermetic regardless of the developer's local .env.
const HERMETIC = { AI_DOTENV_PATH: '/nonexistent/.env' };
const ENV = { ...HERMETIC, PB_ADMIN_USERNAME: 'user-uuid', PB_ADMIN_PASSWORD: 'secret-pw' };

// Accepts a single response object or an array (consumed in order, last one repeats).
// `text` is honored verbatim when present (so '' models a truly empty body); otherwise
// the JSON is stringified. `headers` is an optional { name: value } map (e.g. retry-after).
function stubFetch(captured, responses) {
  const queue = Array.isArray(responses) ? [...responses] : [responses];
  return async (url, init) => {
    captured.url = url;
    captured.init = init;
    captured.calls = (captured.calls ?? 0) + 1;
    (captured.urls ??= []).push(url);
    const response = queue.length > 1 ? queue.shift() : queue[0];
    const headers = response.headers ?? {};
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
      json: async () => response.json,
      text: async () => (response.text !== undefined ? response.text : JSON.stringify(response.json ?? null))
    };
  };
}

test('adminConfig defaults to the staging base + well-known OAuth client', () => {
  const cfg = adminConfig(HERMETIC);
  assert.equal(cfg.baseUrl, 'https://api.stage.psychicbook.net');
  assert.equal(cfg.clientId, 'client');
  assert.equal(cfg.clientSecret, 'clientsecret');
});

test('adminConfig strips a trailing slash from PB_API_BASE', () => {
  const cfg = adminConfig({ ...HERMETIC, PB_API_BASE: 'https://api.example.test/' });
  assert.equal(cfg.baseUrl, 'https://api.example.test');
});

test('getToken POSTs multipart password-grant with Basic client auth', async () => {
  const captured = {};
  const result = await getToken({
    env: ENV,
    fetchImpl: stubFetch(captured, { status: 200, json: { access_token: 'abc.def.ghi', token_type: 'bearer', expires_in: 43199, scope: 'client' } })
  });

  assert.equal(captured.url, 'https://api.stage.psychicbook.net/auth/oauth/token');
  assert.equal(captured.init.method, 'POST');
  // Matches the captured `Authorization: Basic Y2xpZW50OmNsaWVudHNlY3JldA==` (client:clientsecret).
  assert.equal(captured.init.headers.authorization, 'Basic Y2xpZW50OmNsaWVudHNlY3JldA==');
  // Body is FormData -> fetch sets multipart/form-data + boundary itself (no manual content-type).
  assert.ok(captured.init.body instanceof FormData);
  assert.equal(captured.init.headers['content-type'], undefined);
  assert.equal(captured.init.body.get('grant_type'), 'password');
  assert.equal(captured.init.body.get('username'), 'user-uuid');
  assert.equal(captured.init.body.get('password'), 'secret-pw');

  assert.equal(result.accessToken, 'abc.def.ghi');
  assert.equal(result.tokenType, 'bearer');
  assert.equal(result.expiresIn, 43199);
});

test('resolveAdminUuid resolves an admin email to its uuid (URL-encoded)', async () => {
  const captured = {};
  const uuid = await resolveAdminUuid({
    env: HERMETIC,
    email: 'admin@x.com',
    fetchImpl: stubFetch(captured, { status: 200, json: { uuid: 'admin-uuid-5a6', email: 'admin@x.com', role: 'superAdministrator' } })
  });
  assert.equal(captured.url, 'https://api.stage.psychicbook.net/admin-v3/profile/administrator/admin%40x.com/uuid');
  assert.equal(captured.init.method, 'GET');
  assert.equal(uuid, 'admin-uuid-5a6');
});

test('getToken({ email }) resolves email->uuid then password-grants as that uuid', async () => {
  const captured = {};
  const result = await getToken({
    env: { ...HERMETIC, PB_ADMIN_PASSWORD: 'pw' },
    email: 'admin@x.com',
    fetchImpl: stubFetch(captured, [
      { status: 200, json: { uuid: 'resolved-admin', email: 'admin@x.com', role: 'superAdministrator' } }, // administrator/uuid
      { status: 200, json: { access_token: 'admin.tok', token_type: 'bearer', expires_in: 60, scope: 'client' } } // oauth/token
    ])
  });
  assert.equal(captured.urls[0], 'https://api.stage.psychicbook.net/admin-v3/profile/administrator/admin%40x.com/uuid');
  assert.equal(captured.urls[1], 'https://api.stage.psychicbook.net/auth/oauth/token');
  assert.equal(captured.init.body.get('username'), 'resolved-admin'); // password grant used the resolved uuid
  assert.equal(captured.init.body.get('password'), 'pw');
  assert.equal(result.accessToken, 'admin.tok');
});

test('getToken prefers PB_ADMIN_EMAIL over PB_ADMIN_USERNAME', async () => {
  const captured = {};
  await getToken({
    env: { ...HERMETIC, PB_ADMIN_EMAIL: 'env-admin@x.com', PB_ADMIN_USERNAME: 'env-uuid', PB_ADMIN_PASSWORD: 'pw' },
    fetchImpl: stubFetch(captured, [
      { status: 200, json: { uuid: 'from-email' } },
      { status: 200, json: { access_token: 't', token_type: 'bearer' } }
    ])
  });
  assert.equal(captured.urls[0], 'https://api.stage.psychicbook.net/admin-v3/profile/administrator/env-admin%40x.com/uuid');
  assert.equal(captured.init.body.get('username'), 'from-email');
});

test('getToken throws a clear error when credentials are absent', async () => {
  await assert.rejects(() => getToken({ env: HERMETIC }), /no username/);
  await assert.rejects(() => getToken({ env: { ...HERMETIC, PB_ADMIN_USERNAME: 'u' } }), /no password/);
});

test('incBalance POSTs the captured JSON body with a Bearer token', async () => {
  const captured = {};
  const result = await incBalance({
    env: HERMETIC,
    userId: '7c966d33-709f-11f1-b475-5bac07244a2e',
    amount: 10,
    token: 'abc.def.ghi',
    fetchImpl: stubFetch(captured, { status: 200, json: { balance: '10' } })
  });

  assert.equal(captured.url, 'https://api.stage.psychicbook.net/admin-v3/user/7c966d33-709f-11f1-b475-5bac07244a2e/balance/inc');
  assert.equal(captured.init.method, 'POST');
  assert.equal(captured.init.headers.authorization, 'Bearer abc.def.ghi');
  assert.equal(captured.init.headers['content-type'], 'application/json; charset=utf-8');
  // amount coerced to a string, defaults match the captured request byte-for-byte.
  assert.deepEqual(JSON.parse(captured.init.body), {
    amount: '10',
    paymentType: 'CARD_STORE',
    chatType: 'CURRENCY',
    googlePay: 'YES',
    storeReview: 'NO'
  });
  assert.deepEqual(result, { balance: '10' });
});

test('incBalance lets fields override the captured defaults', async () => {
  const captured = {};
  await incBalance({
    env: HERMETIC,
    userId: 'u1',
    amount: '25',
    token: 't',
    fields: { chatType: 'THERAPY', storeReview: 'YES' },
    fetchImpl: stubFetch(captured, { status: 200, json: {} })
  });
  const body = JSON.parse(captured.init.body);
  assert.equal(body.amount, '25');
  assert.equal(body.chatType, 'THERAPY');
  assert.equal(body.storeReview, 'YES');
  assert.equal(body.paymentType, 'CARD_STORE'); // untouched default
});

test('incBalance validates required inputs', async () => {
  await assert.rejects(() => incBalance({ env: HERMETIC, amount: 10, token: 't' }), /userId is required/);
  await assert.rejects(() => incBalance({ env: HERMETIC, userId: 'u', token: 't' }), /amount is required/);
  await assert.rejects(() => incBalance({ env: HERMETIC, userId: 'u', amount: 10 }), /token is required/);
});

test('incBalance rejects non-positive / non-numeric amounts before sending', async () => {
  for (const bad of [0, -5, 'abc', NaN, Infinity]) {
    await assert.rejects(
      () => incBalance({ env: HERMETIC, userId: 'u', amount: bad, token: 't', fetchImpl: stubFetch({}, { status: 200, json: {} }) }),
      /amount must be a positive number/
    );
  }
});

test('fields cannot override the validated, string-coerced amount', async () => {
  const captured = {};
  await incBalance({
    env: HERMETIC, userId: 'u', amount: 10, token: 't',
    fields: { amount: 999 },
    fetchImpl: stubFetch(captured, { status: 200, json: {} })
  });
  assert.equal(JSON.parse(captured.init.body).amount, '10');
});

test('retries on 503 then succeeds, with exponential backoff', async () => {
  const captured = {};
  const delays = [];
  const result = await incBalance({
    env: HERMETIC, userId: 'u', amount: 10, token: 't',
    sleep: async (ms) => { delays.push(ms); },
    fetchImpl: stubFetch(captured, [{ status: 503, text: 'busy' }, { status: 200, json: { ok: true } }])
  });
  assert.equal(captured.calls, 2);
  assert.deepEqual(delays, [1000]); // 1000 * 2**0
  assert.deepEqual(result, { ok: true });
});

test('retry honors a Retry-After header', async () => {
  const captured = {};
  const delays = [];
  await incBalance({
    env: HERMETIC, userId: 'u', amount: 10, token: 't',
    sleep: async (ms) => { delays.push(ms); },
    fetchImpl: stubFetch(captured, [{ status: 429, headers: { 'retry-after': '2' }, text: '' }, { status: 200, json: {} }])
  });
  assert.deepEqual(delays, [2000]); // Retry-After: 2s
});

test('readBody returns null for an empty body and raw text for non-JSON', async () => {
  const empty = await incBalance({ env: HERMETIC, userId: 'u', amount: 1, token: 't', fetchImpl: stubFetch({}, { status: 200, text: '' }) });
  assert.equal(empty, null);
  const raw = await incBalance({ env: HERMETIC, userId: 'u', amount: 1, token: 't', fetchImpl: stubFetch({}, { status: 200, text: 'OK' }) });
  assert.equal(raw, 'OK');
});

test('incBalance reproduces the Add-money HAR body exactly (amount "9")', async () => {
  const captured = {};
  await incBalance({
    env: HERMETIC,
    userId: '7c966d33-709f-11f1-b475-5bac07244a2e',
    amount: 9,
    token: 't',
    fetchImpl: stubFetch(captured, { status: 200, text: '' })
  });
  assert.equal(captured.url, 'https://api.stage.psychicbook.net/admin-v3/user/7c966d33-709f-11f1-b475-5bac07244a2e/balance/inc');
  // Semantically identical to the HAR's postData.text. (Key order differs — we build amount
  // last so `fields` can't override it — but JSON object key order is not significant.)
  assert.deepEqual(JSON.parse(captured.init.body), JSON.parse('{"amount":"9","paymentType":"CARD_STORE","chatType":"CURRENCY","googlePay":"YES","storeReview":"NO"}'));
  assert.equal(captured.init.headers['content-type'], 'application/json; charset=utf-8');
});

test('incBalance falls back to PB_DEFAULT_USER_ID when no userId is passed', async () => {
  const captured = {};
  await incBalance({
    env: { ...HERMETIC, PB_DEFAULT_USER_ID: 'default-user-id' },
    amount: 5,
    token: 't',
    fetchImpl: stubFetch(captured, { status: 200, json: {} })
  });
  assert.equal(captured.url, 'https://api.stage.psychicbook.net/admin-v3/user/default-user-id/balance/inc');
});

test('addBalance(amount) logs in then credits the default user in one call', async () => {
  const captured = {};
  // First fetch = token, second = balance/inc. stubFetch keeps the last response, so both
  // succeed; we assert the second call carries the Bearer from the first.
  const responses = [
    { status: 200, json: { access_token: 'live.token.value', token_type: 'bearer', expires_in: 60 } },
    { status: 200, json: { ok: true } }
  ];
  const result = await addBalance(9, {
    env: { ...HERMETIC, PB_ADMIN_USERNAME: 'u', PB_ADMIN_PASSWORD: 'p', PB_DEFAULT_USER_ID: 'target-user' },
    fetchImpl: stubFetch(captured, responses)
  });
  assert.equal(captured.calls, 2);
  assert.equal(captured.url, 'https://api.stage.psychicbook.net/admin-v3/user/target-user/balance/inc');
  assert.equal(captured.init.headers.authorization, 'Bearer live.token.value');
  assert.equal(JSON.parse(captured.init.body).amount, '9');
  assert.deepEqual(result, { ok: true });
});

test('addBalance accepts an options object too', async () => {
  const captured = {};
  await addBalance({
    amount: '12',
    userId: 'explicit-user',
    env: { ...HERMETIC, PB_ADMIN_USERNAME: 'u', PB_ADMIN_PASSWORD: 'p' },
    fetchImpl: stubFetch(captured, [
      { status: 200, json: { access_token: 'tok', token_type: 'bearer', expires_in: 60 } },
      { status: 200, json: {} }
    ])
  });
  assert.equal(captured.url, 'https://api.stage.psychicbook.net/admin-v3/user/explicit-user/balance/inc');
  assert.equal(JSON.parse(captured.init.body).amount, '12');
});

test('assignChat PUTs to agent/assign with the captured query params, Bearer, and accept; agentUuid from the token claim', async () => {
  const captured = {};
  const token = fakeJwt({ uuid: 'f7176942-agent', authorities: ['assign_agent'] });
  const result = await assignChat({
    env: HERMETIC,
    token,
    userUuid: '1a5ee978-user',
    expertUuid: '0ce6c9cb-expert',
    fetchImpl: stubFetch(captured, { status: 200, json: { assigned: true } })
  });

  const url = new URL(captured.url);
  assert.equal(url.origin + url.pathname, 'https://api.stage.psychicbook.net/profile/agent/f7176942-agent/assign');
  assert.equal(url.searchParams.get('userUuid'), '1a5ee978-user');
  assert.equal(url.searchParams.get('expertUuid'), '0ce6c9cb-expert');
  assert.equal(captured.init.method, 'PUT');
  assert.equal(captured.init.headers.authorization, `Bearer ${token}`);
  assert.equal(captured.init.headers.accept, 'application/json, text/plain, */*');
  assert.equal(captured.init.body, undefined); // empty body (content-length 0)

  assert.equal(result.agentUuid, 'f7176942-agent');
  assert.deepEqual(result.response, { assigned: true });
});

test('assignChat resolves token + agentUuid from env and validates required ids', async () => {
  const captured = {};
  await assignChat({
    env: { ...HERMETIC, PB_AGENT_TOKEN: 'env.token', PB_AGENT_UUID: 'env-agent' },
    userUuid: 'u',
    expertUuid: 'e',
    fetchImpl: stubFetch(captured, { status: 200, text: '' })
  });
  assert.match(captured.url, /\/profile\/agent\/env-agent\/assign\?/);
  assert.equal(captured.init.headers.authorization, 'Bearer env.token');

  await assert.rejects(() => assignChat({ env: HERMETIC, token: 't', expertUuid: 'e' }), /userUuid is required/);
  await assert.rejects(() => assignChat({ env: HERMETIC, token: 't', userUuid: 'u' }), /expertUuid is required/);
  await assert.rejects(() => assignChat({ env: HERMETIC, userUuid: 'u', expertUuid: 'e' }), /no agent token/);
  // A non-JWT token with no PB_AGENT_UUID can't yield an agent path.
  await assert.rejects(() => assignChat({ env: HERMETIC, token: 'opaque', userUuid: 'u', expertUuid: 'e', fetchImpl: stubFetch({}, { status: 200 }) }), /agentUuid is required/);
});

test('assignChat mints an agent token via password grant when only agent creds are set', async () => {
  const captured = {};
  const agentJwt = fakeJwt({ uuid: 'minted-agent' });
  await assignChat({
    env: { ...HERMETIC, PB_AGENT_USERNAME: 'agent-user', PB_AGENT_PASSWORD: 'agent-pass' },
    userUuid: 'u',
    expertUuid: 'e',
    fetchImpl: stubFetch(captured, [
      { status: 200, json: { access_token: agentJwt, token_type: 'bearer', expires_in: 60 } }, // getToken (agent login)
      { status: 200, json: {} } // agent/assign
    ])
  });
  assert.equal(captured.calls, 2);
  assert.match(captured.url, /\/profile\/agent\/minted-agent\/assign\?/);
  assert.equal(captured.init.headers.authorization, `Bearer ${agentJwt}`);
});

test('assignChat defaults user/expert/agent from env; the token claim wins over PB_AGENT_UUID', async () => {
  const captured = {};
  const token = fakeJwt({ uuid: 'claim-agent' });
  await assignChat({
    env: { ...HERMETIC, PB_AGENT_TOKEN: token, PB_DEFAULT_USER_ID: 'env-user', PB_DEFAULT_EXPERT_UUID: 'env-expert', PB_AGENT_UUID: 'stale-agent' },
    fetchImpl: stubFetch(captured, { status: 200, json: {} })
  });
  const url = new URL(captured.url);
  // The agent's own token is authoritative for the path, not a stale PB_AGENT_UUID.
  assert.equal(url.pathname, '/profile/agent/claim-agent/assign');
  assert.equal(url.searchParams.get('userUuid'), 'env-user');
  assert.equal(url.searchParams.get('expertUuid'), 'env-expert');
});

test('assignChat: an explicit empty token falls through to PB_AGENT_TOKEN (|| not ??)', async () => {
  const captured = {};
  await assignChat({
    env: { ...HERMETIC, PB_AGENT_TOKEN: 'env-token', PB_AGENT_UUID: 'a' },
    userUuid: 'u',
    expertUuid: 'e',
    token: '',
    fetchImpl: stubFetch(captured, { status: 200, text: '' })
  });
  assert.equal(captured.init.headers.authorization, 'Bearer env-token');
});

test('assertOk redacts Bearer/JWT secrets a server might reflect in the error body', async () => {
  const leakedJwt = 'eyJhbGci' + 'A'.repeat(40) + '.payload.sig';
  await assert.rejects(
    () => assignChat({
      env: HERMETIC,
      token: fakeJwt({ uuid: 'a' }),
      userUuid: 'u',
      expertUuid: 'e',
      fetchImpl: stubFetch({}, { status: 401, text: `unauthorized: Bearer ${leakedJwt}` })
    }),
    (err) => {
      assert.match(err.message, /HTTP 401/);
      assert.doesNotMatch(err.message, /eyJhbGci/); // the reflected JWT is gone
      assert.match(err.message, /<redacted/);
      return true;
    }
  );
});

test('non-2xx responses throw with the status and a body snippet', async () => {
  const captured = {};
  await assert.rejects(
    () => incBalance({
      env: HERMETIC,
      userId: 'u',
      amount: 10,
      token: 't',
      fetchImpl: stubFetch(captured, { status: 403, json: null, text: 'access denied' })
    }),
    /balance\/inc request failed with HTTP 403: access denied/
  );
});

test('registerUser POSTs the signup JSON body matching the HAR and parses the live response shape', async () => {
  const captured = {};
  const result = await registerUser({
    env: HERMETIC,
    email: 'New.User@Example.com',
    anonymUuid: '67845f4b-7140-11f1-b475-5bac07244a2e',
    // Real response shape observed live: { userUuid, exist, token: { tokenType, accessToken } }.
    fetchImpl: stubFetch(captured, { status: 200, json: { userUuid: 'u-123', exist: false, token: { tokenType: 'bearer', accessToken: 'reg.tok' } } })
  });

  assert.equal(captured.url, 'https://api.stage.psychicbook.net/profile/user/web/registration/code');
  assert.equal(captured.init.method, 'POST');
  assert.equal(captured.init.headers['content-type'], 'application/json');
  assert.equal(captured.init.headers.authorization, undefined); // registration is unauthenticated
  // Full browser header set the live endpoint requires.
  assert.equal(captured.init.headers.origin, 'https://user.stage.psychicbook.net');
  assert.ok(captured.init.headers['sec-ch-ua']);

  const body = JSON.parse(captured.init.body);
  assert.equal(body.appVersion, '5.0-dev');
  assert.equal(body.brand, 'PB');
  assert.equal(body.device, 'PC');
  assert.equal(body.deviceModel, 'Chrome - 149');
  assert.equal(body.os, 'MacOS');
  assert.equal(body.locale, 'en');
  assert.equal(body.code, '1234');                  // universal staging code default
  assert.equal(body.email, 'New.User@Example.com'); // email preserved verbatim
  assert.equal(body.anonymUuid, '67845f4b-7140-11f1-b475-5bac07244a2e'); // required, passed through
  assert.match(body.deviceId, /^[0-9a-f-]{36}$/);   // generated UUID
  assert.equal(Object.keys(body).length, 11);       // exactly the HAR's 11 fields

  assert.equal(result.userUuid, 'u-123');
  assert.equal(result.exist, false);
  assert.equal(result.accessToken, 'reg.tok');
  assert.equal(result.tokenType, 'bearer');
});

test('registerNewUser chains Firebase sign-in -> create anon user -> register, linking the anonymUuid', async () => {
  const captured = {};
  const result = await registerNewUser({
    env: HERMETIC,
    email: 'brand.new@example.com',
    fetchImpl: stubFetch(captured, [
      { status: 200, json: { idToken: 'fb.id.token', refreshToken: 'rt', localId: 'fb-local' } },        // 1: Firebase signUp
      { status: 200, json: { userUuid: 'anon-uuid-xyz', token: { tokenType: 'bearer', accessToken: 'anon.tok' } } }, // 2: firebase/registration
      { status: 200, json: { userUuid: 'real-uuid', exist: false, token: { tokenType: 'bearer', accessToken: 'real.tok' } } } // 3: registration/code
    ])
  });

  assert.equal(captured.calls, 3);
  assert.match(captured.urls[0], /identitytoolkit\.googleapis\.com\/v1\/accounts:signUp\?key=/);
  assert.match(captured.urls[1], /\/profile\/user\/web\/firebase\/registration\?call=false&locale=en/);
  assert.equal(captured.urls[2], 'https://api.stage.psychicbook.net/profile/user/web/registration/code');

  // The anonymUuid minted in step 2 is what step 3 (registration/code) registers against.
  const regBody = JSON.parse(captured.init.body);
  assert.equal(regBody.anonymUuid, 'anon-uuid-xyz');
  assert.equal(regBody.email, 'brand.new@example.com');
  assert.equal(regBody.idToken, undefined); // registration/code must NOT carry the firebase idToken

  assert.equal(result.userUuid, 'real-uuid');
  assert.equal(result.exist, false);
  assert.equal(result.accessToken, 'real.tok');
  assert.equal(result.anonymUuid, 'anon-uuid-xyz');
});

test('login(email, code) returns the user-scoped token from the email/code flow; defaults from TEST_EMAIL', async () => {
  const captured = {};
  const result = await login({
    env: { ...HERMETIC, TEST_EMAIL: 'existing@user.com', TEST_LOGIN_CODE: '1234' },
    fetchImpl: stubFetch(captured, [
      { status: 200, json: { idToken: 'fb' } },                                  // firebase signUp
      { status: 200, json: { userUuid: 'anon', token: { accessToken: 'a' } } },  // firebase/registration
      { status: 200, json: { userUuid: 'user-6e4', exist: true, token: { tokenType: 'bearer', accessToken: 'user.tok' } } } // registration/code
    ])
  });
  assert.equal(captured.urls[2], 'https://api.stage.psychicbook.net/profile/user/web/registration/code');
  const body = JSON.parse(captured.init.body);
  assert.equal(body.email, 'existing@user.com'); // defaulted from TEST_EMAIL
  assert.equal(body.code, '1234');
  assert.equal(result.accessToken, 'user.tok');
  assert.equal(result.userUuid, 'user-6e4');
  assert.equal(result.exist, true);

  await assert.rejects(() => login({ env: HERMETIC, fetchImpl: stubFetch({}, { status: 200 }) }), /email is required/);
});

test('registerNewUser surfaces a clear error if the anon step returns no uuid', async () => {
  await assert.rejects(
    () => registerNewUser({
      env: HERMETIC,
      email: 'x@y.com',
      fetchImpl: stubFetch({}, [
        { status: 200, json: { idToken: 'fb.id.token' } },
        { status: 200, json: { somethingElse: true } } // no userUuid/uuid/anonymUuid
      ])
    }),
    /firebase\/registration returned no user uuid/
  );
});

test('registerUser uses caller-supplied code / ids / fields; requires email and anonymUuid', async () => {
  const captured = {};
  await registerUser({
    env: HERMETIC,
    email: 'a@b.com',
    code: '0000',
    anonymUuid: 'fixed-anon',
    deviceId: 'fixed-device',
    fields: { locale: 'uk', brand: 'XX' },
    fetchImpl: stubFetch(captured, { status: 200, text: '' })
  });
  const body = JSON.parse(captured.init.body);
  assert.equal(body.code, '0000');
  assert.equal(body.anonymUuid, 'fixed-anon');
  assert.equal(body.deviceId, 'fixed-device');
  assert.equal(body.locale, 'uk');
  assert.equal(body.brand, 'XX');

  await assert.rejects(() => registerUser({ env: HERMETIC, anonymUuid: 'x', fetchImpl: stubFetch({}, { status: 200 }) }), /email is required/);
  // A real anonymUuid is mandatory (a random/absent one is 400 "Invalid application requested").
  await assert.rejects(() => registerUser({ env: HERMETIC, email: 'a@b.com', fetchImpl: stubFetch({}, { status: 200 }) }), /anonymUuid is required/);
});

test('listUsers normalizes the Spring Page and builds page/size/sort/filter params', async () => {
  const captured = {};
  const result = await listUsers({
    env: HERMETIC,
    token: 't',
    page: 0,
    size: 100,
    filters: { 'testUser.in': false, 'phisher.in': false },
    fetchImpl: stubFetch(captured, userPage(
      [{ uuid: 'a', email: 'a@x.com', nickname: 'al' }],
      { totalElements: 427960, totalPages: 4280, last: false }
    ))
  });
  const url = new URL(captured.url);
  assert.equal(url.pathname, '/admin-v3/profile/user/all');
  assert.equal(url.searchParams.get('page'), '0');
  assert.equal(url.searchParams.get('size'), '100');
  assert.equal(url.searchParams.get('sort'), 'registrationDate,desc');
  assert.equal(url.searchParams.get('testUser.in'), 'false');
  assert.equal(url.searchParams.get('phisher.in'), 'false');
  assert.equal(captured.init.headers.authorization, 'Bearer t');
  assert.equal(result.users.length, 1);
  assert.equal(result.totalElements, 427960);
  assert.equal(result.last, false);
});

test('findUserUuid scans pages and returns the uuid of the email match', async () => {
  const captured = {};
  const result = await findUserUuid({
    env: HERMETIC,
    token: 't',
    email: 'Target@Example.com', // case-insensitive
    pageSize: 2,
    fetchImpl: stubFetch(captured, [
      userPage([{ uuid: 'u1', email: 'a@x.com' }, { uuid: 'u2', email: 'b@x.com' }], { totalElements: 4, totalPages: 2, last: false, number: 0 }),
      userPage([{ uuid: 'u3', email: 'target@example.com' }, { uuid: 'u4', email: 'd@x.com' }], { totalElements: 4, totalPages: 2, last: true, number: 1 })
    ])
  });
  assert.equal(result, 'u3');
});

test('findUserUuid throws a clear error when no match within the page cap', async () => {
  const captured = {};
  await assert.rejects(
    () => findUserUuid({
      env: HERMETIC,
      token: 't',
      nickname: 'ghost',
      maxPages: 2,
      pageSize: 2,
      fetchImpl: stubFetch(captured, userPage(
        [{ uuid: 'u1', nickname: 'al' }, { uuid: 'u2', nickname: 'bo' }],
        { totalElements: 1000, totalPages: 500, last: false }
      ))
    }),
    /no user matched .*across 2 page/
  );
});

test('findUserUuid is ambiguity-safe — throws (not silently picks) when >1 user shares the email', async () => {
  const captured = {};
  await assert.rejects(
    () => findUserUuid({
      env: HERMETIC,
      token: 't',
      email: 'shared@example.com',
      fetchImpl: stubFetch(captured, userPage([
        { uuid: 'dup-1', email: 'shared@example.com' },
        { uuid: 'dup-2', email: 'shared@example.com' }
      ]))
    }),
    /ambiguous — 2 users match.*dup-1, dup-2/
  );
});

test('findUsers returns every match across the scanned window', async () => {
  const captured = {};
  const { matches, scanned } = await findUsers({
    env: HERMETIC,
    token: 't',
    email: 'shared@example.com',
    pageSize: 2,
    fetchImpl: stubFetch(captured, [
      userPage([{ uuid: 'm1', email: 'shared@example.com' }, { uuid: 'x', email: 'other@x.com' }], { last: false, number: 0, totalElements: 4 }),
      userPage([{ uuid: 'm2', email: 'shared@example.com' }, { uuid: 'y', email: 'z@x.com' }], { last: true, number: 1, totalElements: 4 })
    ])
  });
  assert.deepEqual(matches.map((u) => u.uuid), ['m1', 'm2']);
  assert.equal(scanned, 4);
});

test('findUsers requires at least one selector', async () => {
  await assert.rejects(() => findUsers({ env: HERMETIC, token: 't' }), /provide at least one of email, nickname, or phoneNumber/);
});

test('addBalance({ email }) resolves the target via scan, then credits it', async () => {
  const captured = {};
  const result = await addBalance({
    amount: 9,
    email: 'target@example.com',
    env: { ...HERMETIC, PB_ADMIN_USERNAME: 'u', PB_ADMIN_PASSWORD: 'p' },
    fetchImpl: stubFetch(captured, [
      TOKEN_OK,                                                            // login
      userPage([{ uuid: 'resolved-uuid', email: 'target@example.com' }]), // findUserUuid -> listUsers
      { status: 200, json: { ok: true } }                                 // balance/inc
    ])
  });
  // Final captured call is the credit, targeting the resolved uuid.
  assert.equal(captured.url, 'https://api.stage.psychicbook.net/admin-v3/user/resolved-uuid/balance/inc');
  assert.equal(JSON.parse(captured.init.body).amount, '9');
  assert.deepEqual(result, { ok: true });
});

test('sendAgentMessage POSTs the captured talk/message body with Bearer + reqId (agent action)', async () => {
  const captured = {};
  const result = await sendAgentMessage({
    env: HERMETIC,
    token: 'agent.tok',
    chatId: '30dd4dd8-73c4-11f1-9aef-1f0333e809b0',
    text: 'hello',
    fetchImpl: stubFetch(captured, { status: 200, json: { delivered: true } })
  });

  const url = new URL(captured.url);
  assert.equal(url.origin + url.pathname, 'https://api.stage.psychicbook.net/talk/chat/30dd4dd8-73c4-11f1-9aef-1f0333e809b0/message');
  assert.match(url.searchParams.get('reqId'), /^[0-9a-f-]{36}$/); // fresh request id
  assert.equal(captured.init.method, 'POST');
  assert.equal(captured.init.headers.authorization, 'Bearer agent.tok');
  assert.equal(captured.init.headers['content-type'], 'application/json');

  const body = JSON.parse(captured.init.body);
  assert.match(body.mid, /^[0-9a-f-]{36}$/); // generated client message id
  assert.equal(body.text, 'hello');
  assert.equal(body.sourceLang, 'EN');       // default source language
  assert.equal(Object.keys(body).length, 3); // exactly { mid, text, sourceLang } like the HAR

  assert.equal(result.chatId, '30dd4dd8-73c4-11f1-9aef-1f0333e809b0');
  assert.equal(result.mid, body.mid);
  assert.deepEqual(result.response, { delivered: true });
});

test('sendAgentMessage honors explicit mid/reqId/sourceLang and validates inputs; mints an agent token from creds', async () => {
  const captured = {};
  await sendAgentMessage({
    env: { ...HERMETIC, PB_AGENT_USERNAME: 'agent-user', PB_AGENT_PASSWORD: 'agent-pass' },
    chatId: 'chat-1',
    text: 'привіт',
    mid: 'fixed-mid',
    reqId: 'fixed-req',
    sourceLang: 'UK',
    fetchImpl: stubFetch(captured, [
      { status: 200, json: { access_token: 'minted.agent.tok', token_type: 'bearer', expires_in: 60 } }, // agent login
      { status: 200, json: {} } // talk/message
    ])
  });
  assert.equal(captured.calls, 2);
  const url = new URL(captured.url);
  assert.equal(url.searchParams.get('reqId'), 'fixed-req');
  assert.equal(captured.init.headers.authorization, 'Bearer minted.agent.tok');
  const body = JSON.parse(captured.init.body);
  assert.deepEqual(body, { mid: 'fixed-mid', text: 'привіт', sourceLang: 'UK' });

  await assert.rejects(() => sendAgentMessage({ env: HERMETIC, token: 't', text: 'x' }), /chatId is required/);
  await assert.rejects(() => sendAgentMessage({ env: HERMETIC, token: 't', chatId: 'c' }), /text is required/);
  await assert.rejects(() => sendAgentMessage({ env: HERMETIC, token: 't', chatId: 'c', text: '' }), /text is required/);
  await assert.rejects(() => sendAgentMessage({ env: HERMETIC, chatId: 'c', text: 'x' }), /no agent token/);
});

test('unassignChat DELETEs the doubled /agent/agent/{uuid}/assign path from the HAR (inverse of assignChat)', async () => {
  const captured = {};
  const token = fakeJwt({ uuid: 'f7176942-agent' });
  const result = await unassignChat({
    env: HERMETIC,
    token,
    userUuid: '1e0fec0a-user',
    expertUuid: '20a299d6-expert',
    fetchImpl: stubFetch(captured, { status: 200, json: { unassigned: true } })
  });

  const url = new URL(captured.url);
  // NOTE the doubled /agent/agent/ segment — exactly what the helpdesk UI sends for DELETE.
  assert.equal(url.pathname, '/profile/agent/agent/f7176942-agent/assign');
  assert.equal(url.searchParams.get('userUuid'), '1e0fec0a-user');
  assert.equal(url.searchParams.get('expertUuid'), '20a299d6-expert');
  assert.equal(captured.init.method, 'DELETE');
  assert.equal(captured.init.headers.authorization, `Bearer ${token}`);
  assert.equal(captured.init.body, undefined);
  assert.equal(result.agentUuid, 'f7176942-agent');
  assert.deepEqual(result.response, { unassigned: true });

  await assert.rejects(() => unassignChat({ env: HERMETIC, token, expertUuid: 'e' }), /userUuid is required/);
  await assert.rejects(() => unassignChat({ env: HERMETIC, token, userUuid: 'u' }), /expertUuid is required/);
  await assert.rejects(() => unassignChat({ env: HERMETIC, userUuid: 'u', expertUuid: 'e' }), /no agent token/);
});
