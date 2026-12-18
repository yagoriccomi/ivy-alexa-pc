'use strict';
/*
 * Protocolo de mensagens entre a skill e o agente.
 * Fonte única: o agente importa este arquivo (agent/src/shared.js) e o esbuild o embute no pacote.
 *
 * v3: o broker é compartilhado por todos os PCs (uma senha comum), então todo conteúdo vai CIFRADO
 * com a chave daquele PC (pcKey, 32 bytes). Envelope:
 *   { v, type, deviceId, requestId, issuedAt, expiresAt, iv, ct }
 * Cabeçalho em claro (o mínimo para rotear e descartar cedo); payload (actionId, params, status, choices,
 * text, number) em AES-256-GCM. O AAD do GCM é o JSON canônico do cabeçalho: mexer em qualquer campo,
 * no iv ou no ct derruba a tag. AEAD dispensa um HMAC à parte (a tag de 128 bits já autentica tudo);
 * a chave do GCM sai de HKDF(pcKey) com rótulo próprio, para a pcKey nunca ser usada crua.
 *
 * Pareamento: o PC cifra {code, deviceId, pcKey, expiresAt} para a chave pública X25519 da skill
 * (X25519 efêmero + HKDF + AES-GCM, estilo ECIES) e publica retained em ivy/pair/<16 bytes hex aleatórios>.
 * A skill lê ivy/pair/+, decifra cada pedido e escolhe o que tem o código falado. Depois manda
 * pair_confirm (número de 2 dígitos, cifrado com a pcKey recebida) e só grava ao receber pair_ok com o
 * mesmo número e o mesmo requestId.
 *
 * Textos nunca viram comando: só entram em argumentos montados por código fixo do agente.
 * Anti-replay é do chamador: guarda os requestIds já vistos (o requestId é autenticado aqui).
 */
const crypto = require('crypto');

const PROTOCOL_VERSION = 3;
const MESSAGE_TTL_MS = 30 * 1000;
const MAX_CLOCK_SKEW_MS = 30 * 1000;
const PAIRING_CODE_TTL_MS = 15 * 60 * 1000;
// Pior ack: 600 chars de texto (até 3 bytes UTF-8 cada) + 3 opções; em base64 cresce 4/3. ~3,3 KB; 8 KB dá folga.
const MAX_MESSAGE_BYTES = 8192;
const MIN_SECRET_LENGTH = 32;
const PC_KEY_BYTES = 32;
const TOPIC_PREFIX = 'ivy';
const PAIR_TOPIC_FILTER = `${TOPIC_PREFIX}/pair/+`;

const MessageType = Object.freeze({
    COMMAND: 'cmd',
    ACK: 'ack',
    PAIR_REQUEST: 'pair_req',
    PAIR_CONFIRM: 'pair_confirm',
    PAIR_OK: 'pair_ok',
});
/**
 * ambiguous/not_found: o PC achou vários programas parecidos ou nenhum; "choices" traz até 3 nomes para a Alexa falar.
 * pending: o Claude ainda está respondendo. pin_required/locked: a trava do Claude Code pede o PIN ou está bloqueada.
 * chat_choice: passaram 3 h desde a última ordem; perguntar se continua o chat anterior ou começa um novo.
 * "text" (opcional): resumo curto para a Alexa ler (resposta do Claude).
 */
const AckStatus = Object.freeze({
    OK: 'ok',
    ERROR: 'error',
    AMBIGUOUS: 'ambiguous',
    NOT_FOUND: 'not_found',
    PENDING: 'pending',
    PIN_REQUIRED: 'pin_required',
    LOCKED: 'locked',
    CHAT_CHOICE: 'chat_choice',
});
const MAX_ACK_TEXT_LENGTH = 600;
const MAX_ACK_CHOICES = 3;
const MAX_CHOICE_LENGTH = 60;

const ACTION_ID_PATTERN = /^[a-z0-9_]{1,64}$/;
const PARAM_NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
const DEVICE_ID_PATTERN = /^[a-z0-9-]{8,64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const PAIRING_CODE_PATTERN = /^\d{6}$/;
const CONFIRM_NUMBER_PATTERN = /^\d{2}$/;
const MAX_PARAMS = 8;
const MAX_TEXT_PARAM_LENGTH = 200;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const X25519_KEY_BYTES = 32;

class ProtocolError extends Error {
    constructor(code) {
        super(code);
        this.name = 'ProtocolError';
        this.code = code;
    }
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

/** JSON determinístico (chaves ordenadas): o AAD não pode depender da ordem dos campos. */
function canonicalize(value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
        return JSON.stringify(value);
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new ProtocolError('malformed');
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map(canonicalize).join(',')}]`;
    }
    if (isPlainObject(value)) {
        const keys = Object.keys(value).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
    }
    throw new ProtocolError('malformed');
}

// ---- validação de payload ----

function isValidTextParam(value) {
    return typeof value === 'string'
        && value.length > 0
        && value.length <= MAX_TEXT_PARAM_LENGTH
        && !CONTROL_CHARACTERS.test(value);
}

function isValidParams(params) {
    if (!isPlainObject(params)) return false;
    const entries = Object.entries(params);
    if (entries.length > MAX_PARAMS) return false;
    return entries.every(([name, value]) => PARAM_NAME_PATTERN.test(name) && (Number.isSafeInteger(value) || isValidTextParam(value)));
}

function isValidAckText(text) {
    if (text === undefined) return true;
    return typeof text === 'string' && text.length > 0 && text.length <= MAX_ACK_TEXT_LENGTH && !CONTROL_CHARACTERS.test(text);
}

function isValidChoices(choices) {
    if (choices === undefined) return true;
    return Array.isArray(choices)
        && choices.length <= MAX_ACK_CHOICES
        && choices.every((choice) => isValidTextParam(choice) && choice.length <= MAX_CHOICE_LENGTH);
}

const PAYLOAD_VALIDATORS = {
    [MessageType.COMMAND]: (p) => ACTION_ID_PATTERN.test(p.actionId || '') && isValidParams(p.params),
    [MessageType.ACK]: (p) => Object.values(AckStatus).includes(p.status) && isValidChoices(p.choices) && isValidAckText(p.text),
    [MessageType.PAIR_CONFIRM]: (p) => CONFIRM_NUMBER_PATTERN.test(p.number || ''),
    [MessageType.PAIR_OK]: (p) => CONFIRM_NUMBER_PATTERN.test(p.number || ''),
};

function assertPayload(type, payload) {
    if (!isPlainObject(payload) || !PAYLOAD_VALIDATORS[type](payload)) throw new ProtocolError('malformed');
}

// ---- chaves e AEAD ----

function assertDeviceId(deviceId) {
    if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) throw new ProtocolError('invalid_device_id');
}

function decodeBase64url(value, expectedBytes, code) {
    if (typeof value !== 'string' || !BASE64URL_PATTERN.test(value)) throw new ProtocolError(code);
    const bytes = Buffer.from(value, 'base64url');
    if (expectedBytes !== undefined && bytes.length !== expectedBytes) throw new ProtocolError(code);
    return bytes;
}

function generatePcKey() {
    return crypto.randomBytes(PC_KEY_BYTES).toString('base64url');
}

function deriveKey(secret, salt, label) {
    return Buffer.from(crypto.hkdfSync('sha256', secret, salt, `ivy-v3 ${label}`, 32));
}

function messageKey(pcKey) {
    return deriveKey(decodeBase64url(pcKey, PC_KEY_BYTES, 'invalid_key'), Buffer.alloc(0), 'message');
}

function seal(key, aad, payload) {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([cipher.update(canonicalize(payload), 'utf8'), cipher.final(), cipher.getAuthTag()]);
    return { iv: iv.toString('base64url'), ct: ct.toString('base64url') };
}

/** Falha de tag, de iv ou de JSON vira bad_signature: quem não tem a chave não distingue os casos. */
function open(key, aad, ivText, ctText) {
    const iv = decodeBase64url(ivText, IV_BYTES, 'malformed');
    const sealed = decodeBase64url(ctText, undefined, 'malformed');
    if (sealed.length <= TAG_BYTES) throw new ProtocolError('malformed');
    try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(Buffer.from(aad, 'utf8'));
        decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
        const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]);
        return JSON.parse(plain.toString('utf8'));
    } catch (error) {
        throw new ProtocolError('bad_signature');
    }
}

// ---- envelope cmd / ack / pair_confirm / pair_ok ----

const HEADER_FIELDS = ['v', 'type', 'deviceId', 'requestId', 'issuedAt', 'expiresAt'];

function pickHeader(message) {
    const header = {};
    for (const field of HEADER_FIELDS) header[field] = message[field];
    return header;
}

function encodeEnvelope(type, { deviceId, requestId = crypto.randomUUID() }, payload, pcKey, now) {
    assertDeviceId(deviceId);
    if (!UUID_PATTERN.test(requestId || '')) throw new ProtocolError('malformed');
    assertPayload(type, payload);
    const key = messageKey(pcKey);
    const header = { v: PROTOCOL_VERSION, type, deviceId, requestId, issuedAt: now, expiresAt: now + MESSAGE_TTL_MS };
    return { ...header, ...seal(key, canonicalize(header), payload) };
}

function encodeCommand({ deviceId, actionId, params = {} }, pcKey, now = Date.now()) {
    return encodeEnvelope(MessageType.COMMAND, { deviceId }, { actionId, params }, pcKey, now);
}

function encodeAck({ deviceId, requestId, status, choices, text }, pcKey, now = Date.now()) {
    const payload = { status };
    if (choices !== undefined) payload.choices = choices;
    if (text !== undefined) payload.text = text;
    return encodeEnvelope(MessageType.ACK, { deviceId, requestId }, payload, pcKey, now);
}

/**
 * Valida versão, tipo, destino, autenticidade (tag GCM) e janela de tempo; devolve cabeçalho + payload.
 * Lança ProtocolError com `code`:
 * malformed | unsupported_version | wrong_type | wrong_device | invalid_key | bad_signature | expired | from_future
 */
function decodeMessage(message, { pcKey, expectedType, expectedDeviceId, now = Date.now() }) {
    if (!isPlainObject(message)) throw new ProtocolError('malformed');
    if (message.v !== PROTOCOL_VERSION) throw new ProtocolError('unsupported_version');
    if (message.type !== expectedType || !PAYLOAD_VALIDATORS[expectedType]) throw new ProtocolError('wrong_type');
    if (!DEVICE_ID_PATTERN.test(message.deviceId || '') || !UUID_PATTERN.test(message.requestId || '')
        || !Number.isSafeInteger(message.issuedAt) || !Number.isSafeInteger(message.expiresAt)
        || message.expiresAt <= message.issuedAt || message.expiresAt - message.issuedAt > MESSAGE_TTL_MS) {
        throw new ProtocolError('malformed');
    }
    if (expectedDeviceId !== undefined && message.deviceId !== expectedDeviceId) throw new ProtocolError('wrong_device');
    const header = pickHeader(message);
    const payload = open(messageKey(pcKey), canonicalize(header), message.iv, message.ct);
    assertPayload(expectedType, payload);
    if (now > message.expiresAt || now - message.issuedAt > MESSAGE_TTL_MS) throw new ProtocolError('expired');
    if (message.issuedAt - now > MAX_CLOCK_SKEW_MS) throw new ProtocolError('from_future');
    return { ...header, ...payload };
}

// ---- pareamento ----

function randomDigits(count) {
    return String(crypto.randomInt(0, 10 ** count)).padStart(count, '0');
}

function generatePairingCode() {
    return randomDigits(6);
}

function generateConfirmNumber() {
    return randomDigits(2);
}

function x25519PublicKey(text) {
    decodeBase64url(text, X25519_KEY_BYTES, 'invalid_key');
    return crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: text }, format: 'jwk' });
}

function exportX25519(keyPair) {
    const jwk = keyPair.privateKey.export({ format: 'jwk' });
    return { publicKey: jwk.x, privateKey: jwk.d };
}

/** Par X25519 da skill: publicKey (base64url, versionável) e privateKey (base64url, só no secrets.json). */
function generateSkillKeyPair() {
    return exportX25519(crypto.generateKeyPairSync('x25519'));
}

function skillPrivateKeyObject(privateKey) {
    const raw = decodeBase64url(privateKey, X25519_KEY_BYTES, 'invalid_key');
    // PKCS#8 de X25519 = prefixo fixo + 32 bytes: dispensa saber a pública para importar.
    const der = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), raw]);
    const key = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    return { key, publicKey: crypto.createPublicKey(key).export({ format: 'jwk' }).x };
}

function pairingKey(sharedSecret, ephemeralPublic, skillPublic) {
    return deriveKey(sharedSecret, Buffer.from(`${ephemeralPublic}.${skillPublic}`, 'utf8'), 'pair');
}

/**
 * Lado do PC. Devolve { topic, message }: publicar `message` RETAINED em `topic`.
 * Quem vê o broker não descobre code, deviceId nem pcKey (só a skill decifra).
 */
function createPairingRequest({ code, deviceId, pcKey }, skillPublicKey, now = Date.now()) {
    if (!PAIRING_CODE_PATTERN.test(code || '')) throw new ProtocolError('malformed');
    assertDeviceId(deviceId);
    decodeBase64url(pcKey, PC_KEY_BYTES, 'invalid_key');
    const ephemeral = crypto.generateKeyPairSync('x25519');
    const epk = exportX25519(ephemeral).publicKey;
    const shared = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: x25519PublicKey(skillPublicKey) });
    const header = { v: PROTOCOL_VERSION, type: MessageType.PAIR_REQUEST, epk };
    const sealed = seal(pairingKey(shared, epk, skillPublicKey), canonicalize(header), { code, deviceId, pcKey, expiresAt: now + PAIRING_CODE_TTL_MS });
    return { topic: `${TOPIC_PREFIX}/pair/${crypto.randomBytes(16).toString('hex')}`, message: { ...header, ...sealed } };
}

/**
 * Lado da skill: decifra um pedido retained e confere o código falado.
 * Lança: malformed | unsupported_version | wrong_type | invalid_key | bad_signature | code_mismatch | expired
 */
function openPairingRequest(message, { skillPrivateKey, code, now = Date.now() }) {
    if (!isPlainObject(message)) throw new ProtocolError('malformed');
    if (message.v !== PROTOCOL_VERSION) throw new ProtocolError('unsupported_version');
    if (message.type !== MessageType.PAIR_REQUEST) throw new ProtocolError('wrong_type');
    if (!PAIRING_CODE_PATTERN.test(code || '')) throw new ProtocolError('malformed');
    const header = { v: message.v, type: message.type, epk: message.epk };
    let epkKey;
    try {
        epkKey = x25519PublicKey(message.epk);
    } catch (error) {
        throw new ProtocolError('malformed');
    }
    const skill = skillPrivateKeyObject(skillPrivateKey);
    const shared = crypto.diffieHellman({ privateKey: skill.key, publicKey: epkKey });
    const payload = open(pairingKey(shared, message.epk, skill.publicKey), canonicalize(header), message.iv, message.ct);
    if (!isPlainObject(payload) || !PAIRING_CODE_PATTERN.test(payload.code || '') || !DEVICE_ID_PATTERN.test(payload.deviceId || '')
        || !Number.isSafeInteger(payload.expiresAt)) {
        throw new ProtocolError('malformed');
    }
    decodeBase64url(payload.pcKey, PC_KEY_BYTES, 'malformed');
    if (!crypto.timingSafeEqual(Buffer.from(payload.code), Buffer.from(code))) throw new ProtocolError('code_mismatch');
    if (now > payload.expiresAt) throw new ProtocolError('expired');
    return { deviceId: payload.deviceId, pcKey: payload.pcKey, expiresAt: payload.expiresAt };
}

/** Skill → PC (em commandTopic): "Parear com esta Alexa? Número NN". */
function createPairConfirm({ deviceId, number }, pcKey, now = Date.now()) {
    return encodeEnvelope(MessageType.PAIR_CONFIRM, { deviceId }, { number }, pcKey, now);
}

function openPairConfirm(message, { pcKey, expectedDeviceId, now = Date.now() }) {
    return decodeMessage(message, { pcKey, expectedType: MessageType.PAIR_CONFIRM, expectedDeviceId, now });
}

/** PC → skill (em ackTopic), só depois do "Sim" na bandeja. requestId = o do pair_confirm. */
function createPairOk({ deviceId, requestId, number }, pcKey, now = Date.now()) {
    return encodeEnvelope(MessageType.PAIR_OK, { deviceId, requestId }, { number }, pcKey, now);
}

/** Lança confirm_mismatch se o número ou o requestId não forem os do pair_confirm enviado. */
function openPairOk(message, { pcKey, expectedNumber, expectedRequestId, expectedDeviceId, now = Date.now() }) {
    const decoded = decodeMessage(message, { pcKey, expectedType: MessageType.PAIR_OK, expectedDeviceId, now });
    if (decoded.number !== expectedNumber || decoded.requestId !== expectedRequestId) throw new ProtocolError('confirm_mismatch');
    return decoded;
}

// ---- fio e tópicos ----

function serialize(message) {
    return canonicalize(message);
}

/** Converte bytes recebidos do broker em objeto, sem confiar em nada ainda. */
function parse(raw) {
    const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
    if (Buffer.byteLength(text, 'utf8') > MAX_MESSAGE_BYTES) throw new ProtocolError('too_large');
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new ProtocolError('malformed');
    }
}

function commandTopic(deviceId) {
    assertDeviceId(deviceId);
    return `${TOPIC_PREFIX}/${deviceId}/cmd`;
}

function ackTopic(deviceId) {
    assertDeviceId(deviceId);
    return `${TOPIC_PREFIX}/${deviceId}/ack`;
}

module.exports = {
    PROTOCOL_VERSION,
    MESSAGE_TTL_MS,
    MAX_CLOCK_SKEW_MS,
    PAIRING_CODE_TTL_MS,
    MAX_MESSAGE_BYTES,
    MIN_SECRET_LENGTH,
    MAX_TEXT_PARAM_LENGTH,
    TOPIC_PREFIX,
    PAIR_TOPIC_FILTER,
    isValidTextParam,
    MessageType,
    AckStatus,
    MAX_ACK_CHOICES,
    MAX_CHOICE_LENGTH,
    MAX_ACK_TEXT_LENGTH,
    ProtocolError,
    ACTION_ID_PATTERN,
    DEVICE_ID_PATTERN,
    canonicalize,
    generatePcKey,
    encodeCommand,
    encodeAck,
    decodeMessage,
    generatePairingCode,
    generateConfirmNumber,
    generateSkillKeyPair,
    createPairingRequest,
    openPairingRequest,
    createPairConfirm,
    openPairConfirm,
    createPairOk,
    openPairOk,
    serialize,
    parse,
    commandTopic,
    ackTopic,
};
