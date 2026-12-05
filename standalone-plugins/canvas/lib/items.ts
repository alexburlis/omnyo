import { createHash, randomUUID } from "node:crypto";
import ipaddr from "ipaddr.js";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { CanvasAccess, publishTo, type Actor } from "./access";
import type { CanvasService } from "./service";
import { CanvasError } from "./errors";
import {
  itemAccessSchema,
  itemFieldsSchema,
  itemNodeSchema,
  itemPermissionSchema,
  itemRealtimeChannel,
  itemRpc,
  type CanvasItem,
} from "./item-contract";

const rowSchema = z.object({
  item_id: z.string(),
  thread_id: z.string(),
  node_id: z.string(),
  retired: z.number(),
  last_published: z.string().nullable(),
});

type ItemRow = z.infer<typeof rowSchema>;

function publicHref(href: string | null): string | null {
  if (href === null) return null;
  let url: URL;

  try {
    url = new URL(href);
  } catch {
    return null;
  }

  const hostname = url.hostname.replace(/^\[|\]$/gu, "").toLowerCase();

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname === "omnyo.link" ||
    hostname.endsWith(".omnyo.link")
  )
    return null;

  if (ipaddr.isValid(hostname) && ipaddr.parse(hostname).range() !== "unicast") return null;

  if (
    /^\/(?:api|thread|threads|project|projects|plugin|plugins|file|files|attachment|attachments)(?:\/|$)/u.test(
      url.pathname,
    )
  )
    return null;

  return url.href;
}

export class CanvasItems {
  private db;
  constructor(
    private api: PluginApi,
    private access: CanvasAccess,
    private service: CanvasService,
  ) {
    this.db = api.storage.database();
    access.attachItems(this);
  }
  private row(itemId: string): ItemRow | null {
    const row = this.db.prepare("SELECT * FROM canvas_items WHERE item_id=?").get(itemId);

    return row === undefined ? null : rowSchema.parse(row);
  }
  private active(row: ItemRow): boolean {
    return (
      row.retired === 0 &&
      this.db
        .prepare(
          "SELECT 1 FROM nodes n JOIN canvas_threads t ON t.thread_id=n.thread_id LEFT JOIN canvas_regions r ON r.id=n.thread_id LEFT JOIN canvas_projects p ON p.project_id=r.project_id WHERE n.thread_id=? AND n.id=? AND n.archived=0 AND t.enabled=1 AND r.archived_at IS NULL AND p.archived_at IS NULL",
        )
        .get(row.thread_id, row.node_id) !== undefined
    );
  }
  private level(actor: Actor, row: ItemRow) {
    if (!this.active(row) || this.access.generation(actor.userId) === null) return null;
    const board = this.access.boardLevel(actor, row.thread_id);

    if (board === "owner" || board === "edit") return board;

    const grant = this.db
      .prepare(
        "SELECT permission FROM canvas_item_grants WHERE item_id=? AND user_id=? AND membership_generation=?",
      )
      .get(row.item_id, actor.userId, this.access.generation(actor.userId));

    return grant === undefined
      ? board
      : z.object({ permission: itemPermissionSchema }).parse(grant).permission;
  }
  private require(actor: Actor, itemId: string) {
    const row = this.row(itemId);
    const level = row === null ? null : this.level(actor, row);

    if (row === null || level === null) throw new CanvasError("Canvas item not found");

    return { row, level };
  }
  private content(row: ItemRow) {
    const node = this.service.inspect(row.thread_id, row.node_id).node;

    return itemNodeSchema.parse({
      kind: node.kind,
      title: node.title,
      body: node.body,
      tone: node.tone,
      href: publicHref(node.href),
      language: node.language,
      html: node.binding || node.evidence ? null : node.html,
      options: node.options,
      recommended: node.recommended,
      progress: node.progress,
      state: node.state,
      assetId: node.assetId,
    });
  }
  private version(node: z.infer<typeof itemNodeSchema>) {
    return createHash("sha256").update(JSON.stringify(node)).digest("hex");
  }
  get(actor: Actor, itemId: string): CanvasItem {
    const { row, level } = this.require(actor, itemId);
    const node = this.content(row);

    const comments = z
      .array(
        z.object({ id: z.string(), userId: z.string(), body: z.string(), createdAt: z.number() }),
      )
      .parse(
        this.db
          .prepare(
            "SELECT id,user_id AS userId,body,created_at AS createdAt FROM canvas_item_comments WHERE item_id=? ORDER BY created_at,id",
          )
          .all(itemId),
      );

    return { itemId, level, version: this.version(node), node, comments };
  }
  list(actor: Actor): CanvasItem[] {
    return z
      .array(rowSchema)
      .parse(this.db.prepare("SELECT * FROM canvas_items WHERE retired=0 ORDER BY item_id").all())
      .flatMap((row) => (this.level(actor, row) === null ? [] : [this.get(actor, row.item_id)]));
  }
  accessGet(actor: Actor, board: string, nodeId: string) {
    const resolved = this.service.resolveBoard(board);
    this.access.requireAdmin(actor, { board: resolved });
    this.service.inspect(resolved, nodeId);

    let row = this.db
      .prepare("SELECT item_id FROM canvas_items WHERE thread_id=? AND node_id=? AND retired=0")
      .get(resolved, nodeId);

    if (row === undefined) {
      row = { item_id: `ci_${randomUUID()}` };
      this.db
        .prepare("INSERT INTO canvas_items(item_id,thread_id,node_id) VALUES(?,?,?)")
        .run(z.object({ item_id: z.string() }).parse(row).item_id, resolved, nodeId);
    }

    return this.accessResult(z.object({ item_id: z.string() }).parse(row).item_id);
  }
  private accessResult(itemId: string) {
    this.db
      .prepare(
        "DELETE FROM canvas_item_grants WHERE item_id=? AND NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE json_extract(j.value,'$.userId')=canvas_item_grants.user_id AND json_extract(j.value,'$.membershipGeneration')=canvas_item_grants.membership_generation)",
      )
      .run(itemId, JSON.stringify(this.access.members()));

    const members = z
      .array(z.object({ userId: z.string(), level: itemPermissionSchema, generation: z.number() }))
      .parse(
        this.db
          .prepare(
            "SELECT user_id AS userId,permission AS level,membership_generation AS generation FROM canvas_item_grants WHERE item_id=? ORDER BY user_id",
          )
          .all(itemId),
      )
      .filter((member) => this.access.generation(member.userId) === member.generation)
      .map(({ userId, level }) => ({ userId, level }));

    return itemAccessSchema.parse({ itemId, members });
  }
  accessSet(actor: Actor, input: z.infer<(typeof itemRpc)["item.access.set"]["input"]>) {
    const { row } = this.require(actor, input.itemId);
    this.access.requireAdmin(actor, { board: row.thread_id });
    const members = new Map<string, number>();

    for (const member of input.members) {
      const generation = this.access.generation(member.userId);

      if (generation === null) throw new CanvasError("That person isn't on your team.");

      if (members.has(member.userId)) throw new CanvasError("Each person can be listed once.");
      members.set(member.userId, generation);
    }

    const before = this.audience(row);
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM canvas_item_grants WHERE item_id=?").run(input.itemId);

      for (const member of input.members)
        this.db
          .prepare(
            "INSERT INTO canvas_item_grants(item_id,user_id,permission,membership_generation) VALUES(?,?,?,?)",
          )
          .run(input.itemId, member.userId, member.level, members.get(member.userId));
    })();
    this.publish(row, before);

    return this.accessResult(input.itemId);
  }
  edit(actor: Actor, input: z.infer<(typeof itemRpc)["item.edit"]["input"]>) {
    const { row, level } = this.require(actor, input.itemId);

    if (level !== "edit" && level !== "owner")
      throw new CanvasError("You can view this item but not edit it.");

    if (this.version(this.content(row)) !== input.expectedVersion)
      throw new CanvasError("This item changed. Read it again before editing.");
    const fields = itemFieldsSchema.parse(input.fields);

    if (Object.keys(fields).length === 0)
      throw new CanvasError("Name at least one field to change.");
    const inspection = this.service.inspect(row.thread_id, row.node_id);
    this.service.edit(
      row.thread_id,
      { id: row.node_id, fields, expectedVersions: inspection.fieldVersions },
      "human",
    );
    this.publish(row);

    return this.get(actor, input.itemId);
  }
  comment(actor: Actor, input: z.infer<(typeof itemRpc)["item.comment"]["input"]>) {
    const { row, level } = this.require(actor, input.itemId);

    if (level === "view") throw new CanvasError("You can view this item but not comment on it.");
    this.service.assertWritable(row.thread_id, "human");
    this.db
      .prepare(
        "INSERT INTO canvas_item_comments(id,item_id,user_id,body,created_at) VALUES(?,?,?,?,?)",
      )
      .run(randomUUID(), input.itemId, actor.userId, input.body, Date.now());
    this.publish(row);

    return this.get(actor, input.itemId);
  }
  canReadAsset(actor: Actor, assetId: string) {
    const rows = z
      .array(rowSchema)
      .parse(
        this.db
          .prepare(
            "SELECT i.* FROM canvas_items i JOIN nodes n ON n.thread_id=i.thread_id AND n.id=i.node_id WHERE i.retired=0 AND n.asset_id=? AND n.archived=0",
          )
          .all(assetId),
      );

    return rows.some((row) => this.level(actor, row) !== null);
  }
  private audience(row: ItemRow) {
    const grants = z
      .array(z.object({ user_id: z.string(), membership_generation: z.number() }))
      .parse(
        this.db
          .prepare("SELECT user_id,membership_generation FROM canvas_item_grants WHERE item_id=?")
          .all(row.item_id),
      );

    return [
      ...new Set([
        ...this.access.boardAudience(row.thread_id),
        ...grants
          .filter((grant) => this.access.generation(grant.user_id) === grant.membership_generation)
          .map((grant) => grant.user_id),
      ]),
    ];
  }
  private fingerprint(row: ItemRow) {
    if (!this.active(row)) return "retired";

    return createHash("sha256")
      .update(
        JSON.stringify({
          node: this.content(row),
          comments: this.db
            .prepare("SELECT id FROM canvas_item_comments WHERE item_id=? ORDER BY id")
            .all(row.item_id),
        }),
      )
      .digest("hex");
  }
  private publish(row: ItemRow, before: string[] = []) {
    const audience = [...new Set([...before, ...this.audience(row)])];

    for (const userId of audience) {
      const member = this.access.members().find((member) => member.userId === userId);

      if (!member) continue;
      const actor: Actor = { userId, role: member.role, via: "rpc" };
      publishTo(
        this.api,
        itemRealtimeChannel,
        {
          itemId: row.item_id,
          item: this.level(actor, row) === null ? null : this.get(actor, row.item_id),
        },
        [userId],
      );
    }

    if (!this.active(row))
      this.db.prepare("DELETE FROM canvas_item_grants WHERE item_id=?").run(row.item_id);
    const fingerprint = this.fingerprint(row);
    this.db
      .prepare("UPDATE canvas_items SET last_published=? WHERE item_id=?")
      .run(fingerprint, row.item_id);
  }
  publishRetired() {
    const rows = z
      .array(rowSchema)
      .parse(
        this.db
          .prepare("SELECT * FROM canvas_items WHERE retired=1 AND last_published IS NOT 'retired'")
          .all(),
      );

    for (const row of rows) this.publish(row);
  }
  publishBoard(board: string) {
    const rows = z
      .array(rowSchema)
      .parse(this.db.prepare("SELECT * FROM canvas_items WHERE thread_id=?").all(board));

    for (const row of rows) {
      const fingerprint = this.fingerprint(row);

      if (row.last_published !== fingerprint) this.publish(row);
    }
  }
  pruneMember(userId: string) {
    this.db
      .prepare("DELETE FROM canvas_item_grants WHERE user_id=? AND membership_generation IS NOT ?")
      .run(userId, this.access.generation(userId));
  }
}
