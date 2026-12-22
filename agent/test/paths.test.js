'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function loadPaths(env) {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    delete process.env.IVY_REPO_DIR;
    delete require.cache[require.resolve('../src/config/paths')];
    try { return require('../src/config/paths'); } finally {
        process.env = saved;
        delete require.cache[require.resolve('../src/config/paths')];
    }
}

test('pastaRepositorio das preferências privadas define o repositório do dono', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-paths-'));
    const repo = path.join(dir, 'repo');
    fs.writeFileSync(path.join(dir, 'preferencias.json'), JSON.stringify({ pastaRepositorio: repo }));
    assert.equal(loadPaths({ IVY_USER_DATA_DIR: dir }).DEPLOY_SCRIPT, path.join(repo, 'scripts', 'deploy.ps1'));
});

test('sem preferência (ou caminho relativo) cai no repositório de desenvolvimento', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-paths-'));
    fs.writeFileSync(path.join(dir, 'preferencias.json'), JSON.stringify({ pastaRepositorio: 'relativo' }));
    assert.equal(loadPaths({ IVY_USER_DATA_DIR: dir }).REPO_DIR, path.resolve(__dirname, '..', '..'));
});
