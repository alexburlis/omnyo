import type {
  PluginEventSourceDeclaration,
  PluginHookHandler,
  PluginHookName,
  ServerAccessProviderDeclaration,
} from "@omnyo/plugin-sdk";
import type {
  NormalizedPluginEnvironmentComposition,
  NormalizedPluginEnvironmentProvider,
  NormalizedPluginMachineProvider,
} from "@omnyo/plugin-sdk/internal/host-policy";
import { errorMessage } from "../lib/error-log-fields.js";

export interface PluginHookRegistration<K extends PluginHookName> {
  pluginId: string;
  handler: PluginHookHandler<K>;
}

export type PluginHookInvocation<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export async function invokePluginInline<T>(
  run: () => Promise<T>,
): Promise<PluginHookInvocation<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export const DEFAULT_PLUGIN_HOOK_TIMEOUT_MS = 10_000;

export async function invokeBridgedProvider<Record, T>(
  bridge:
    | {
        invokeProvider<U>(
          record: Record,
          label: string,
          run: () => Promise<U>,
        ): Promise<PluginHookInvocation<U>>;
      }
    | undefined,
  record: Record,
  label: string,
  run: () => Promise<T>,
): Promise<PluginHookInvocation<T>> {
  if (bridge === undefined) {
    return { ok: false, error: "plugin runtime is not available" };
  }

  return bridge.invokeProvider(record, label, run);
}

export interface PluginHookProvider {
  listHooks<K extends PluginHookName>(hook: K): PluginHookRegistration<K>[];

  invokeHook<T>(
    registration: PluginHookRegistration<PluginHookName>,
    label: string,
    run: () => Promise<T>,
  ): Promise<PluginHookInvocation<T>>;

  readonly decisionTimeoutMs: number;
}

let hookProvider: PluginHookProvider | undefined;

export function setPluginHookProvider(
  next: PluginHookProvider | undefined,
): void {
  hookProvider = next;
}

export function pluginHookProvider(): PluginHookProvider | undefined {
  return hookProvider;
}

export interface PluginEnvironmentProviderRecord {
  pluginId: string;
  provider: NormalizedPluginEnvironmentProvider;
  icon?: { bytes: Uint8Array; contentType: string; hash: string };
}

export interface PluginEnvironmentCompositionRecord {
  pluginId: string;
  composition: NormalizedPluginEnvironmentComposition;
  icon?: { bytes: Uint8Array; contentType: string; hash: string };
}

export interface PluginEnvironmentProviderBridge {
  listEnvironmentCompositions?(): PluginEnvironmentCompositionRecord[];
  listEnvironmentProviders(): PluginEnvironmentProviderRecord[];
  getEnvironmentProvider(
    id: string,
  ): PluginEnvironmentProviderRecord | undefined;
  invokeProvider<T>(
    record: PluginEnvironmentProviderRecord,
    label: string,
    run: () => Promise<T>,
  ): Promise<PluginHookInvocation<T>>;
  readonly decisionTimeoutMs: number;
}

let environmentBridge: PluginEnvironmentProviderBridge | undefined;

let environmentRecheckHandler: ((pluginId: string) => void) | undefined;

let provisioningRecheckHandler: ((threadId: string) => void) | undefined;

export function setPluginEnvironmentProviderBridge(
  next: PluginEnvironmentProviderBridge | undefined,
): void {
  environmentBridge = next;
}

export function listEnvironmentCompositions(): PluginEnvironmentCompositionRecord[] {
  return environmentBridge?.listEnvironmentCompositions?.() ?? [];
}

export function listEnvironmentProviders(): PluginEnvironmentProviderRecord[] {
  return environmentBridge?.listEnvironmentProviders() ?? [];
}

export function getEnvironmentProvider(
  id: string,
): PluginEnvironmentProviderRecord | undefined {
  return environmentBridge?.getEnvironmentProvider(id);
}

export async function invokeEnvironmentProvider<T>(
  record: PluginEnvironmentProviderRecord,
  label: string,
  run: () => Promise<T>,
): Promise<PluginHookInvocation<T>> {
  return invokeBridgedProvider(environmentBridge, record, label, run);
}

export function environmentProviderDecisionTimeoutMs(): number {
  return environmentBridge?.decisionTimeoutMs ?? DEFAULT_PLUGIN_HOOK_TIMEOUT_MS;
}

export function setEnvironmentProviderRecheckHandler(
  handler: ((pluginId: string) => void) | undefined,
): void {
  environmentRecheckHandler = handler;
}

export function requestEnvironmentProviderRecheck(pluginId: string): void {
  environmentRecheckHandler?.(pluginId);
}

export function setEnvironmentProvisioningRecheckHandler(
  handler: ((threadId: string) => void) | undefined,
): void {
  provisioningRecheckHandler = handler;
}

export function requestEnvironmentProvisioningRecheck(threadId: string): void {
  provisioningRecheckHandler?.(threadId);
}

export interface PluginMachineProviderRecord {
  pluginId: string;
  provider: NormalizedPluginMachineProvider;
  icon?: { bytes: Uint8Array; contentType: string; hash: string };
}

export interface PluginMachineProviderBridge {
  listMachineProviders(): PluginMachineProviderRecord[];
  getMachineProvider(id: string): PluginMachineProviderRecord | undefined;
  invokeProvider<T>(
    record: PluginMachineProviderRecord,
    label: string,
    run: () => Promise<T>,
  ): Promise<PluginHookInvocation<T>>;
  readonly decisionTimeoutMs: number;
}

let machineBridge: PluginMachineProviderBridge | undefined;

export function setPluginMachineProviderBridge(
  next: PluginMachineProviderBridge | undefined,
): void {
  machineBridge = next;
}

export function listMachineProviders(): PluginMachineProviderRecord[] {
  return machineBridge?.listMachineProviders() ?? [];
}

export function getMachineProvider(
  id: string,
): PluginMachineProviderRecord | undefined {
  return machineBridge?.getMachineProvider(id);
}

export async function invokeMachineProvider<T>(
  record: PluginMachineProviderRecord,
  label: string,
  run: () => Promise<T>,
): Promise<PluginHookInvocation<T>> {
  return invokeBridgedProvider(machineBridge, record, label, run);
}

export function machineProviderDecisionTimeoutMs(): number {
  return machineBridge?.decisionTimeoutMs ?? DEFAULT_PLUGIN_HOOK_TIMEOUT_MS;
}

export interface ServerAccessProviderRecord {
  pluginId: string;
  provider: ServerAccessProviderDeclaration;
}

export interface ServerAccessBridge {
  list(): ServerAccessProviderRecord[];
  invoke<T>(
    record: ServerAccessProviderRecord,
    run: () => Promise<T>,
  ): Promise<T>;
}

let serverAccessBridge: ServerAccessBridge | undefined;

let serverAccessRecheckHandler: ((pluginId: string) => void) | undefined;

export function setServerAccessBridge(
  value: ServerAccessBridge | undefined,
): void {
  serverAccessBridge = value;
}

export function listServerAccessProviders(): ServerAccessProviderRecord[] {
  return serverAccessBridge?.list() ?? [];
}

export async function invokeServerAccessProvider<T>(
  record: ServerAccessProviderRecord,
  run: () => Promise<T>,
): Promise<T> {
  if (!serverAccessBridge) {
    throw new Error("Server access provider is unavailable");
  }

  return serverAccessBridge.invoke(record, run);
}

export function setServerAccessRecheckHandler(
  handler: ((pluginId: string) => void) | undefined,
): void {
  serverAccessRecheckHandler = handler;
}

export function requestServerAccessRecheck(pluginId: string): void {
  serverAccessRecheckHandler?.(pluginId);
}

export interface PluginEventSourceRecord {
  pluginId: string;
  source: PluginEventSourceDeclaration;
}

export interface PluginEventSourceBridge {
  list(): PluginEventSourceRecord[];
  invoke<T>(
    record: PluginEventSourceRecord,
    label: string,
    run: () => Promise<T>,
  ): Promise<PluginHookInvocation<T>>;
}

let eventSourceBridge: PluginEventSourceBridge | undefined;

export function setPluginEventSourceBridge(
  value: PluginEventSourceBridge | undefined,
): void {
  eventSourceBridge = value;
}

export function listPluginEventSources(): PluginEventSourceRecord[] {
  return eventSourceBridge?.list() ?? [];
}

export async function invokePluginEventSource<T>(
  record: PluginEventSourceRecord,
  label: string,
  run: () => Promise<T>,
): Promise<PluginHookInvocation<T>> {
  if (eventSourceBridge === undefined) {
    return { ok: false, error: "plugin runtime is not available" };
  }

  return eventSourceBridge.invoke(record, label, run);
}
