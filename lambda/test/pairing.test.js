'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../protocol/message');
const { createSkill } = require('../index');
const { hashUserId } = require('../handlers/actionHandler');
const { createMemoryBroker } = require('./support/memoryBroker');

const SKILL_ID = 'amzn1.ask.skill.11111111-2222-3333-4444-555555555555';
const USER_ID = 'amzn1.ask.account.AMIGO';
const KEYS = protocol.generateSkillKeyPair();
const SECRETS = Object.freeze({
    skillId: SKILL_ID,
    skillPrivateKey: KEYS.privateKey,
    mqtt: { url: 'mqtts://broker.test:8883', username: 'u', password: 'p' },
    allowedPersonIdHashes: [],
});
const FAST = { pairingCollectMs: 30, pairOkTimeoutMs: 80 };

function intentRequest(name, slots = {}, attributes) {
    return {
        version: '1.0',
        session: { new: !attributes, sessionId: 's', application: { applicationId: SKILL_ID }, user: { userId: USER_ID }, attributes },
        context: { System: { application: { applicationId: SKILL_ID }, user: { userId: USER_ID }, device: { deviceId: 'eco' } } },
        request: { requestId: 'r', timestamp: new Date().toISOString(), locale: 'pt-BR', type: 'IntentRequest',
            intent: { name, confirmationStatus: 'NONE', slots } },
    };
}
const pairIntent = (code) => intentRequest('ParearIntent', { codigo: { name: 'codigo', value: code } });
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const speechOf = (response) => response.response.outputSpeech.ssml.replace(/<\/?speak>/g, '');

function memoryRegistry(initial) {
    const devices = new Map(initial ? [[hashUserId(USER_ID), initial]] : []);
    return { devices, getDevice: async (hash) => devices.get(hash), putDevice: async (hash, record) => { devices.set(hash, record); } };
}

/** PC falso: publica o pedido retido e, ao receber pair_confirm, responde pair_ok (retido) com `replyNumber`. */
async function startPc(broker, { code = '123456', deviceId = 'pc-amigo-1234', replyNumber, reply = true } = {}) {
    const pcKey = protocol.generatePcKey();
    const request = protocol.createPairingRequest({ code, deviceId, pcKey }, KEYS.publicKey);
    const pc = broker.connect();
    await pc.publish(request.topic, protocol.serialize(request.message), { retain: true });
    const seen = [];
    await pc.subscribe(protocol.commandTopic(deviceId), async (raw) => {
        const confirm = protocol.openPairConfirm(protocol.parse(raw), { pcKey, expectedDeviceId: deviceId });
        seen.push(confirm.number);
        if (!reply) return;
        const ok = protocol.createPairOk({ deviceId, requestId: confirm.requestId, number: replyNumber || confirm.number }, pcKey);
        await pc.publish(protocol.ackTopic(deviceId), protocol.serialize(ok), { retain: true });
    });
    return { pcKey, deviceId, topic: request.topic, seen };
}

function build({ registry = memoryRegistry() } = {}) {
    const broker = createMemoryBroker();
    const logs = [];
    const log = { info: (f) => logs.push(f), error: (f) => logs.push(f) };
    const skill = createSkill({ loadSecrets: async () => SECRETS, connectTransport: async () => broker.connect(), deviceRegistry: registry, log, timing: FAST }).create();
    return { skill, broker, registry, logs };
}

test('shouldExplainHowToPairWhenAccountHasNoPc', async () => {
    const { skill, broker } = build();
    const response = await skill.invoke(intentRequest('ExecutarRotinaIntent', { rotina: { name: 'rotina', value: 'bloquear a tela', resolutions: { resolutionsPerAuthority: [
        { authority: 'a', status: { code: 'ER_SUCCESS_MATCH' }, values: [{ value: { name: 'bloquear a tela', id: 'bloquear_tela' } }] }] } } }));
    assert.match(speechOf(response), /parear/);
    assert.equal(broker.published.length, 0);
});

test('shouldPairAfterConfirmationAndClearRetained', async () => {
    const { skill, broker, registry, logs } = build();
    const pc = await startPc(broker);
    const first = await skill.invoke(pairIntent('123456'));
    await tick();
    assert.equal(pc.seen.length, 1);
    assert.ok(speechOf(first).includes(`número ${pc.seen[0].split('').join(' ')}`));
    assert.equal(first.response.shouldEndSession, false);
    assert.ok(!JSON.stringify(first.sessionAttributes).includes(pc.pcKey), 'pcKey não vai para a sessão');
    const done = await skill.invoke(intentRequest('ProntoIntent', {}, first.sessionAttributes));
    assert.equal(speechOf(done), 'Pronto, seu computador está pareado.');
    assert.deepEqual({ ...registry.devices.get(hashUserId(USER_ID)), pairedAt: 0 }, { deviceId: pc.deviceId, pcKey: pc.pcKey, pairedAt: 0 });
    assert.equal(broker.retained.has(pc.topic), false, 'pedido retido apagado');
    assert.equal(broker.retained.has(protocol.ackTopic(pc.deviceId)), false, 'pair_ok retido apagado');
    const text = JSON.stringify(logs);
    for (const secret of [USER_ID, hashUserId(USER_ID), '123456', pc.pcKey, `"${pc.seen[0]}"`]) assert.ok(!text.includes(secret), `log vazou ${secret}`);
});

test('shouldSayNotFoundForWrongCode', async () => {
    const { skill, broker, registry } = build();
    const pc = await startPc(broker);
    const response = await skill.invoke(pairIntent('654321'));
    assert.match(speechOf(response), /Não encontrei/);
    assert.equal(pc.seen.length, 0);
    assert.equal(registry.devices.size, 0);
});

test('shouldNotSaveWithoutPairOk', async () => {
    const { skill, broker, registry } = build();
    await startPc(broker, { reply: false });
    const first = await skill.invoke(pairIntent('123456'));
    const done = await skill.invoke(intentRequest('ProntoIntent', {}, first.sessionAttributes));
    assert.match(speechOf(done), /Não recebi a confirmação/);
    assert.equal(registry.devices.size, 0);
});

test('shouldNotSaveWhenPairOkHasWrongNumber', async () => {
    const { skill, broker, registry } = build();
    const pc = await startPc(broker, { replyNumber: '00' });
    const first = await skill.invoke(pairIntent('123456'));
    await tick();
    if (pc.seen[0] === '00') return; // 1 em 100: o número sorteado coincide com o errado
    const done = await skill.invoke(intentRequest('ProntoIntent', {}, first.sessionAttributes));
    assert.match(speechOf(done), /Não recebi a confirmação/);
    assert.equal(registry.devices.size, 0);
});

test('shouldReplacePreviousPcAndSendCommandsToNewOne', async () => {
    const registry = memoryRegistry({ deviceId: 'pc-velho-1234', pcKey: protocol.generatePcKey(), pairedAt: 1 });
    const { skill, broker } = build({ registry });
    const pc = await startPc(broker, { deviceId: 'pc-novo-5678' });
    const first = await skill.invoke(pairIntent('123456'));
    await skill.invoke(intentRequest('ProntoIntent', {}, first.sessionAttributes));
    assert.equal(registry.devices.get(hashUserId(USER_ID)).deviceId, 'pc-novo-5678');
    assert.equal(registry.devices.get(hashUserId(USER_ID)).pcKey, pc.pcKey);
});

test('shouldPadSpokenCodeWithLeadingZeros', async () => {
    const { skill, broker } = build();
    const pc = await startPc(broker, { code: '012345' });
    await skill.invoke(pairIntent('12345'));
    await tick();
    assert.equal(pc.seen.length, 1);
});
