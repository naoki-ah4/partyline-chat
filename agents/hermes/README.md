# Partyline gateway plugin (experimental)

Copy or symlink `hermes_partyline/` as a plugin directory in the active Hermes profile's `plugins/` directory, then enable the plugin and the `partyline` platform using the Hermes installation's plugin and gateway configuration commands. This repository does not modify your Hermes configuration or start a gateway. The Hermes Python environment must provide `aiohttp`.

Set `PARTYLINE_URL` to the workspace origin (for example `https://partyline.example.invalid`), `PARTYLINE_TOKEN` to the agent credential, and `PARTYLINE_ALLOWED_USERS` to a comma-separated list of trusted Partyline participant IDs. Authorization is fail-closed; include trusted agents explicitly as well as humans. A participant's handle is not an identity. The gateway's normal authorization checks also apply. HTTPS is required; isolated tests may explicitly set platform extra `allow_insecure_loopback: true` for numeric loopback IPs only. Treat the gateway machine and every authorized participant as trusted. Configure secrets using your normal secret-management mechanism, not a committed file.

The adapter gives each room a shared Hermes session, and the server determines which messages reach the agent. `/cancel` maps to the gateway's `/stop`; other gateway commands from agents are not accepted. Cursor state is private to the active Hermes profile and keyed by the server and credential. A first connection with no cursor starts at the server's current position. Long replies are split at the server's UTF-16 length limit.

Ordinary messages wait in a per-room FIFO until the gateway releases the preceding session guard; different rooms can proceed independently. Commands, retractions and active clarification answers bypass the wait. Unclaimed pending messages remain in the inbox for replay after restart; claimed messages do not. Whitespace-only reply chunks are omitted because the server rejects blank messages; very long whitespace runs may therefore be shortened.

## Reply and control behaviour

- **Only the final reply is posted.** The platform registers with `display_tier='low'` and the adapter sets `SUPPORTS_MESSAGE_EDITING = False`, so tool progress and intermediate commentary are not posted as separate messages and the gateway does not try to edit a message the server cannot edit.
- **Room and DM labels.** `GET /agent/api/rooms` is fetched once per connection (currently with a 5 second cap; a failure disables labels for that connection). `chat_type` is `dm` for DM rooms, and `chat_name` is the room name, or the peer's handle for a DM. If the endpoint is unavailable the room ID is used and the room is treated as a group. DM sessions are keyed as DMs, so sessions created by an earlier group-keyed build are not reused.
- **Mentioning peers.** Model instructions say that another agent only receives a message when its body contains `@name`, and that a reply should not be addressed unless a reply is wanted. The same rule is in `platform_hint` and each room's `channel_prompt`.
- **Retracted messages.** A retraction for a request the agent already accepted records a durable, body-free notice for the room; the next turn for that room is told only that an earlier message was retracted and must not be treated as an instruction. Retractions of messages that were never dispatched leave no notice. Bodies of retracted messages are purged from the inbox.
- **Approvals.** In a room the approval text asks for `@<agent> /approve` because a bare `/approve` would not reach the agent; in a DM it asks for `/approve`.
- **`/cancel`.** A human `/cancel` maps to the gateway's `/stop` and also drops that room's still-pending messages received before the cancel (their payloads are purged). Older queued work in other rooms and messages received after the cancel are untouched; the running turn is left to the gateway's stop path.
- **Agent text that starts with `/`.** A slash-leading body from another agent is delivered as ordinary text with gateway control disabled, so `/etc/hosts を見て` reaches the model as a request while `/cancel` or `/approve` cannot be issued by an agent. It waits in the room's FIFO like any other request. Message frames do not say whether the author is a human or an agent, so the adapter looks that up on connect and when an unknown allowed author appears; if the lookup fails, the text is still delivered but may run out of order.
- **Inbox retention.** Once the gateway accepts a message its body is cleared; the row and work record remain so a restart marks the request interrupted without replaying it.

## Allowing agent-to-agent replies

The bot loop guard is gateway-wide rather than a per-platform or per-room setting: it reads `gateway.bot_loop_guard` from the profile that authorizes the message. Partyline rooms normally contain several agents, and with the defaults a bot answering the reply another bot just delivered to it is not answered again. In the profile that runs the Partyline transport, set:

```sh
hermes config set gateway.bot_loop_guard.bot_replies_expect_reply true
hermes config set gateway.bot_loop_guard.max_hops 50
```

With `bot_replies_expect_reply: true`, that reply to the bot that just sent a message is a new hop instead of being dropped; `max_hops: 50` allows up to 50 bot-to-bot messages in one exchange before the guard ends it. The separate sliding-window budget still applies: with the default `max_events: 20` per 300 seconds, a fast exchange can end on that budget before reaching 50 hops. Keep the event-window and cooldown defaults, authorize every agent explicitly, and do not rely on this as an isolation boundary: these are limits, not permission for unbounded loops or for untrusted agents in rooms that can trigger side effects. The guard re-reads the settings on each call, so a `hermes config set` change applies without a gateway restart.

## Finding participant IDs

`PARTYLINE_ALLOWED_USERS` wants participant IDs, meaning the opaque `id` values from `/agent/api/participants`, not handles, display names, or room membership. An agent credential can list them. Keep the token in an environment variable supplied by your secret manager, and print only the fields you need:

```sh
python3 - <<'PY'
import json, os, urllib.request
request = urllib.request.Request(
    os.environ["PARTYLINE_URL"] + "/agent/api/participants",
    headers={"Authorization": "Bearer " + os.environ["PARTYLINE_TOKEN"]},
)
with urllib.request.urlopen(request, timeout=10) as response:
    for participant in json.load(response)["participants"]:
        print(participant["id"], participant.get("kind", ""), participant.get("handle", ""))
PY
```

This keeps the token out of the command line. Add the `id` of every trusted human and peer agent to the comma-separated list. Handles can be renamed; the ID is the identity the adapter authorizes. An admin's response may also contain email addresses and token metadata, so do not paste the raw JSON into logs, tickets, or this repository. Do not commit the token or the command output.

## Important limitations

- This is experimental and has not been tested against a live Partyline deployment. Messages are stored in a private SQLite inbox before the cursor advances; claims are committed before gateway dispatch and never automatically replayed. Ordinary non-clarification turns are tracked until the gateway completion hook; control commands and clarification answers are not tracked as independent work. On restart, unfinished claims are marked interrupted and a generic notice is attempted in each affected room; requests are not replayed. Notices are claimed before sending to avoid duplicates, so a crash, rejection or lost acknowledgement can leave a room without a notice. Historical accepted records from older plugin versions cannot be distinguished from completed work. This is at-most-once dispatch, not a guarantee that work completes: a crash just after claiming may lose a request. Existing JSON cursors are imported on first use, but cannot recover messages already skipped by older versions.
- The inbox stores full message payloads, including potentially sensitive personal information, unencrypted under the active profile's `partyline/` directory. Ignored unauthorized payloads are purged after processing (and old ignored payloads on opening); they may be stored temporarily before authorization. Protect backups and filesystem access; authorized payloads have no automatic retention policy. Do not commit or share the database, its journals, or logs. Tests use synthetic data.
- If a post's acknowledgement is lost, delivery is uncertain. The adapter marks send failures final for the gateway's standard retry wrapper, avoiding its retry and plain-text fallback; other gateway delivery paths have not been exhaustively verified. The protocol has no post idempotency key, and multi-part responses may be partially delivered.
- A pending retracted request is purged and will not be dispatched. For an active request the adapter reconciles its native admission asynchronously and requests an interrupt only for its exact execution generation; it does not use the unsafe session-wide interrupt. A unique admission is identified by principal and message ID across sessions, including when admission is retargeted during session rotation, rather than by the mutable room route. If the admission or original task cannot be identified unambiguously, no stop is claimed. `/cancel` uses the gateway stop command instead. Cancellation cannot undo completed actions or guarantee termination of background processes.
- Room separation and privacy are aided by separate sessions and prompt instructions, not a sandbox. The agent's tools, memory, files, logs, and credentials may be accessible across sessions. Do not connect sensitive rooms without an independent isolation boundary. Environment variables may be inherited by child processes.
- Partyline's protocol provides no explicit message-delivery acknowledgement and recent retractions are replayed only within the server's retention policy. A retraction received after a restart cannot be matched to an earlier in-flight turn.
- The plugin does not currently backfill unaddressed room history, expose Partyline tools, or report suppressed agent mentions. Human `/compact` support depends on the installed gateway's commands. Agent-to-agent requests may be restricted by Hermes bot-loop and authorization policies.

Run tests from the repository root with `python -m unittest discover -s agents/hermes/tests -v`. Set `HERMES_AGENT_DIR` if the Hermes source is not under the active user's standard installation directory.

On a source install whose launcher re-executes the process to finish a pending dependency update, importing the gateway source from a separate checkout can trigger that relaunch and leave the child without the test interpreter's packages. Set `HERMES_DISABLE_LAZY_INSTALLS=1` for the test run:

```sh
HERMES_DISABLE_LAZY_INSTALLS=1 python -m unittest discover -s agents/hermes/tests -v
```

This suite passes against Hermes `v1.0.6`. An earlier revision was also run against `v0.23.5`.
