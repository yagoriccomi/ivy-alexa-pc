'use strict';
/*
 * Segredos da skill: arquivo config/secrets.json no bucket S3 que a Alexa-hosted fornece
 * (variável S3_PERSISTENCE_BUCKET). Lido uma vez por instância da Lambda e mantido em memória.
 * Nunca logar o conteúdo.
 */

const SECRETS_OBJECT_KEY = 'config/secrets.json';
const SKILL_ID_PREFIX = 'amzn1.ask.skill.';
const TLS_MQTT_URL = /^mqtts:\/\/[a-z0-9.-]+(:\d{2,5})?$/i;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const X25519_PRIVATE_KEY = /^[A-Za-z0-9_-]{43}$/; // 32 bytes em base64url (protocol.generateSkillKeyPair)

class SecretsError extends Error {
    constructor(code) {
        super(code);
        this.name = 'SecretsError';
        this.code = code;
    }
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.length > 0;
}

function validateSecrets(secrets) {
    if (!secrets || typeof secrets !== 'object') throw new SecretsError('secrets_not_object');
    if (!isNonEmptyString(secrets.skillId) || !secrets.skillId.startsWith(SKILL_ID_PREFIX)) throw new SecretsError('invalid_skill_id');
    // Cada PC tem a sua pcKey no cadastro (devices/); aqui só a chave privada que abre os pedidos de pareamento.
    if (!X25519_PRIVATE_KEY.test(secrets.skillPrivateKey || '')) throw new SecretsError('invalid_skill_private_key');
    const mqtt = secrets.mqtt || {};
    if (!TLS_MQTT_URL.test(mqtt.url || '')) throw new SecretsError('invalid_mqtt_url');
    if (!isNonEmptyString(mqtt.username) || !isNonEmptyString(mqtt.password)) throw new SecretsError('invalid_mqtt_credentials');
    // Voice ID (opcional): hashes de context.System.person.personId que podem usar o Claude Code.
    const personHashes = secrets.allowedPersonIdHashes;
    if (personHashes !== undefined && (!Array.isArray(personHashes) || !personHashes.every((hash) => SHA256_HEX.test(hash)))) {
        throw new SecretsError('invalid_person_hashes');
    }
    return Object.freeze({
        skillId: secrets.skillId,
        skillPrivateKey: secrets.skillPrivateKey,
        mqtt: Object.freeze({ url: mqtt.url, username: mqtt.username, password: mqtt.password }),
        allowedPersonIdHashes: Object.freeze(personHashes ? [...personHashes] : []),
    });
}

/**
 * @param {{ readObject: (bucket: string, key: string) => Promise<string>, bucket: string }} deps
 */
function createSecretsLoader({ readObject, bucket }) {
    let cached;
    return async function loadSecrets() {
        if (!cached) {
            cached = (async () => {
                if (!isNonEmptyString(bucket)) throw new SecretsError('missing_bucket');
                const text = await readObject(bucket, SECRETS_OBJECT_KEY);
                let parsed;
                try {
                    parsed = JSON.parse(text);
                } catch (error) {
                    throw new SecretsError('secrets_not_json');
                }
                return validateSecrets(parsed);
            })();
            // Falhou? Não guarda o erro: a próxima invocação tenta de novo.
            cached.catch(() => { cached = undefined; });
        }
        return cached;
    };
}

function isModuleNotFound(error) {
    return Boolean(error) && error.code === 'MODULE_NOT_FOUND';
}

function isMissingObject(error) {
    return Boolean(error) && (error.code === 'NoSuchKey' || error.name === 'NoSuchKey');
}

/**
 * Usa o SDK da AWS que o PRÓPRIO runtime da Lambda traz, sem declará-lo no package.json:
 * - Node 16 (Alexa-hosted hoje): aws-sdk v2 embutido;
 * - Node 18+: @aws-sdk/client-s3 (v3) embutido.
 * Declarar o v3 como dependência quebrava o deploy: o builder (yarn 1, Node 16) recusa pacotes que exigem Node 20.
 * readObject devolve undefined quando o objeto não existe (conta sem PC no cadastro).
 */
function createS3ObjectStore({ requireModule = require, region = process.env.S3_PERSISTENCE_REGION } = {}) {
    let get;
    let put;
    try {
        const AWS = requireModule('aws-sdk');
        const client = new AWS.S3({ region, signatureVersion: 'v4' });
        get = async (Bucket, Key) => (await client.getObject({ Bucket, Key }).promise()).Body.toString('utf8');
        put = async (Bucket, Key, Body) => { await client.putObject({ Bucket, Key, Body, ContentType: 'application/json' }).promise(); };
    } catch (error) {
        if (!isModuleNotFound(error)) throw error;
        const { S3Client, GetObjectCommand, PutObjectCommand } = requireModule('@aws-sdk/client-s3');
        const client = new S3Client({ region });
        get = async (Bucket, Key) => (await client.send(new GetObjectCommand({ Bucket, Key }))).Body.transformToString('utf8');
        put = async (Bucket, Key, Body) => { await client.send(new PutObjectCommand({ Bucket, Key, Body, ContentType: 'application/json' })); };
    }
    return {
        async readObject(bucket, key) {
            try {
                return await get(bucket, key);
            } catch (error) {
                if (isMissingObject(error)) return undefined;
                throw error;
            }
        },
        writeObject: put,
    };
}

function createS3ObjectReader(options) {
    return createS3ObjectStore(options).readObject;
}

module.exports = {
    SECRETS_OBJECT_KEY,
    SecretsError,
    validateSecrets,
    createSecretsLoader,
    createS3ObjectReader,
    createS3ObjectStore,
};
