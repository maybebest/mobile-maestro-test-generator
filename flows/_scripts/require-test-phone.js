// Maestro runScript guard — fail FAST (and loudly) if TEST_PHONE is not set.
//
// The flow logs into the app with ${TEST_PHONE} but the API runScripts (add-balance.js /
// assign-chat.js) target PB_DEFAULT_USER_ID. Those only line up if TEST_PHONE is the phone of
// the account whose UUID == PB_DEFAULT_USER_ID. An empty TEST_PHONE is NOT forwarded by
// run-flow.mjs (maestroEnvArgs skips empty vars), so ${TEST_PHONE} would resolve to nothing and
// the device would log in as a phantom/other user while the API still hits PB_DEFAULT_USER_ID —
// a silent mismatch. Throwing here turns that into an immediate, clear failure.
if (typeof TEST_PHONE === 'undefined' || !String(TEST_PHONE).trim()) {
  throw new Error('TEST_PHONE is not set — set it in .env to the phone of the account whose UUID == PB_DEFAULT_USER_ID, or the device logs in as a different user than the API top-up/assign target.');
}
