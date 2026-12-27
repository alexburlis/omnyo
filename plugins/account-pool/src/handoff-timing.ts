import { channel } from "node:diagnostics_channel";
import { createHash } from "node:crypto";

export interface HandoffSample {
  ingressAtMs: number;
  thread: string | null;
  output: string | null;
  stagesMs: Record<string, number>;
  attempt: number;
  status: number | null;
}

export type HandoffReporter = (sample: HandoffSample) => void;

export class HandoffTiming {
  private readonly start = performance.now();
  private readonly ingressAtMs = Date.now();
  private stagesMs: Record<string, number> = {};
  private attempt = 0;
  private thread: string | null = null;
  private output: string | null = null;

  constructor(private readonly report: HandoffReporter) {}

  mark(stage: string) {
    let key = stage;

    for (let index = 2; Object.hasOwn(this.stagesMs, key); index++)
      key = stage + "." + index;
    this.stagesMs[key] =
      Math.round((performance.now() - this.start) * 100) / 100;
  }

  parsed(affinity: string | null, output?: string) {
    if (affinity?.startsWith("session:")) {
      this.thread = createHash("sha256")
        .update(affinity.slice(8))
        .digest("hex")
        .slice(0, 24);
    }

    this.output = output ?? null;
  }

  async dispatch(send: () => Promise<Response>): Promise<Response> {
    const created = channel("undici:request:create");
    const headers = channel("undici:client:sendHeaders");
    const uploaded = channel("undici:request:bodySent");
    let request: object | undefined;

    function requestOf(message: unknown) {
      if (
        message &&
        typeof message === "object" &&
        "request" in message &&
        message.request &&
        typeof message.request === "object"
      )
        return message.request;
    }

    const identify = (message: unknown) => {
      const current = requestOf(message);

      if (!current || !("method" in current) || current.method !== "POST")
        return;
      request = current;
      this.mark("requestCreated");
    };

    const sending = (message: unknown) => {
      if (request && requestOf(message) === request) this.mark("sendHeaders");
    };

    const sent = (message: unknown) => {
      if (request && requestOf(message) === request) this.mark("bodySent");
    };

    headers.subscribe(sending);
    uploaded.subscribe(sent);

    try {
      created.subscribe(identify);
      let response: Promise<Response>;

      try {
        this.sent();
        response = send();
      } finally {
        created.unsubscribe(identify);
      }

      return await response;
    } finally {
      headers.unsubscribe(sending);
      uploaded.unsubscribe(sent);
    }
  }

  sent() {
    this.attempt++;
    this.mark("send");
  }

  finish(status: number | null) {
    this.mark("response");
    this.report({
      ingressAtMs: this.ingressAtMs,
      thread: this.thread,
      output: this.output,
      stagesMs: this.stagesMs,
      attempt: this.attempt,
      status,
    });
    this.stagesMs = {};
  }
}
