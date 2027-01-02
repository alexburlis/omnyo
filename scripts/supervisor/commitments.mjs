import { createHash } from "node:crypto";

export {
  commitments,
  nonempty,
} from "../../apps/server/src/services/threads/continuation-review.ts";

export function scopeKey(goal, open) {
  return createHash("sha256")
    .update(JSON.stringify([goal, [...open].sort()]))
    .digest("hex");
}
