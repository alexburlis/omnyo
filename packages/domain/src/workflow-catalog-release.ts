export interface WorkflowCatalogReleaseInput {
  readonly id: string;
  readonly label: string;
  readonly type: string;
}

export interface WorkflowCatalogRelease {
  readonly revision: number;
  readonly sha256: string;
  readonly candidateBudget: {
    readonly target: number;
    readonly limit: number;
  };
  readonly schedule: {
    readonly cron: string;
    readonly tz: string;
  };
  readonly capabilities: readonly string[];
  readonly inputs: readonly WorkflowCatalogReleaseInput[];
}

export const weeklyContentFeedRelease: WorkflowCatalogRelease = {
  revision: 2,
  sha256: "95c025bcf1ad32734e69fd000ca17abcba70b5508a8a57c760456d566133e5c5",
  candidateBudget: {
    target: 7,
    limit: 14,
  },
  schedule: {
    cron: "0 9 * * 1",
    tz: "America/Toronto",
  },
  capabilities: ["model-text", "write-run-artifacts"],
  inputs: [
    {
      id: "startup",
      label: "Startup name",
      type: "text",
    },
    {
      id: "audience",
      label: "Audience",
      type: "text",
    },
    {
      id: "product-facts",
      label: "Product facts and supplied evidence",
      type: "text",
    },
    {
      id: "reference-urls",
      label: "Supplied source URLs (one per line)",
      type: "text",
    },
    {
      id: "inventory",
      label: "Existing topics and canonical inventory",
      type: "text",
    },
    {
      id: "example-content",
      label: "Example content",
      type: "text",
    },
    {
      id: "terminology",
      label: "Preferred terminology",
      type: "text",
    },
    {
      id: "exclusions",
      label: "Topics and claims to exclude",
      type: "text",
    },
    {
      id: "output-language",
      label: "Output language",
      type: "text",
    },
    {
      id: "output-format",
      label: "Output format",
      type: "text",
    },
    {
      id: "timezone",
      label: "Timezone",
      type: "timezone",
    },
    {
      id: "delivery-weekday",
      label: "First delivery weekday (1 is Monday, 7 is Sunday)",
      type: "integer",
    },
  ],
};

export const weeklyContentFeedWorkflow =
  '{"description":"Produce seven independently reviewed Markdown drafts and a seven-day delivery calendar using your startup’s supplied facts.","flow":{"engine":"weekly-content-feed","kind":"graph","maxCandidates":14,"reviewer":{"prompt":"Independently review the supplied draft against the supplied evidence and editorial rules. Return only JSON: candidateId, draftDigest, outcome (accepted, rejected, revise), reason. Reject unsupported claims, repeated canonical topics, and incomplete drafts. Do not publish or request tools."},"targetCount":7,"writer":{"prompt":"Write one original draft for the recipient’s startup using the supplied facts. Return only JSON: candidateId, canonicalTopic, title, body, sources. Use only supplied evidence. Distinguish hypotheses. Do not publish or request tools."}},"inputs":[{"default":"Mosslight Workshop","id":"startup","label":"Startup name","type":"text"},{"default":"Organizers of neighborhood seed swaps","id":"audience","label":"Audience","type":"text"},{"default":"Mosslight Workshop is fictional. Members can record seed names and planned swap dates.","id":"product-facts","label":"Product facts and supplied evidence","type":"text"},{"default":"","id":"reference-urls","label":"Supplied source URLs (one per line)","type":"text"},{"default":"","id":"inventory","label":"Existing topics and canonical inventory","type":"text"},{"default":"","id":"example-content","label":"Example content","type":"text"},{"default":"seed swap","id":"terminology","label":"Preferred terminology","type":"text"},{"default":"Pricing or claims about real customers","id":"exclusions","label":"Topics and claims to exclude","type":"text"},{"default":"English","id":"output-language","label":"Output language","type":"text"},{"default":"Markdown","id":"output-format","label":"Output format","type":"text"},{"default":"America/Toronto","id":"timezone","label":"Timezone","type":"timezone"},{"default":4,"id":"delivery-weekday","label":"First delivery weekday (1 is Monday, 7 is Sunday)","type":"integer"}],"revision":2,"schemaVersion":1,"skills":[{"body":"Use the recipient’s pinned facts, reference URLs, and existing topic inventory. Prefer new canonical topics with specific evidence. Treat example content as style input only.","id":"weekly.inventory","title":"Inventory and sourcing"},{"body":"Define one audience problem and one original angle. Plan a concrete example and check every factual claim against the supplied evidence.","id":"weekly.brief","title":"Brief"},{"body":"Draft one candidate with a concise title and useful original detail. Use the chosen language and Markdown structure. Preserve canonical topic identity and cite only the supplied URLs.","id":"weekly.draft","title":"Draft"},{"body":"Review the exact submitted draft digest against the frozen inventory and supplied evidence. Accept only original complete drafts with supported claims. Request a revision for a correctable issue or reject an unsupported or repeated topic.","id":"weekly.review","title":"Independent review"}],"templateId":"weekly-content-feed","title":"Weekly Content Feed","trigger":{"kind":"weekly","time":"09:00","timezone":"America/Toronto","weekday":1}}';
