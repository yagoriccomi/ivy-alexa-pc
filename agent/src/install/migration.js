'use strict';
/*
 * Migração da instalação antiga ("O Monstro"): só PLANEJA (função pura sobre fs.existsSync); o instalador executa.
 * Copia apenas os arquivos privados do dono que ainda não existem na pasta nova. A config antiga NÃO vem:
 * o protocolo mudou (v3) e o PC precisa de identidade e pareamento novos.
 */
const path = require('path');

/** Arquivos de %LOCALAPPDATA%\OMonstro levados para %LOCALAPPDATA%\Ivy (claude-code.json guarda o hash do PIN). */
const MIGRATED_FILES = Object.freeze(['programas.json', 'preferencias.json', 'claude-code.json']);

/**
 * @param {object} deps
 * @param {{ existsSync: (file: string) => boolean }} deps.fs
 * @param {{ installDir: string, userDataDir: string, dataDir: string, tasks: string[] }} deps.old
 * @param {string} deps.newUserDataDir
 * @param {(taskName: string) => boolean} deps.taskExists
 * @returns {{ found: boolean, tasks: string[], removeDirs: string[], copies: Array<[string, string]> }}
 */
function planMigration({ fs, old, newUserDataDir, taskExists }) {
    const tasks = old.tasks.filter((task) => taskExists(task));
    const removeDirs = fs.existsSync(old.installDir) ? [old.installDir] : [];
    const copies = MIGRATED_FILES
        .map((name) => [path.join(old.userDataDir, name), path.join(newUserDataDir, name)])
        .filter(([from, to]) => fs.existsSync(from) && !fs.existsSync(to));
    const found = tasks.length > 0 || removeDirs.length > 0 || copies.length > 0
        || fs.existsSync(old.userDataDir) || fs.existsSync(old.dataDir);
    return { found, tasks, removeDirs, copies };
}

module.exports = { MIGRATED_FILES, planMigration };
