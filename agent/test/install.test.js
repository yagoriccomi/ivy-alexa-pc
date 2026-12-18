'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSecrets } = require('../../lambda/config/secretsLoader');
const { validateAgentConfig } = require('../src/config/agentConfig');
const { normalizeBrokerUrl, isValidSkillId, generateIdentity, buildConfigFiles } = require('../src/install/secretsFactory');
const { coreTaskXml, desktopTaskXml } = require('../src/install/windowsTasks');

const USER_SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const PROGRAM = Object.freeze({
    nodePath: 'C:\\Program Files\\Ivy\\node.exe',
    appPath: 'C:\\Program Files\\Ivy\\ivy.cjs',
});
const ANSWERS = {
    brokerUrl: 'mqtts://abc123.s1.eu.hivemq.cloud:8883',
    pcUser: 'pc-ivy',
    pcPassword: 'senha-pc',
    alexaUser: 'alexa-ivy',
    alexaPassword: 'senha-alexa',
    skillId: 'amzn1.ask.skill.12345678-90ab-cdef-1234-567890abcdef',
};

test('shouldNormalizeBrokerAddressToTlsUrl', () => {
    assert.equal(normalizeBrokerUrl('abc123.s1.eu.hivemq.cloud'), 'mqtts://abc123.s1.eu.hivemq.cloud:8883');
    assert.equal(normalizeBrokerUrl(' mqtts://ABC.s1.eu.hivemq.cloud:8883/ '), 'mqtts://abc.s1.eu.hivemq.cloud:8883');
    const pastedSkillId = 'amzn1.ask.skill.72c3ff9a-ae21-4e2a-8ab1-79f8da5cd1da';
    const websocketUrl = 'abc.s1.eu.hivemq.cloud:8884/mqtt';
    for (const bad of ['', 'localhost', 'abc.cloud:porta', 'http://abc.cloud', 'abc.cloud:8883:1', 'a b.cloud', pastedSkillId, websocketUrl, '10.0.0.1']) {
        assert.equal(normalizeBrokerUrl(bad), undefined, bad);
    }
});

test('shouldValidateSkillIdFormat', () => {
    assert.equal(isValidSkillId(ANSWERS.skillId), true);
    assert.equal(isValidSkillId('amzn1.ask.skill.curto'), false);
});

test('shouldGenerateUniqueStrongIdentity', () => {
    const first = generateIdentity();
    const second = generateIdentity();
    assert.notEqual(first.hmacSecret, second.hmacSecret);
    assert.notEqual(first.deviceId, second.deviceId);
    assert.ok(first.hmacSecret.length >= 43);
});

test('shouldProduceConfigsAcceptedByAgentAndSkillWithSameSharedSecret', () => {
    const { agentConfig, alexaSecrets } = buildConfigFiles(generateIdentity(), ANSWERS);
    const agent = validateAgentConfig(agentConfig);
    const skill = validateSecrets(alexaSecrets);
    assert.equal(agent.hmacSecret, skill.hmacSecret);
    assert.equal(agent.deviceId, skill.deviceId);
    assert.equal(agent.mqtt.username, 'pc-ivy');
    assert.equal(skill.mqtt.username, 'alexa-ivy');
    assert.ok(!JSON.stringify(alexaSecrets).includes('senha-pc'), 'senha do PC não vai para a nuvem');
    assert.ok(!('pipeSecret' in alexaSecrets));
});

test('shouldBuildBootTaskWithoutStoredPasswordAndWithRestart', () => {
    const xml = coreTaskXml({ userSid: USER_SID, ...PROGRAM });
    assert.match(xml, /<BootTrigger>/);
    assert.match(xml, /<LogonType>S4U<\/LogonType>/);
    assert.match(xml, /<RunLevel>LeastPrivilege<\/RunLevel>/);
    assert.match(xml, /<RestartOnFailure>/);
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
