'use strict';

const https = require('node:https');
const fs = require('node:fs');
const { execFile } = require('node:child_process');

const ALLOWED_HOSTS = new Set([
    'api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com',
]);
const TIMEOUT_MS = 30000;
const MAX_JSON = 1024 * 1024;
const MAX_FILE = 150 * 1024 * 1024;
const MAX_REDIRECTS = 5;

// GET https com redirect so para hosts permitidos; entrega a resposta 200 ao callback.
function get(url, onResponse, redirects = 0) {
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(url); } catch { return reject(new Error('url invalida')); }
        if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname)) return reject(new Error('host nao permitido'));
        const req = https.get(u, { headers: { 'User-Agent': 'ivy-agent-updater', Accept: '*/*' }, timeout: TIMEOUT_MS }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                res.resume();
                if (redirects >= MAX_REDIRECTS) return reject(new Error('redirects demais'));
                return resolve(get(new URL(res.headers.location, u).toString(), onResponse, redirects + 1));
            }
            if (res.statusCode !== 200) { res.resume(); return reject(new Error(`http ${res.statusCode}`)); }
            return onResponse(res, resolve, reject);
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
    });
}

function fetchJson(url) {
    return get(url, (res, resolve, reject) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
            size += c.length;
            if (size > MAX_JSON) return res.destroy(new Error('json grande demais'));
            return chunks.push(c);
        });
        res.on('error', reject);
        res.on('end', () => {
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('json invalido')); }
        });
    });
}

function downloadFile(url, dest) {
    return get(url, (res, resolve, reject) => {
        const out = fs.createWriteStream(dest);
        let size = 0;
        res.on('data', (c) => {
            size += c.length;
            if (size > MAX_FILE) res.destroy(new Error('arquivo grande demais'));
        });
        res.on('error', (e) => { out.destroy(); reject(e); });
        out.on('error', reject);
        out.on('finish', resolve);
        res.pipe(out);
    });
}

// Args fixos, sem shell, destacado: o Setup encerra o agente.
function runInstaller(setupPath) {
    return new Promise((resolve, reject) => {
        const child = execFile(setupPath, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/ATUALIZAR'],
            { shell: false, detached: true, windowsHide: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
    });
}

module.exports = { fetchJson, downloadFile, runInstaller, ALLOWED_HOSTS };
