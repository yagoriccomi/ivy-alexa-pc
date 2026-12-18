'use strict';
/* Transporte MQTT sobre TLS para uma única invocação da Lambda (conecta, usa, fecha). */
const crypto = require('crypto');

const CONNECT_TIMEOUT_MS = 2500;
const QOS_AT_LEAST_ONCE = 1;
const CLIENT_ID_PREFIX = 'alexa-';

/** Filtro MQTT com "+" (um nível); "#" não é usado pela skill. */
function topicMatches(filter, topic) {
    const filterParts = filter.split('/');
    const topicParts = topic.split('/');
    return filterParts.length === topicParts.length && filterParts.every((part, index) => part === '+' || part === topicParts[index]);
}

async function connectMqttTransport({ url, username, password }) {
    const mqtt = require('mqtt');
    const client = await mqtt.connectAsync(url, {
        username,
        password,
        clientId: `${CLIENT_ID_PREFIX}${crypto.randomUUID()}`,
        clean: true,
        reconnectPeriod: 0,
        connectTimeout: CONNECT_TIMEOUT_MS,
        rejectUnauthorized: true,
    });
    const handlers = [];
    client.on('message', (topic, payload) => {
        for (const { filter, onMessage } of handlers) if (topicMatches(filter, topic)) onMessage(payload, topic);
    });
    return {
        async subscribe(topic, onMessage) {
            handlers.push({ filter: topic, onMessage });
            await client.subscribeAsync(topic, { qos: QOS_AT_LEAST_ONCE });
        },
        /** retain + payload vazio apaga a mensagem retida do tópico (usado ao concluir o pareamento). */
        async publish(topic, payload, { retain = false } = {}) {
            await client.publishAsync(topic, payload, { qos: QOS_AT_LEAST_ONCE, retain });
        },
        async close() {
            await client.endAsync();
        },
    };
}

module.exports = { connectMqttTransport, topicMatches };
