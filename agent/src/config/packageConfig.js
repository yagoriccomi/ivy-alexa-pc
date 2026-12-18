'use strict';
/*
 * Dados embutidos no pacote pelo build (esbuild define): broker comum e chave pública da skill.
 * Em desenvolvimento (sem build), lê os arquivos do repositório; ausentes, erro claro.
 */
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

module.exports = { brokerConfig, skillPublicKey, DEV_BROKER_FILE, DEV_SKILL_KEY_FILE };
