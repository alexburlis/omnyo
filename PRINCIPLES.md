# Omnyo principles

Maximize verified work completed per minute of human attention. A person should be able to delegate several jobs, walk away and return knowing what happened and where they can help.

Use these principles when reasonable choices compete. Permission and safety come first. If a principle changes the call, explain the tradeoff in one sentence.

## P1 — Keep local work independent

A user with a working local agent should be able to start a chat without another account. Keep that path available when a hosted service fails. Require Connect sign-in only for features that need it.

## P2 — Run only what the user authorized

Bind work to the selected machine, checkout, inputs, source and permissions. Recheck changes before acting. If the selected skill disconnects, preserve the draft and offer reconnection. A namesake on another machine needs a new choice.

## P3 — Recover from verified state

One request should produce one effect. Check what already happened. Record proven completion. Resume only unfinished work against the original inputs. Reuse the request key after a lost acknowledgment. A deliberate second send gets a new key. Keep the last verified result until its replacement passes the same check. If evidence is ambiguous, pause the affected action.

## P4 — Protect attention and keep control within reach

Let routine work stay quiet. Interrupt only when the person can move the work forward. Keep queued and running work inspectable, stoppable and redirectable. Confirm newly disruptive effects. Cancelling a change of plan preserves the original plan.

## P5 — Keep the user's place

Keep the last usable view, selection and draft through delays and reconnects. Reconcile a rejected edit once and explain why. Revoked access takes priority. Remove private content immediately.

## P6 — Give agents and people the same controls

Expose important operations, state, risks and results through a machine-readable interface with the same permission checks as the UI. Keep provider rules in plugins. Add shared capabilities only when core needs to understand them across providers. Give third parties the same extension points as bundled providers.

## P7 — Make verification cheap

Show the result where the user needs it and give them the shortest way to check it. Reproduce the failure, then exercise the same path through the observable outcome. For skill discovery, search in the composer, select the result and verify the source in the draft.

## P8 — Make complexity earn its place

Prefer the simpler option when both preserve behavior. Before adding an abstraction, setting, special case or permanent dependency, show a concrete case the existing design cannot handle. Try an existing control or remove a branch first.

[Goals](GOALS.md) measure progress. [Decision reviews](evals/README.md) test whether these rules help.
