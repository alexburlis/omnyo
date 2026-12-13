# Omnyo Worker for macOS

Omnyo Worker gives a machine its own entry in macOS Full Disk Access. It runs in the background without a window or Dock icon. You can manage this Mac from Omnyo on another device. The desktop app is optional.

## Set up the worker

You need macOS 13 or later, an Intel or Apple silicon Mac, and an Omnyo machine enrolled under your macOS user account with the official Node.js distribution. If this Mac is new, use **Machines → Add machine** on your controlling device and follow the terminal instructions on the worker Mac. For command-line enrollment, run `export OMNYO_MACOS_SETUP=cli OMNYO_MACOS_APP_BUNDLE=''` in that shell before the enrollment command and close that shell afterward. If it is already connected, keep the existing enrollment.

1. Download [Omnyo Worker 1.0.0](https://github.com/alexburlis/omnyo/releases/tag/macos-worker-v1.0.0) and its checksum. To check the download, run `shasum -a 256 -c OmnyoWorker-1.0.0-macOS-universal.zip.sha256` in the download folder.
2. Unzip the download. Move `OmnyoWorker.app` to `/Applications` and keep that filename.
3. In Terminal on the worker Mac, run the following without `sudo`.

   ```sh
   worker=/Applications/OmnyoWorker.app/Contents/MacOS/Omnyo
   "$worker" list
   ```

4. Replace `host_…` with the machine ID printed for your enrollment. If several appear, check the ID in Omnyo before choosing one.

   ```sh
   "$worker" attach host_…
   "$worker" status host_…
   ```

5. If your work needs access to protected files, open **System Settings → Privacy & Security → Full Disk Access** on this Mac. Click **+**, choose `/Applications/OmnyoWorker.app`, and turn on **Omnyo Worker**. macOS may ask you to authenticate. Only enable this for a machine and coordinator you trust. Commands and tools run by this worker can also access protected files.
6. Wait for active chats and terminals on this machine to finish. Sign out of macOS and sign back in to load the new service. Check the machine’s connection and permission status in Omnyo on your controlling device.

`status` checks the saved configuration and installed runtime. Only the running worker can confirm its effective permissions. Attaching changes one user launch agent for the next login. It preserves the machine ID, server, credentials, port and automatic Omnyo runtime updates. The native app is updated separately by replacing it with a newer signed release.

## Revert to the standalone Node service

Run `/Applications/OmnyoWorker.app/Contents/MacOS/Omnyo detach host_…` as the same user. When idle, sign out and back in, then verify the machine reconnects. Remove Omnyo Worker from Full Disk Access and move the app to the Trash once no other profiles use it. Detaching preserves enrollment.

## Build and test

On a Mac with Xcode, use a fresh absolute output directory and run these commands from the repository root. Tests use an isolated machine profile and an official signed Node.js binary on `PATH`.

```sh
node scripts/build-queue.mjs --label worker-tests -- bash apps/macos-worker/test.sh "$out/tests"
node scripts/build-queue.mjs --label worker-build -- bash apps/macos-worker/build.sh "$out/build"
```

The build produces a universal app with an ad hoc signature for development. For distribution, pass the Developer ID Application identity as the second argument to `build.sh`. Notarize the archive, staple the app, repack it and verify the downloaded app with Gatekeeper before distributing it.
