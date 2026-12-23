'use strict';
/* Integração sem rede: "Alexa" falsa (protocolo v3) ↔ broker em memória ↔ núcleo do agente. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { protocol, publicCatalog } = require('../src/shared');
const { buildLocalActions } = require('../src/config/localActions');
const { createActionExecutor } = require('../src/executor/actionExecutor');
const { createCommandGuard } = require('../src/security/commandGuard');
const { createAgentCore } = require('../src/core/agentCore');

const CONFIG = { deviceId: 'pc-teste-1234', pcKey: protocol.generatePcKey() };

const localActions = buildLocalActions({ actions: [
    { id: 'desligar_em_minutos', executable: 'C:\\Windows\\System32\\shutdown.exe', args: ['/s', '/t', '{minutos*60}'], enabled: true },
    { id: 'cancelar_desligamento', executable: 'C:\\Windows\\System32\\shutdown.exe', args: ['/a'], enabled: true },
    { id: 'abrir_netflix', executable: 'C:\\Windows\\explorer.exe', args: ['https://www.netflix.com'], enabled: true },
    { id: 'reiniciar_pc', enabled: false },
    { id: 'abrir_programa', interno: true, enabled: true },
    { id: 'resposta_claude', interno: true, enabled: true },
] }, publicCatalog, { checkFileExists: false });

/** Broker em memória que registra o retain de cada publicação. */
function createMemoryBroker() {
    const subscribers = new Map();
    const published = [];
    return {
        published,
        connect: () => ({
            async subscribe(topic, onMessage) {
                if (!subscribers.has(topic)) subscribers.set(topic, new Set());
                subscribers.get(topic).add(onMessage);
            },
            async publish(topic, payload, options = {}) {
                published.push({ topic, payload: String(payload), retain: options.retain === true });
                for (const onMessage of subscribers.get(topic) || []) setImmediate(() => onMessage(Buffer.from(String(payload))));
            },
            async close() {},
        }),
    };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

async function startAgent({ paused = false, desktopResult = { ok: true }, pairingAnswer = true } = {}) {
    const broker = createMemoryBroker();
    const executed = [];
    const desktopCalls = [];
    const prompts = [];
    const pairedEvents = [];
    const logs = [];
    const logger = { info: (e) => logs.push(e), warn: (e) => logs.push(e), error: (e) => logs.push(e) };
    const execFile = (file, args, options, callback) => {
        executed.push({ file, args });
        setImmediate(() => callback(null, '', ''));
    };
    const core = createAgentCore({
        config: CONFIG,
        transport: broker.connect(),
        guard: createCommandGuard({ pcKey: CONFIG.pcKey, deviceId: CONFIG.deviceId }),
        localActions,
        executor: createActionExecutor({ execFile, logger }),
        desktopBridge: {
            execute: async (actionId, params) => { desktopCalls.push({ actionId, params }); return desktopResult; },
            askPairing: async (number) => { prompts.push(number); return pairingAnswer; },
        },
        pauseState: { isPaused: () => paused },
        onPaired: () => pairedEvents.push(true),
        logger,
    });
    await core.start();
    const alexaClient = broker.connect();
    async function send(message) {
        await alexaClient.publish(protocol.commandTopic(CONFIG.deviceId), protocol.serialize(message));
        await tick();
    }
    function acks() {
        return broker.published.filter((m) => m.topic === protocol.ackTopic(CONFIG.deviceId));
    }
    async function alexa(actionId, params = {}) {
        const command = protocol.encodeCommand({ deviceId: CONFIG.deviceId, actionId, params }, CONFIG.pcKey);
        await send(command);
        const findReply = () => acks().map((m) => protocol.decodeMessage(protocol.parse(m.payload), {
            pcKey: CONFIG.pcKey, expectedType: protocol.MessageType.ACK, expectedDeviceId: CONFIG.deviceId,
        })).find((ack) => ack.requestId === command.requestId);
        // Espera o ack (até 2 s): o tick fixo falhava com a suíte inteira rodando.
        const deadline = Date.now() + 2000;
        let reply = findReply();
        while (!reply && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 5));
            reply = findReply();
        }
        return reply;
    }
    return { broker, send, acks, alexa, executed, desktopCalls, prompts, pairedEvents, logs };
}

test('shouldExecuteShutdownEndToEndAndAckOk', async () => {
    const { alexa, executed } = await startAgent();
    assert.equal((await alexa('desligar_em_minutos', { minutos: 15 })).status, protocol.AckStatus.OK);
    assert.deepEqual(executed, [{ file: 'C:\\Windows\\System32\\shutdown.exe', args: ['/s', '/t', '900'] }]);
});

test('shouldRouteScreenActionsToDesktopSession', async () => {
    const { alexa, executed, desktopCalls } = await startAgent();
    assert.equal((await alexa('abrir_netflix')).status, protocol.AckStatus.OK);
    assert.deepEqual(desktopCalls, [{ actionId: 'abrir_netflix', params: {} }]);
    assert.equal(executed.length, 0);
});

test('shouldAckFailureWhenDesktopSessionIsAbsent', async () => {
    const { alexa } = await startAgent({ desktopResult: { ok: false, reason: 'no_desktop_session' } });
    assert.equal((await alexa('abrir_netflix')).status, protocol.AckStatus.ERROR);
});

test('shouldRefuseEverythingWhilePaused', async () => {
    const { alexa, executed } = await startAgent({ paused: true });
    assert.equal((await alexa('cancelar_desligamento')).status, protocol.AckStatus.ERROR);
    assert.equal(executed.length, 0);
});

test('shouldAckFailureForDisabledOrUnconfiguredAction', async () => {
    const { alexa } = await startAgent();
    assert.equal((await alexa('reiniciar_pc')).status, protocol.AckStatus.ERROR);
    assert.equal((await alexa('backup_documentos')).status, protocol.AckStatus.ERROR);
});

test('shouldIgnoreForgedCommandWithoutAnyAck', async () => {
    const { send, acks, executed, logs } = await startAgent();
    await send(protocol.encodeCommand({ deviceId: CONFIG.deviceId, actionId: 'cancelar_desligamento' }, protocol.generatePcKey()));
    assert.equal(executed.length, 0);
    assert.equal(acks().length, 0);
    assert.equal(logs.find((e) => e.event === 'command_rejected').reason, 'bad_signature');
});

test('shouldExecuteReplayedCommandOnlyOnce', async () => {
    const { send, executed } = await startAgent();
    const command = protocol.encodeCommand({ deviceId: CONFIG.deviceId, actionId: 'cancelar_desligamento' }, CONFIG.pcKey);
    await send(command);
    await send(command);
    assert.equal(executed.length, 1);
});

test('shouldRejectSignedCommandWithOutOfRangeParam', async () => {
    const { alexa, executed } = await startAgent();
    assert.equal((await alexa('desligar_em_minutos', { minutos: 999 })).status, protocol.AckStatus.ERROR);
    assert.equal(executed.length, 0);
});

test('shouldCarryProgramChoicesFromDesktopToAlexa', async () => {
    const desktopResult = { ok: false, status: 'ambiguous', choices: ['Cloudflare WARP', 'Cloudflare One'] };
    const { alexa } = await startAgent({ desktopResult });
    const reply = await alexa('abrir_programa', { programa: 'cloudflare', verbo: 'abrir', exato: 0 });
    assert.deepEqual([reply.status, reply.choices], ['ambiguous', ['Cloudflare WARP', 'Cloudflare One']]);
});

test('shouldCarryClaudeSummaryInSignedAck', async () => {
    const { alexa } = await startAgent({ desktopResult: { ok: true, text: 'A capital é Canberra.' } });
    assert.equal((await alexa('resposta_claude')).text, 'A capital é Canberra.');
});

test('shouldPublishRetainedPairOkOnlyWhenUserSaysYes', async () => {
    const { send, acks, prompts, pairedEvents } = await startAgent({ pairingAnswer: true });
    const confirm = protocol.createPairConfirm({ deviceId: CONFIG.deviceId, number: '42' }, CONFIG.pcKey);
    await send(confirm);
    assert.deepEqual(prompts, ['42']);
    const [ok] = acks();
    assert.equal(ok.retain, true);
    const opened = protocol.openPairOk(protocol.parse(ok.payload), {
        pcKey: CONFIG.pcKey, expectedNumber: '42', expectedRequestId: confirm.requestId, expectedDeviceId: CONFIG.deviceId,
    });
    assert.equal(opened.number, '42');
    assert.equal(pairedEvents.length, 1);
});

test('shouldNotPublishPairOkWhenUserSaysNo', async () => {
    const { send, acks, prompts, pairedEvents } = await startAgent({ pairingAnswer: false });
    await send(protocol.createPairConfirm({ deviceId: CONFIG.deviceId, number: '07' }, CONFIG.pcKey));
    assert.deepEqual(prompts, ['07']);
    assert.equal(acks().length, 0);
    assert.equal(pairedEvents.length, 0);
});
