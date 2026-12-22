'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const { startTray, menuFlags, TrayCommand } = require('../src/desktop/trayController');

const silentLogger = { info() {}, warn() {}, error() {} };

test('shouldHideUpdateAndDeployWithoutRepository', () => {
    const exists = (present) => ({ existsSync: (file) => present.includes(file) });
    assert.deepEqual(menuFlags({ deployScript: 'R\scripts\deploy.ps1', claudeEnabled: false, fs: exists([]) }), { repo: false, claudeEnabled: false });
    assert.deepEqual(menuFlags({ deployScript: 'R\scripts\deploy.ps1', claudeEnabled: true, fs: exists(['R\scripts\deploy.ps1']) }), { repo: true, claudeEnabled: true });
});

function fakeTray(menuActions) {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    const spawned = [];
    startTray({
        trayScript: 'tray.ps1', statusFile: 's.json', logFile: 'C:\L\agent.log', logger: silentLogger, onExit() {},
        session: { pause() {}, resume() {}, shutdownCore() {} }, menuActions,
        spawn: (file, args) => { spawned.push(args); return child; },
    });
    const send = async (line) => { child.stdout.write(`${line}\n`); await new Promise((r) => setTimeout(r, 10)); };
    return { send, spawned };
}

test('shouldPassLogFileToTrayForCopyLog', () => {
    const { spawned } = fakeTray({});
    const args = spawned[0];
    assert.equal(args[args.indexOf('-LogFile') + 1], 'C:\L\agent.log');
});

test('shouldRouteFixedPairingAnswersAndClaudeToggle', async () => {
    const calls = [];
    const { send } = fakeTray({
        [TrayCommand.PAIR_YES]: (id) => calls.push(['yes', id]),
        [TrayCommand.PAIR_NO]: (id) => calls.push(['no', id]),
        [TrayCommand.CLAUDE_TOGGLE]: () => calls.push(['toggle']),
        [TrayCommand.PAIRING_CODE]: () => calls.push(['code']),
    });
    await send('pair_yes 3');
    await send('pair_no 4');
    await send('claude_toggle');
    await send('pairing_code');
    assert.deepEqual(calls, [['yes', '3'], ['no', '4'], ['toggle'], ['code']]);
});
