// Maestro runScript — send 3 messages AS THE AGENT into the resolved session chat.
// Reads output.chatId (from resolve-session-chat.js). Mirrors admin-api.mjs sendAgentMessage over
// Maestro http: POST /talk/chat/{chatId}/message?reqId=.. body { mid, text, sourceLang }.
// Injected -e vars: PB_AGENT_USERNAME, PB_AGENT_PASSWORD. Optional: PB_API_BASE, PB_OAUTH_BASIC.
var API_BASE = (typeof PB_API_BASE !== 'undefined' && PB_API_BASE) ? PB_API_BASE : 'https://api.stage.psychicbook.net';
var BASIC = (typeof PB_OAUTH_BASIC !== 'undefined' && PB_OAUTH_BASIC) ? PB_OAUTH_BASIC : 'Y2xpZW50OmNsaWVudHNlY3JldA==';
var agentUser = (typeof PB_AGENT_USERNAME !== 'undefined') ? PB_AGENT_USERNAME : '';
var agentPass = (typeof PB_AGENT_PASSWORD !== 'undefined') ? PB_AGENT_PASSWORD : '';
var chatId = (typeof output !== 'undefined' && output.chatId) ? output.chatId : '';

if (!agentUser || !agentPass) throw new Error('send-agent-messages: PB_AGENT_USERNAME / PB_AGENT_PASSWORD not set.');
if (!chatId) throw new Error('send-agent-messages: output.chatId not set (run resolve-session-chat.js first).');
function redact(s) { return String(s).replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 <redacted>').replace(/eyJ[A-Za-z0-9._-]{20,}/g, '<jwt>'); }
var _c = 0;
function uid() { _c++; var h = (Date.now() * 1000 + _c).toString(16); while (h.length < 12) h = '0' + h; return 'facade00-0000-4000-8000-' + h.slice(-12); }

// reuse a cached agent token across steps when present, else log in
var token = (typeof output !== 'undefined' && output.agentToken) ? output.agentToken : '';
if (!token) {
  var form = 'grant_type=password&username=' + encodeURIComponent(agentUser) + '&password=' + encodeURIComponent(agentPass);
  var tk = http.post(API_BASE + '/auth/oauth/token', { headers: { 'Authorization': 'Basic ' + BASIC, 'Content-Type': 'application/x-www-form-urlencoded', 'accept': '*/*' }, body: form });
  if (!tk.ok) throw new Error('send-agent-messages: agent login failed (HTTP ' + tk.status + '): ' + redact(tk.body));
  token = JSON.parse(tk.body).access_token;
  output.agentToken = token;
}

var texts = [
  'Hello, this is your advisor — I am here for your session.',
  'Let us begin your reading. What is on your mind today?',
  'Thank you for your time. Wrapping up your session now.'
];
for (var i = 0; i < texts.length; i++) {
  var body = JSON.stringify({ mid: uid(), text: texts[i], sourceLang: 'EN' });
  var r = http.post(API_BASE + '/talk/chat/' + chatId + '/message?reqId=' + uid(), {
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'accept': 'application/json, text/plain, */*' },
    body: body
  });
  if (!r.ok) throw new Error('send-agent-messages: message ' + (i + 1) + '/3 failed (HTTP ' + r.status + '): ' + redact(r.body));
  console.log('send-agent-messages: sent ' + (i + 1) + '/3 to chat ' + chatId);
}
output.agentMessagesSent = String(texts.length);
