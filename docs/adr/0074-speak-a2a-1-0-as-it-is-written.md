# 0074. Speak A2A 1.0 as it is written

Status: accepted · Date: 2026-12-25

## Context

The docs said that Shipwright speaks A2A 1.0 ([ADR-0024](0024-a2a-v1-protocol-and-model-roi.md)), but it
used the names of an early draft: `tasks/send`, `tasks/get`, and a card at `/.well-known/agent.json`. The
[1.0 specification](https://a2a-protocol.org/v1.0.0/specification/) calls them `SendMessage` and `GetTask`,
puts the card at `/.well-known/agent-card.json`, and gives messages, states and events another form. The
official client could not even find a Shipwright dashboard, and `shipwright a2a` could not use an agent built
with the official kit. The tests did not show it, because both sides were our own.

## Decision

1. **`POST /a2a` answers both forms.** The name of the method says which one the caller speaks. A 1.0 call is
   put into the older words at the door (`dashboard/services/a2a-v1.ts`), so there is one implementation of a
   task ([ADR-0071](0071-a-task-of-another-agent-is-an-issue.md)).
2. **There are two cards.** The new one holds only fields of 1.0. The older one stays where it was, with
   its checksum.
3. **`shipwright a2a` reads the card first** and speaks 1.0 when the card offers it over JSON-RPC, otherwise
   the older form. What the command prints is the same for both.
4. **The token goes only to the host that the person named.** A card that sends the caller to another host is
   refused.
5. **The message id is the task id**, so a message that is sent twice is one task. A task takes no second
   message; its text is an issue, and a run may already be building it.
6. **The official kit is the judge**: the tests drive our server with `@a2a-js/sdk` and point our client
   at an agent built with it. It is a development dependency only.

## Consequences

- An agent of another vendor finds Shipwright by its address, hands it work and follows it.
- A task for the pipeline is answered at once with its state, also when the caller asked to wait: work can
  take hours. The caller follows it with a stream or asks again.
- Not offered, and refused with the error of the specification: listing tasks, push notifications, and
  the gRPC and REST bindings.
