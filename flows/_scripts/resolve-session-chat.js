// Maestro runScript — resolve the fixed user's chat with the assigned expert (the chat the
// agent will message into for the booked session). Lists the AGENT's chats (GET /talk/chat?type=my)
// and matches userProfile == PB_DEFAULT_USER_ID and expertProfile == PB_DEFAULT_EXPERT_UUID.
// Sets output.chatId (stable) + output.agentToken. If that chat already has an ACTIVE (non-CLOSED)
// session, also sets output.sessionStartMs / sessionStopMs / sessionUuid. (A *scheduled* future
// booking is NOT exposed on the chat until it goes active — the chat.session shows the active/most-
// recent session only — so the wait steps poll for the session to become active.)
// Injected -e vars: PB_AGENT_USERNAME, PB_AGENT_PASSWORD, PB_DEFAULT_USER_ID, PB_DEFAULT_EXPERT_UUID.
var API_BASE = (typeof PB_API_BASE !== 'undefined' && PB_API_BASE) ? PB_API_BASE : 'https://api.stage.psychicbook.net';
var BASIC = (typeof PB_OAUTH_BASIC !== 'undefined' && PB_OAUTH_BASIC) ? PB_OAUTH_BASIC : 'Y2xpZW50OmNsaWVudHNlY3JldA==';
var agentUser = (typeof PB_AGENT_USERNAME !== 'undefined') ? PB_AGENT_USERNAME : '';
var agentPass = (typeof PB_AGENT_PASSWORD !== 'undefined') ? PB_AGENT_PASSWORD : '';
var userUuid = (typeof PB_DEFAULT_USER_ID !== 'undefined') ? PB_DEFAULT_USER_ID : '';
var expertUuid = (typeof PB_DEFAULT_EXPERT_UUID !== 'undefined') ? PB_DEFAULT_EXPERT_UUID : '';

if (!agentUser || !agentPass) throw new Error('resolve-session-chat: PB_AGENT_USERNAME / PB_AGENT_PASSWORD not set.');
if (!userUuid) throw new Error('resolve-session-chat: PB_DEFAULT_USER_ID not set.');
function redact(s) { return String(s).replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 <redacted>').replace(/eyJ[A-Za-z0-9._-]{20,}/g, '<jwt>'); }
// A valid uuid-format reqId built from the clock (no Math.random in the Maestro JS sandbox).
function reqId() { var h = Date.now().toString(16); while (h.length < 12) h = '0' + h; return 'facade00-0000-4000-8000-' + h.slice(-12); }

// 1) agent login (password grant, Basic client) — same as assign-chat.js
var form = 'grant_type=password&username=' + encodeURIComponent(agentUser) + '&password=' + encodeURIComponent(agentPass);
var tk = http.post(API_BASE + '/auth/oauth/token', { headers: { 'Authorization': 'Basic ' + BASIC, 'Content-Type': 'application/x-www-form-urlencoded', 'accept': '*/*' }, body: form });
if (!tk.ok) throw new Error('resolve-session-chat: agent login failed (HTTP ' + tk.status + '): ' + redact(tk.body));
var token = JSON.parse(tk.body).access_token;
output.agentToken = token;

// 2) find the fixed user's chat with the assigned expert (stable — does not require a live session)
var res = http.get(API_BASE + '/talk/chat?type=my&reqId=' + reqId(), { headers: { 'Authorization': 'Bearer ' + token, 'accept': 'application/json, text/plain, */*' } });
if (!res.ok) throw new Error('resolve-session-chat: chat list failed (HTTP ' + res.status + '): ' + redact(res.body));
var chats = (JSON.parse(res.body).content) || [];
var match = null;
for (var i = 0; i < chats.length; i++) {
  var c = chats[i]; var up = c.userProfile || {}; var ep = c.expertProfile || {};
  var uu = (up.userUuid && up.userUuid[0]) || up.profileUuid;
  if (uu !== userUuid) continue;
  if (expertUuid && ep.profileUuid !== expertUuid) continue; // prefer the assigned expert's chat
  match = c; break;
}
if (!match) throw new Error('resolve-session-chat: no chat found for user ' + userUuid + (expertUuid ? (' + expert ' + expertUuid) : '') + ' in the agent chat list.');

output.chatId = match.uuid;
var s = match.session;
if (s && s.status !== 'CLOSED' && s.startDate) {
  output.sessionUuid = s.uuid;
  output.sessionStartMs = String(Date.parse(s.startDate));
  output.sessionStopMs = String(Date.parse(s.stopDate));
}
console.log('resolve-session-chat: chatId=' + match.uuid + ' activeSession=' + (s && s.status !== 'CLOSED' ? s.status : 'none'));
