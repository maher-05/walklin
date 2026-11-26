import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

test('Android generates runtime release cleartext policy and retains the separate Metro resource', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'walklin-android-'));
  try {
    const source = await readFile(new URL('../plugins/withLanNetworkSecurity.js', import.meta.url), 'utf8');
    const module = { exports: {} };
    vm.runInNewContext(source, {
      module,
      require: name => ({
        'node:fs/promises': { mkdir, writeFile },
        'node:path': path,
        'expo/config-plugins': {
          withAndroidManifest: (config, mod) => mod(config),
          withDangerousMod: (config, [platform, mod]) => { assert.equal(platform, 'android'); return mod(config); },
        },
      })[name],
    });
    const config = await module.exports({
      modResults: { manifest: { application: [{}] } },
      modRequest: { platformProjectRoot: root },
    });
    assert.equal(config.modResults.manifest.application[0].$['android:networkSecurityConfig'], '@xml/walklin_network_security_config');
    for (const variant of ['main', 'debug']) {
      const xml = await readFile(path.join(root, 'app', 'src', variant, 'res', 'xml', 'walklin_network_security_config.xml'), 'utf8');
      assert.match(xml, /<base-config cleartextTrafficPermitted="true"\s*\/>/);
      assert.doesNotMatch(xml, /domain-config|trust-anchors|debug-overrides/);
    }
  } finally {
    await rm(root, { recursive: true });
  }
});
