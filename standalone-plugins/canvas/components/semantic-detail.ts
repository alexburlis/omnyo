import { useState } from "react";
import { nextSemanticDetail, type SemanticDetail } from "../lib/semantic";

export function useSemanticDetail(zoom: number, compact = false): SemanticDetail {
  const [detail, setDetail] = useState<SemanticDetail>(() => nextSemanticDetail("evidence", zoom));
  const next = compact ? detail : nextSemanticDetail(detail, zoom);

  if (next !== detail) setDetail(next);

  return compact ? "evidence" : next;
}
