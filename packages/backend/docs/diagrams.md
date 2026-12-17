# State Machine Diagrams

Generated from `convex/machines.ts` by `bun run diagrams`. Do not edit by hand.

## desktopRequest

A desktop or CLI sign-in request, from key exchange through browser approval and one-time session collection.

```mermaid
stateDiagram-v2
  direction LR
  state "pending" as pending
  pending : attempts, expiresAt
  note right of pending
Waiting for a signed-in browser to
verify the 8-character code and seal a
session.
  end note
  state "approved" as approved
  approved : userId, sealed, expiresAt
  note right of approved
Approved in the browser with an
encrypted session waiting for one-time
desktop collection.
  end note
  state "collected" as collected
  note right of collected
The desktop client collected the
encrypted session and the secret was
cleared.
  end note
  state "cancelled" as cancelled
  note right of cancelled
The desktop client cancelled the sign-in
request before completion.
  end note
  state "locked" as locked
  note right of locked
Locked after five incorrect approval
code attempts.
  end note
  state "expired" as expired
  note right of expired
Expired after the 5-minute sign-in
window elapsed.
  end note
  [*] --> pending : START (client) / start
  pending --> approved : APPROVE(userId, sealed) (user) [notExpired] / approve
  pending --> pending : FAIL_ATTEMPT (user) [1. notExpired, attemptsRemain] / recordFailedAttempt
  pending --> locked : FAIL_ATTEMPT (user) [2. notExpired]
  pending --> cancelled : CANCEL (client) [notExpired]
  pending --> expired : EXPIRE after 5 minutes
  approved --> collected : COLLECT (client) [notExpired]
  approved --> cancelled : CANCEL (client) [notExpired]
  approved --> expired : EXPIRE at expiresAt
  collected --> [*]
  cancelled --> [*]
  locked --> [*]
  expired --> [*]
```

How a row is born:

- `START (client)` → `pending`. A desktop or CLI client opens a new sign-in request with a temporary public key.

From `pending`:

- The clock sends `EXPIRE` after 5 minutes. Expires an unapproved desktop sign-in request after 5 minutes.
- `APPROVE(userId, sealed) (user)` [notExpired] → `approved`. The signed-in browser verifies the code and seals a fresh session for the desktop client.
- `FAIL_ATTEMPT (user)` [1. notExpired, attemptsRemain] stays put. Counts an incorrect code attempt while keeping the original expiration deadline.
- `FAIL_ATTEMPT (user)` [2. notExpired] → `locked`. Locks the request after five incorrect approval code attempts.
- `CANCEL (client)` [notExpired] → `cancelled`. The requesting desktop client cancels the pending sign-in request.
- `EXPIRE after 5 minutes` → `expired`. Marks the pending request expired once its 5-minute window elapses.

From `approved`:

- The clock sends `EXPIRE` at expiresAt. Expires an uncollected approved session once the original 5-minute window elapses.
- `COLLECT (client)` [notExpired] → `collected`. The desktop client proves possession of its secret and collects the encrypted session once.
- `CANCEL (client)` [notExpired] → `cancelled`. The desktop client discards the approved session without collecting it.
- `EXPIRE at expiresAt` → `expired`. Erases an approved session that was never collected before the deadline.
