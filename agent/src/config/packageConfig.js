'use strict';
/*
 * Dados embutidos no pacote pelo build (esbuild define): broker comum e chave pública da skill.
 * Em desenvolvimento (sem build), lê os arquivos do repositório; ausentes, erro claro.
 */
const fs = require('fs');
const path = require('path');
const { loadBrokerConfig, loadSkillPublicKey } = require('../install/secretsFactory');

const DEV_BROKER_FILE = path.join(__dirname, '..', '..', 'build', 'broker.json');
const DEV_SKILL_KEY_FILE = process.env.IVY_SKILL_PUBLIC_KEY_FILE
    || path.join(__dirname, '..', '..', '..', 'lambda', 'protocol', 'skill-public-key.json');

function brokerConfig() {
    if (process.env.IVY_EMBEDDED_BROKER) return JSON.parse(process.env.IVY_EMBEDDED_BROKER);
    return loadBrokerConfig(DEV_BROKER_FILE);
}

function skillPublicKey() {
    if (process.env.IVY_EMBEDDED_SKILL_PUBLIC_KEY) return process.env.IVY_EMBEDDED_SKILL_PUBLIC_KEY;
    return loadSkillPublicKey(DEV_SKILL_KEY_FILE);
}

const DEV_RELEASE_KEY_FILE = path.join(__dirname, '..', 'update', 'release-public-key.pem');

/** Chave Ed25519 pública de release (PEM). Placeholder = nenhuma atualização aceita. */
function releasePublicKey() {
    if (process.env.IVY_EMBEDDED_RELEASE_PUBLIC_KEY) return process.env.IVY_EMBEDDED_RELEASE_PUBLIC_KEY;
    return fs.readFileSync(DEV_RELEASE_KEY_FILE, 'utf8');
}

module.exports = { brokerConfig, skillPublicKey, releasePublicKey, DEV_RELEASE_KEY_FILE, DEV_BROKER_FILE, DEV_SKILL_KEY_FILE };
