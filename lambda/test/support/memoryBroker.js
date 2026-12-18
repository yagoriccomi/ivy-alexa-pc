'use strict';
/* Broker em memória com a mesma interface do transporte MQTT, para testes sem rede (retained e filtro "+"). */
const { topicMatches } = require('../../messaging/mqttTransport');

function createMemoryBroker() {
    const subscribers = [];
    const published = [];
    const retained = new Map();

    function deliver(onMessage, topic, payload) {
        setImmediate(() => onMessage(Buffer.from(payload), topic));
    }

    function connect() {
        return {
            async subscribe(filter, onMessage) {
                subscribers.push({ filter, onMessage });
                for (const [topic, payload] of retained) if (topicMatches(filter, topic)) deliver(onMessage, topic, payload);
            },
            async publish(topic, payload, { retain = false } = {}) {
                const text = String(payload);
                published.push({ topic, payload: text, retain });
                if (retain) {
                    if (text === '') retained.delete(topic);
                    else retained.set(topic, text);
                }
                if (text === '') return;
                for (const { filter, onMessage } of subscribers) if (topicMatches(filter, topic)) deliver(onMessage, topic, text);
            },
            async close() {},
        };
    }

    return { connect, published, retained };
}

module.exports = { createMemoryBroker };
