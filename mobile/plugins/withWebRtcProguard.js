const fs = require('node:fs/promises');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

const rule = '-dontwarn org.webrtc.Dav1dDecoder$Natives';

module.exports = function withWebRtcProguard(config) {
  return withDangerousMod(config, ['android', async config => {
    const rulesPath = path.join(config.modRequest.platformProjectRoot, 'app', 'proguard-rules.pro');
    let rules = '';
    try {
      rules = await fs.readFile(rulesPath, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!rules.split(/\r?\n/).includes(rule)) {
      await fs.writeFile(rulesPath, `${rules.trimEnd()}\n\n# Optional AV1 decoder class is not packaged by react-native-webrtc.\n${rule}\n`);
    }
    return config;
  }]);
};
