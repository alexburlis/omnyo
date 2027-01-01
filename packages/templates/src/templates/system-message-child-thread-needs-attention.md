---
kind: prompt
title: Child thread needs attention
summary: Notifies a parent thread that one of its child threads is blocked on a pending interaction.
intent: Keep one actionable request and let the parent continue independent work.
editingNotes: A notice never grants permission. Keep sensitive details in the original interaction.
variables:
  blockerSummary: Compact summary of the pending interaction, or a fallback sentence when no safe summary is available.
  threadMention: Serialized thread mention token, e.g. '@thread:thr_abc123'.
---
[Omnyo system]

{{threadMention}} needs help.
{{blockerSummary}}

Check whether the original request is still pending. Leave the decision in that request. Never duplicate it, grant permission, relay secrets or retry a denial. If the owner cannot see the request, direct them to it once. Continue independent work.
