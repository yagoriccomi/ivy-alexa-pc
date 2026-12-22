'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../protocol/message');

const NOW = 1_800_000_000_000;
const DEVICE = 'pc-sala-0001';
const PC_KEY = protocol.generatePcKey();
const OTHER_KEY = protocol.generatePcKey();

function assertRejectedWith(code, fn) {
    assert.throws(fn, (error) => error instanceof protocol.ProtocolError && error.code === code);
}

function command(fields = {}, key = PC_KEY, now = NOW) {
    return protocol.encodeCommand({ deviceId: DEVICE, actionId: 'desligar_em_minutos', params: { minutos: 30 }, ...fields }, key, now);
}

function decodeCommand(message, options = {}) {
    return protocol.decodeMessage(message, { pcKey: PC_KEY, expectedType: protocol.MessageType.COMMAND, expectedDeviceId: DEVICE, now: NOW, ...options });
}

test('shouldRoundTripEncryptedCommandThroughWire', () => {
    const wire = protocol.serialize(command());
    assert.ok(!wire.includes('desligar_em_minutos'), 'actionId não pode ir em claro');
    const decoded = decodeCommand(protocol.parse(wire));
    assert.equal(decoded.actionId, 'desligar_em_minutos');
    assert.deepEqual(decoded.params, { minutos: 30 });
    assert.equal(decoded.deviceId, DEVICE);
    assert.equal(decoded.v, 3);
});

test('shouldGenerateUniqueRequestIdPerCommand', () => {
    assert.notEqual(command().requestId, command().requestId);
});

test('shouldRejectCommandEncryptedWithAnotherKey', () => {
    assertRejectedWith('bad_signature', () => decodeCommand(command({}, OTHER_KEY)));
});

for (const field of ['deviceId', 'requestId', 'issuedAt', 'expiresAt', 'type']) {
    test(`shouldRejectWhenHeaderFieldIsTampered_${field}`, () => {
        const original = command();
        const tampered = {
            deviceId: 'pc-outro-0002',
            requestId: '00000000-0000-4000-8000-000000000000',
            issuedAt: original.issuedAt + 1,
            expiresAt: original.expiresAt - 1,
            type: protocol.MessageType.ACK,
        }[field];
        const options = field === 'deviceId' ? { expectedDeviceId: 'pc-outro-0002' } : field === 'type' ? { expectedType: protocol.MessageType.ACK } : {};
        assertRejectedWith('bad_signature', () => decodeCommand({ ...original, [field]: tampered }, options));
    });
}

test('shouldRejectWhenCiphertextIsTampered', () => {
    const original = command();
    const bytes = Buffer.from(original.ct, 'base64url');
    bytes[0] ^= 1;
    assertRejectedWith('bad_signature', () => decodeCommand({ ...original, ct: bytes.toString('base64url') }));
});

test('shouldRejectWhenIvIsTampered', () => {
    const original = command();
    const bytes = Buffer.from(original.iv, 'base64url');
    bytes[0] ^= 1;
    assertRejectedWith('bad_signature', () => decodeCommand({ ...original, iv: bytes.toString('base64url') }));
});

test('shouldRejectMessageAddressedToAnotherDevice', () => {
    assertRejectedWith('wrong_device', () => decodeCommand(command(), { expectedDeviceId: 'pc-outro-0002' }));
});

test('shouldRejectExpiredCommand', () => {
    assertRejectedWith('expired', () => decodeCommand(command({}, PC_KEY, NOW - protocol.MESSAGE_TTL_MS - 1)));
});

test('shouldAcceptSmallClockSkewButRejectCommandFromTheFuture', () => {
    assert.equal(decodeCommand(command({}, PC_KEY, NOW + 5000)).actionId, 'desligar_em_minutos');
    assertRejectedWith('from_future', () => decodeCommand(command({}, PC_KEY, NOW + protocol.MAX_CLOCK_SKEW_MS + 1)));
});

test('shouldRejectLifetimeLongerThanTtl', () => {
    const original = command();
    assertRejectedWith('malformed', () => decodeCommand({ ...original, expiresAt: original.issuedAt + protocol.MESSAGE_TTL_MS + 1 }));
});

test('shouldRejectReplayThroughCallerRequestIdStore', () => {
    // Anti-replay é do chamador: ele guarda os requestIds vistos. O protocolo garante que o requestId é autenticado.
    const seen = new Set();
    const accept = (message) => {
        const decoded = decodeCommand(message);
        if (seen.has(decoded.requestId)) throw new protocol.ProtocolError('replay');
        seen.add(decoded.requestId);
        return decoded;
    };
    const message = command();
    accept(message);
    assertRejectedWith('replay', () => accept(message));
});

test('shouldRejectV2Messages', () => {
    assertRejectedWith('unsupported_version', () => decodeCommand({ ...command(), v: 2 }));
});

test('shouldRejectAckWhenCommandWasExpected', () => {
    const ack = protocol.encodeAck({ deviceId: DEVICE, requestId: command().requestId, status: protocol.AckStatus.OK }, PC_KEY, NOW);
    assertRejectedWith('wrong_type', () => decodeCommand(ack));
});

test('shouldRefuseToEncodeInvalidPayload', () => {
    assertRejectedWith('malformed', () => command({ actionId: 'rm -rf; calc.exe' }));
    assertRejectedWith('malformed', () => command({ params: { minutos: 1.5 } }));
    assertRejectedWith('malformed', () => command({ params: { termo: 'a\nb' } }));
    assertRejectedWith('malformed', () => command({ params: { termo: 'x'.repeat(protocol.MAX_TEXT_PARAM_LENGTH + 1) } }));
    assertRejectedWith('invalid_device_id', () => command({ deviceId: 'X' }));
});

test('shouldCarryEncryptedTextParam', () => {
    const decoded = decodeCommand(command({ actionId: 'pesquisar_google', params: { termo: 'previsão do tempo' } }));
    assert.equal(decoded.params.termo, 'previsão do tempo');
});

test('shouldRefuseInvalidPcKey', () => {
    assertRejectedWith('invalid_key', () => command({}, 'curta'));
    assertRejectedWith('invalid_key', () => decodeCommand(command(), { pcKey: 'a'.repeat(10) }));
});

test('shouldRoundTripAckWithTextAndChoices', () => {
    const ack = protocol.encodeAck({
        deviceId: DEVICE, requestId: command().requestId, status: protocol.AckStatus.AMBIGUOUS,
        choices: ['Steam', 'Spotify'], text: 'x'.repeat(protocol.MAX_ACK_TEXT_LENGTH),
    }, PC_KEY, NOW);
    const wire = protocol.serialize(ack);
    assert.ok(!wire.includes('Steam'));
    const decoded = protocol.decodeMessage(protocol.parse(wire), { pcKey: PC_KEY, expectedType: protocol.MessageType.ACK, now: NOW });
    assert.deepEqual(decoded.choices, ['Steam', 'Spotify']);
    assert.equal(decoded.status, 'ambiguous');
});

test('shouldFitLargestAckWithMultibyteTextInMaxMessageBytes', () => {
    const ack = protocol.encodeAck({
        deviceId: 'd'.repeat(64), requestId: command().requestId, status: protocol.AckStatus.OK,
        choices: ['ç'.repeat(60), 'ç'.repeat(60), 'ç'.repeat(60)], text: '€'.repeat(protocol.MAX_ACK_TEXT_LENGTH),
    }, PC_KEY, NOW);
    assert.ok(Buffer.byteLength(protocol.serialize(ack)) <= protocol.MAX_MESSAGE_BYTES);
});

test('shouldRejectOversizedOrInvalidRawInput', () => {
    assertRejectedWith('too_large', () => protocol.parse('x'.repeat(protocol.MAX_MESSAGE_BYTES + 1)));
    assertRejectedWith('malformed', () => protocol.parse('{nope'));
});

test('shouldBuildIvyTopicsOnlyForValidDeviceId', () => {
    assert.equal(protocol.commandTopic(DEVICE), 'ivy/pc-sala-0001/cmd');
    assert.equal(protocol.ackTopic(DEVICE), 'ivy/pc-sala-0001/ack');
    assert.equal(protocol.PAIR_TOPIC_FILTER, 'ivy/pair/+');
    assertRejectedWith('invalid_device_id', () => protocol.commandTopic('../#'));
});

test('shouldProduceSameCanonicalFormRegardlessOfKeyOrder', () => {
    assert.equal(protocol.canonicalize({ b: 1, a: [2, { d: 3, c: 4 }] }), protocol.canonicalize({ a: [2, { c: 4, d: 3 }], b: 1 }));
});

// ---- Pareamento ----

const SKILL = protocol.generateSkillKeyPair();

function pairingRequest(overrides = {}, now = NOW) {
    return protocol.createPairingRequest({ code: '123456', deviceId: DEVICE, pcKey: PC_KEY, ...overrides }, SKILL.publicKey, now);
}

test('shouldOpenPairingRequestWithSkillPrivateKeyAndSpokenCode', () => {
    const { topic, message } = pairingRequest();
    assert.match(topic, /^ivy\/pair\/[0-9a-f]{32}$/);
    const wire = protocol.serialize(message);
    assert.ok(!wire.includes('123456') && !wire.includes(DEVICE) && !wire.includes(PC_KEY));
    const opened = protocol.openPairingRequest(protocol.parse(wire), { skillPrivateKey: SKILL.privateKey, code: '123456', now: NOW + 60_000 });
    assert.deepEqual(opened, { deviceId: DEVICE, pcKey: PC_KEY, expiresAt: NOW + protocol.PAIRING_CODE_TTL_MS });
});

test('shouldUseFreshRandomTopicPerPairingRequest', () => {
    assert.notEqual(pairingRequest().topic, pairingRequest().topic);
});

test('shouldRejectPairingRequestWithWrongCode', () => {
    const { message } = pairingRequest();
    assertRejectedWith('code_mismatch', () => protocol.openPairingRequest(message, { skillPrivateKey: SKILL.privateKey, code: '654321', now: NOW }));
});

test('shouldRejectExpiredPairingRequest', () => {
    const { message } = pairingRequest();
    assertRejectedWith('expired', () => protocol.openPairingRequest(message, {
        skillPrivateKey: SKILL.privateKey, code: '123456', now: NOW + protocol.PAIRING_CODE_TTL_MS + 1,
    }));
});

test('shouldRejectPairingRequestForAnotherSkillOrTampered', () => {
    const other = protocol.generateSkillKeyPair();
    const { message } = pairingRequest();
    assertRejectedWith('bad_signature', () => protocol.openPairingRequest(message, { skillPrivateKey: other.privateKey, code: '123456', now: NOW }));
    const forgedEpk = protocol.generateSkillKeyPair().publicKey;
    assertRejectedWith('bad_signature', () => protocol.openPairingRequest({ ...message, epk: forgedEpk }, { skillPrivateKey: SKILL.privateKey, code: '123456', now: NOW }));
});

test('shouldRefuseInvalidPairingCode', () => {
    assertRejectedWith('malformed', () => pairingRequest({ code: '12345' }));
    assertRejectedWith('malformed', () => pairingRequest({ code: 'abcdef' }));
});

test('shouldGenerateSixDigitCodeAndTwoDigitConfirmNumber', () => {
    assert.match(protocol.generatePairingCode(), /^\d{6}$/);
    assert.match(protocol.generateConfirmNumber(), /^\d{2}$/);
});

test('shouldCompletePairingConfirmationRoundTrip', () => {
    const confirm = protocol.createPairConfirm({ deviceId: DEVICE, number: '42' }, PC_KEY, NOW);
    assert.equal(protocol.serialize(confirm).includes('"42"'), false);
    const shown = protocol.openPairConfirm(protocol.parse(protocol.serialize(confirm)), { pcKey: PC_KEY, expectedDeviceId: DEVICE, now: NOW });
    assert.equal(shown.number, '42');
    const ok = protocol.createPairOk({ deviceId: DEVICE, requestId: shown.requestId, number: shown.number }, PC_KEY, NOW);
    const accepted = protocol.openPairOk(protocol.parse(protocol.serialize(ok)), {
        pcKey: PC_KEY, expectedNumber: '42', expectedRequestId: confirm.requestId, now: NOW,
    });
    assert.equal(accepted.deviceId, DEVICE);
});

test('shouldRejectPairOkWithWrongNumberOrRequestOrKey', () => {
    const confirm = protocol.createPairConfirm({ deviceId: DEVICE, number: '42' }, PC_KEY, NOW);
    const options = { pcKey: PC_KEY, expectedNumber: '42', expectedRequestId: confirm.requestId, now: NOW };
    const wrongNumber = protocol.createPairOk({ deviceId: DEVICE, requestId: confirm.requestId, number: '41' }, PC_KEY, NOW);
    assertRejectedWith('confirm_mismatch', () => protocol.openPairOk(wrongNumber, options));
    const wrongRequest = protocol.createPairOk({ deviceId: DEVICE, requestId: command().requestId, number: '42' }, PC_KEY, NOW);
    assertRejectedWith('confirm_mismatch', () => protocol.openPairOk(wrongRequest, options));
    const wrongKey = protocol.createPairOk({ deviceId: DEVICE, requestId: confirm.requestId, number: '42' }, OTHER_KEY, NOW);
    assertRejectedWith('bad_signature', () => protocol.openPairOk(wrongKey, options));
    assertRejectedWith('wrong_type', () => protocol.openPairOk(confirm, options));
});
