'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../protocol/message');
const { sendCommand, DeliveryResult } = require('../messaging/commandBus');
const { createMemoryBroker } = require('./support/memoryBroker');

const DEVICE = { deviceId: 'pc-teste-1234', pcKey: protocol.generatePcKey() };
const SHORT_TIMEOUT_MS = 50;

/** Agente falso: responde a todo cmd válido com o status pedido. */
async function startFakeAgent(broker, { status, pcKey = DEVICE.pcKey, requestIdOverride } = {}) {
    const agent = broker.connect();
    await agent.subscribe(protocol.commandTopic(DEVICE.deviceId), async (raw) => {
        const command = protocol.decodeMessage(protocol.parse(raw), { pcKey: DEVICE.pcKey, expectedType: protocol.MessageType.COMMAND, expectedDeviceId: DEVICE.deviceId });
        const ack = protocol.encodeAck({ deviceId: DEVICE.deviceId, requestId: requestIdOverride || command.requestId, status }, pcKey);
        await agent.publish(protocol.ackTopic(DEVICE.deviceId), protocol.serialize(ack));
    });
}

test('shouldReturnDoneWhenAgentAcksOk', async () => {
    const broker = createMemoryBroker();
    await startFakeAgent(broker, { status: 'ok' });
    const { result } = await sendCommand({ transport: broker.connect(), device: DEVICE, actionId: 'abrir_netflix' });
    assert.equal(result, DeliveryResult.DONE);
});

test('shouldReturnFailedWhenAgentAcksError', async () => {
    const broker = createMemoryBroker();
    await startFakeAgent(broker, { status: 'error' });
    const { result } = await sendCommand({ transport: broker.connect(), device: DEVICE, actionId: 'abrir_netflix' });
    assert.equal(result, DeliveryResult.FAILED);
});

test('shouldReturnNoAnswerWhenNobodyListens', async () => {
    const broker = createMemoryBroker();
    const { result } = await sendCommand({ transport: broker.connect(), device: DEVICE, actionId: 'abrir_netflix', timeoutMs: SHORT_TIMEOUT_MS });
    assert.equal(result, DeliveryResult.NO_ANSWER);
});

test('shouldIgnoreAckSealedWithAnotherPcKey', async () => {
    const broker = createMemoryBroker();
    await startFakeAgent(broker, { status: 'ok', pcKey: protocol.generatePcKey() });
    const { result } = await sendCommand({ transport: broker.connect(), device: DEVICE, actionId: 'abrir_netflix', timeoutMs: SHORT_TIMEOUT_MS });
    assert.equal(result, DeliveryResult.NO_ANSWER);
});

test('shouldIgnoreAckForAnotherRequest', async () => {
    const broker = createMemoryBroker();
    await startFakeAgent(broker, { status: 'ok', requestIdOverride: '11111111-1111-4111-8111-111111111111' });
    const { result } = await sendCommand({ transport: broker.connect(), device: DEVICE, actionId: 'abrir_netflix', timeoutMs: SHORT_TIMEOUT_MS });
    assert.equal(result, DeliveryResult.NO_ANSWER);
});

test('shouldPublishOnlyProtocolFieldsWithoutPersonalData', async () => {
    const broker = createMemoryBroker();
    await sendCommand({ transport: broker.connect(), device: DEVICE, actionId: 'desligar_em_minutos', params: { minutos: 30 }, timeoutMs: SHORT_TIMEOUT_MS });
    const [{ topic, payload }] = broker.published;
    assert.equal(topic, 'ivy/pc-teste-1234/cmd');
    assert.ok(!payload.includes('desligar_em_minutos'), 'actionId e params vão cifrados');
    assert.equal(JSON.parse(payload).v, 3);
});

test('shouldIgnoreAckFromAnotherDevice', async () => {
    const broker = createMemoryBroker();
    const agent = broker.connect();
    await agent.subscribe(protocol.commandTopic(DEVICE.deviceId), async (raw) => {
        const command = protocol.decodeMessage(protocol.parse(raw), { pcKey: DEVICE.pcKey, expectedType: protocol.MessageType.COMMAND });
        const ack = protocol.encodeAck({ deviceId: 'pc-outro-9999', requestId: command.requestId, status: 'ok' }, DEVICE.pcKey);
        await agent.publish(protocol.ackTopic(DEVICE.deviceId), protocol.serialize(ack));
    });
    const { result } = await sendCommand({ transport: broker.connect(), device: DEVICE, actionId: 'abrir_netflix', timeoutMs: SHORT_TIMEOUT_MS });
    assert.equal(result, DeliveryResult.NO_ANSWER);
});
