# Reversi setup #472 implementation plan

**Goal:** Port the fixed upstream `reversiGame` settings, ready, delayed start, pre-start cancel and outdated unstarted-game deletion predicates.

**Architecture:** A framework-free setup operation owns participant checks and state transitions. The existing reader supplies cached games; a TypeORM/Redis adapter persists only the upstream baked fields. The websocket composition owns asynchronous operations and three-second timers, cancels future starts at process shutdown and drains accepted work. Disconnect only detaches a subscription. The existing workspace Reversi engine supplies initial CRC and immediately-ended-board behavior; its source matches the pinned upstream.

**Spec:** Issue #472 and pinned `8e07cf085adf7009583d234a208e30436f020e26` ReversiService/ReversiGameChannel. Settings and ready are Redis-only until start. Invalid string IDs still subscribe, guests/spectators observe, only participants mutate. Ordinary cancellation removes DB and cache, not the channel. Cleanup removes strictly older-than-ten-minute unstarted rows and leaves cache untouched. Periodic cleanup launch and stone/timeout/surrender remain #514 (parent #199)/#474.

- [x] Write a failing unit test for ready recheck and cancellation before the timer.
- [x] Implement setup operations, initial engine state, narrow store and channel integration.
- [x] Execute hashed literal pinned service/channel methods against real PostgreSQL/Redis/WebSockets; compare events, persistence, timing, authorization and cleanup boundaries.
- [x] Run nearest unit/integration suites, build/typecheck and shipping checks; document finite comparison scope and remaining ownership.
- [ ] Commit and publish an independent PR to develop; supply head for independent review and handle feedback without merging.
