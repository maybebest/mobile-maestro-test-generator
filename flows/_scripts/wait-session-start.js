// Maestro runScript — ONE wait tick for the booked session's START time. Busy-waits up to ~15s,
// then succeeds if the scheduled start (output.sessionStartMs, from resolve-session-chat.js) has
// been reached, else THROWS so a Maestro `retry` loops. Wrap in:
//   - retry: { maxRetries: 80, commands: [ - runScript: ../_scripts/wait-session-start.js ] }
// 80 x ~15s ≈ 20 min, covering the "up to 15 min until the session starts" window.
var target = Number((typeof output !== 'undefined' && output.sessionStartMs) || 0);
if (!target) throw new Error('wait-session-start: output.sessionStartMs not set (run resolve-session-chat.js first).');

var now = Date.now();
if (now < target) {
  // busy-wait one chunk (Thread.sleep isn't exposed in the Maestro JS sandbox), capped so we
  // never overshoot the target by more than a tick.
  var chunkEnd = Math.min(now + 15000, target);
  while (Date.now() < chunkEnd) { /* spin */ }
}
var left = target - Date.now();
if (left > 0) {
  throw new Error('wait-session-start: ' + Math.round(left / 1000) + 's until the session starts.');
}
console.log('wait-session-start: session start time reached.');
