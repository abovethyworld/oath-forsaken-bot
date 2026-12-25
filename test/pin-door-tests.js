// Tests for the shared pin door (Dec 25, 2026): a good pin passes
// through, a failed pin resolves false instead of throwing, and a
// missing message or pin function is a quiet false. The Bot-Health
// half rides alertHealth, which the bot-health suites cover; here a
// client that resolves no health channel proves the failure path
// still never throws.
// Run with: node test/pin-door-tests.js
const assert = require('node:assert');
const { pinMessage } = require('../src/pin-door');

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

async function runTests() {
  {
    let pins = 0;
    const msg = { pin: async () => { pins += 1; } };
    assert.strictEqual(await pinMessage(null, msg, { key: 'test', label: 'a test post' }), true);
    assert.strictEqual(pins, 1);
    ok('a good pin goes through and reports true');
  }
  {
    const msg = { pin: async () => { throw new Error('Missing Permissions'); } };
    const noHealthClient = { channels: { fetch: async () => null }, guilds: { cache: new Map() } };
    assert.strictEqual(await pinMessage(noHealthClient, msg, { key: 'test-fail', label: 'a test post' }), false);
    assert.strictEqual(await pinMessage(null, msg, { key: 'test-fail-2', label: 'a test post' }), false);
    ok('a failed pin reports false and never throws, with or without a client');
  }
  {
    assert.strictEqual(await pinMessage(null, null), false);
    assert.strictEqual(await pinMessage(null, {}), false);
    ok('a missing message or pin function is a quiet false');
  }
  console.log(`\npin-door-tests: ${passed} groups passed`);
}

runTests().then(() => process.exit(0)).catch((err) => {
  console.error('pin-door-tests FAILED:', err);
  process.exit(1);
});
