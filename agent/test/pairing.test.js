'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { protocol } = require('../src/shared');
const { createPairingPublisher } = require('../src/core/pairing');

test('shouldPublishRetainedPairingRequestOpenableBySkillWithFreshCode', async () => {
    const skill = protocol.generateSkillKeyPair();
    const config = { deviceId: 'pc-teste-1234', pcKey: protocol.generatePcKey() };
    const published = [];
    const transport = { publish: async (topic, payload, options) => published.push({ topic, payload, options }) };
    const pairing = createPairingPublisher({ config, transport, skillPublicKey: skill.publicKey });
    const code = await pairing.publishNewCode();
    assert.match(code, /^\d{6}$/);
    assert.equal(published.length, 1);
    assert.deepEqual(published[0].options, { retain: true });
    const opened = protocol.openPairingRequest(protocol.parse(published[0].payload), { skillPrivateKey: skill.privateKey, code });
    assert.deepEqual([opened.deviceId, opened.pcKey], [config.deviceId, config.pcKey]);
});
