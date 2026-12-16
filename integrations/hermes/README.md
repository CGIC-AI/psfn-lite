# psfn_lite: native Hermes plugin for PSFN Lite

This plugin makes PSFN Lite the companion's one authoritative continuity
inside [Hermes](https://github.com/NousResearch/hermes-agent). Every root
Hermes turn of a bound sender becomes a host-driven turn of the companion
core, the extracted PSFN donor core. Lite assembles the turn's context, runs
every companion tool call in the donor's own tool loop, archives the turn
and runs its post-turn work. Hermes's model supplies the answers. The turn
is prepared, settled and, before compaction, checkpointed through the Lite
lifecycle bridge. The companion's tools are the donor's catalog (identity,
session, letter, contact, orient, subagent, memory, scratchpad, journal,
schedule, north_star, toolset, tool_search, response_control). They come
from the Lite MCP server through Hermes's own MCP client. Hermes's built-in
memory files are switched off.

Tested against two Hermes revisions, recorded in `psfn_lite/config.py` as
`HERMES_REVISIONS` and in `docs/provenance.md`:

- `f0187332d13679e2ace74d1f0eb399eb91a90571`, where every Hermes process
  serves one profile;
- `2bd378ed1b8d6bf2192cb26e0a55ff3091e6bd19`, where `hermes chat` runs
  through a gateway process and one gateway can serve several profiles
  (see [Hermes with a gateway](#hermes-with-a-gateway-2bd378e)).

The host contract tests refuse to run against any other revision.

## What happens on a turn

| Hermes hook | What the plugin does |
| --- | --- |
| `pre_llm_call` | First settles, as failed (`hermes_turn_unfinished`), any turn of the same conversation that is still open: several Hermes failure paths return without `on_session_end`. Then it prepares the Lite turn in the conversation's Lite session. That session is the Hermes session id the conversation started with, kept across compressions. The idempotency key comes from the Hermes session and turn ids, so a retried call resumes the same Lite turn, and a prepare whose answer was lost is sent once more under the same key. The plugin then injects the donor's context into the user message as labelled blocks. |
| `pre_tool_call` | Blocks every `mcp__psfn_lite__*` call that is not inside an open Lite turn of this process. Hermes's MCP client sends the standing credential on every call, whoever the turn is for. This gate is what keeps unbound senders, subagents, the background review, and cron or flush agents out of Lite. A companion memory delete (`memory`, `action: delete`) inside the turn goes to Hermes's human approval gate (`approve`): once, session, always or deny. A denial or a timeout blocks the call, and the memory stays. |
| `llm_request` middleware | Holds Hermes's model to the companion's explicit tool request (below). |
| `post_tool_call` | After any Lite tool call, marks the turn's tool choice for asking again (below). After an approved memory delete ran, approves in Lite the deletion proposal that call created (`memory-deletion/approve`). Lite accepts it once, only from the turn that made the call. If the call changed, the turn ended or Lite refused, the memory is kept and the next turn's context says so. |
| `post_llm_call` | Keeps the turn's final reply. |
| `on_session_end` | Settles the turn with what actually happened: `completed` with the reply; `interrupted`; `failed` with Hermes's exit reason; or `failed` / `hermes_no_reply` when Hermes completed without a reply. Open turns are keyed by Hermes's turn id, so a compression that rotates the session id mid-turn does not lose the turn. |
| `on_session_finalize` | Settles, as failed (`hermes_turn_unfinished`), any turn still open in the session Hermes closed (exit, `/new`, expiry). |
| `subagent_start` | Marks the child session. Subagent turns and the background review fork never become Lite turns. |
| memory provider `on_session_switch` | Links a compression's new session id to the one it continues, so the conversation keeps its Lite session, its open turns and its checkpoint list. Only `reason: compression` is linked: `/new` starts another conversation, and `/branch` forks one that may stay live beside the original. A hook that arrives for an open turn under a different session id is linked the same way. |
| memory provider `on_pre_compress` | Asks Lite to prove that every Lite turn of the session is in the donor's archive. If Lite cannot, the hook raises, and Hermes keeps the uncompressed transcript. |

`on_session_end` is not sent on every exit at the tested revision. Hermes
fires it only from `finalize_turn`. Several failure paths in
`agent/conversation_loop.py` return before that, among them a non-retryable
provider error, exhausted retries and truncation. Those turns are settled
as `failed` / `hermes_turn_unfinished` when the next turn of the
conversation starts or the session is closed. The settlement is logged,
reported through the warning callback and named in the next turn's
context. If Hermes reports the turn's end later, the late report is logged
and reported too, and Lite keeps the failure.

When the participant asks for tools by name ("call tool_search for the
weather, then orient"), the donor holds every model call of the turn to that
request: exactly the next requested tool while the sequence runs, then no
tool at all. Its stream adapter fails the turn on any other answer
(`tool_contract_incompatible`). Lite hands the choice over: `prepare`'s
context carries the first call's `toolChoice`, and after each Lite tool call
the plugin asks the bridge (`tool-choice`) for the next one. The plugin's
`llm_request` middleware rewrites Hermes's provider request with it, as the
donor's provider client did: only the requested tool, with a required
choice (and, when the participant gave the call's exact arguments, the
donor's exact-arguments schema), or, once the sequence ran, no tools at
all (the request carries no `tools`, `tool_choice` or
`parallel_tool_calls`). It does this for the `chat_completions`,
`codex_responses` and `anthropic_messages` API modes. On any other API
mode, or when the requested tool is not in Hermes's request, the request
goes unchanged and the next turn's context says so. Hermes's own tools are
not offered on a forced step, as the donor offered only the one tool.

**Hermes Tool Search.** By default Hermes defers every MCP tool, the Lite
tools included, behind its Tool Search bridges (`tools.tool_search.enabled:
auto`): the model sees `tool_search`, `tool_describe` and `tool_call`, not
`mcp__psfn_lite__*`. Hermes has no per-server or per-tool exemption, and
Tool Search does not need to be turned off. A forced step for a deferred
Lite tool offers only the `tool_call` bridge, required, with its schema
narrowed to exactly one call whose `name` can only be the Lite tool and
whose `arguments` are the tool's own schema from Hermes's registry (or the
exact-arguments schema). Hermes unwraps that call before its hooks,
approvals and dispatch, so the plugin's gate and the next step's choice see
the Lite tool's own name. When the Lite tool is in the request (Tool Search
off), it is offered directly as before.

**Thinking on a forced step.** Some providers refuse a forced tool choice
while thinking is on: DeepSeek answers HTTP 400 "Thinking mode does not
support this tool_choice", the donor turned thinking off for Kimi Code, and
Anthropic refuses extended thinking with a forced tool. For that one forced
request the plugin turns thinking off: `extra_body.thinking: {"type":
"disabled"}` without `reasoning_effort` for DeepSeek and Kimi (matched by
the Hermes provider id or the provider's host, `toolchoice.py`
`FORCED_CHOICE_WITHOUT_THINKING`), and no `thinking` block for Anthropic.
The next, unforced call goes with the thinking Hermes configured.

**A forced call that misses the step.** Through the `tool_call` bridge the
provider holds the model only to `tool_call`; the Lite tool's name and
arguments are held by the narrowed schema, which a model can ignore
(DeepSeek did once in 60 forced steps in the 2026-11-09 r3 shakedown). The
donor's provider held the name itself, and the donor failed the turn on any
other call. So `pre_tool_call` checks each call of a forced step before
Lite sees it: the name must be the requested Lite tool and, when the
participant gave exact arguments, the arguments must be exactly those (the
donor's `exactToolArgumentsMatch`). The first call that misses is blocked
with a message naming the required call, and the model calls again; Lite
never sees the blocked call. A second miss of the same step is blocked too,
and the plugin settles the turn as failed with the donor's code
`tool_contract_incompatible` and the donor's violation text. This one retry
is the plugin's, not the donor's: the donor retried only a response with no
call at all.

**After the companion's turn is over.** Once the plugin has failed the
turn, or Lite refused a call with `turn_ended` or `no_open_turn` (or no
longer has the turn's tool choice), the plugin blocks every further Lite
call in that Hermes turn with a message saying the turn is over, and the
model's next request carries no tools, so it answers and Hermes's turn
ends. Hermes gives a plugin no way to stop a turn in progress. A blocked
call never reaches Hermes's MCP client, so it is never counted toward
Hermes's MCP circuit breaker (3 failures pause the server for 60 seconds,
which in r3 broke the next turn); Hermes's own tools are not blocked.

Lite can also end a turn itself before asking Hermes's model, for example
when the donor decides on no reply. `prepare` then answers `answered`. The
turn is recorded with the donor's own outcome, and the context tells the
model that nothing it replies is recorded.

The bearer credential identifies the caller. No request body names a
caller, contact, audience or speaker. One credential speaks for one Lite
principal binding, so `senders` lists the Hermes `(platform, sender_id)`
pairs that binding stands for. A turn from any other sender is not
prepared. Its context tells it that the conversation is not bound to the
companion's continuity, and the `pre_tool_call` gate refuses its Lite tool
calls, so nothing from it reaches Lite. Subagents, the background review
fork, and cron and flush agents cannot use Lite tools either, even in a
bound conversation. Delegated work that needs the companion belongs in the
companion's own bounded subagents (the `subagent` tool).

The context is the donor's assembled model request, rendered as blocks:

- `[system note: companion context]`: the donor's system prompt;
- `[participant speech]`: a user-role message;
- `[your own earlier reply]`: an assistant message;
- `[tool result: <tool>]`: a tool result.

Plugin notes are `[system note: psfn_lite]`. Any line of content that
starts with `[` is escaped as `\[`. Hermes appends the context to the
participant's message, which it sends unlabelled and as written. So the
first block states that the text before it is the participant's own
message, label-like lines included. The final user message of the donor's
context is this turn's own message. Hermes shows it to the model itself, so
it is not repeated. When the context exceeds `max_context_chars`, the
oldest history is dropped first, and the block says so.

## Failures are visible

A lifecycle event that Lite did not accept goes to four places:

- the Hermes log, at error level;
- the profile's ledger, `$HERMES_HOME/psfn-lite/undelivered.sqlite3`
  (owner-only, bound to one bridge URL);
- the memory provider's warning callback;
- a `[system note: psfn_lite]` block in the next turn's context.

Every Lite turn gets a `turn` row in the ledger before it is prepared. The
row holds the prepare body, including the participant's message, and the
owning host instance. It is deleted once Lite has the turn's outcome. A
settlement that could not be delivered stays in that row with its outcome.
The plugin retries it before the next turn is prepared, and compaction is
refused until Lite has it. If Lite never answered the turn's prepare, the
settlement first prepares the same key again. If the first prepare reached
Lite, Lite resumes that turn. Otherwise Lite records the turn late, with the
message Hermes ran it on and the outcome it actually had.

When a standing Hermes process of the profile starts, it settles as failed
(`hermes_process_ended`) the `turn` rows of exited processes. It uses the
exited process's host instance, which is the owner Lite checks. Rows of a
live process are left alone.

Other failures stay in the ledger as diagnostic rows, without any chat text.
To inspect the ledger, run
`sqlite3 $HERMES_HOME/psfn-lite/undelivered.sqlite3 'select sequence,kind,session_id,turn_id,error from events'`.
Delete diagnostic rows once you have dealt with them. Leave `turn` and
`settle` rows alone: the plugin delivers and removes them.

## Install

1. Run Lite with the MCP transport and the lifecycle bridge configured. In
   the standalone config, set `mcp` (a binding for this Hermes profile's
   credential) and `lifecycle`. Set `lifecycle.hermesInstallId` to this
   Hermes install's id: the content of the file `install_id` in the Hermes
   root (`~/.hermes/install_id` by default). Hermes creates that file when
   its dashboard first starts (f0187332) or when anything first asks for its
   install identity (2bd378e). Use `"sessionIntegrity": {"kind": "keyring"}`
   with the session keyring in the environment
   (`GATEWAY_SESSION_HMAC_KEYS`), so the journals are signed. Then run
   `npm run standalone -- serve --config <file>`.
2. Install the plugin with
   `python3 -I integrations/hermes/install_plugin.py "$HERMES_HOME"`. It
   copies `psfn_lite/` to `$HERMES_HOME/plugins/psfn_lite/` and leaves out the
   Desktop half (`psfn_lite/desktop/`, see [The light Garden](#the-light-garden)).
   It also refuses a profile whose `psfn_lite` folder already holds one, and
   it replaces only an earlier `psfn_lite` install. The plugin uses only the
   standard library and Hermes itself.

   The plugin is called `psfn_lite` everywhere: the folder, the `name` in
   `plugin.yaml` and `dashboard/manifest.json`, the MCP server key, and the
   `plugins.enabled` entry. The tool refuses a source where these names
   disagree. A `plugins/psfn/` folder in an older profile is an earlier,
   different plugin (`psfn`, 0.2.x). This install does not read it, replace
   it or remove it.

   `plugin.yaml` keeps `provides_middleware: [llm_request]` even though
   Hermes's manifest parser does not read that key. It records the
   middleware the plugin registers (`toolchoice.py`), and
   `test_host_contract.py` checks it against what is actually registered.
3. Put the credential in the profile's `.env` (`$HERMES_HOME/.env`), for
   example `PSFN_LITE_TOKEN=...`. The plugin and Hermes's MCP client read it
   through Hermes's profile secret scope. A Hermes gateway clears the
   environment it inherited and loads each profile's `.env` on its own, and
   a multiplexing gateway refuses a secret read outside a profile's scope,
   so a variable exported in the shell does not reach a gateway-run turn.
   Keep the `.env` owner-only; the credential is never written to any other
   file in the profile.
4. Add to `$HERMES_HOME/config.yaml`:

   ```yaml
   memory:
     provider: psfn_lite
     memory_enabled: false        # Lite is the only memory
     user_profile_enabled: false
   compression:
     checkpoint_required: true    # compaction must not drop unproven turns
   hooks:
     output_spill:
       max_chars: 10000           # at least max_context_chars, so context is not spilled to a file
   mcp_servers:
     psfn_lite:
       url: http://127.0.0.1:<mcp port>/mcp
       headers:
         Authorization: "Bearer ${PSFN_LITE_TOKEN}"
       timeout: 30
   ```

   Unless `memory.provider`, `memory.memory_enabled`,
   `memory.user_profile_enabled` and `compression.checkpoint_required` are
   set as shown, the provider refuses to start. The lifecycle hooks also
   refuse to drive any Lite turn, and they say so in the turn's context.
   Hermes only logs a provider that fails to start, so the hooks enforce
   this themselves. While the plugin is not usable, `pre_tool_call` blocks
   the Lite MCP tools. If `psfn-lite.json` itself cannot be read, the plugin
   cannot tell which MCP server is Lite's, so it blocks every MCP tool.
   A profile that does not select `psfn_lite` is never touched: the hooks
   leave its turns and its MCP tools alone, even in a gateway process that
   also serves a Lite profile.
   The plugin also needs the Hermes install id, one per Hermes install and
   shared by every profile. At 2bd378e it is read through Hermes's own
   `hermes_cli.install_identity.get_install_id`, which creates the id once
   if it is missing. At f0187332 the plugin reads the file and never creates
   it. Without the id, or when Lite is bound to another install
   (`wrong_install`), no Lite turn is driven and the Lite tools are blocked.
5. Write `$HERMES_HOME/psfn-lite.json`. Every field is required, and unknown
   fields are refused:

   ```json
   {
     "bridge_url": "http://127.0.0.1:<lifecycle port>/lifecycle/v1",
     "credential_env": "PSFN_LITE_TOKEN",
     "mcp_server": "psfn_lite",
     "senders": [{ "platform": "cli", "sender_id": "" }],
     "timeout_seconds": 30,
     "max_context_chars": 9000,
     "automata": null,
     "garden": null
   }
   ```

   `garden` is `null` unless the profile serves the light Garden (step 6).

   `senders` names the Hermes `(platform, sender_id)` pairs this credential
   speaks for. The local CLI is `{"platform": "cli", "sender_id": ""}` when
   `hermes chat` runs its own agent (f0187332). Through the gateway
   (2bd378e) it is `{"platform": "cli", "sender_id": "uid:<uid>"}`, where
   `<uid>` is the numeric id of the OS user the gateway runs as (`id -u`);
   the gateway accepts local connections only from that user. The gateway
   receives the turn as platform `local` but hands the agent and the hooks
   `cli` (`gateway/run_turn_runner.py`, `platform_key`), so a `local` pair
   is never matched. Other local surfaces get their own platform from the
   same mapping (`gateway/session_policy.py` `SURFACES`: the TUI is `tui`,
   Hermes Desktop is `desktop`), and a profile used from one of them needs
   a pair for it; only the CLI pair is tested here.
6. Optional: the light Garden's backend. In the standalone config, add
   `garden` with its own binding:
   `{"host": "127.0.0.1", "port": <garden port>, "allowedHosts": null, "maxBodyBytes": 65536, "recentTurnLimit": 12, "bindings": [{"principal": "garden-operator", "credential": {"env": "LITE_GARDEN_TOKEN"}, "contact": "operator"}]}`
   (every key is required; `maxBodyBytes` is the largest request body a
   Garden route reads, `recentTurnLimit` the recent turns the Overview lists).
   The binding must be the `operator` contact, and its credential and
   principal must differ from every MCP binding's. Lite prints
   `garden <url>` on `serve`. Put the same credential in the profile's
   `.env` (for example `PSFN_LITE_GARDEN_TOKEN=...`; the variable must not
   be the bridge's), and set `garden` in `psfn-lite.json`:
   `{"url": "http://127.0.0.1:<garden port>", "credential_env": "PSFN_LITE_GARDEN_TOKEN", "timeout_seconds": 30}`.
   Then add the plugin to `plugins.enabled`:
   `hermes -p <profile> plugins enable psfn_lite`. The dashboard mounts a
   user plugin's backend only when `plugins.enabled` names it. Restart the
   profile's dashboard so it mounts the backend at `/api/plugins/psfn_lite/`.
   Because the plugin is a memory provider, the general plugin loader still
   does not load it a second time (`test_host_contract.py`).

## The light Garden

The light Garden is the operator's view of the companion: Overview,
Memories, Persona & prompts, People, Sessions, Inner life, Automata and
Settings. It has three parts:

- **The Garden itself** runs inside Lite (`packages/operator`, described in
  `docs/extraction.md`, "The operator surface"). It serves the donor's Garden
  routes (`/api/admin/...`) and the Lite routes (`/api/lite/...`) on its own
  loopback port, behind its own bearer. It refuses any browser Origin and
  any foreign Host.
- **The dashboard backend** (`psfn_lite/dashboard/plugin_api.py`) is a thin
  proxy that Hermes mounts at `/api/plugins/psfn_lite/`. Hermes
  authenticates each request with its session token or OAuth and scopes it
  to the profile. The proxy then forwards it with the Garden credential,
  read through the profile's secret scope. Only the two Garden route
  families pass; every other path gets 404. The proxy builds each outbound
  request fresh (method, path, query without Hermes's `profile`, JSON
  body, bearer), so the browser's Origin, cookies and Host never reach
  Lite. With no `garden` in `psfn-lite.json` it answers 404. With a missing
  credential it answers 503 and names the variable. When Lite cannot be
  reached it answers 502. Every request carries the one Garden credential,
  so the donor's memory body-gate grants (keyed by that credential) are
  shared by everyone who can open this profile's dashboard.
- **The Desktop half** (`psfn_lite/desktop/plugin.js`) is the Garden UI for
  Hermes Desktop. The install tool never copies it; you load it yourself
  (below).

### Loading the Desktop half

Hermes Desktop loads desktop plugins from one place: `desktop-plugins/` in
the Hermes root (`apps/desktop/electron/desktop-plugins-root.ts` at
2bd378e). It also copies any `plugins/<name>/desktop/plugin.js` that it
finds in the root or in any profile into that folder, so a Desktop half
placed under `plugins/` loads too. That is why the install tool never copies
the file, and why the tests never create one under `~/.hermes`.

You load the Desktop half yourself, once the profile Desktop uses serves the
backend (step 6). Copy the built file into Desktop's own folder:

```bash
mkdir -p ~/.hermes/desktop-plugins/psfn_lite
cp integrations/hermes/psfn_lite/desktop/plugin.js ~/.hermes/desktop-plugins/psfn_lite/plugin.js
```

Desktop picks it up within a few seconds (it rescans the folder) or at its
next start. You can also switch it on or off in Capabilities ▸ Plugins.
This keeps `plugins/psfn_lite` free of a Desktop half, so
`install_plugin.py` keeps working. To unload it, remove
`~/.hermes/desktop-plugins/psfn_lite`.

The alternative is Desktop's paired layout. Put the file at
`<profile home>/plugins/psfn_lite/desktop/plugin.js`, and Desktop copies it
to `desktop-plugins/psfn_lite/` with a marker that names the source. Desktop
removes that copy itself once the source file is gone. Desktop loads a
copy with that marker switched off, as it does every half of an agent
plugin, so turn it on in Capabilities ▸ Plugins. While the file is there,
`install_plugin.py` refuses that profile.

Desktop shows a "Garden" entry in the sidebar, with one page per screen. It
also shows a "Memory deletions" side pane when the Memories screen opens it,
and two transcript directives a reply can use:
`::garden-memory{id="<memory id>"}` and `::garden-layer-diff{layer="<layer id>"}`.
Every request goes through Desktop's authenticated REST client to
`/api/plugins/psfn_lite/...` on the active profile's dashboard. A profile
without the backend answers 404, and the screens say so.

`psfn_lite/desktop/plugin.js` is built from `integrations/hermes/desktop/src`
by `integrations/hermes/desktop/build.mjs` (see `docs/development.md`), and
the built file is committed. `tests/desktop/bundle.test.ts` rebuilds it and
fails if the committed file differs.

## Hermes with a gateway (2bd378e)

At 2bd378e `hermes chat` connects to a gateway process instead of running
the agent itself, and the root gateway can serve several profiles at once.
The plugin keeps everything per profile home: each profile's hooks and
middleware sit in that profile's Hermes plugin manager, and each profile has
its own driver, ledger, host instance, credential and warning callback.

- **The credential comes from the profile's `.env`**, as step 3 says.
- **A new profile is adopted by the root gateway.** The root multiplexing
  gateway serves every profile that does not set `gateway.standalone: true`
  in its `config.yaml` (`hermes_cli/profiles.py`). A Lite profile served
  that way shares the gateway process with the others; that is supported.
  Set `gateway.standalone: true` to give the profile its own gateway
  instead.
- **Plugin isolation.** The plugin is tested in process
  (`plugins.isolation: in_process`, Hermes's default). Hermes's
  `plugins.isolation: host` mode, which runs plugin code in a separate host
  process, is not tested.

## Hosted automata

The companion's automata (bounded workers it spawns) normally run in Lite's
core. With hosted automata they run as this Hermes's own subagents:

1. In the standalone config, set `lifecycle.automata` to
   `{"maxAttempts": 3, "leaseMs": 60000, "maxIterations": 250}` (the
   attempts a task gets, how long an attempt lives without a heartbeat, and
   the largest per-attempt iteration budget a host may declare). Hermes
   gives every lifecycle child 250 iterations and has no per-launch budget,
   so a `maxIterations` below 250 refuses Hermes's claims.
2. In `psfn-lite.json`, set `"automata": {"claim_limit": 2}` (attempts
   claimed per root turn, 1 to 8). The credential must belong to a
   principal bound to Lite's primary contact; only it runs automata.
3. Enable the `psfn_lite` toolset for the profile's agents (or leave
   toolsets unrestricted). A child inherits its parent's toolsets, and the
   `automata_bus` tool, the child's only way to persist, is in that toolset.

At the start of each bound root turn, the plugin claims the waiting
attempts and launches one child per attempt through Hermes's
`ctx.subagent_lifecycle`. Each attempt has its own credential, which the
plugin holds in memory only. The child's `automata_bus` calls go to Lite
under that credential. The plugin renews the attempt while the child runs,
stops the child when Lite asks, and reports how it ended. If Hermes loses
the child, or the process exits, the attempt ends as lost and Lite queues
the next attempt, up to `maxAttempts`. A write the next attempt repeats is
the same Bus event. Limits are listed in `docs/extraction.md` (Operator
automata rules).

## Hosted free time

By default, PSFN Lite's scheduler runs parent free-time turns (`free-time:idle`
and `free-time:quiet-hours`) against Lite's in-process model, which only has
companion core tools. To run parent free-time turns on the bound Hermes profile
with its normal tools and skills (while Lite retains chooser, timing, privacy,
continuity, rest and budgets):

1. In the standalone config, add `lifecycle.freeTime`:
   `{"claimTimeoutMs": 15000, "turnTimeoutMs": 300000, "leaseMs": 60000, "maxIterations": 25}`
   (omitting it or setting `null` preserves standalone in-core defaults).
2. In `$HERMES_HOME/psfn-lite.json`, add `"free_time": {"poll_interval_seconds": 2, "max_iterations": 25}`.
   The credential must belong to a principal bound to Lite's primary contact
   and the bound Hermes install.
3. Keep the profile's plugin running (either inside a running Hermes process
   that has initialized `psfn_lite`, or via the standalone profile worker
   `HERMES_HOME=<profile> python3 -m psfn_lite.free_time_worker`).

Each claimed parent turn runs inside the bound profile with its normal toolsets,
skills, and Lite MCP tools, under Hermes's unattended approval context (no
approval bypass; memory deletion and dangerous commands fail closed without a
human), with `clarify` and `cronjob` disabled and outward messaging blocked
during `quiet_hours`. Foreground user turns preempt running hosted free time
immediately. If no host claims within `claimTimeoutMs`, or a lease/turn
expires, Lite fails closed without falling back to the in-core model. Terminal
runs emit sanitized execution metadata (`host`, `model`, `trigger`,
`attempted`/`succeeded`/`denied` tool names and distinct outcomes including
`completed`, `completed_no_tools`, `stopped`, `failed`, `host_unavailable`,
`timed_out`, `lease_expired`, `preempted`, `cancelled`) with no private text or
tool arguments.

## Tests

The tests live in `tests/` and run in a project-local virtualenv. Hermes is
installed editable from a throwaway clone at the tested revision. For the
exact commands, see `docs/development.md`.

- `test_config.py` checks strict configuration.
- `test_host_contract.py` runs the plugin inside the pinned Hermes against
  a scripted bridge. It covers discovery through the memory slot (also with
  the plugin in `plugins.enabled`), hooks registered once, labelled context, every outcome, review and subagent
  guards, unbound senders, undeliverable events, compaction refusal and
  ownership checks, and the memory delete approval (the `approve`
  directive, the resolve after an approved call, nothing after a blocked
  one).
- `test_turn_integrity.py` also runs inside the pinned Hermes against the
  scripted bridge. It covers:
  - a real `AIAgent.run_conversation` that fails with HTTP 403 and never
    fires `on_session_end`;
  - a session closed with a turn still open;
  - session rotation mid-turn (both turns stay in the root Lite session);
  - a lost prepare answer, and a prepare Lite never answered;
  - restart recovery;
  - the `pre_tool_call` gate, through Hermes's `resolve_pre_tool_block`.
- `test_tool_choice.py` runs the `llm_request` middleware through Hermes's
  own `apply_llm_request_middleware`: the forced step, the step after it,
  each supported API mode, the exact-arguments schema, the `tool_call`
  bridge form of each mode and revision, thinking turned off on DeepSeek
  and Kimi requests built by Hermes's own provider profiles, and the
  requests it must leave alone. It also covers a forced call that misses
  its step (blocked once, then the turn failed with the donor's violation
  text), the exact-arguments match, and a turn Lite has ended (Lite's tools
  blocked, no tools on the next request).
- `test_tool_search_wire.py` runs a real `AIAgent` turn with Tool Search
  at Hermes's default, the Lite tool registered as Hermes registers an MCP
  tool, and Hermes's DeepSeek provider, against a loopback
  chat-completions server that records each request as it arrives over
  HTTP: the forced step offers only the narrowed `tool_call`, required,
  with thinking disabled; the Lite tool runs; the next step carries no
  tools, thinks again and replays the tool-call turn with the
  `reasoning_content` DeepSeek requires. A model that calls another Lite
  tool through the bridge is blocked before the tool runs and its retry
  makes the step; two misses fail the turn, and the next request carries no
  tools.
- `test_profiles.py` runs two Lite profiles and one non-Lite profile in one
  process, as the 2bd378e gateway does (home override and profile secret
  scope per turn, multiplexing on): hooks, host instance and credential per
  profile, one install id, the CLI's `cli` / `uid:<uid>` sender (read from
  the gateway's own `platform_key` mapping and its control socket), a Lite
  tool in one profile's registry scope forced through the bridge from that
  profile's turn, and a non-Lite profile left alone.
- `test_e2e_lite.py` runs Hermes's real MCP client and the plugin against
  a real Lite runtime over a throwaway Postgres
  (`tests/hermes/fixtures/lite-host.ts`, the conformance host). It covers:
  - donor tools called through Hermes's `handle_function_call` inside open
    turns;
  - tool calls refused outside a bound turn;
  - a thread the standalone's own turn wrote, seen in a Hermes turn and
    hidden from a contact it is not disclosed to;
  - settled outcomes in the donor's history;
  - a turn Hermes never ended, a rotated session, a lost prepare answer,
    and compaction;
  - a memory delete through Hermes's CLI approval prompt: a denial keeps
    the memory, an approval deletes it;
  - an explicit tool request: the middleware forces the requested tool,
    then no tool, and Lite records the turn as completed;
  - a forced step missed twice, and a turn Lite ended on its own: further
    Lite calls are blocked, and Hermes's MCP circuit-breaker count for the
    Lite server stays below its threshold (0 when the plugin failed the
    turn, 1 for Lite's own refusal);
  - a forced step with exact arguments, read back from the schema the real
    Lite hands over.
  - the light Garden's dashboard backend, mounted by Hermes's own
    dashboard loader (at 2bd378e only when `plugins.enabled` names it), in
    front of the real Lite Garden: every screen's read, the browser's Origin
    and cookies not forwarded, only the Garden routes passed, a memory
    delete and restore, a settings write and a refused one, and a missing
    Garden credential named in a 503;
  - the install tool: no Desktop half copied, and a profile that already
    holds one refused.

  It needs Docker and Node, like the TypeScript integration suites.
  `LITE_SKIP_DOCKER_TESTS=1` opts out explicitly.
- `test_conformance.py` runs the continuity conformance scenarios on the
  real plugin (`docs/conformance.md`).
- `test_hosted_automata.py` runs hosted automata inside the pinned Hermes
  with its real lifecycle service, hooks and tool dispatch, against the
  scripted bridge. Only the child's model loop is replaced. It covers a
  credential and budget per child, lost, failed and cancelled children,
  children running at once, and the Hermes source facts the plugin relies
  on.

## Known limits

The limits of host-driven turns themselves are listed in `docs/extraction.md`
("What a host-driven turn cannot reproduce"). Those that matter most to
Hermes:

- The companion runs one turn at a time. While a Hermes turn is open, a
  turn of another bound principal is refused (`unavailable`,
  `companion_turn`), and so is another turn of the same principal
  (`turn_already_open`). The refusal is named in that turn's context. The
  plugin never settles another session's running turn to make room.
- Hermes delivers its reply after the hook and does not stream it to Lite.
  Lite records the reply as the donor's reply handling leaves it, which may
  differ from what Hermes showed.
- A Lite turn is held to the donor's turn limits (36 assistant steps, 5
  minutes) and to the bridge's `hostTurnTimeoutMs`. If the donor asks for
  another completion after Hermes's final reply, the turn ends failed.
- Hermes reports no partial reply for an interrupted or failed turn, so
  none is recorded.
- An explicit tool request is enforced only on the API modes listed above.
  The donor re-asked its model once when a forced call was missing; a host
  turn cannot be re-asked, so a model that answers a forced step without
  any call fails the turn. A wrong call gets one retry, and the model sees
  the blocked call in its history, which the donor's fresh retry did not
  have.
- The forced-step check covers one call per model response, as forced
  steps ask (`parallel_tool_calls: false`). Calls Hermes rejects before its
  plugin hooks (a tool outside the session's scope, arguments that fail
  Tool Search's schema probe) are not counted as misses.
- The donor context includes the conversation's earlier turns, and Hermes
  also sends its own transcript, so the model sees earlier turns twice.
- If Hermes reports a turn's end only after the next turn of the
  conversation started, the turn is already recorded as
  `hermes_turn_unfinished`. The late report is logged and reported, not
  applied.
- A dead process's open turn is settled when a standing process of the
  same profile starts. Until then, the bridge's host-turn timeout fails it.
