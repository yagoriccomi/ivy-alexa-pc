'use strict';
/* Caminhos fixos do agente. IVY_DATA_DIR só existe para testes e desenvolvimento. */
const fs = require('fs');
const path = require('path');

const APP_FOLDER = 'Ivy';
const DATA_DIR = process.env.IVY_DATA_DIR
    || path.join(process.env.ProgramData || 'C:\\ProgramData', APP_FOLDER);
const LOCAL_APP_DATA = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || 'C:\\Users\\Default', 'AppData', 'Local');
// App na pasta do usuário (o Setup copia para cá): atualizar não pede administrador.
const INSTALL_DIR = process.env.IVY_INSTALL_DIR || path.join(LOCAL_APP_DATA, 'Programs', APP_FOLDER);
// Pasta PRIVADA do usuário (só a sessão de desktop usa): lista de programas e preferências. Fora do Git.
const USER_DATA_DIR = process.env.IVY_USER_DATA_DIR || path.join(LOCAL_APP_DATA, APP_FOLDER);
// Instalação antiga ("O Monstro"), só para a migração.
const LEGACY = Object.freeze({
    installDir: path.join(process.env.ProgramFiles || 'C:\\Program Files', 'O Monstro'),
    userDataDir: path.join(LOCAL_APP_DATA, 'OMonstro'),
    dataDir: path.join(process.env.ProgramData || 'C:\\ProgramData', 'OMonstro'),
    tasks: Object.freeze(['\\O Monstro\\Nucleo', '\\O Monstro\\Area de trabalho']),
});

// Repositório local (só o dono): campo "pastaRepositorio" das preferências privadas. Fora dele, o pacote
// instalado não acha scripts/deploy.ps1 e os menus "Atualizar"/"Publicar skill" somem.
function repoDirFromPreferences() {
    try {
        const folder = JSON.parse(fs.readFileSync(path.join(USER_DATA_DIR, 'preferencias.json'), 'utf8')).pastaRepositorio;
        return typeof folder === 'string' && path.isAbsolute(folder) ? folder : null;
    } catch {
        return null;
    }
}
const REPO_DIR = process.env.IVY_REPO_DIR || repoDirFromPreferences() || path.resolve(__dirname, '..', '..', '..');

module.exports = Object.freeze({
    REPO_DIR,
    DEPLOY_SCRIPT: path.join(REPO_DIR, 'scripts', 'deploy.ps1'),
    APP_FOLDER,
    DATA_DIR,
    LEGACY,
    INSTALL_DIR,
    INSTALLED_NODE: path.join(INSTALL_DIR, 'node.exe'),
    INSTALLED_APP: path.join(INSTALL_DIR, 'ivy.cjs'),
    UNINSTALL_SCRIPT: path.join(INSTALL_DIR, 'Desinstalar Ivy.cmd'),
    CONFIG_FILE: path.join(DATA_DIR, 'config.json'),
    ACTIONS_FILE: path.join(DATA_DIR, 'actions.json'),
    STATE_FILE: path.join(DATA_DIR, 'state.json'),
    STATUS_FILE: path.join(DATA_DIR, 'status.json'),
    TRAY_SCRIPT: path.join(INSTALL_DIR, 'tray.ps1'),
    INPUT_HELPER_SCRIPT: path.join(INSTALL_DIR, 'input-helper.ps1'),
    SCAN_PROGRAMS_SCRIPT: path.join(INSTALL_DIR, 'scan-programs.ps1'),
    USER_DATA_DIR,
    PROGRAMS_FILE: path.join(USER_DATA_DIR, 'programas.json'),
    PREFERENCES_FILE: path.join(USER_DATA_DIR, 'preferencias.json'),
    ROUTINES_FILE: path.join(USER_DATA_DIR, 'rotinas-sugeridas.txt'),
    SPEAK_SCRIPT: path.join(INSTALL_DIR, 'speak.ps1'),
    CLAUDE_LOCK_FILE: path.join(USER_DATA_DIR, 'claude-code.json'),
    CLAUDE_FOLDERS_FILE: path.join(USER_DATA_DIR, 'pastas-claude-code.json'),
    CLAUDE_CHATS_FILE: path.join(USER_DATA_DIR, 'claude-chats.json'),
    CLAUDE_PROJECTS_DIR: path.join(process.env.USERPROFILE || 'C:\\Users\\Default', '.claude', 'projects'),
    CLAUDE_ANSWER_FILE: path.join(USER_DATA_DIR, 'claude', 'ultima-resposta.json'),
    CLAUDE_ANSWER_TEXT_FILE: path.join(USER_DATA_DIR, 'claude', 'ultima-resposta.txt'),
    CLAUDE_QUESTIONS_DIR: path.join(USER_DATA_DIR, 'claude', 'perguntas'),
    LOG_DIR: path.join(DATA_DIR, 'logs'),
    ALEXA_EXPORT_DIR: path.join(DATA_DIR, 'enviar-para-alexa'),
    // Porta (aleatória, só 127.0.0.1) onde o núcleo espera a sessão de desktop. Legível só por você e admins.
    CORE_ENDPOINT_FILE: path.join(DATA_DIR, 'core-endpoint.json'),
});
