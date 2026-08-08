// Maestro runScript — credit the test user's balance via the PsychicBook admin API.
//
// Mirrors scripts/lib/admin-api.mjs (getToken -> incBalance), reimplemented with Maestro's
// `http` so it can run INSIDE a flow (Maestro's JS engine; no node imports). Referenced from
// a flow as:  - runScript: ../_scripts/add-balance.js
//
// Credentials/target come from injected -e variables (NEVER hard-coded — matches the repo's
// PII policy). Add these to MAESTRO_FORWARD in .env so run-flow.mjs injects them:
//   PB_ADMIN_USERNAME, PB_ADMIN_PASSWORD, PB_DEFAULT_USER_ID, BALANCE_AMOUNT
// Optional overrides: PB_API_BASE, PB_OAUTH_BASIC (base64 of clientId:clientSecret).
//
// On success sets Maestro outputs: output.balanceAdded, output.balanceUser.
// Any non-2xx throws, which fails the flow step (so a broken top-up can't pass silently).

var API_BASE = (typeof PB_API_BASE !== 'undefined' && PB_API_BASE) ? PB_API_BASE : 'https://api.stage.psychicbook.net';
// base64('client:clientsecret') — the public OAuth client the admin panel uses (not a secret).
var BASIC = (typeof PB_OAUTH_BASIC !== 'undefined' && PB_OAUTH_BASIC) ? PB_OAUTH_BASIC : 'Y2xpZW50OmNsaWVudHNlY3JldA==';
var userId = (typeof PB_DEFAULT_USER_ID !== 'undefined') ? PB_DEFAULT_USER_ID : '';
var amount = (typeof BALANCE_AMOUNT !== 'undefined') ? String(BALANCE_AMOUNT) : '';
var username = (typeof PB_ADMIN_USERNAME !== 'undefined') ? PB_ADMIN_USERNAME : '';
var password = (typeof PB_ADMIN_PASSWORD !== 'undefined') ? PB_ADMIN_PASSWORD : '';

if (!userId) throw new Error('add-balance: PB_DEFAULT_USER_ID is not set — forward it via MAESTRO_FORWARD.');
if (!amount) throw new Error('add-balance: BALANCE_AMOUNT is not set — forward it via MAESTRO_FORWARD.');
if (!(Number(amount) > 0)) throw new Error('add-balance: BALANCE_AMOUNT must be a positive number (got ' + amount + ').');
if (!username || !password) throw new Error('add-balance: PB_ADMIN_USERNAME / PB_ADMIN_PASSWORD are not set.');

// Strip token-shaped material from upstream error bodies before throwing (mirrors the
// reference solution's redactSecrets) — a misbehaving gateway could echo an Authorization header.
function redact(s) {
  return String(s).replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 <redacted>').replace(/eyJ[A-Za-z0-9._-]{20,}/g, '<jwt>');
}

// 1) password-grant login -> bearer access token (x-www-form-urlencoded, Basic client auth).
var form = 'grant_type=password&username=' + encodeURIComponent(username) + '&password=' + encodeURIComponent(password);
var tokenRes = http.post(API_BASE + '/auth/oauth/token', {
  headers: { 'Authorization': 'Basic ' + BASIC, 'Content-Type': 'application/x-www-form-urlencoded', 'accept': '*/*' },
  body: form
});
if (!tokenRes.ok) throw new Error('add-balance: login failed (HTTP ' + tokenRes.status + '): ' + redact(tokenRes.body));
var accessToken = JSON.parse(tokenRes.body).access_token;
if (!accessToken) throw new Error('add-balance: login response had no access_token.');

// 2) credit the user's balance (admin-v3 .../balance/inc), same JSON body as the panel.
var payload = { amount: String(amount), paymentType: 'CARD_STORE', chatType: 'CURRENCY', googlePay: 'YES', storeReview: 'NO' };
var incRes = http.post(API_BASE + '/admin-v3/user/' + userId + '/balance/inc', {
  headers: { 'Authorization': 'Bearer ' + accessToken, 'Content-Type': 'application/json; charset=utf-8', 'accept': '*/*' },
  body: JSON.stringify(payload)
});
if (!incRes.ok) throw new Error('add-balance: balance/inc failed (HTTP ' + incRes.status + '): ' + redact(incRes.body));

output.balanceAdded = String(amount);
output.balanceUser = userId;
