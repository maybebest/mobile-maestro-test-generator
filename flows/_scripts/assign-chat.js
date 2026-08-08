// Maestro runScript — assign the test user's chat to an expert via the helpdesk/agent API.
//
// Mirrors scripts/lib/admin-api.mjs assignChat (agent OAuth login -> PUT .../assign),
// reimplemented with Maestro's `http` so it runs INSIDE a flow. Referenced from a flow as:
//   - runScript: ../_scripts/assign-chat.js
// Assigning the chat is what makes booking time-slots appear; if booking shows no times,
// this step failed.
//
// Injected -e variables (add to MAESTRO_FORWARD): PB_AGENT_USERNAME, PB_AGENT_PASSWORD,
// PB_AGENT_UUID, PB_DEFAULT_USER_ID, PB_DEFAULT_EXPERT_UUID. Optional: PB_API_BASE, PB_OAUTH_BASIC.
// Any non-2xx throws, failing the flow step (so a silent assignment failure can't pass).

var API_BASE = (typeof PB_API_BASE !== 'undefined' && PB_API_BASE) ? PB_API_BASE : 'https://api.stage.psychicbook.net';
var BASIC = (typeof PB_OAUTH_BASIC !== 'undefined' && PB_OAUTH_BASIC) ? PB_OAUTH_BASIC : 'Y2xpZW50OmNsaWVudHNlY3JldA==';
var agentUuid = (typeof PB_AGENT_UUID !== 'undefined') ? PB_AGENT_UUID : '';
var agentUser = (typeof PB_AGENT_USERNAME !== 'undefined') ? PB_AGENT_USERNAME : '';
var agentPass = (typeof PB_AGENT_PASSWORD !== 'undefined') ? PB_AGENT_PASSWORD : '';
var userUuid = (typeof PB_DEFAULT_USER_ID !== 'undefined') ? PB_DEFAULT_USER_ID : '';
var expertUuid = (typeof PB_DEFAULT_EXPERT_UUID !== 'undefined') ? PB_DEFAULT_EXPERT_UUID : '';

if (!agentUser || !agentPass) throw new Error('assign-chat: PB_AGENT_USERNAME / PB_AGENT_PASSWORD are not set.');
if (!agentUuid) agentUuid = agentUser; // the agent acts on its own behalf (uuid == login username)
if (!userUuid) throw new Error('assign-chat: PB_DEFAULT_USER_ID is not set.');
if (!expertUuid) throw new Error('assign-chat: PB_DEFAULT_EXPERT_UUID is not set.');

// Strip token-shaped material from upstream error bodies before throwing (mirrors redactSecrets).
function redact(s) {
  return String(s).replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 <redacted>').replace(/eyJ[A-Za-z0-9._-]{20,}/g, '<jwt>');
}

// 1) agent OAuth login (same password grant as the admin token, with the agent's creds).
var form = 'grant_type=password&username=' + encodeURIComponent(agentUser) + '&password=' + encodeURIComponent(agentPass);
var tokenRes = http.post(API_BASE + '/auth/oauth/token', {
  headers: { 'Authorization': 'Basic ' + BASIC, 'Content-Type': 'application/x-www-form-urlencoded', 'accept': '*/*' },
  body: form
});
if (!tokenRes.ok) throw new Error('assign-chat: agent login failed (HTTP ' + tokenRes.status + '): ' + redact(tokenRes.body));
var token = JSON.parse(tokenRes.body).access_token;
if (!token) throw new Error('assign-chat: agent login response had no access_token.');

// 2) assign the user's chat to the expert (empty-body PUT).
var url = API_BASE + '/profile/agent/' + agentUuid + '/assign?userUuid=' + encodeURIComponent(userUuid) + '&expertUuid=' + encodeURIComponent(expertUuid);
// Maestro's http.put requires a request body even though the API wants none — send an empty
// string (content-length 0), matching the captured request.
var res = http.put(url, { headers: { 'Authorization': 'Bearer ' + token, 'accept': 'application/json, text/plain, */*' }, body: '' });
if (!res.ok) throw new Error('assign-chat: assign failed (HTTP ' + res.status + '): ' + redact(res.body));

output.chatAssignedUser = userUuid;
output.chatAssignedExpert = expertUuid;
