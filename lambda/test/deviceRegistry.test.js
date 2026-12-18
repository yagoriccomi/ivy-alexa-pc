'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../protocol/message');
const { createDeviceRegistry, deviceObjectKey } = require('../devices/deviceRegistry');

const HASH = 'a'.repeat(64);

function memoryStore() {
    const objects = new Map();
    return {
        objects,
        readObject: async (bucket, key) => objects.get(`${bucket}/${key}`),
        writeObject: async (bucket, key, body) => { objects.set(`${bucket}/${key}`, body); },
    };
}

test('shouldReturnUndefinedForAccountWithoutPc', async () => {
    const registry = createDeviceRegistry({ ...memoryStore(), bucket: 'b' });
    assert.equal(await registry.getDevice(HASH), undefined);
});

test('shouldStoreDeviceUnderHashedKeyAndReplaceOnNewPairing', async () => {
    const store = memoryStore();
    const registry = createDeviceRegistry({ ...store, bucket: 'b' });
    const first = { deviceId: 'pc-um-1234', pcKey: protocol.generatePcKey(), pairedAt: 1 };
    const second = { deviceId: 'pc-dois-5678', pcKey: protocol.generatePcKey(), pairedAt: 2 };
    await registry.putDevice(HASH, first);
    await registry.putDevice(HASH, second);
    assert.deepEqual(await registry.getDevice(HASH), second);
    assert.deepEqual([...store.objects.keys()], [`b/${deviceObjectKey(HASH)}`]);
    assert.equal(deviceObjectKey(HASH), `devices/${HASH}.json`);
});

test('shouldRejectInvalidHashOrRecord', async () => {
    const store = memoryStore();
    const registry = createDeviceRegistry({ ...store, bucket: 'b' });
    await assert.rejects(registry.getDevice('../segredo'));
    await assert.rejects(registry.putDevice(HASH, { deviceId: 'x', pcKey: 'curta' }));
    store.objects.set(`b/${deviceObjectKey(HASH)}`, '{"deviceId":"pc-um-1234","pcKey":"ruim"}');
    assert.equal(await registry.getDevice(HASH), undefined, 'registro corrompido = conta sem PC');
});
