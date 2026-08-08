#!/usr/bin/env node
// CLI for the admin-api methods (scripts/lib/admin-api.mjs). Credentials come from the
// git-ignored .env (PB_ADMIN_USERNAME / PB_ADMIN_PASSWORD).
//
//   npm run admin:token                                          # login, print the access token
//   npm run admin:balance:inc -- --amount 10                     # credit PB_DEFAULT_USER_ID
//   npm run admin:balance:inc -- --amount 10 --user <uuid>
//   npm run admin:balance:inc -- --amount 10 --email a@b.com     # resolve target by email (scan)
//   npm run admin:user:uuid   -- --email a@b.com                 # print a user's uuid
//   npm run admin:users       -- --page 0 --size 100             # list a page of users
//
// Direct: node scripts/admin/balance.mjs <token|inc|uuid|users> [flags]. Override creds per
// run with --username / --password (else .env is used). The access token is a secret —
// `token` prints it because that is its job; `inc` never prints it.

import { getToken, addBalance, findUserUuid, findUsers, listUsers, registerUser, registerNewUser, assignChat } from '../lib/admin-api.mjs';

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      continue;
    }
    const body = arg.slice(2);
    // `--key=value` form handles values that start with '-' or contain '--'
    // (e.g. a password) without the next-token ambiguity.
    const eq = body.indexOf('=');
    if (eq !== -1) {
      flags[body.slice(0, eq)] = body.slice(eq + 1);
      continue;
    }
    const key = body;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true; // boolean flag
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return flags;
}

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseArgs(rest);

  if (!command || command === 'help' || flags.help) {
    console.log([
      'Usage:',
      '  node scripts/admin/balance.mjs token [--username <uuid>] [--password <pw>]',
      '  node scripts/admin/balance.mjs inc --amount <n> [--user <uuid> | --email <e> | --nickname <n> | --phone <p>]',
      '         [--payment-type <t>] [--chat-type <t>] [--google-pay <YES|NO>] [--store-review <YES|NO>]',
      '  node scripts/admin/balance.mjs uuid (--email <e> | --nickname <n> | --phone <p>) [--max-pages <n>] [--all]',
      '  node scripts/admin/balance.mjs users [--page <n>] [--size <n>] [--no-test-users]',
      '  node scripts/admin/balance.mjs register --email <e> [--anonym <uuid>] [--code 1234] [--locale en]   # no --anonym ⇒ full self-contained signup',
      '  node scripts/admin/balance.mjs assign [--user <uuid>] [--expert <uuid>] [--agent <uuid>] [--token <jwt>]   # ids default to PB_DEFAULT_USER_ID/PB_DEFAULT_EXPERT_UUID/PB_AGENT_UUID',
      '',
      '  --user defaults to PB_DEFAULT_USER_ID from .env. "add" is an alias for "inc".',
      '  Lookup by --email/--nickname/--phone is a bounded scan (no server-side search); raise --max-pages for older users.'
    ].join('\n'));
    process.exit(command ? 0 : 1);
  }

  const credentials = {};
  if (typeof flags.username === 'string') credentials.username = flags.username;
  if (typeof flags.password === 'string') credentials.password = flags.password;
  // --email logs the admin in by email (resolved to uuid). 'inc'/'register' use --email as a
  // user selector, so only forward it as an admin credential for the 'token' command.
  if (command === 'token' && typeof flags.email === 'string') credentials.email = flags.email;

  if (command === 'token') {
    const result = await getToken(credentials);
    // The access token is the whole point of this subcommand — print it to stdout.
    console.log(result.accessToken);
    console.error(`[admin] token ok (type=${result.tokenType}, expires_in=${result.expiresIn ?? 'n/a'}s)`);
    return;
  }

  // Lookup selectors shared by `inc` and `uuid`.
  const str = (v) => (typeof v === 'string' && v ? v : undefined);
  const selector = {
    email: str(flags.email),
    nickname: str(flags.nickname),
    phoneNumber: str(flags.phone) ?? str(flags.phoneNumber)
  };
  const hasSelector = selector.email || selector.nickname || selector.phoneNumber;
  const maxPages = Number.parseInt(flags['max-pages'], 10);

  if (command === 'assign') {
    // --user/--expert/--agent are optional: each falls back to its .env default
    // (PB_DEFAULT_USER_ID / PB_DEFAULT_EXPERT_UUID / PB_AGENT_UUID).
    const result = await assignChat({
      ...(str(flags.user) ?? str(flags.userId) ? { userUuid: str(flags.user) ?? str(flags.userId) } : {}),
      ...(str(flags.expert) ? { expertUuid: flags.expert } : {}),
      ...(str(flags.agent) ? { agentUuid: flags.agent } : {}),
      ...(str(flags.token) ? { token: flags.token } : {})
    });
    console.error(`[admin] assigned user ${result.userUuid} chat to expert ${result.expertUuid} (agent ${result.agentUuid}).`);
    console.log(typeof result.response === 'string' ? result.response : JSON.stringify(result.response, null, 2));
    return;
  }

  if (command === 'register') {
    const email = str(flags.email);
    if (!email) fail('register: --email <address> is required.');
    const fields = {};
    if (str(flags.locale)) fields.locale = flags.locale;
    if (str(flags.brand)) fields.brand = flags.brand;
    const common = {
      email,
      ...(str(flags.code) ? { code: flags.code } : {}),
      ...(str(flags['device-id']) ? { deviceId: flags['device-id'] } : {}),
      fields
    };
    const anonym = str(flags.anonym);
    // With --anonym, register against that known anon user; otherwise run the full
    // self-contained flow (Firebase anon sign-in -> create PB anon user -> register).
    const result = anonym
      ? await registerUser({ ...common, anonymUuid: anonym })
      : await registerNewUser(common);
    console.error(`[admin] registered ${result.email} -> userUuid=${result.userUuid ?? '?'} exist=${result.exist ?? '?'} (anonymUuid=${result.anonymUuid})`);
    console.error(`[admin] accessToken: ${result.accessToken ? 'received' : 'none in response'}`);
    console.log(JSON.stringify({ email: result.email, userUuid: result.userUuid, exist: result.exist, anonymUuid: result.anonymUuid, gotToken: Boolean(result.accessToken) }, null, 2));
    return;
  }

  if (command === 'uuid') {
    if (!hasSelector) fail('uuid: provide --email, --nickname, or --phone.');
    const common = { ...selector, ...(Number.isFinite(maxPages) ? { maxPages } : {}) };
    if (flags.all) {
      // --all: list every match (these identifiers are not unique) instead of failing on ambiguity.
      const { matches, scanned, totalElements } = await findUsers(common);
      console.error(`[admin] ${matches.length} match(es) within scanned ${scanned}/${totalElements} users`);
      for (const u of matches) console.log(`${u.uuid}\t${u.email ?? ''}\t${u.nickname ?? ''}\t${u.phoneNumber ?? ''}`);
      return;
    }
    console.log(await findUserUuid(common));
    return;
  }

  if (command === 'users') {
    const page = Number.parseInt(flags.page, 10);
    const size = Number.parseInt(flags.size, 10);
    const filters = flags['no-test-users'] ? { 'testUser.in': false, 'phisher.in': false } : {};
    const result = await listUsers({
      filters,
      ...(Number.isFinite(page) ? { page } : {}),
      ...(Number.isFinite(size) ? { size } : {})
    });
    console.error(`[admin] page ${result.page} of ${result.totalPages} (${result.totalElements} users total)`);
    for (const u of result.users) {
      console.log(`${u.uuid}\t${u.email ?? ''}\t${u.nickname ?? ''}\t${u.phoneNumber ?? ''}`);
    }
    return;
  }

  if (command === 'inc' || command === 'add') {
    if (flags.amount === undefined || flags.amount === true) fail('--amount <n> is required.');
    // Target resolution: --user (or env default) wins; else resolve by --email/--nickname/--phone.
    const userId = str(flags.user) ?? str(flags.userId);

    const fields = {};
    if (typeof flags['payment-type'] === 'string') fields.paymentType = flags['payment-type'];
    if (typeof flags['chat-type'] === 'string') fields.chatType = flags['chat-type'];
    if (typeof flags['google-pay'] === 'string') fields.googlePay = flags['google-pay'];
    if (typeof flags['store-review'] === 'string') fields.storeReview = flags['store-review'];

    const response = await addBalance({
      amount: flags.amount,
      userId,
      ...(userId ? {} : selector),
      fields,
      ...credentials
    });
    const who = userId || selector.email || selector.nickname || selector.phoneNumber || '(PB_DEFAULT_USER_ID)';
    console.error(`[admin] balance/inc ok for ${who} (+${flags.amount}).`);
    console.log(typeof response === 'string' ? response : JSON.stringify(response, null, 2));
    return;
  }

  fail(`Unknown command "${command}". Use token | register | inc | assign | uuid | users (or help).`);
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exit(1);
});
