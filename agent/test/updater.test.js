'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUpdater, verifyManifest, compareVersions } = require('../src/update/updater');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
const other = crypto.generateKeyPairSync('ed25519');

function sign(bytes, key = privateKey) {
    return crypto.sign(null, bytes, key).toString('base64');
}

// Monta uma release falsa; `opts` permite quebrar uma parte de cada vez.
function scenario(opts = {}) {
    const version = opts.version || '2.0.0-beta.2';
    const setupBytes = Buffer.from('setup-bytes');
    const file = `Ivy-Setup-${version}.exe`;
    const manifest = Buffer.from(JSON.stringify({
        version: opts.manifestVersion || version,
        setup: {
            file: opts.manifestFile || file,
            sha256: opts.sha256 || crypto.createHash('sha256').update(setupBytes).digest('hex'),
        },
    }));
    const files = {
        'https://github.com/x/manifest.json': manifest,
        'https://github.com/x/manifest.sig': Buffer.from(sign(manifest, opts.signWith)),
        [`https://github.com/x/${file}`]: setupBytes,
    };
    const names = ['manifest.json', 'manifest.sig', file].filter((n) => n !== opts.missing);
    const release = {
        tag_name: `v${version}`, draft: !!opts.draft, prerelease: true,
        assets: names.map((name) => ({ name, browser_download_url: `https://github.com/x/${name}` })),
    };
    return { releases: opts.releases || [release], files };
}

function setup(sc, extra = {}) {
    const calls = { installer: [], logs: [] };
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
    const updater = createUpdater({
        currentVersion: extra.currentVersion || '2.0.0-beta.1',
        publicKeyPem,
        tempDir,
        logger: { info: (m) => calls.logs.push(m), warn: (m) => calls.logs.push(m), error: (m) => calls.logs.push(m) },
        fetchJson: extra.fetchJson || (async () => sc.releases),
        downloadFile: extra.downloadFile || (async (url, dest) => {
            if (!(url in sc.files)) throw new Error('404');
            fs.writeFileSync(dest, sc.files[url]);
        }),
        runInstaller: async (p) => { calls.installer.push({ p, existed: fs.existsSync(p) }); },
    });
    return { updater, calls, tempDir };
}

test('sem release nova: up_to_date', async () => {
    const { updater, calls } = setup(scenario({ version: '2.0.0-beta.1' }));
    assert.equal((await updater.checkAndUpdate()).status, 'up_to_date');
    assert.equal(calls.installer.length, 0);
});

test('release maior: roda o Setup baixado', async () => {
    const { updater, calls } = setup(scenario());
    const r = await updater.checkAndUpdate();
    assert.deepEqual([r.status, r.version], ['updated', '2.0.0-beta.2']);
    assert.equal(calls.installer.length, 1);
    assert.match(path.basename(calls.installer[0].p), /^Ivy-Setup-2\.0\.0-beta\.2\.exe$/);
    assert.equal(calls.installer[0].existed, true);
});

test('assinatura de outra chave: failed, Setup nao roda, temporarios apagados', async () => {
    const { updater, calls, tempDir } = setup(scenario({ signWith: other.privateKey }));
    const r = await updater.checkAndUpdate();
    assert.equal(r.status, 'failed');
    assert.equal(calls.installer.length, 0);
    assert.deepEqual(fs.readdirSync(tempDir), []);
});

test('manifesto de outra versao: failed', async () => {
    const { updater, calls } = setup(scenario({ manifestVersion: '2.0.0-beta.1' }));
    assert.equal((await updater.checkAndUpdate()).status, 'failed');
    assert.equal(calls.installer.length, 0);
});

test('nome do arquivo diferente no manifesto: failed', async () => {
    const { updater } = setup(scenario({ manifestFile: 'Outro.exe' }));
    assert.equal((await updater.checkAndUpdate()).status, 'failed');
});

test('hash errado: failed', async () => {
    const { updater, calls } = setup(scenario({ sha256: 'a'.repeat(64) }));
    assert.equal((await updater.checkAndUpdate()).status, 'failed');
    assert.equal(calls.installer.length, 0);
});

test('asset faltando: failed', async () => {
    const { updater } = setup(scenario({ missing: 'manifest.sig' }));
    assert.equal((await updater.checkAndUpdate()).status, 'failed');
});

test('falha de rede: failed sem lancar', async () => {
    const { updater } = setup(scenario(), { fetchJson: async () => { throw new Error('ECONNRESET'); } });
    const r = await updater.checkAndUpdate();
    assert.equal(r.status, 'failed');
    assert.ok(r.reason);
});

test('falha no download: failed', async () => {
    const { updater } = setup(scenario(), { downloadFile: async () => { throw new Error('timeout'); } });
    assert.equal((await updater.checkAndUpdate()).status, 'failed');
});

test('draft e ignorado', async () => {
    const { updater, calls } = setup(scenario({ draft: true }));
    assert.equal((await updater.checkAndUpdate()).status, 'up_to_date');
    assert.equal(calls.installer.length, 0);
});

test('compareVersions', () => {
    assert.ok(compareVersions('2.0.0-beta.2', '2.0.0-beta.1') > 0);
    assert.ok(compareVersions('2.0.0', '2.0.0-beta.9') > 0);
    assert.ok(compareVersions('v1.10.0', '1.9.9') > 0);
    assert.equal(compareVersions('v2.0.0', '2.0.0'), 0);
    assert.ok(compareVersions('2.0.0-beta.10', '2.0.0-beta.9') > 0);
    assert.ok(compareVersions('2.0.0-beta', '2.0.0-beta.1') < 0);
});

test('verifyManifest', () => {
    const bytes = Buffer.from('{"a":1}');
    assert.equal(verifyManifest(bytes, sign(bytes), publicKeyPem), true);
    assert.equal(verifyManifest(bytes, sign(bytes, other.privateKey), publicKeyPem), false);
    assert.equal(verifyManifest(Buffer.from('{"a":2}'), sign(bytes), publicKeyPem), false);
    assert.equal(verifyManifest(bytes, 'lixo', publicKeyPem), false);
});

test('motivo da falha nao vaza caminho do usuario', async () => {
    const sc = scenario();
    const { updater } = setup(sc, { downloadFile: async () => { throw new Error(String.raw`EPERM C:\Users\fulano\AppData\x.exe`); } });
    const result = await updater.checkAndUpdate();
    assert.equal(result.status, 'failed');
    assert.ok(!result.reason.includes('fulano'), result.reason);
});

test('a chave de release versionada é a que o núcleo usa e o placeholder recusa tudo', () => {
    const packageConfig = require('../src/config/packageConfig');
    const pem = packageConfig.releasePublicKey();
    assert.equal(pem, require('node:fs').readFileSync(packageConfig.DEV_RELEASE_KEY_FILE, 'utf8'));
    const { verifyManifest: verify } = require('../src/update/updater');
    assert.equal(verify(Buffer.from('{}'), 'AAAA', 'chave-invalida'), false);
});
