'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_REPO = 'yagoriccomi/ivy-alexa-pc';
const SETUP_FILE = /^Ivy-Setup-[0-9A-Za-z.+-]+\.exe$/;

function parseVersion(text) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(text).trim());
    if (!m) return null;
    return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

// Semver minimo: nucleo numerico; sem prerelease > com prerelease; ids numericos < alfanumericos.
function compareVersions(a, b) {
    const pa = parseVersion(a);
    const pb = parseVersion(b);
    if (!pa || !pb) throw new Error('versao invalida');
    for (let i = 0; i < 3; i += 1) {
        if (pa.core[i] !== pb.core[i]) return pa.core[i] > pb.core[i] ? 1 : -1;
    }
    if (!pa.pre.length || !pb.pre.length) return pb.pre.length - pa.pre.length;
    for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i += 1) {
        const x = pa.pre[i];
        const y = pb.pre[i];
        if (x === undefined) return -1;
        if (y === undefined) return 1;
        if (x === y) continue;
        const nx = /^\d+$/.test(x);
        const ny = /^\d+$/.test(y);
        if (nx && ny) return Number(x) > Number(y) ? 1 : -1;
        if (nx !== ny) return nx ? -1 : 1;
        return x > y ? 1 : -1;
    }
    return 0;
}

function verifyManifest(manifestBytes, signatureBase64, publicKeyPem) {
    try {
        const sig = Buffer.from(String(signatureBase64).trim(), 'base64');
        return crypto.verify(null, manifestBytes, crypto.createPublicKey(publicKeyPem), sig);
    } catch {
        return false;
    }
}

function createUpdater({
    currentVersion, publicKeyPem, fetchJson, downloadFile, runInstaller, tempDir,
    logger = console, repo = DEFAULT_REPO,
}) {
    function pickRelease(releases) {
        let best = null;
        for (const r of Array.isArray(releases) ? releases : []) {
            if (!r || r.draft || !parseVersion(r.tag_name)) continue;
            if (compareVersions(r.tag_name, currentVersion) <= 0) continue;
            if (!best || compareVersions(r.tag_name, best.tag_name) > 0) best = r;
        }
        return best;
    }

    async function checkAndUpdate() {
        let workDir = null;
        try {
            const releases = await fetchJson(`https://api.github.com/repos/${repo}/releases?per_page=10`);
            const release = pickRelease(releases);
            if (!release) return { status: 'up_to_date' };
            const version = release.tag_name.replace(/^v/, '');

            const assets = new Map((release.assets || []).map((a) => [a.name, a.browser_download_url]));
            const setupName = `Ivy-Setup-${version}.exe`;
            for (const name of ['manifest.json', 'manifest.sig', setupName]) {
                if (!assets.has(name)) throw new Error(`asset ausente: ${name}`);
            }

            fs.mkdirSync(tempDir, { recursive: true });
            workDir = fs.mkdtempSync(path.join(tempDir, 'upd-'));
            const manifestPath = path.join(workDir, 'manifest.json');
            const sigPath = path.join(workDir, 'manifest.sig');
            await downloadFile(assets.get('manifest.json'), manifestPath);
            await downloadFile(assets.get('manifest.sig'), sigPath);
            const manifestBytes = fs.readFileSync(manifestPath);
            if (!verifyManifest(manifestBytes, fs.readFileSync(sigPath, 'utf8'), publicKeyPem)) {
                throw new Error('assinatura invalida');
            }
            const manifest = JSON.parse(manifestBytes.toString('utf8'));
            if (manifest.version !== version) throw new Error('versao do manifesto diverge da tag');
            if (!manifest.setup || manifest.setup.file !== setupName || !SETUP_FILE.test(setupName)) {
                throw new Error('arquivo do manifesto diverge');
            }

            const setupPath = path.join(workDir, setupName);
            await downloadFile(assets.get(setupName), setupPath);
            const actual = crypto.createHash('sha256').update(fs.readFileSync(setupPath)).digest('hex');
            const expected = String(manifest.setup.sha256 || '').toLowerCase();
            if (actual.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
                throw new Error('sha256 diverge');
            }

            logger.info(`atualizacao ${version}: iniciando Setup`);
            await runInstaller(setupPath);
            // Sucesso: o Setup precisa do arquivo em disco, entao nao apagamos aqui
            // (ele encerra o agente; a pasta temporaria e limpa na proxima limpeza do tempDir).
            workDir = null;
            return { status: 'updated', version };
        } catch (err) {
            const reason = String((err && err.message) || err).replace(/[A-Za-z]:\\[^\s]*/g, '<caminho>').slice(0, 120);
            try { logger.warn(`atualizacao falhou: ${reason}`); } catch { /* log nunca derruba */ }
            return { status: 'failed', reason };
        } finally {
            if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
        }
    }

    return { checkAndUpdate };
}

module.exports = { createUpdater, verifyManifest, compareVersions, DEFAULT_REPO };
