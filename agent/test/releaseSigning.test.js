'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyManifest } = require('../src/update/updater');
const { signManifest } = require('../../scripts/release/assinar-manifesto');

function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-rel-'));
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const setupPath = path.join(dir, 'Ivy-Setup-2.0.0-beta.1.exe');
    const bytes = Buffer.from('conteudo-do-setup');
    fs.writeFileSync(setupPath, bytes);
    const out = path.join(dir, 'out');
    signManifest({ setupPath, version: '2.0.0-beta.1', outDir: out, privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
    return { dir, out, bytes, pub: publicKey.export({ type: 'spki', format: 'pem' }) };
}

test('manifesto assinado passa no verifyManifest do updater', () => {
    const { out, pub } = setup();
    const sig = fs.readFileSync(path.join(out, 'manifest.sig'), 'utf8');
    assert.equal(verifyManifest(fs.readFileSync(path.join(out, 'manifest.json')), sig, pub), true);
});

test('manifesto traz versao, arquivo e sha256 do Setup', () => {
    const { out, bytes } = setup();
    const m = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
    assert.equal(m.version, '2.0.0-beta.1');
    assert.equal(m.setup.file, 'Ivy-Setup-2.0.0-beta.1.exe');
    assert.equal(m.setup.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
});

test('adulterar 1 byte do manifesto derruba a assinatura', () => {
    const { out, pub } = setup();
    const bytes = fs.readFileSync(path.join(out, 'manifest.json'));
    bytes[bytes.length - 3] ^= 1;
    const sig = fs.readFileSync(path.join(out, 'manifest.sig'), 'utf8');
    assert.equal(verifyManifest(bytes, sig, pub), false);
});

test('chave publica errada nao valida', () => {
    const { out } = setup();
    const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
    const sig = fs.readFileSync(path.join(out, 'manifest.sig'), 'utf8');
    assert.equal(verifyManifest(fs.readFileSync(path.join(out, 'manifest.json')), sig, other), false);
});
