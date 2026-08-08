// Maestro runScript — ONE wait tick for the booked session to END. Busy-waits up to ~15s, then
// polls the agent chat list and succeeds when the session is finished (status CLOSED, or endDate
// set, or now past the scheduled stop time), else THROWS so a Maestro `retry` loops. Wrap in:
//   - retry: { maxRetries: 60, commands: [ - runScript: ../_scripts/wait-session-end.js ] }
// Reads output.chatId + output.sessionStopMs (from resolve-session-chat.js). Reuses output.agentToken.
var API_BASE = (typeof PB_API_BASE !== 'undefined' && PB_API_BASE) ? PB_API_BASE : 'https://api.stage.psychicbook.net';
var BASIC = (typeof PB_OAUTH_BASIC !== 'undefined' && PB_OAUTH_BASIC) ? PB_OAUTH_BASIC : 'Y2xpZW50OmNsaWVudHNlY3JldA==';
var agentUser = (typeof PB_AGENT_USERNAME !== 'undefined') ? PB_AGENT_USERNAME : '';
var agentPass = (typeof PB_AGENT_PASSWORD !== 'undefined') ? PB_AGENT_PASSWORD : '';
var chatId = (typeof output !== 'undefined' && output.chatId) ? output.chatId : '';
var stopMs = Number((typeof output !== 'undefined' && output.sessionStopMs) || 0);

if (!chatId) throw new Error('wait-session-end: output.chatId not set (run resolve-session-chat.js first).');
function redact(s) { return String(s).replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 <redacted>').replace(/eyJ[A-Za-z0-9._-]{20,}/g, '<jwt>'); }
var _c = 0;
function uid() { _c++; var h = (Date.now() * 1000 + _c).toString(16); while (h.length < 12) h = '0' + h; return 'facade00-0000-4000-8000-' + h.slice(-12); }

// busy-wait one ~15s chunk before checking (Thread.sleep isn't exposed)
var chunkEnd = Date.now() + 15000;
while (Date.now() < chunkEnd) { /* spin */ }

function login() {
  var form = 'grant_type=password&username=' + encodeURIComponent(agentUser) + '&password=' + encodeURIComponent(agentPass);
  var tk = http.post(API_BASE + '/auth/oauth/token', { headers: { 'Authorization': 'Basic ' + BASIC, 'Content-Type': 'application/x-www-form-urlencoded', 'accept': '*/*' }, body: form });
  if (!tk.ok) throw new Error('wait-session-end: agent login failed (HTTP ' + tk.status + '): ' + redact(tk.body));
  return JSON.parse(tk.body).access_token;
}
var token = (typeof output !== 'undefined' && output.agentToken) ? output.agentToken : login();
output.agentToken = token;

var res = http.get(API_BASE + '/talk/chat?type=my&reqId=' + uid(), { headers: { 'Authorization': 'Bearer ' + token, 'accept': 'application/json, text/plain, */*' } });
if (res.status === 401) { token = login(); output.agentToken = token; res = http.get(API_BASE + '/talk/chat?type=my&reqId=' + uid(), { headers: { 'Authorization': 'Bearer ' + token, 'accept': 'application/json, text/plain, */*' } }); }
if (!res.ok) throw new Error('wait-session-end: chat list failed (HTTP ' + res.status + '): ' + redact(res.body));

var chats = (JSON.parse(res.body).content) || [];
var s = null;
for (var i = 0; i < chats.length; i++) { if (chats[i].uuid === chatId) { s = chats[i].session; break; } }
var ended = (!s) || s.status === 'CLOSED' || !!s.endDate || (stopMs && Date.now() >= stopMs);
if (!ended) {
  var leftSec = stopMs ? Math.round((stopMs - Date.now()) / 1000) : '?';
  throw new Error('wait-session-end: session still running (status=' + (s && s.status) + ', ~' + leftSec + 's left).');
}
output.sessionEndedStatus = s ? s.status : 'GONE';
console.log('wait-session-end: session ended (status=' + (s ? s.status : 'GONE') + ').');
