const fs = require('node:fs/promises');
const path = require('node:path');
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

// Android cannot update a domain allowlist at runtime. The API transport
// validates literal private IPv4 addresses and refuses redirects before sending.
const mainNetworkSecurityXml = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true" />
</network-security-config>
`;

const debugNetworkSecurityXml = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true" />
</network-security-config>
`;

module.exports = function withLanNetworkSecurity(config) {
  config = withAndroidManifest(config, config => {
    const application = config.modResults.manifest.application?.[0];
    if (!application) throw new Error('Android manifest is missing its application element.');
    application.$ ??= {};
    application.$['android:networkSecurityConfig'] = '@xml/walklin_network_security_config';
    return config;
  });
  return withDangerousMod(config, ['android', async config => {
    const resources = path.join(config.modRequest.platformProjectRoot, 'app', 'src');
    const main = path.join(resources, 'main', 'res', 'xml');
    const debug = path.join(resources, 'debug', 'res', 'xml');
    await fs.mkdir(main, { recursive: true });
    await fs.mkdir(debug, { recursive: true });
    await fs.writeFile(path.join(main, 'walklin_network_security_config.xml'), mainNetworkSecurityXml);
    await fs.writeFile(path.join(debug, 'walklin_network_security_config.xml'), debugNetworkSecurityXml);
    return config;
  }]);
};

