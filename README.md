# PocketRisu · Persistent character messaging

A fork of PocketRisu that enables persistent, character-initiated AI conversations across devices, even when no browser is connected.

I extended PocketRisu with server-side LLM generation for character-initiated turns, adaptive context assembly, autonomous message scheduling, durable conversation state, and push notifications. These changes allow AI characters to initiate conversations independently while respecting user-defined policies and maintaining consistent conversation history.

[Try the integration demo](#try-the-integration-demo) · [Explore the architecture](#architecture) · [Review my changes](https://github.com/ginocoder/PocketRisu/compare/40851fc9831856a36cb5c14799c1f501f32dc133...dd53a123d73eca50c021a24ba6564c92a290fe44)

## What I built on top of PocketRisu

[Upstream PocketRisu](https://github.com/PocketRisu/PocketRisu) is a self-hosted AI roleplay platform derived from [RisuAI](https://github.com/kwaroran/RisuAI). This branch builds on [PocketRisu 1.17.0](https://github.com/PocketRisu/PocketRisu/tree/40851fc9831856a36cb5c14799c1f501f32dc133).

**Technologies** · TypeScript, Node.js, Svelte, SQLite, Server-Sent Events, Web Push, LLM APIs, and embedding-based retrieval.

| Area | Upstream foundation | My contributions in this fork |
| --- | --- | --- |
| Character generation | Character cards, lorebooks, prompt templates, regex processing, and server jobs for prepared requests | Shared TypeScript code that lets Node assemble and process supported character turns with no browser open |
| Memory | HypaMemory V3 summaries and embedding retrieval | Optional adaptive selection of recent dialogue and recalled memories, with token budgeting and request diagnostics |
| Conversation state | Multi-device access to one server with a single writing session | Durable chat writes, stale-save protection, and replayable updates for reconnecting clients |
| Initiative | Ordinary user-initiated conversations | Scheduled and automatic context checks, per-character policies, bounded deferrals, and repetition checks |
| Images | Attachments, multimodal input, and captioning | A configurable vision observer that can supply descriptions to a text-only dialogue model and reuse previous observations |
| Notifications | Web app and browser notification support | Web Push subscriptions, a persistent delivery queue, and notification links to the relevant chat |

## A follow-up that survives a restart

Imagine a character has a reason to check in, but the user is in class. Sending immediately would be disruptive. Retrying from scratch after a server restart could send the same message twice.

The [Companion integration test](test/compat/companion-generation.test.ts) exercises this sequence with a simulated clock and a local provider stub.

| Simulated time | What the system does |
| --- | --- |
| Start | Saves a plan with its first check due in one minute. |
| +1 minute | Finds a confirmed busy period and reschedules without calling a model. The busy period survives a server restart. |
| +2 minutes | The decision model asks to defer. The scheduler records the attempt and the next check time. |
| +3 minutes | The decision model chooses to send. The character pipeline generates one reply and stores it in the conversation. |
| After a crash and restart | The test reads the same message history and verifies that generation was called only once for that plan. |

A check can also end without a message. Quiet hours, recent activity, daily budgets, and unanswered outreach limit when the scheduler can act. Users can choose conservative follow-ups or enable the more conversational **Companion** profile. Suggested routines require confirmation before they block outreach.

## Architecture

The browser and server share character-processing code. They supply different adapters for storage, tokenization, and provider access. The Node server owns scheduling and durable state.

```mermaid
flowchart TD
    UI["Svelte browser or installed web app"] -->|Ordinary turn| Core["Shared TypeScript character pipeline"]
    Scheduler["Node scheduler"] --> Policy{"Policy permits a check?"}
    Policy -->|No| Hold["Reschedule or stop"]
    Policy -->|Yes| Decision{"Send, defer, or skip?"}
    Decision -->|Defer or skip| Hold
    Decision -->|Send| Core
    Vision["Cached image observations"] --> Core
    Core --> Model["Dialogue provider"]
    Model --> Output["Process character output"]
    Output -->|Background turn| Guard["Recheck chat revision and activity"]
    Guard -->|Still current| Store[("SQLite transaction")]
    Guard -->|Stale| Stop["Discard stale result"]
    Store -->|Change feed| UI
    Store --> Outbox["Push delivery worker"]
    Outbox -->|Web Push| Device["Subscribed device"]
```

### One character pipeline

I extracted [character processing](src/ts/process/characterPipelineCore.ts) from browser-dependent code and supplied a [Node runtime](src/ts/headless/characterRuntime.ts). A proactive turn carries an intent and timing context into generation without inserting a fictional user message. Unsupported capabilities such as Lua scripts and plugins stop headless execution explicitly.

[Adaptive context selection](src/ts/process/contextAssembly.ts) considers topic overlap, semantic relevance, importance, and continuity. It limits how much history and recalled material enters a request while protecting character examples. The **Adaptive context for all chats** switch in Memory settings restores the original assembly behavior when turned off.

### One authoritative conversation

The [write journal](server/node/chat-write-journal.cjs) records accepted chat bodies before the normal delayed save completes. The [change feed](server/node/change-feed.cjs) gives clients a cursor so they can replay missed updates over Server-Sent Events. Clients whose cursors are too old must resynchronize. The upstream single-writer constraint still applies.

For background turns, the [scheduler](server/node/proactivity.cjs) checks that the conversation is still current before committing the reply, memory changes, event status, and notification queue entry together. [Web Push delivery](server/node/web-push.cjs) runs separately. A failed notification can be retried without asking the model to generate another reply.

### Image understanding without switching dialogue models

The [image observer](server/node/image-observations.cjs) validates the image, requests a factual description, and caches the result using the analyzed bytes and observer configuration. Concurrent requests for the same observation share work. The dialogue model receives the description as context and writes the character's response.

## Try the integration demo

Use Node.js 24 and pnpm 10.34.1 in a fresh checkout. These tests start disposable servers and use synthetic conversations. They require no provider credentials or live push subscription.

```sh
git clone --branch persistent-messaging https://github.com/ginocoder/PocketRisu.git
cd PocketRisu
pnpm install --frozen-lockfile
pnpm build
pnpm test:compat companion-generation change-feed automatic-outreach
```

The three scenarios check [deferred delivery across restarts](test/compat/companion-generation.test.ts), [replay on a second client](test/compat/change-feed.test.ts), and [automatic discovery without duplicate outreach](test/compat/automatic-outreach.test.ts). To examine how browser and Node requests compare, run the [character pipeline tests](server/node/character-headless.test.ts) with `pnpm test:server character-headless`.

### Run the app locally

After building, start the server from the repository root in a POSIX shell.

```sh
set -a
. ./.env.example
set +a
pnpm runserver
```

Open [http://127.0.0.1:6001](http://127.0.0.1:6001) on a fresh installation. The [example environment](.env.example) binds to loopback and disables tunneling, background generation, proactive checks, and push. The server must stay running for background features to work.

- **Character-initiated messages** require both `POCKETRISU_HEADLESS_ENABLED=true` and `POCKETRISU_PROACTIVE_ENABLED=true`, a supported provider configuration, and per-character opt-in. Decision and generation requests may incur provider charges.
- **Image reactions** use a separately configured vision endpoint. Images may be sent to that provider. Protect the server's vision configuration file, which can contain a plaintext API key.
- **Web Push** requires `POCKETRISU_PUSH_ENABLED=true`, VAPID credentials, a secure origin, and explicit device permission.

## Validation and scope

For the source tree at [`dd53a123`](https://github.com/ginocoder/PocketRisu/commit/dd53a123d73eca50c021a24ba6564c92a290fe44), the frontend and Node builds passed. Type checking reported four accessibility warnings and no errors. **489 tests passed** across 406 server tests, 50 selected frontend tests, and 33 selected integration tests. These results cover that implementation revision and exclude subsequent documentation-only changes.

Those checks establish behavior with controlled inputs. They do not measure live model quality, real-device delivery reliability, or compatibility with every upstream plugin and provider. This branch targets a single self-hosted Node server.

## Attribution and license

PocketRisu and RisuAI contributors created the underlying platform. I grouped my changes into five commits for review, as documented in the [reconstruction notice](CHANGES.md). Their dates reflect reconstruction. The original upstream history and copyright notices are preserved.

Distributed under the [GNU General Public License v3](LICENSE). See the [upstream README](https://github.com/PocketRisu/PocketRisu/blob/40851fc9831856a36cb5c14799c1f501f32dc133/README.md) for the base platform's documentation and credits.
