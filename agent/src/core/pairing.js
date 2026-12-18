'use strict';
/*
 * Pedido de pareamento: código de 6 dígitos (vale 15 min) cifrado para a chave pública da skill e publicado
 * RETIDO. A skill o lê quando o dono fala o código; o código só aparece na tela do PC, nunca no log.
 */
const { protocol } = require('../shared');

function createPairingPublisher({ config, transport, skillPublicKey }) {
    return {
        /** @returns {Promise<string>} o código novo, para mostrar ao dono */
        async publishNewCode() {
            const code = protocol.generatePairingCode();
            const { topic, message } = protocol.createPairingRequest({ code, deviceId: config.deviceId, pcKey: config.pcKey }, skillPublicKey);
            await transport.publish(topic, protocol.serialize(message), { retain: true });
            return code;
        },
    };
}

module.exports = { createPairingPublisher };
