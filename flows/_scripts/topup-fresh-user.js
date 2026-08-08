// Maestro runScript — resolve the FRESHLY-registered user by its unique email
// (qa.<RUN_ID>@example.com, from pb-fresh-login) and credit its balance via the admin API.
// Needed because each run is a brand-new random account, so the target uuid can't be hardcoded.
// Injected -e vars (in MAESTRO_FORWARD): RUN_ID (auto), PB_ADMIN_USERNAME, PB_ADMIN_PASSWORD,
// BALANCE_AMOUNT. Optional: PB_API_BASE, PB_OAUTH_BASIC. Sets output.toppedUpUser = uuid.
var API_BASE = (typeof PB_API_BASE !== 'undefined' && PB_API_BASE) ? PB_API_BASE : 'https://api.stage.psychicbook.net';
var BASIC = (typeof PB_OAUTH_BASIC !== 'undefined' && PB_OAUTH_BASIC) ? PB_OAUTH_BASIC : 'Y2xpZW50OmNsaWVudHNlY3JldA==';
var amount = (typeof BALANCE_AMOUNT !== 'undefined') ? String(BALANCE_AMOUNT) : '';
var adminUser = (typeof PB_ADMIN_USERNAME !== 'undefined') ? PB_ADMIN_USERNAME : '';
var adminPass = (typeof PB_ADMIN_PASSWORD !== 'undefined') ? PB_ADMIN_PASSWORD : '';
var email = 'qa.' + (typeof RUN_ID !== 'undefined' ? RUN_ID : '') + '@example.com';

if (!adminUser || !adminPass) throw new Error('topup-fresh-user: PB_ADMIN_USERNAME / PB_ADMIN_PASSWORD not set.');
if (!amount) throw new Error('topup-fresh-user: BALANCE_AMOUNT not set.');
function redact(s) { return String(s).replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 <redacted>').replace(/eyJ[A-Za-z0-9._-]{20,}/g, '<jwt>'); }

// 1) admin login
var form = 'grant_type=password&username=' + encodeURIComponent(adminUser) + '&password=' + encodeURIComponent(adminPass);
var tokenRes = http.post(API_BASE + '/auth/oauth/token', { headers: { 'Authorization': 'Basic ' + BASIC, 'Content-Type': 'application/x-www-form-urlencoded', 'accept': '*/*' }, body: form });
if (!tokenRes.ok) throw new Error('topup-fresh-user: admin login failed (HTTP ' + tokenRes.status + '): ' + redact(tokenRes.body));
var adminToken = JSON.parse(tokenRes.body).access_token;

// 2) find the fresh user by email — it's the most recent registration, so page 0 (desc) has it
var listRes = http.get(API_BASE + '/admin-v3/profile/user/all?page=0&size=100&sort=registrationDate,desc', { headers: { 'accept': '*/*', 'Authorization': 'Bearer ' + adminToken } });
if (!listRes.ok) throw new Error('topup-fresh-user: user list failed (HTTP ' + listRes.status + ').');
var users = (JSON.parse(listRes.body).content) || [];
var uuid = '';
for (var i = 0; i < users.length; i++) {
  if (users[i].email && String(users[i].email).toLowerCase() === email.toLowerCase()) { uuid = users[i].uuid; break; }
}
if (!uuid) throw new Error('topup-fresh-user: no recent user with email ' + email + ' (registration may still be propagating).');

// 3) credit the balance
var payload = { amount: String(amount), paymentType: 'CARD_STORE', chatType: 'CURRENCY', googlePay: 'YES', storeReview: 'NO' };
var incRes = http.post(API_BASE + '/admin-v3/user/' + uuid + '/balance/inc', { headers: { 'Authorization': 'Bearer ' + adminToken, 'Content-Type': 'application/json; charset=utf-8', 'accept': '*/*' }, body: JSON.stringify(payload) });
if (!incRes.ok) throw new Error('topup-fresh-user: balance/inc failed (HTTP ' + incRes.status + '): ' + redact(incRes.body));
output.toppedUpUser = uuid;
console.log('topup-fresh-user: credited ' + amount + ' to ' + email + ' (' + uuid + ')');
