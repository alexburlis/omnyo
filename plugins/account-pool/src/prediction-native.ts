import type { z } from "zod";
import {
  CodexAppServerTransport,
  isolatedEnvironment,
  type CodexAppServerNotification,
} from "./codex-app-server-transport.js";

type JsonValue = z.output<z.ZodJSONSchema>;

export type NativeNotification = CodexAppServerNotification;

export const WORKFLOW_POOL_MODEL_PROVIDER = "omnyo-account-pool";

export class NativeSession {
  private constructor(private readonly transport: CodexAppServerTransport) {}

  static async open(
    command: string,
    cwd: string,
    signal: AbortSignal,
    route: { baseUrl: string; capability: string },
    codexHome: string,
  ): Promise<NativeSession> {
    const provider = `model_providers.${WORKFLOW_POOL_MODEL_PROVIDER}`;

    const transport = await CodexAppServerTransport.start({
      command,
      args: [
        "app-server",
        "-c",
        "features.plugins=false",
        "-c",
        "features.hooks=false",
        "-c",
        "features.apps=false",
        "-c",
        `model_provider=${JSON.stringify(WORKFLOW_POOL_MODEL_PROVIDER)}`,
        "-c",
        `${provider}.name="OpenAI"`,
        "-c",
        `${provider}.base_url=${JSON.stringify(route.baseUrl)}`,
        "-c",
        `${provider}.wire_api="responses"`,
        "-c",
        `${provider}.requires_openai_auth=false`,
        "-c",
        `${provider}.supports_websockets=false`,
        "-c",
        `${provider}.env_http_headers.x-omnyo-workflow-token="OMNYO_WORKFLOW_CAPABILITY"`,
      ],
      cwd,
      env: {
        ...isolatedEnvironment(),
        CODEX_HOME: codexHome,
        HOME: codexHome,
        USERPROFILE: codexHome,
        OMNYO_WORKFLOW_CAPABILITY: route.capability,
      },
      signal,
      clientName: "omnyo_workflow_text",
      serverRequestErrorMessage:
        "Composer predictions cannot approve or execute tools",
      cancelMessage: "Prediction canceled",
    });

    return new NativeSession(transport);
  }

  request<Schema extends z.ZodType>(
    method: string,
    params: JsonValue,
    schema: Schema,
  ): Promise<z.output<Schema>> {
    return this.transport.request(method, params, schema);
  }

  onNotification(
    listener: (notification: NativeNotification) => void,
  ): () => void {
    return this.transport.onNotification(listener);
  }

  close(): Promise<void> {
    return this.transport.close();
  }
}
