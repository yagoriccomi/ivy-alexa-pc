'use strict';
/*
 * Gera o par Ed25519 de release. Privada: %USERPROFILE%\.ivy-release\release-private.pem (fora do Git).
 * Publica: agent/src/update/release-public-key.pem (versionar). Sem --forcar, nao sobrescreve a privada.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_KEY_PATH } = require('./assinar-manifesto');

const PUBLIC_PATH = path.resolve(__dirname, '..', '..', 'agent', 'src', 'update', 'release-public-key.pem');

if (fs.existsSync(DEFAULT_KEY_PATH) && !process.argv.includes('--forcar')) {
    console.error(`Ja existe chave em ${DEFAULT_KEY_PATH}. Trocar a chave invalida todos os agentes instalados. Use --forcar so se for isso mesmo.`);
    process.exit(1);
}
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.mkdirSync(path.dirname(DEFAULT_KEY_PATH), { recursive: true });
fs.writeFileSync(DEFAULT_KEY_PATH, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
fs.writeFileSync(PUBLIC_PATH, publicKey.export({ type: 'spki', format: 'pem' }));
console.log(`Privada: ${DEFAULT_KEY_PATH} (faca backup; nunca no Git)`);
console.log(`Publica: ${PUBLIC_PATH} (versionar e lancar uma versao com ela antes de usar a chave)`);
