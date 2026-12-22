'use strict';
/* Identidade do PC (deviceId + pcKey v3), config.json e leitura dos arquivos embutidos no pacote. */
const crypto = require('crypto');
const fs = require('fs');
const { protocol } = require('../shared');
const { TLS_MQTT_URL } = require('../config/agentConfig');

const SECRET_BYTES = 32;
const DEVICE_ID_RANDOM_BYTES = 6;

function randomSecret() {
    return crypto.randomBytes(SECRET_BYTES).toString('base64url');
}

/** @returns {{ deviceId: string, pcKey: string, pipeSecret: string }} */
function generateIdentity() {
    return {
        deviceId: `pc-${crypto.randomBytes(DEVICE_ID_RANDOM_BYTES).toString('hex')}`,
        pcKey: protocol.generatePcKey(),
        pipeSecret: randomSecret(),
    };
}

/** config.json: Claude Code desligado por padrão; broker é a senha comum do pacote. */
function buildAgentConfig(identity, broker) {
    return {
        deviceId: identity.deviceId,
        pcKey: identity.pcKey,
        pipeSecret: identity.pipeSecret,
        mqtt: { url: broker.url, username: broker.username, password: broker.password },
        claudeEnabled: false,
    };
}

function readJsonFile(filePath, label) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
        throw new Error(`${label} ausente ou inválido (${filePath}).`);
    }
}

/** broker.json do build: {url (mqtts), username, password}. */
function loadBrokerConfig(filePath) {
    const broker = readJsonFile(filePath, 'broker.json');
    const valid = broker && TLS_MQTT_URL.test(broker.url || '')
        && typeof broker.username === 'string' && broker.username && typeof broker.password === 'string' && broker.password;
    if (!valid) throw new Error(`broker.json inválido: precisa de url mqtts://, username e password (${filePath}).`);
    return { url: broker.url, username: broker.username, password: broker.password };
}

/** skill-public-key.json: {"publicKey":"<base64url X25519>"}; valida gerando um pedido descartável. */
function loadSkillPublicKey(filePath) {
    const content = readJsonFile(filePath, 'skill-public-key.json');
    const publicKey = content && content.publicKey;
    try {
        protocol.createPairingRequest({ code: '000000', deviceId: 'pc-validacao', pcKey: protocol.generatePcKey() }, publicKey);
    } catch (error) {
        throw new Error(`skill-public-key.json inválido: publicKey não é uma chave X25519 (${filePath}).`);
    }
    return publicKey;
}

module.exports = { generateIdentity, buildAgentConfig, loadBrokerConfig, loadSkillPublicKey };
