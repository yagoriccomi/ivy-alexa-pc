'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { protocol } = require('../src/shared');
const { validateAgentConfig } = require('../src/config/agentConfig');
const { generateIdentity, buildAgentConfig, loadBrokerConfig, loadSkillPublicKey } = require('../src/install/secretsFactory');
const { planMigration } = require('../src/install/migration');
const { coreTaskXml, desktopTaskXml } = require('../src/install/windowsTasks');

const USER_SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROGRAM = Object.freeze({
    nodePath: 'C:\\Program Files\\Ivy\\node.exe',
    appPath: 'C:\\Program Files\\Ivy\\ivy.cjs',
});
const BROKER = Object.freeze({ url: 'mqtts://abc123.s1.eu.hivemq.cloud:8883', username: 'ivy-pc', password: 'senha-comum' });

function tempFile(name, content) {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-test-')), name);
    if (content !== undefined) fs.writeFileSync(file, content);
    return file;
}

test('shouldGenerateUniqueIdentityWithPcKeyAndNoHmacSecret', () => {
    const first = generateIdentity();
    const second = generateIdentity();
    assert.notEqual(first.pcKey, second.pcKey);
    assert.notEqual(first.deviceId, second.deviceId);
    assert.ok(!('hmacSecret' in first));
    assert.ok(protocol.DEVICE_ID_PATTERN.test(first.deviceId));
});

test('shouldBuildConfigWithClaudeOffAndBrokerFromPackage', () => {
    const config = validateAgentConfig(buildAgentConfig(generateIdentity(), BROKER));
    assert.equal(config.claudeEnabled, false);
    assert.equal(config.mqtt.username, 'ivy-pc');
    assert.ok(!('hmacSecret' in config));
    assert.equal(validateAgentConfig({ ...buildAgentConfig(generateIdentity(), BROKER), claudeEnabled: true }).claudeEnabled, true);
});

test('shouldRejectConfigWithoutValidPcKey', () => {
    const config = buildAgentConfig(generateIdentity(), BROKER);
    assert.throws(() => validateAgentConfig({ ...config, pcKey: 'curta' }), { code: 'invalid_pc_key' });
    const { pcKey, ...withoutKey } = config;
    assert.throws(() => validateAgentConfig({ ...withoutKey, hmacSecret: 'h'.repeat(43) }), { code: 'invalid_pc_key' });
});

test('shouldLoadBrokerConfigOrFailClearly', () => {
    assert.deepEqual(loadBrokerConfig(tempFile('broker.json', JSON.stringify(BROKER))), BROKER);
    assert.throws(() => loadBrokerConfig(tempFile('broker.json')), /broker\.json/);
    assert.throws(() => loadBrokerConfig(tempFile('broker.json', JSON.stringify({ ...BROKER, url: 'mqtt://sem-tls:1883' }))), /broker\.json/);
});

test('shouldLoadSkillPublicKeyOrFailClearly', () => {
    const { publicKey } = protocol.generateSkillKeyPair();
    assert.equal(loadSkillPublicKey(tempFile('skill-public-key.json', JSON.stringify({ publicKey }))), publicKey);
    assert.throws(() => loadSkillPublicKey(tempFile('skill-public-key.json')), /skill-public-key\.json/);
    assert.throws(() => loadSkillPublicKey(tempFile('skill-public-key.json', '{"publicKey":"x"}')), /skill-public-key\.json/);
});

/** fs falso: só existsSync, com o conjunto de caminhos presentes. */
function fakeFs(present) {
    return { existsSync: (file) => present.includes(file) };
}

const OLD = Object.freeze({
    installDir: 'C:\\Program Files\\O Monstro',
    userDataDir: 'C:\\Users\\u\\AppData\\Local\\OMonstro',
    dataDir: 'C:\\ProgramData\\OMonstro',
    tasks: ['\\O Monstro\\Nucleo', '\\O Monstro\\Area de trabalho'],
});
const NEW_USER_DIR = 'C:\\Users\\u\\AppData\\Local\\Ivy';

test('shouldPlanNothingWithoutOldInstallation', () => {
    const plan = planMigration({ fs: fakeFs([]), old: OLD, newUserDataDir: NEW_USER_DIR, taskExists: () => false });
    assert.deepEqual(plan, { found: false, tasks: [], removeDirs: [], copies: [] });
});

test('shouldPlanMigrationCopyingOnlyMissingPrivateFilesAndNeverOldConfig', () => {
    const present = [
        OLD.installDir, OLD.userDataDir,
        path.join(OLD.userDataDir, 'programas.json'),
        path.join(OLD.userDataDir, 'preferencias.json'),
        path.join(OLD.userDataDir, 'claude-code.json'),
        path.join(OLD.dataDir, 'config.json'),
        path.join(NEW_USER_DIR, 'preferencias.json'), // já existe na nova: não sobrescreve
    ];
    const plan = planMigration({ fs: fakeFs(present), old: OLD, newUserDataDir: NEW_USER_DIR, taskExists: (t) => t === OLD.tasks[0] });
    assert.equal(plan.found, true);
    assert.deepEqual(plan.tasks, [OLD.tasks[0]]);
    assert.deepEqual(plan.removeDirs, [OLD.installDir]);
    assert.deepEqual(plan.copies, [
        [path.join(OLD.userDataDir, 'programas.json'), path.join(NEW_USER_DIR, 'programas.json')],
        [path.join(OLD.userDataDir, 'claude-code.json'), path.join(NEW_USER_DIR, 'claude-code.json')],
    ]);
    assert.ok(!JSON.stringify(plan).includes('config.json'));
});

test('shouldBuildBootTaskWithoutStoredPasswordAndWithRestart', () => {
    const xml = coreTaskXml({ userSid: USER_SID, ...PROGRAM });
    assert.match(xml, /<BootTrigger>/);
    assert.match(xml, /<LogonType>S4U<\/LogonType>/);
    assert.match(xml, /<RunLevel>LeastPrivilege<\/RunLevel>/);
    assert.match(xml, /<RestartOnFailure>/);
    // Volta sozinho depois de atualizar: repete a cada 5 min; MultipleInstances IgnoreNew evita um segundo núcleo.
    assert.match(xml, /<TimeTrigger><Repetition><Interval>PT5M<\/Interval><\/Repetition>/);
    assert.match(xml, /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/);
    assert.match(xml, /<Command>C:\\Program Files\\Ivy\\node\.exe<\/Command>/);
    assert.match(xml, /<Arguments>&quot;C:\\Program Files\\Ivy\\ivy\.cjs&quot; --nucleo<\/Arguments>/);
});

test('shouldBuildLogonTaskForInteractiveSession', () => {
    const xml = desktopTaskXml({ userSid: USER_SID, ...PROGRAM });
    assert.match(xml, new RegExp(`<LogonTrigger><Enabled>true</Enabled><UserId>${USER_SID}</UserId>`));
    assert.match(xml, /<LogonType>InteractiveToken<\/LogonType>/);
    // Sem janela de console: conhost em modo headless hospeda o node.exe.
    assert.match(xml, /<Command>[^<]*\\conhost\.exe<\/Command>/);
    assert.match(xml, /<Arguments>--headless &quot;C:\\Program Files\\Ivy\\node\.exe&quot; &quot;C:\\Program Files\\Ivy\\ivy\.cjs&quot; --desktop<\/Arguments>/);
});

test('shouldEscapeExecutablePathInTaskXml', () => {
    const xml = coreTaskXml({ userSid: USER_SID, nodePath: 'C:\\A&B\\<x>.exe', appPath: PROGRAM.appPath });
    assert.match(xml, /C:\\A&amp;B\\&lt;x&gt;\.exe/);
});

test('shouldRejectAppPathThatCouldBreakArgumentQuoting', () => {
    assert.throws(() => coreTaskXml({ userSid: USER_SID, ...PROGRAM, appPath: 'C:\\x" --desinstalar "' }), /inválido/);
});

test('shouldRejectInvalidUserSid', () => {
    assert.throws(() => coreTaskXml({ userSid: 'S-1-5-18', ...PROGRAM }), /SID/);
    assert.throws(() => desktopTaskXml({ userSid: '</UserId><x>', ...PROGRAM }), /SID/);
});

test('shouldApplyExplicitAclOnlyOnDataRootAndResetChildrenToInherit', () => {
    const { dataDirectoryAclCommands } = require('../src/install/installer');
    const [setOwner, rootAcl, resetChildren] = dataDirectoryAclCommands('C:\\ProgramData\\Ivy', USER_SID, true);
    assert.ok(setOwner.includes('/setowner'));
    assert.ok(rootAcl.includes('/inheritance:r'));
    assert.ok(!rootAcl.includes('/T'), '/inheritance:r com /T tirava o acesso de cada arquivo existente');
    assert.ok(rootAcl.includes(`*${USER_SID}:(OI)(CI)M`));
    assert.deepEqual(resetChildren.slice(1), ['/reset', '/T', '/C', '/Q']);
    assert.equal(resetChildren[0], 'C:\\ProgramData\\Ivy\\*');
});

test('shouldSkipChildResetOnEmptyDataDirectory', () => {
    const { dataDirectoryAclCommands } = require('../src/install/installer');
    assert.equal(dataDirectoryAclCommands('C:\\ProgramData\\Ivy', USER_SID, false).length, 2);
});
