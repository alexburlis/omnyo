import { z } from "zod";
import {
  id,
  issue,
  mention,
  person,
  time,
  type Installation,
  type Reader,
  type Reference,
} from "./model.js";

const identity = "organization { id } viewer { id active app }";

const page = "pageInfo { hasNextPage endCursor }";

const actorFields = "id name active app";

const envelope = z.object({
  organization: z.object({ id }),
  viewer: z.object({ id, active: z.literal(true), app: z.literal(true) }),
});

const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().min(1).nullable() });

const stamp = z.object({ id, updatedAt: time });

const identified = z.object({ id });

const issues = z.object({
  issues: z.object({
    nodes: z.array(stamp.extend({ state: identified, assignee: identified.nullable() })),
    pageInfo,
  }),
});

const mentions = z.object({
  notifications: z.object({
    nodes: z.array(stamp.extend({ issueId: id, team: z.object({ id }) })),
    pageInfo,
  }),
});

export class LinearReader implements Reader {
  constructor(
    private readonly config: Pick<
      Installation,
      "organizationId" | "appUserId" | "teamIds" | "triggers"
    >,
    private readonly token: string,
    private readonly signal: AbortSignal,
    private readonly request = fetch,
  ) {}

  private async query<T>(
    query: string,
    variables: Record<string, string | string[] | null>,
    schema: z.ZodType<T>,
  ) {
    const response = await this.request("https://api.linear.app/graphql", {
      method: "POST",
      redirect: "error",
      signal: this.signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + this.token },
      body: JSON.stringify({ query, variables }),
    });

    if (!response.ok) throw new Error("Linear read unavailable");

    const { data } = z
      .object({ data: envelope.passthrough(), errors: z.never().optional() })
      .parse(await response.json());

    if (
      data.organization.id !== this.config.organizationId ||
      data.viewer.id !== this.config.appUserId
    )
      throw new Error("Linear identity changed");

    return schema.parse(data);
  }

  async verifyTeam(teamId: string) {
    const { team } = await this.query(
      `query BotTeam($id:String!) { ${identity} team(id:$id){ id name } }`,
      { id: teamId },
      z.object({ team: z.object({ id, name: z.string().min(1) }) }),
    );

    return team;
  }

  async issue(issueId: string) {
    const result = await this.query(
      `query BotIssue($id:String!) {
      ${identity}
      issue(id:$id) {
        id identifier title description url createdAt updatedAt archivedAt trashed
        team {id name} state {id name} assignee {id name} creator {${actorFields}}
        history(first:50,orderBy:updatedAt) { nodes {
          id createdAt updatedAt actor {${actorFields}}
          fromState {id name} toState {id name} fromAssigneeId toAssigneeId
        } }
      }
    }`,
      { id: issueId },
      z.object({ issue }),
    );

    return result.issue;
  }

  async actor(actorId: string, teamId: string) {
    const { user } = await this.query(
      `query BotActor($id:String!,$team:ID!) {
      ${identity}
      user(id:$id) { ${actorFields} teams(first:1,filter:{id:{eq:$team}}) {nodes {id}} }
    }`,
      { id: actorId, team: teamId },
      z.object({ user: person.extend({ teams: z.object({ nodes: z.array(z.object({ id })) }) }) }),
    );

    return user.teams.nodes[0]?.id === teamId ? user : null;
  }

  async mention(ref: Reference) {
    const result = await this.query(
      `query BotMention($id:String!) {
      ${identity}
      notification(id:$id) {
        ... on IssueNotification {
          id issueId type createdAt updatedAt user {id} actor {${actorFields}}
          comment {id createdAt updatedAt archivedAt body user {${actorFields}}}
        }
      }
    }`,
      { id: ref.id },
      z.object({ notification: mention }),
    );

    return result.notification;
  }

  private async pages(kind: "issue" | "mention", since: number, through: number) {
    const range = { from: new Date(since).toISOString(), to: new Date(through).toISOString() };
    const result: Reference[] = [];
    const cursors = new Set<string>();
    let after: string | null = null;

    for (;;) {
      this.signal.throwIfAborted();
      let info: z.infer<typeof pageInfo>;

      if (kind === "issue") {
        const data = await this.query(
          `query BotChanges($from:DateTimeOrDuration!,$to:DateTimeOrDuration!,$teams:[ID!]!,$after:String){
          ${identity}
          issues(first:50,after:$after,orderBy:updatedAt,includeArchived:true,
            filter:{team:{id:{in:$teams}},updatedAt:{gte:$from,lte:$to}}){
            nodes {id updatedAt state {id} assignee {id}} ${page}
          }
        }`,
          { ...range, teams: this.config.teamIds, after },
          issues,
        );

        for (const row of data.issues.nodes)
          result.push({
            type: kind,
            id: row.id,
            updatedAt: row.updatedAt,
            issueId: row.id,
            status: { state: row.state.id, assignee: row.assignee?.id ?? null },
          });
        info = data.issues.pageInfo;
      } else {
        const data = await this.query(
          `query BotMentions($from:DateTimeOrDuration!,$to:DateTimeOrDuration!,$after:String){
          ${identity}
          notifications(first:50,after:$after,orderBy:updatedAt,
            filter:{type:{in:["issueCommentMention","issueMention"]},updatedAt:{gte:$from,lte:$to}}){
            nodes {id updatedAt ... on IssueNotification {issueId team {id}}} ${page}
          }
        }`,
          { ...range, after },
          mentions,
        );

        for (const { team, ...row } of data.notifications.nodes) {
          if (this.config.teamIds.includes(team.id)) result.push({ type: kind, ...row });
        }

        info = data.notifications.pageInfo;
      }

      if (!info.hasNextPage) return result;

      if (!info.endCursor || cursors.has(info.endCursor)) throw new Error("Incomplete Linear page");
      after = info.endCursor;
      cursors.add(after);
    }
  }

  async changes(since: number, through: number) {
    const { triggers } = this.config;

    const [changed, mentioned] = await Promise.all([
      this.pages("issue", since, through),
      triggers.mentioned ? this.pages("mention", since, through) : [],
    ]);

    return [...changed, ...mentioned].sort(
      (a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || a.id.localeCompare(b.id, "en"),
    );
  }
}
