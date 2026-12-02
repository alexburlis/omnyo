import { useCallback, useEffect, useState } from "react";
import { isNativeIosShell } from "@/lib/native-shell/native-shell";

export interface AudioInputDeviceOption {
  deviceId: string;
  label: string;
}

interface RefreshAudioInputDevicesOptions {
  requestPermission?: boolean;
}

const DEFAULT_AUDIO_INPUT_DEVICE_ID = "default";

const AUDIO_DEVICE_FOCUS_COOLDOWN_MS = 5_000;

interface AudioDeviceCacheEntry {
  devices: AudioInputDeviceOption[];
  hasDeviceAccess: boolean;
  lastFocusRefreshAt: number;
  inFlightEnumeration: Promise<MediaDeviceInfo[]> | null;
}

const audioDeviceCacheByMediaDevices = new WeakMap<
  MediaDevices,
  AudioDeviceCacheEntry
>();

function getAudioDeviceCache(
  mediaDevices: MediaDevices | null,
): AudioDeviceCacheEntry {
  if (mediaDevices === null) {
    return {
      devices: [],
      hasDeviceAccess: false,
      lastFocusRefreshAt: 0,
      inFlightEnumeration: null,
    };
  }

  let entry = audioDeviceCacheByMediaDevices.get(mediaDevices);

  if (entry === undefined) {
    entry = {
      devices: [],
      hasDeviceAccess: false,
      lastFocusRefreshAt: 0,
      inFlightEnumeration: null,
    };
    audioDeviceCacheByMediaDevices.set(mediaDevices, entry);
  }

  return entry;
}

function getMediaDevices(): MediaDevices | null {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices?.enumerateDevices
  ) {
    return null;
  }

  return navigator.mediaDevices;
}

function resolveAudioInputDeviceErrorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    switch (error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Microphone permission denied";
      case "NotFoundError":
      case "DevicesNotFoundError":
        return "No microphones found";
      default:
        return "Microphone devices unavailable";
    }
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim();
  }

  return "Microphone devices unavailable";
}

function audioInputDeviceLabel(
  device: Pick<MediaDeviceInfo, "label">,
  index: number,
): string {
  const label = device.label.trim();

  return label.length > 0 ? label : `Microphone ${index + 1}`;
}

export function audioInputDeviceOptions(
  devices: readonly Pick<MediaDeviceInfo, "deviceId" | "kind" | "label">[],
): AudioInputDeviceOption[] {
  const seenDeviceIds = new Set<string>();
  const options: AudioInputDeviceOption[] = [];

  for (const device of devices) {
    if (
      device.kind !== "audioinput" ||
      device.deviceId.length === 0 ||
      device.deviceId === DEFAULT_AUDIO_INPUT_DEVICE_ID ||
      seenDeviceIds.has(device.deviceId)
    ) {
      continue;
    }

    seenDeviceIds.add(device.deviceId);
    options.push({
      deviceId: device.deviceId,
      label: audioInputDeviceLabel(device, options.length),
    });
  }

  return options;
}

function stopMediaStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop());
}

export function useAudioInputDevices() {
  const [devices, setDevices] = useState<AudioInputDeviceOption[]>(
    () => getAudioDeviceCache(getMediaDevices()).devices,
  );

  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [hasDeviceAccess, setHasDeviceAccess] = useState(
    () => getAudioDeviceCache(getMediaDevices()).hasDeviceAccess,
  );

  const [isLoading, setIsLoading] = useState(false);

  const [isSupported, setIsSupported] = useState(
    () => getMediaDevices() !== null,
  );

  const refresh = useCallback(
    async (options: RefreshAudioInputDevicesOptions = {}) => {
      const mediaDevices = getMediaDevices();
      setIsSupported(mediaDevices !== null);

      if (mediaDevices === null) {
        setDevices([]);
        setErrorMessage(null);

        return;
      }

      const cache = getAudioDeviceCache(mediaDevices);
      setIsLoading(true);
      let permissionStream: MediaStream | null = null;

      try {
        if (options.requestPermission) {
          permissionStream = await mediaDevices.getUserMedia({ audio: true });
        }

        const enumerate = () => {
          if (cache.inFlightEnumeration === null) {
            cache.inFlightEnumeration = mediaDevices
              .enumerateDevices()
              .finally(() => {
                cache.inFlightEnumeration = null;
              });
          }

          return cache.inFlightEnumeration;
        };

        const availableDevices = await enumerate();

        if (
          permissionStream ||
          availableDevices.some(
            (device) => device.kind === "audioinput" && device.label.length > 0,
          )
        ) {
          cache.hasDeviceAccess = true;
          setHasDeviceAccess(true);
        }

        const nextDevices = audioInputDeviceOptions(availableDevices);
        cache.devices = nextDevices;
        setDevices(nextDevices);
        setErrorMessage(null);
      } catch (error) {
        setErrorMessage(resolveAudioInputDeviceErrorMessage(error));
      } finally {
        stopMediaStream(permissionStream);
        setIsLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    const mediaDevices = getMediaDevices();
    setIsSupported(mediaDevices !== null);

    if (mediaDevices === null) {
      return;
    }

    const cache = getAudioDeviceCache(mediaDevices);

    if (!isNativeIosShell()) {
      const now = Date.now();

      if (
        cache.devices.length === 0 ||
        now - cache.lastFocusRefreshAt >= AUDIO_DEVICE_FOCUS_COOLDOWN_MS
      ) {
        cache.lastFocusRefreshAt = now;
        void refresh();
      }
    }

    const handleDeviceChange = () => {
      cache.lastFocusRefreshAt = Date.now();
      void refresh();
    };

    const handleResumeRefresh = () => {
      const now = Date.now();

      if (now - cache.lastFocusRefreshAt < AUDIO_DEVICE_FOCUS_COOLDOWN_MS) {
        return;
      }

      cache.lastFocusRefreshAt = now;
      void refresh();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") handleResumeRefresh();
    };

    window.addEventListener("focus", handleResumeRefresh);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    mediaDevices.addEventListener("devicechange", handleDeviceChange);

    return () => {
      mediaDevices.removeEventListener("devicechange", handleDeviceChange);
      window.removeEventListener("focus", handleResumeRefresh);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [refresh]);

  return {
    devices,
    hasDeviceAccess,
    errorMessage,
    isLoading,
    isSupported,
    refresh,
  };
}
