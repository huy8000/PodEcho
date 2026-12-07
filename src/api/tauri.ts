import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  AppPreferences,
  EnvironmentStatus,
  KubeContext,
  LogStreamEvent,
  NamespaceListResult,
  NamespaceResourcesSnapshot,
} from "../types/k8s";

export async function checkEnvironment(): Promise<EnvironmentStatus> {
  return invoke<EnvironmentStatus>("check_environment");
}

export async function setKubectlPath(path: string | null): Promise<EnvironmentStatus> {
  return invoke<EnvironmentStatus>("set_kubectl_path", { path });
}

export async function getPreferences(): Promise<AppPreferences> {
  return invoke<AppPreferences>("get_preferences");
}

export async function saveLastSelection(
  context: string,
  namespace: string | null,
): Promise<void> {
  return invoke("save_last_selection", { context, namespace });
}

export async function addCustomNamespace(
  context: string,
  namespace: string,
): Promise<string[]> {
  return invoke<string[]>("add_custom_namespace", { context, namespace });
}

export async function listContexts(): Promise<KubeContext[]> {
  return invoke<KubeContext[]>("list_contexts");
}

export async function listNamespaces(
  context: string,
  defaultNs: string | null,
): Promise<NamespaceListResult> {
  return invoke<NamespaceListResult>("list_namespaces", { context, defaultNs });
}

export async function listResources(
  context: string,
  namespace: string,
): Promise<NamespaceResourcesSnapshot> {
  return invoke<NamespaceResourcesSnapshot>("list_resources", { context, namespace });
}

export async function startLogStream(params: {
  context: string;
  namespace: string;
  podName: string;
  containerName: string;
  tailLines?: number;
  sinceTime?: string | null;
  preserveExisting?: boolean;
  onEvent: (event: LogStreamEvent) => void;
}): Promise<number> {
  const channel = new Channel<LogStreamEvent>();
  channel.onmessage = params.onEvent;
  return invoke<number>("start_log_stream", {
    context: params.context,
    namespace: params.namespace,
    podName: params.podName,
    containerName: params.containerName,
    tailLines: params.tailLines ?? 500,
    sinceTime: params.sinceTime ?? null,
    preserveExisting: params.preserveExisting ?? false,
    onEvent: channel,
  });
}

export async function stopLogStream(): Promise<void> {
  return invoke("stop_log_stream");
}
