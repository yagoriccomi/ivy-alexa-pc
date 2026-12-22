'use strict';
/*
 * "parear 123456" e "pronto": liga a conta Alexa ao PC que mostrou o código.
 *
 * Dois turnos, porque a Alexa corta cada pedido em ~8 s e a pessoa precisa ler o número e clicar Sim:
 * 1) ParearIntent: lê os pedidos retidos em ivy/pair/+, abre o do código, manda pair_confirm com um número de
 *    2 dígitos e FALA o número, deixando o microfone aberto. A sessão guarda só o tópico do pedido, o número e o
 *    requestId (nada de pcKey: a sessão passa pela Amazon em claro).
 * 2) ProntoIntent: reabre o pedido retido (pega a pcKey de novo), espera o pair_ok (o PC o publica RETIDO depois
 *    do Sim; ver questions/T2-pair-ok-retido.md) e só então grava. Limpa os dois retidos.
 * Nunca logar código, número, userId ou pcKey.
 */
const Alexa = require('ask-sdk-core');
const protocol = require('../protocol/message');
const speech = require('../speech');
const { hashUserId } = require('./actionHandler');

const PAIR_INTENT = 'ParearIntent';
const READY_INTENT = 'ProntoIntent';
const PENDING_PAIR_ATTRIBUTE = 'pendingPair';
const PENDING_PAIR_TTL_MS = 2 * 60 * 1000;
const DEFAULT_TIMING = Object.freeze({ pairingCollectMs: 1500, pairOkTimeoutMs: 5000 });

/** "12345" (zero à esquerda perdido pelo AMAZON.NUMBER) vira "012345"; o resto é recusado. */
function normalizeCode(value) {
    const digits = String(value || '').replace(/\D/g, '');
    return digits.length > 0 && digits.length <= 6 ? digits.padStart(6, '0') : undefined;
}

function isIntent(handlerInput, name) {
    const { requestEnvelope } = handlerInput;
    return Alexa.getRequestType(requestEnvelope) === 'IntentRequest' && Alexa.getIntentName(requestEnvelope) === name;
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Retidos chegam logo após o subscribe; junta por `collectMs` e devolve o primeiro que abre com o código. */
async function findPairingRequest(transport, { skillPrivateKey, code, topic, collectMs }) {
    const found = [];
    await transport.subscribe(protocol.PAIR_TOPIC_FILTER, (raw, receivedTopic) => {
        if (topic && receivedTopic !== topic) return;
        try {
            const opened = protocol.openPairingRequest(protocol.parse(raw), { skillPrivateKey, code });
            found.push({ ...opened, topic: receivedTopic });
        } catch (error) {
            // pedido de outra pessoa, vencido ou malformado: ignora
        }
    });
    await delay(collectMs);
    return found[0];
}

function waitPairOk(transport, { deviceId, pcKey, number, requestId, timeoutMs }) {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), timeoutMs);
        transport.subscribe(protocol.ackTopic(deviceId), (raw) => {
            try {
                protocol.openPairOk(protocol.parse(raw), { pcKey, expectedNumber: number, expectedRequestId: requestId, expectedDeviceId: deviceId });
            } catch (error) {
                return;
            }
            clearTimeout(timer);
            resolve(true);
        }).catch(() => { clearTimeout(timer); resolve(false); });
    });
}

function createPairingHandlers({ loadSecrets, connectTransport, deviceRegistry, logger, clock = Date.now, timing = {} }) {
    const { pairingCollectMs, pairOkTimeoutMs } = { ...DEFAULT_TIMING, ...timing };

    async function authorized(handlerInput) {
        const secrets = await loadSecrets();
        const system = handlerInput.requestEnvelope.context.System;
        return system.application && system.application.applicationId === secrets.skillId ? secrets : undefined;
    }

    function end(handlerInput, text) {
        return handlerInput.responseBuilder.speak(text).withShouldEndSession(true).getResponse();
    }

    function takePendingPair(handlerInput) {
        const attributes = handlerInput.attributesManager.getSessionAttributes();
        const pending = attributes[PENDING_PAIR_ATTRIBUTE];
        delete attributes[PENDING_PAIR_ATTRIBUTE];
        handlerInput.attributesManager.setSessionAttributes(attributes);
        return pending && pending.expiresAt >= clock() ? pending : undefined;
    }

    const pairHandler = {
        canHandle: (handlerInput) => isIntent(handlerInput, PAIR_INTENT),
        async handle(handlerInput) {
            const secrets = await authorized(handlerInput);
            if (!secrets) return end(handlerInput, speech.FAILED);
            takePendingPair(handlerInput);
            const slot = handlerInput.requestEnvelope.request.intent.slots.codigo;
            const code = normalizeCode(slot && slot.value);
            if (!code) {
                logger.info({ event: 'pairing', result: 'bad_code' });
                return end(handlerInput, speech.PAIRING_NOT_FOUND);
            }
            const transport = await connectTransport(secrets.mqtt);
            try {
                const request = await findPairingRequest(transport, { skillPrivateKey: secrets.skillPrivateKey, code, collectMs: pairingCollectMs });
                if (!request) {
                    logger.info({ event: 'pairing', result: 'not_found' });
                    return end(handlerInput, speech.PAIRING_NOT_FOUND);
                }
                const number = protocol.generateConfirmNumber();
                const confirm = protocol.createPairConfirm({ deviceId: request.deviceId, number }, request.pcKey, clock());
                await transport.publish(protocol.commandTopic(request.deviceId), protocol.serialize(confirm));
                const attributes = handlerInput.attributesManager.getSessionAttributes();
                attributes[PENDING_PAIR_ATTRIBUTE] = { code, topic: request.topic, number, requestId: confirm.requestId, expiresAt: clock() + PENDING_PAIR_TTL_MS };
                handlerInput.attributesManager.setSessionAttributes(attributes);
                logger.info({ event: 'pairing', result: 'confirm_sent', requestId: confirm.requestId });
                const question = speech.pairingConfirm(number);
                return handlerInput.responseBuilder.speak(question).reprompt(speech.PAIRING_REPROMPT).withShouldEndSession(false).getResponse();
            } finally {
                await transport.close().catch(() => {});
            }
        },
    };

    const readyHandler = {
        canHandle: (handlerInput) => isIntent(handlerInput, READY_INTENT),
        async handle(handlerInput) {
            const secrets = await authorized(handlerInput);
            if (!secrets) return end(handlerInput, speech.FAILED);
            const pending = takePendingPair(handlerInput);
            if (!pending) return end(handlerInput, speech.PAIRING_NOT_STARTED);
            const transport = await connectTransport(secrets.mqtt);
            try {
                const request = await findPairingRequest(transport, { skillPrivateKey: secrets.skillPrivateKey, code: pending.code, topic: pending.topic, collectMs: pairingCollectMs });
                const confirmed = request && await waitPairOk(transport, { ...request, number: pending.number, requestId: pending.requestId, timeoutMs: pairOkTimeoutMs });
                if (!confirmed) {
                    logger.info({ event: 'pairing', result: 'no_confirmation', requestId: pending.requestId });
                    return end(handlerInput, speech.PAIRING_NOT_CONFIRMED);
                }
                await deviceRegistry.putDevice(hashUserId(Alexa.getUserId(handlerInput.requestEnvelope)), { deviceId: request.deviceId, pcKey: request.pcKey, pairedAt: clock() });
                await transport.publish(request.topic, '', { retain: true });
                await transport.publish(protocol.ackTopic(request.deviceId), '', { retain: true });
                logger.info({ event: 'pairing', result: 'paired', requestId: pending.requestId });
                return end(handlerInput, speech.PAIRED);
            } finally {
                await transport.close().catch(() => {});
            }
        },
    };

    return [pairHandler, readyHandler];
}

module.exports = { createPairingHandlers, normalizeCode, PAIR_INTENT, READY_INTENT };
