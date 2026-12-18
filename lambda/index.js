'use strict';
/* Ponto de entrada da skill: só monta as dependências e a cadeia de handlers. */
const Alexa = require('ask-sdk-core');
const { catalog } = require('./domain/catalog');
const { createSecretsLoader, createS3ObjectStore } = require('./config/secretsLoader');
const { createDeviceRegistry } = require('./devices/deviceRegistry');
const { connectMqttTransport } = require('./messaging/mqttTransport');
const { createActionHandlers } = require('./handlers/actionHandler');
const { createPairingHandlers } = require('./handlers/pairingHandler');
const builtIn = require('./handlers/builtInHandlers');

const USER_AGENT = 'ivy/1.0';

/** Log estruturado de uma linha. Só recebe campos sem dados pessoais (actionId, requestId, códigos). */
const logger = Object.freeze({
    info: (fields) => console.log(JSON.stringify({ level: 'info', ...fields })),
    error: (fields) => console.error(JSON.stringify({ level: 'error', ...fields })),
});

function createSkill({ loadSecrets, connectTransport, deviceRegistry, log = logger, timing }) {
    return Alexa.SkillBuilders.custom()
        .addRequestHandlers(
            builtIn.LaunchRequestHandler,
            ...createPairingHandlers({ loadSecrets, connectTransport, deviceRegistry, logger: log, timing }),
            ...createActionHandlers({ catalog, loadSecrets, connectTransport, deviceRegistry, logger: log }),
            builtIn.HelpIntentHandler,
            builtIn.CancelAndStopIntentHandler,
            builtIn.SessionEndedRequestHandler,
            builtIn.UnknownIntentHandler)
        .addErrorHandlers(builtIn.createErrorHandler(log))
        .withCustomUserAgent(USER_AGENT);
}

let productionSkill;

exports.createSkill = createSkill;
// Handler assíncrono (sem callback): compatível com os runtimes Node atuais da Lambda.
exports.handler = async (event, context) => {
    if (!productionSkill) {
        const store = createS3ObjectStore();
        const bucket = process.env.S3_PERSISTENCE_BUCKET;
        const loadSecrets = createSecretsLoader({ readObject: store.readObject, bucket });
        const deviceRegistry = createDeviceRegistry({ ...store, bucket });
        productionSkill = createSkill({ loadSecrets, connectTransport: connectMqttTransport, deviceRegistry }).create();
    }
    return productionSkill.invoke(event, context);
};
