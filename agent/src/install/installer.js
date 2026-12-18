'use strict';
/*
 * Instalação, atualização, parada e desinstalação da Ivy (`node.exe ivy.cjs --instalar | --atualizar | --parar | --desinstalar`).
 * O Setup copia o app para %LOCALAPPDATA%\Programs\Ivy. Só a 1ª instalação pede administrador (tarefas S4U e
 * ACL de %ProgramData%\Ivy); atualizar e parar rodam como o usuário. As tarefas rodam sem privilégio elevado.
 */
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');
const paths = require('../config/paths');
const { validateAgentConfig, loadAgentConfig } = require('../config/agentConfig');
const { PACKAGED_FILES, POWERSHELL_ASSETS, TRAY_ICON_FOLDER, TRAY_ICON_FILES, currentAppFile, isPackagedInstall, packageDirectory, readAsset } = require('../assets');
const { INTERNAL_ACTION_IDS } = require('../internal/internalActionIds');
const { createConsolePrompt } = require('./consolePrompt');
const { generateIdentity, buildAgentConfig } = require('./secretsFactory');
const { planMigration } = require('./migration');
const packageConfig = require('../config/packageConfig');
const { protocol } = require('../shared');
const tasks = require('./windowsTasks');

const SYSTEM32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const POWERSHELL_EXE = path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const SID_SYSTEM = '*S-1-5-18';
const SID_ADMINISTRATORS = '*S-1-5-32-544';
const MQTT_TIMEOUT_MS = 10000;
const LEGACY_TASK_FOLDER = 'O Monstro';
const USER_SID_ARG = '--usuario-sid=';
const UTF8_BOM = '\uFEFF';
const UNINSTALL_SCRIPT_CONTENT = [
    '@echo off',
    'rem Remove o agente Ivy deste computador.',
    '"%~dp0node.exe" "%~dp0ivy.cjs" --desinstalar',
    '',
].join('\r\n');

function isElevated() {
    try {
        childProcess.execFileSync(path.join(SYSTEM32, 'net.exe'), ['session'], { stdio: 'ignore', windowsHide: true });
        return true;
    } catch (error) {
        return false;
    }
}

function currentUserSid() {
    const output = childProcess.execFileSync(path.join(SYSTEM32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
    const sid = output.trim().split(',').pop().replace(/"/g, '');
    if (!tasks.USER_SID.test(sid)) throw new Error('não foi possível identificar o usuário do Windows');
    return sid;
}

function quotePowerShell(text) {
    return `'${String(text).replace(/'/g, "''")}'`;
}

/** Start-Process junta a lista com espaços sem aspas: argumentos com espaço precisam de aspas duplas. */
function quoteProcessArgument(text) {
    return /\s/.test(text) ? `"${text}"` : text;
}

/** Reabre o agente (node.exe + bundle) pedindo permissão de administrador (UAC). */
function relaunchElevated(args) {
    const argumentList = [currentAppFile(), ...args].map(quoteProcessArgument).map(quotePowerShell).join(',');
    const command = `Start-Process -FilePath ${quotePowerShell(process.execPath)} -ArgumentList @(${argumentList}) -Verb RunAs`;
    childProcess.execFileSync(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: 'ignore', windowsHide: true });
}

function userSidFromArgs(argv) {
    const arg = argv.find((value) => value.startsWith(USER_SID_ARG));
    return arg ? arg.slice(USER_SID_ARG.length) : currentUserSid();
}

/** Publica o pedido de pareamento (retido) com uma conexão curta ao broker comum. @returns {Promise<string>} código */
async function publishPairingCode(config) {
    const mqtt = require('mqtt');
    const client = await mqtt.connectAsync(config.mqtt.url, {
        username: config.mqtt.username, password: config.mqtt.password, reconnectPeriod: 0,
        connectTimeout: MQTT_TIMEOUT_MS, rejectUnauthorized: true, clientId: `${config.deviceId}-instalador`,
    });
    try {
        const code = protocol.generatePairingCode();
        const { topic, message } = protocol.createPairingRequest({ code, deviceId: config.deviceId, pcKey: config.pcKey }, packageConfig.skillPublicKey());
        await client.publishAsync(topic, protocol.serialize(message), { qos: 1, retain: true });
        return code;
    } finally {
        await client.endAsync();
    }
}

function getOwnerSid(directory) {
    const command = `(Get-Acl -LiteralPath ${quotePowerShell(directory)}).GetOwner([System.Security.Principal.SecurityIdentifier]).Value`;
    return childProcess.execFileSync(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true }).trim();
}

/**
 * Em %ProgramData% qualquer conta pode criar pastas. Se outra conta criou Ivy antes da instalação,
 * ela seria dona da pasta e poderia plantar um actions.json malicioso: nesse caso a instalação para.
 */
function assertDataDirectoryIsTrusted(userSid) {
    if (!fs.existsSync(paths.DATA_DIR)) return;
    const ownerSid = getOwnerSid(paths.DATA_DIR);
    if (![SID_ADMINISTRATORS.slice(1), SID_SYSTEM.slice(1), userSid].includes(ownerSid)) {
        throw new Error(`A pasta ${paths.DATA_DIR} foi criada por outra conta do Windows. Por segurança, apague-a e rode o instalador de novo.`);
    }
}

/**
 * Comandos icacls da pasta de dados. A ACL explícita vai SÓ na raiz; subpastas e arquivos voltam a herdá-la
 * (/reset). Aplicar /inheritance:r com /T removia a herança de cada arquivo e os deixava sem acesso nenhum.
 */
function dataDirectoryAclCommands(dataDir, userSid, hasChildren) {
    const commands = [
        [dataDir, '/setowner', SID_ADMINISTRATORS, '/T', '/C', '/Q'],
        [
            dataDir, '/inheritance:r',
            '/grant:r', `${SID_SYSTEM}:(OI)(CI)F`,
            '/grant:r', `${SID_ADMINISTRATORS}:(OI)(CI)F`,
            '/grant:r', `*${userSid}:(OI)(CI)M`,
            '/Q',
        ],
    ];
    if (hasChildren) commands.push([path.join(dataDir, '*'), '/reset', '/T', '/C', '/Q']);
    return commands;
}

function restrictDataDirectory(userSid) {
    const icacls = path.join(SYSTEM32, 'icacls.exe');
    const hasChildren = fs.readdirSync(paths.DATA_DIR).length > 0;
    for (const args of dataDirectoryAclCommands(paths.DATA_DIR, userSid, hasChildren)) {
        childProcess.execFileSync(icacls, args, { stdio: 'ignore', windowsHide: true });
    }
}

function writeJson(filePath, content) {
    fs.writeFileSync(filePath, `${JSON.stringify(content, null, 2)}\n`);
}

function readExistingConfig() {
    try {
        return loadAgentConfig(paths.CONFIG_FILE);
    } catch (error) {
        return undefined;
    }
}

/**
 * Reinstalação: acrescenta ao actions.json do dono as ações internas novas (ligadas), sem mexer nas dele.
 * @returns {string[]} ids acrescentados
 */
function mergeInternalActions(source) {
    const actions = Array.isArray(source.actions) ? source.actions : [];
    const known = new Set(actions.map((action) => action && action.id));
    const added = INTERNAL_ACTION_IDS.filter((id) => !known.has(id));
    return { content: { ...source, actions: [...actions, ...added.map((id) => ({ id, interno: true, enabled: true }))] }, added };
}

function addMissingInternalActions(filePath) {
    let source;
    try {
        source = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
        return; // arquivo inválido: o agente avisa no log; não sobrescrevemos o que o dono escreveu
    }
    const { content, added } = mergeInternalActions(source);
    if (added.length) fs.writeFileSync(filePath, `${JSON.stringify(content, null, 4)}\n`);
}

function installProgramFiles() {
    fs.mkdirSync(paths.INSTALL_DIR, { recursive: true });
    const sourceDir = path.resolve(packageDirectory()).toLowerCase();
    if (sourceDir !== path.resolve(paths.INSTALL_DIR).toLowerCase()) {
        for (const fileName of PACKAGED_FILES) {
            fs.copyFileSync(path.join(packageDirectory(), fileName), path.join(paths.INSTALL_DIR, fileName));
        }
        fs.mkdirSync(path.join(paths.INSTALL_DIR, TRAY_ICON_FOLDER), { recursive: true });
        for (const fileName of TRAY_ICON_FILES) {
            const source = path.join(packageDirectory(), TRAY_ICON_FOLDER, fileName);
            if (fs.existsSync(source)) fs.copyFileSync(source, path.join(paths.INSTALL_DIR, TRAY_ICON_FOLDER, fileName));
        }
    }
    for (const script of POWERSHELL_ASSETS) {
        const content = readAsset(script);
        fs.writeFileSync(path.join(paths.INSTALL_DIR, script), content.startsWith(UTF8_BOM) ? content : `${UTF8_BOM}${content}`); // PowerShell 5.1 precisa do BOM
    }
    fs.writeFileSync(paths.UNINSTALL_SCRIPT, UNINSTALL_SCRIPT_CONTENT);
}

/** Migra a instalação "O Monstro": remove tarefas e a pasta antiga do Program Files, copia os arquivos privados. */
function migrateLegacyInstall(prompt) {
    const plan = planMigration({ fs, old: paths.LEGACY, newUserDataDir: paths.USER_DATA_DIR, taskExists: tasks.taskExists });
    if (!plan.found) return;
    prompt.say('\nEncontrei a instalação antiga (O Monstro). Migrando…');
    for (const taskName of plan.tasks) {
        tasks.stopTask(taskName);
        tasks.deleteTask(taskName);
    }
    deleteTaskFolder(LEGACY_TASK_FOLDER);
    stopProcessesOf(path.join(paths.LEGACY.installDir, 'node.exe'));
    for (const directory of plan.removeDirs) fs.rmSync(directory, { recursive: true, force: true });
    fs.mkdirSync(paths.USER_DATA_DIR, { recursive: true });
    for (const [from, to] of plan.copies) fs.copyFileSync(from, to);
    prompt.say('  ✔ Lista de programas, preferências e PIN trazidos. É preciso parear de novo com a Alexa.');
}

function startTasks() {
    tasks.runTask(tasks.CORE_TASK);
    tasks.runTask(tasks.DESKTOP_TASK);
}

function registerAndStartTasks(userSid) {
    const program = { userSid, nodePath: paths.INSTALLED_NODE, appPath: paths.INSTALLED_APP };
    tasks.registerTask(tasks.CORE_TASK, tasks.coreTaskXml(program));
    tasks.registerTask(tasks.DESKTOP_TASK, tasks.desktopTaskXml(program));
    startTasks();
}

function refreshDataFiles() {
    if (!fs.existsSync(paths.ACTIONS_FILE)) fs.writeFileSync(paths.ACTIONS_FILE, readAsset('actions.example.json'));
    else addMissingInternalActions(paths.ACTIONS_FILE);
}

/** 1ª instalação (admin): identidade nova, tarefas S4U, pedido de pareamento e código na tela. */
async function runInstall(argv) {
    if (!isPackagedInstall()) throw new Error('O instalador só funciona a partir do pacote gerado (npm run build:pacote).');
    if (!isElevated()) {
        relaunchElevated(['--instalar', `${USER_SID_ARG}${currentUserSid()}`]);
        return;
    }
    const userSid = userSidFromArgs(argv);
    const prompt = createConsolePrompt();
    try {
        prompt.say('==============================================');
        prompt.say('  Ivy — instalação');
        prompt.say('==============================================');
        prompt.say('\nParando a Ivy, se estiver rodando…');
        stopAgent();
        migrateLegacyInstall(prompt);

        // Permissões antes de ler a configuração: com ACL quebrada o config.json existente ficaria ilegível.
        assertDataDirectoryIsTrusted(userSid);
        fs.mkdirSync(paths.LOG_DIR, { recursive: true });
        restrictDataDirectory(userSid);

        // Reinstalação mantém deviceId/pcKey (e o pareamento); o broker vem sempre do pacote.
        const existing = readExistingConfig();
        const config = validateAgentConfig(existing
            ? { ...existing, mqtt: packageConfig.brokerConfig() }
            : buildAgentConfig(generateIdentity(), packageConfig.brokerConfig()));
        writeJson(paths.CONFIG_FILE, config);
        refreshDataFiles();

        prompt.say('Copiando o programa…');
        installProgramFiles();
        prompt.say('Registrando a inicialização automática…');
        registerAndStartTasks(userSid);

        if (!existing) {
            prompt.say('Gerando o código de pareamento…');
            const code = await publishPairingCode(config);
            prompt.say('\n==============================================');
            prompt.say(`  Código de pareamento: ${code}`);
            prompt.say('==============================================');
            prompt.say('Abra a skill da Ivy na Alexa e fale este código (vale 15 minutos).');
            prompt.say('Depois confirme o número na janela que aparece no PC.');
            prompt.say('Código vencido: ícone da Ivy → "Mostrar código de pareamento".');
        }
        prompt.say('\n✔ Instalação concluída. O ícone da Ivy fica perto do relógio.');
        await prompt.ask('\nPressione Enter para fechar');
    } finally {
        prompt.close();
    }
}

/**
 * Atualização silenciosa (sem admin): o Setup já copiou os arquivos; reaplica scripts e ações novas e religa.
 * Não troca deviceId/pcKey/pareamento. Sem config (nunca instalado), cai na instalação.
 */
async function runUpdate(argv) {
    const config = readExistingConfig();
    if (!config) return runInstall(argv);
    stopAgent();
    refreshDataFiles();
    installProgramFiles();
    startTasks(); // se o /Run for negado, a repetição de 5 min da tarefa do núcleo religa sozinha
    return undefined;
}

/** `--parar`: o Setup chama antes de copiar os arquivos (node.exe em uso trava a cópia). */
function runStop() {
    stopAgent();
}

function stopAgent() {
    tasks.stopTask(tasks.CORE_TASK);
    tasks.stopTask(tasks.DESKTOP_TASK);
    stopProcessesOf(paths.INSTALLED_NODE);
}

/**
 * Parar a tarefa agendada não encerra a sessão do desktop (aberta via conhost no logon): sem isto o node.exe
 * instalado continua em uso e a cópia falha com EBUSY. Encerra só processos do node.exe DESTA instalação.
 */
function stopProcessesOf(nodeExe) {
    const command = [
        `$installed = ${quotePowerShell(nodeExe)}`,
        'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $installed } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
        '$deadline = (Get-Date).AddSeconds(10)',
        'while ((Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $installed }) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }',
    ].join('; ');
    try {
        childProcess.execFileSync(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: 'ignore', windowsHide: true });
    } catch (error) {
        // Se ainda houver arquivo preso, a cópia abaixo mostra o erro com clareza.
    }
}

function deleteTaskFolder(folder = tasks.TASK_FOLDER) {
    const command = `$s = New-Object -ComObject Schedule.Service; $s.Connect(); $s.GetFolder('\\').DeleteFolder(${quotePowerShell(folder)}, 0)`;
    try {
        childProcess.execFileSync(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: 'ignore', windowsHide: true });
    } catch (error) {
        // Pasta vazia no Agendador não atrapalha nada.
    }
}

function removeInstallDirectory() {
    const runningFromInstallDir = path.resolve(process.execPath).toLowerCase().startsWith(path.resolve(paths.INSTALL_DIR).toLowerCase());
    if (!runningFromInstallDir) {
        fs.rmSync(paths.INSTALL_DIR, { recursive: true, force: true });
        return;
    }
    // O .exe em uso não pode se apagar: agenda a remoção para alguns segundos depois de sair.
    const child = childProcess.spawn(path.join(SYSTEM32, 'cmd.exe'), ['/d', '/c', `ping -n 4 127.0.0.1 >nul & rmdir /s /q "${paths.INSTALL_DIR}"`], {
        detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
    });
    child.unref();
}

async function runUninstall() {
    if (!isElevated()) {
        relaunchElevated(['--desinstalar']);
        return;
    }
    const prompt = createConsolePrompt();
    try {
        prompt.say('Ivy — desinstalação');
        if (!(await prompt.confirm('Remover o agente deste computador?', false))) return;
        const removeData = await prompt.confirm('Apagar também suas ações, configuração e logs?', false);
        for (const taskName of [tasks.CORE_TASK, tasks.DESKTOP_TASK]) {
            tasks.stopTask(taskName);
            tasks.deleteTask(taskName);
        }
        stopProcessesOf(paths.INSTALLED_NODE);
        deleteTaskFolder();
        if (removeData) {
            fs.rmSync(paths.DATA_DIR, { recursive: true, force: true });
            fs.rmSync(paths.USER_DATA_DIR, { recursive: true, force: true });
        }
        removeInstallDirectory();
        prompt.say('✔ Agente removido.');
        await prompt.ask('Pressione Enter para fechar');
    } finally {
        prompt.close();
    }
}

module.exports = { runInstall, runUpdate, runStop, runUninstall, dataDirectoryAclCommands, mergeInternalActions };
