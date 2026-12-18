'use strict';
/*
 * Cadastro conta Alexa -> PC: devices/<sha256(userId)>.json no bucket S3 da skill.
 * Um PC por conta; parear de novo substitui. Nunca logar o conteúdo (tem a pcKey).
 */
const { DEVICE_ID_PATTERN } = require('../protocol/message');

const SHA256_HEX = /^[0-9a-f]{64}$/;
const PC_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes em base64url

function deviceObjectKey(userIdHash) {
    if (!SHA256_HEX.test(userIdHash || '')) throw new Error('invalid_user_hash');
    return `devices/${userIdHash}.json`;
}

function isValidRecord(record) {
    return Boolean(record) && DEVICE_ID_PATTERN.test(record.deviceId || '') && PC_KEY_PATTERN.test(record.pcKey || '')
        && Number.isSafeInteger(record.pairedAt);
}

/**
 * @param {{ readObject: Function, writeObject: Function, bucket: string }} deps
 */
function createDeviceRegistry({ readObject, writeObject, bucket }) {
    return {
        /** Registro { deviceId, pcKey, pairedAt } ou undefined (conta sem PC ou registro inválido). */
        async getDevice(userIdHash) {
            const text = await readObject(bucket, deviceObjectKey(userIdHash));
            if (text === undefined) return undefined;
            let record;
            try {
                record = JSON.parse(text);
            } catch (error) {
                return undefined;
            }
            return isValidRecord(record) ? { deviceId: record.deviceId, pcKey: record.pcKey, pairedAt: record.pairedAt } : undefined;
        },
        async putDevice(userIdHash, { deviceId, pcKey, pairedAt }) {
            const record = { deviceId, pcKey, pairedAt };
            if (!isValidRecord(record)) throw new Error('invalid_device_record');
            await writeObject(bucket, deviceObjectKey(userIdHash), JSON.stringify(record));
        },
    };
}

module.exports = { createDeviceRegistry, deviceObjectKey };
