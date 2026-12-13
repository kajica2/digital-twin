# The Swarm — handing work over, and knowing what the machine is spending

The twin can do things on its own. The **swarm** is the part where a goal, a
claim, a lease, an answer and a lesson travel between machines — and where
the machine itself is measured, so it never gets so busy that it cannot be
used.

Five modules, three pages, and a switch.

```bash
# the dashboard — the URL your phone should open
npm run twin:swarm-key

# the queue
npm run twin:handoff -- create --goal "Re-run the deploy-test loop" --acceptance "it is green"
npm run twin:handoff -- list
npm run twin:handoff -- help

# the machine
node lib/twin-resources.js          # what it is spending, and the verdict
node lib/twin-network.js             # who else is out there

# the memory
node lib/twin-memory.js list --swarm studio
```

## The handoff

`lib/twin-handoff.js` is the contract. A handoff carries:

| | |
|---|---|
| `goal` | what you want |
| `acceptance` | what "done" means |
| `evidence` | what you would accept as proof |
| `lease` | who holds it, and until when |
| `journal` | every step that was taken |
| `memory` | what the agent learned |

The **lease** is the important part. Claiming a handoff takes a lease with a
clock on it. If the holder dies, the lease expires and the work returns to
the queue with its state intact — a dead twin cannot strand the work. There
is a test for exactly that race: five processes claiming the same handoff,
and exactly one wins.

```bash
npm run twin:handoff -- claim h-0001-abc123 --lease 900
npm run twin:handoff -- release h-0001-abc123 --reason "ran out of time"
npm run twin:handoff -- complete h-0001-abc123 --evidence "the log" --summary "it is green"
npm run twin:handoff -- block h-0001-abc123 --reason "the upstream is down"
npm run twin:handoff -- sweep          # free the leases that expired
npm run twin:handoff -- export bundle.json
npm run twin:handoff -- adopt bundle.json
```

## The agent

`lib/twin-agent-runner.js` polls the queue, claims a handoff, does the work
through `agents/persistent-agent-loop.py`, records the evidence, and publishes
it. It writes a **heartbeat** on every pass — busy or not — and the dashboard
reads those heartbeats to know which machines are alive.

A worker that dies leaves its heartbeat behind. The agent clears those on
start-up, because a dashboard whose job is to say *"this machine is still
there"* should not be cluttered with machines that are not.

## The governor

`lib/twin-resources.js` measures the machine and decides whether it can
afford more work.

- **load per core** — the load average divided by the core count, because
  "4.0" means something different on 4 cores than on 16
- **free memory** — and the memory **pressure**, which knows about swapping
  in a way free bytes do not
- **each of the twin's own agents** — its CPU and its resident memory
- **the heavy things** — whatever is currently doing the expensive work

The verdict is `ok`, `busy`, or `critical`. `busy` is a warning: work still
starts, and you are told. `critical` is a refusal:

> Over the budget, the agent runner **does not take the handoff**. It stays
> in the queue, and the refusal is written onto the handoff's journal — so
> the record shows the work was held back **on purpose**, not lost.

The budget is per machine, in `config/twin-resources.json`:

```json
{
  "warnLoadPerCpu": 0.8,
  "maxLoadPerCpu": 1.5,
  "warnFreeMemoryMb": 800,
  "minFreeMemoryMb": 400,
  "maxConcurrentHeavy": 2,
  "warnProcessCpu": 80,
  "heavyPatterns": ["persistent-agent-loop\\.py", "ffmpeg"]
}
```

An **unknown** load is reported as unknown. It is never read as zero, and it
never waves a warning through.

## The memory

`lib/twin-memory.js` is a store of markdown files per swarm, with a
manifest that records the revision, the digest and the size of every note.

Agents do not write. They **submit**, and `lib/twin-orchestrator.js` decides.
The switch has three interlocks:

1. **The seal** — a panic switch. While the store is sealed, nothing is
   written: not a note, not the manifest. `seal` and `unseal` both leave a
   mark in the manifest.
2. **The base revision** — no blind overwrite. A writer says which revision
   it read; if the file has moved on, the write is **refused** and the writer
   is told what happened and what the current revision is. Two agents cannot
   lose each other's work silently.
3. **The history** — the replaced revision is always kept, under
   `history/`. There is **no delete operation at all**. A note that should no
   longer be true is written over, and the thing it replaced stays on disk.

The manifest is written **atomically** — a temporary file, then a rename —
and a path that tries to leave the store is refused before it is read.

## The network

`lib/twin-network.js` is how a twin says "here I am" and how it asks "who is
here". A presence carries the twin's identity, its host, its addresses, the
place it says it is, and what its agents are doing.

The registry is chosen by what is available:

- **local** — a JSON file under `data/twin/network/`. A shared volume makes
  it a network of several twins on one disk.
- **firestore** — Google Cloud Firestore, which spans machines. It is used
  when the machine has a Firebase project configured **and** the caller can
  prove who they are.

A machine cannot know which room it is in, and guessing from an IP address
would be worse than asking. The place is declared, in
`config/twin-network.json`.

### Three layers of security

They do different jobs.

| Layer | Guards | How |
|---|---|---|
| The **admin key** | the render/credits API | `~/.digital-twin/admin-key`, 0600, sent as `x-admin-key` |
| The **swarm key** | this machine | `data/twin/swarm-key`, 0600, sent as `x-twin-key` |
| The **cloud identity** | the shared registry | a Firebase ID token, sent as `x-firebase-token` |

#### Why the admin key matters for the QR

The QR encodes this machine's **LAN address**, so a phone on the same
Wi-Fi can open the dashboard — which means the server has to be
**reachable from the LAN**, and a LAN is not a private network.

So the server may be reachable from the network ONLY with a real admin
key. `lib/serve-guard.js` enforces it: the server **refuses to start**
on a non-loopback address with the default key, because `dev-admin-key`
spends the twin's render credits and anyone on the Wi-Fi can type it.

```bash
# the key, outside the repo, with owner-only permissions
mkdir -p ~/.digital-twin
node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))" > ~/.digital-twin/admin-key
chmod 600 ~/.digital-twin/admin-key
```

The server's LaunchAgent is rendered from
`config/launchd/com.kaidjuric.digital-twin.server.plist` — tracked in the
repo, so the bind address is reviewable and cannot drift silently.

The cloud identity is **anonymous by default** — a stable per-device identity
without making anyone an account — with an OAuth sign-in on top if you want
a name on it. This machine **never holds a Firebase credential of its own**:
the token is the caller's, and the cloud checks it against its own rules.

A refused caller gets a sentence, never an empty list that would look like
"there is no work".

## The pages

| | |
|---|---|
| `pages/twin-swarm.html` | the dashboard — workers, queue, fleet, providers, and the machine |
| `pages/twin-network.html` | the network — every twin, with its identity and addresses |
| `pages/twin-playbook.html` | the guide, indexed by the goal you are trying to reach |

All three are skinned from `assets/skins/house.css` and are covered by
Puppeteer specs in `e2e/`.

## The tests

```bash
npm run test:twin-handoff      # the contract, and the lease race
npm run test:twin-agent-runner # the liveness heartbeat, the pause, the governor
npm run test:twin-memory       # the store and the switch
npm run test:twin-resources    # the verdict
npm run test:twin-swarm        # the API
```
