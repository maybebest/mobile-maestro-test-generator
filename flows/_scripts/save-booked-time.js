// Maestro runScript — capture the booked session time/date from the confirmation text so a
// later step can verify it on the calendar. Run it right AFTER `copyTextFrom` the confirmation
// banner ("Your session is booked for 2026-06-29 at 00:30"); reads maestro.copiedText.
// Sets Maestro outputs: output.bookedTime (e.g. "00:30") and output.bookedDate (e.g. "2026-06-29").
var text = (typeof maestro !== 'undefined' && maestro.copiedText) ? String(maestro.copiedText) : '';
var time = text.match(/(\d{1,2}:\d{2})/);
var date = text.match(/(\d{4}-\d{2}-\d{2})/);
output.bookedTime = time ? time[1] : '';
output.bookedDate = date ? date[1] : '';
console.log('save-booked-time: from "' + text.trim() + '" -> time=' + output.bookedTime + ' date=' + output.bookedDate);
