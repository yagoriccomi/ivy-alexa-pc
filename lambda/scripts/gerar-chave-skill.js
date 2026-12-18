'use strict';
/*
 * Gera o par X25519 da skill para o pareamento.
 * Pública: versionar em lambda/protocol/skill-public-key.json. Privada: colar em config/secrets.json
 * do S3 da skill (campo skillPrivateKey). NUNCA gravar a privada no repositório.
 */
const { generateSkillKeyPair } = require('../protocol/message');

const { publicKey, privateKey } = generateSkillKeyPair();
console.log(`skillPublicKey  (versionar): ${publicKey}`);
console.log(`skillPrivateKey (só secrets.json, nunca no Git): ${privateKey}`);
