const { withXcodeProject } = require("expo/config-plugins");

const {
  setNotificationSounds,
} = require("expo-notifications/plugin/build/withNotificationsIOS");

const { readdirSync } = require("node:fs");

const { join } = require("node:path");

module.exports = function withIosChimeSounds(config) {
  return withXcodeProject(config, (mod) => {
    const { projectRoot, projectName } = mod.modRequest;

    const directory = join(
      projectRoot,
      "../../standalone-plugins/chime/assets/sounds",
    );

    const sounds = readdirSync(directory)
      .filter((name) => name.endsWith(".wav"))
      .sort()
      .map((name) => join(directory, name));

    if (!sounds.length) throw new Error("Missing Chime notification sounds");
    setNotificationSounds(projectRoot, {
      sounds,
      project: mod.modResults,
      projectName,
    });

    return mod;
  });
};
