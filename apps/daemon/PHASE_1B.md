# Daemon HTTP and MCP contract

Use the existing owner bearer header on every local request below, including streams. Use a streaming fetch client so you can set the header. Each new route also accepts OPTIONS. The existing `GET /api/workspace` and untargeted prompt and cancellation calls retain the active project's default workspace. Its thread ID is `main/<project_id>`.

## Threads

| Request | Inputs | Successful JSON |
|---|---|---|
| GET /api/threads | Optional query parameters `project_id`, `status`, `settled`, `snoozed`, `archived`, `q`. Booleans accept true/false or 1/0. Search covers titles and messages. | `{threads}` ordered by pinned, latest activity, ID |
| POST /api/threads/create | JSON `project_id`, optional `title`, `isolation` (shared by default or worktree), `base_ref`, `branch`, `harness`, `model` | `{thread}`. Worktrees are prepared on first run. |
| POST /api/threads/fork | JSON `from_thread_id`, optional `from_turn_id` and `title` | `{thread}` with an independent transcript through the specified turn or message, inclusive. Harness sessions start empty. |
| POST /api/threads/organize | JSON `thread_id`, `action`. Use pin, unpin, snooze, unsnooze, settle, unsettle, archive, unarchive, mark_unread or rename. Supply future Unix milliseconds in `snoozed_until` for snooze and `title` for rename. | `{thread}` |
| GET /api/threads/messages | Query `thread_id`, optional exclusive `before_id` or `after_id`, optional `limit` (default 50, range 1–200) | `{thread,messages,after_id}`. Chronological order. Without a cursor, returns the newest page. |
| POST /api/agent/prompt | Existing prompt JSON plus `thread_id` or query `thread`. Mode defaults to steer. Queue appends in FIFO order. | Additional main threads return `{thread_id,queued:true}`. |
| POST /api/agent/cancel | JSON `thread_id` or query `thread` | Additional main threads return `{thread}`. Cancellation also clears unclaimed queued messages. |

Thread metadata uses the store's Thread fields, with `agent_json`, `goal_json`, `a2ui_jsonl` and `curation` cleared. Use bootstrap for the workspace and messages for the transcript. A busy thread cannot settle (409). Unknown threads return 404. Invalid cursors return 400.

To retry a command, reuse its UUID in `X-Flesh-Command` and send identical body bytes to the same target. Keys are scoped per actor. Reusing one with a different target or SHA-256 digest returns 409. Coverage includes thread creation, fork and organization, prompt and cancellation, UI preference/removal/template, goal set/clear, schedule create/cancel, agent spawn/message and workspace queue merge/promote. Receipts expire after 24 hours with periodic pruning.

## Events

1. Fetch `GET /api/bootstrap?thread=<id>` for `{epoch,head_seq,thread_id,claimed,snapshot}`. Omit thread for the active workspace. Claimed items can include interrupted runs. Never resubmit them automatically.
2. Open `GET /api/events?thread=<id>&topics=<comma-separated-event-names>`. Both filters are optional. Heartbeats run every 15 seconds. Buffer deltas while bridging from the bootstrap cursor through the hello head.
3. Fetch `GET /api/events/replay?since=<exclusive>&until=<inclusive>&thread=<id>&epoch=<epoch>` for `{epoch,head_seq,next_seq,events}`. Defaults are zero through the current head, all threads. Continue with `since=next_seq` up to the requested head. Each page holds at most 500 events. Filtered streams can skip global sequence numbers. Deduplicate by epoch and durable sequence.
4. After a disconnect, repeat the hello and replay procedure. On HTTP 410, epoch change or `resync_required`, bootstrap again. Oversized frames above 128 KiB become `resync_required`.

SSE event names match the JSON `type`. Durable events use the decimal sequence as the SSE ID. Ephemeral frames have no SSE ID and never advance the durable cursor. The envelope is shown below.

```json
{"v":1,"epoch":"example","seq":42,"prev_seq":41,"eph":false,"type":"thread_update","thread_id":"main/example","run_id":"","ts":1700000000000,"d":{"thread":{"id":"main/example"}}}
```

| Event | Fields under d |
|---|---|
| hello | head_seq, daemon_version, caps (sse, query_sig, threads, replay) |
| stream_delta | text, replace=true, phase, thinking. Replace the cumulative text for this run. Updates are coalesced at about 33 ms. |
| activity_patch | pid at spawn or activities for a subsequent frame |
| a2ui_delta | a2ui_jsonl, revision |
| thread_update | thread metadata, or revision for a workspace without a thread. Refresh messages on completion. |
| prompt_event | pending_ids |
| notify | notifications |
| resync_required | Empty object for oversized data. A relay fallback includes fallback and status. |

## Mesh

Use `X-Flesh-Proxy: 1` for workspace HTTP requests to the selected peer. Ping advertises `query_sig` and `sse`. Peers lacking caps receive bare paths. For capable peers the signed target includes the exact nonempty query, including original ordering and percent encoding. An empty query keeps the previous signature.

Watch a selected peer via local `GET /api/events?topics=peer:<machine_id>`. The local hello precedes the peer hello. Track the peer's epoch and sequence separately. The relay uses a signed full-access `GET /api/mesh/events`. A downgrade removes its subscriptions, purges pending deliveries and sends the relay a terminal `resync_required` with reason `access_revoked`. The relay closes the upstream response. When the peer lacks SSE, the local fallback frame carries `{"fallback":"/api/workspace","status":404}`. Resume polling through the proxy.

## MCP

Use JSON-RPC `tools/call` on POST /mcp. The text result contains JSON. `flesh_capabilities` returns providers with models, caps and limits. `flesh_thread_list`, `flesh_thread_create`, `flesh_thread_read`, `flesh_thread_fork` and `flesh_thread_organize` accept the corresponding thread request fields above. Use `after_id` returned by read for incremental updates. Run credentials restrict calls to the current project. Plan mode can only read.

## Storage

The daemon binds before opening the owner connection to `~/.config/flesh/db/flesh.db`. The store uses WAL and FULL synchronization, migrates once, imports legacy state under the `import_json_v1` guard and marks stale running runs interrupted. Corrupt input aborts startup. Checkpoints run every five minutes and at shutdown. The default workspace continues writing legacy compatibility files.

Run `flesh-daemon --export-legacy-json [new-directory]` for a one-shot export. The default directory is `flesh-legacy-export`. Export refuses existing output directories and state the legacy format cannot represent losslessly.
