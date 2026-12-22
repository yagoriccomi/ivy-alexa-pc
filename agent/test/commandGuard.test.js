'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { protocol } = require('../src/shared');
const { createCommandGuard, createRateLimiter, createReplayGuard, REPLAY_WINDOW_MS } = require('../src/security/commandGuard');

const PC_KEY = protocol.generatePcKey();
const DEVICE_ID = 'pc-teste-1234';
const NOW = 1_800_000_000_000;

function command(pcKey = PC_KEY, ts = NOW, deviceId = DEVICE_ID) {
    return protocol.encodeCommand({ deviceId, actionId: 'abrir_netflix' }, pcKey, ts);
}

function newGuard() {
    return createCommandGuard({ pcKey: PC_KEY, deviceId: DEVICE_ID, clock: () => NOW });
}

test('shouldAcceptValidCommandOnce', () => {
    const guard = newGuard();
    const raw = protocol.serialize(command());
    const first = guard.inspect(raw);
    assert.deepEqual([first.ok, first.kind, first.command.actionId], [true, protocol.MessageType.COMMAND, 'abrir_netflix']);
    assert.deepEqual(guard.inspect(raw), { ok: false, reason: 'replayed' });
});

test('shouldAcceptPairConfirmAsSeparateKind', () => {
    const confirm = protocol.createPairConfirm({ deviceId: DEVICE_ID, number: '42' }, PC_KEY, NOW);
    const result = newGuard().inspect(protocol.serialize(confirm));
    assert.deepEqual([result.ok, result.kind, result.command.number], [true, protocol.MessageType.PAIR_CONFIRM, '42']);
});

test('shouldRejectForgedExpiredWrongDeviceAndMalformedMessages', () => {
    const guard = newGuard();
    assert.equal(guard.inspect(protocol.serialize(command(protocol.generatePcKey()))).reason, 'bad_signature');
    assert.equal(guard.inspect(protocol.serialize(command(PC_KEY, NOW - protocol.MESSAGE_TTL_MS - 1))).reason, 'expired');
    assert.equal(guard.inspect(protocol.serialize(command(PC_KEY, NOW, 'pc-outro-9999'))).reason, 'wrong_device');
    assert.equal(guard.inspect('{"type":"cmd"').reason, 'malformed');
    assert.equal(guard.inspect(Buffer.alloc(protocol.MAX_MESSAGE_BYTES + 1, 'a')).reason, 'too_large');
});

test('shouldNotRememberRequestIdOfRejectedMessage', () => {
    const guard = newGuard();
    const good = command();
    const forged = protocol.serialize({ ...good, ct: `A${good.ct.slice(1)}` });
    assert.equal(guard.inspect(forged).ok, false);
    assert.equal(guard.inspect(protocol.serialize(good)).ok, true);
});

test('shouldForgetRequestIdAfterReplayWindow', () => {
    const replayGuard = createReplayGuard();
    assert.equal(replayGuard.remember('id-1', NOW), true);
    assert.equal(replayGuard.remember('id-1', NOW + 1), false);
    assert.equal(replayGuard.remember('id-1', NOW + REPLAY_WINDOW_MS + 1), true);
});

test('shouldBoundReplayMemory', () => {
    const replayGuard = createReplayGuard({ maxEntries: 2 });
    replayGuard.remember('a', NOW);
    replayGuard.remember('b', NOW);
    replayGuard.remember('c', NOW);
    assert.equal(replayGuard.remember('c', NOW), false);
    assert.equal(replayGuard.remember('a', NOW), true);
});

test('shouldRateLimitBursts', () => {
    const limiter = createRateLimiter({ windowMs: 1000, max: 2 });
    assert.equal(limiter.allow(NOW), true);
    assert.equal(limiter.allow(NOW), true);
    assert.equal(limiter.allow(NOW), false);
    assert.equal(limiter.allow(NOW + 1001), true);
});
