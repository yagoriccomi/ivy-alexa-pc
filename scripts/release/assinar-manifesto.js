'use strict';
/*
 * Assina o manifesto de release da Ivy (o agente confere em agent/src/update/updater.js).
 * Uso: node assinar-manifesto.js <Ivy-Setup-x.exe> <versao> <saida-dir>
 * Chave privada: env IVY_RELEASE_KEY (caminho) ou %USERPROFILE%\.ivy-release\release-private.pem.
 * Escreve manifest.json {version, setup:{file, sha256}} e manifest.sig (Ed25519, base64, bytes exatos do JSON).
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_KEY_PATH = path.join(os.homedir(), '.ivy-release', 'release-private.pem');

function signManifest({ setupPath, version, outDir, privateKeyPem }) {
    const file = path.basename(setupPath);
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(setupPath)).digest('hex');
    const manifestBytes = Buffer.from(JSON.stringify({ version, setup: { file, sha256 } }, null, 2) + '\n', 'utf8');
    const signature = crypto.sign(null, manifestBytes, crypto.createPrivateKey(privateKeyPem)).toString('base64');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'manifest.json'), manifestBytes);
    fs.writeFileSync(path.join(outDir, 'manifest.sig'), signature + '\n');
}

if (require.main === module) {
    const [setupPath, version, outDir] = process.argv.slice(2);
    if (!setupPath || !version || !outDir) {
        console.error('Uso: node assinar-manifesto.js <setup.exe> <versao> <saida-dir>');
        process.exit(2);
    }
    const keyPath = process.env.IVY_RELEASE_KEY || DEFAULT_KEY_PATH;
    if (!fs.existsSync(keyPath)) {
        console.error(`Chave privada de release nao encontrada em ${keyPath}. Gere com: node scripts/release/gerar-chave-release.js`);
        process.exit(1);
    }
    signManifest({ setupPath, version, outDir, privateKeyPem: fs.readFileSync(keyPath, 'utf8') });
    console.log(`manifest.json e manifest.sig gravados em ${outDir}`);
}

module.exports = { signManifest, DEFAULT_KEY_PATH };
