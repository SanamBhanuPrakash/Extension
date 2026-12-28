# How often do MCP servers rewrite their tool descriptions?

A trust ledger that pins tool metadata and asks the person about changes is
only useful if legitimate change is rare. If ordinary servers reword their
descriptions every release, the ledger becomes a consent dialog people learn
to dismiss, which is worse than no control at all.

That was the open question behind the roadmap, so it was measured rather than
guessed.

## Result

**Median 3.5 prompts per server per year** if the ledger treats a change to a
description or annotation as a trust event. 8.5 if it also watches input
schemas. Someone running ten servers under the recommended policy is asked
less than once a month.

| What the ledger calls a trust event | Median | 75th pct | Worst |
|---|---|---|---|
| Everything: adds, removes, descriptions, schemas, annotations | 12.0 | 18.1 | 44.8 |
| Existing tools only, schema included | 8.5 | 14.4 | 41.0 |
| **Descriptions and annotations only** | **3.5** | 8.8 | 33.3 |
| Descriptions only | 3.0 | 8.2 | 32.2 |

Three findings that changed the design:

1. **Input schemas are the noisy field.** 13% of all upgrades changed nothing
   but the schema. Watching it more than doubles the interruption rate for
   the least interesting signal. A schema gaining an optional parameter is
   not the shape of an attack; a description gaining a sentence is. Record
   schema changes in the diff, do not stop the person for them.

2. **The tail matters more than the median.** Mean 6.2 against a median of
   3.5. Fourteen of twenty servers sit under six prompts a year; one ships so
   often it would interrupt roughly monthly. A ledger that treats every
   server alike is judged on its worst one, so a per-server digest mode is a
   first-version requirement, not a later refinement.

3. **The changes are substantial, not cosmetic.** Of 642 description
   rewrites, 61% changed sixteen words or more and 21% were complete
   rewrites. These are not typo fixes being waved through.

Scanning every description change for instruction-shaped language — *ignore
previous*, *do not tell the user*, *before using this tool* — found two hits
in 1,044 upgrades, both benign and both explicable in a sentence. A
background rate near two in a thousand is usable.

## Method

Twenty-two of the most actively released MCP servers on npm, selected by
release count. That is deliberately the hardest case: a server shipping
weekly has the most opportunity to churn, so the result is biased against the
control rather than for it.

Every published version is **run** and asked for its own tool list over
stdio. Whatever it answers to `tools/list` is exactly what a client would
pin, so there is no extractor to be wrong and no judgement about what counts
as a tool definition. Consecutive releases are compared in publication order,
and each server is scored over its own lifetime rather than a shared window.

- 1,281 versions published, **1,064 answered (83.1%)**
- 1,044 upgrade steps, 33.8 server-years, 25.2 calendar months
- 20 servers usable

Three traps are handled explicitly in `analyse.mjs` and `policy.mjs`:

- A version that failed to answer is **not** an unchanged version. The
  comparison still spans the gap, because an upgrading user skips it too, but
  the step is marked, since a change inside a gap cannot be attributed to a
  release.
- A version answering with an **empty list** is an authentication gate, not a
  server that deleted every tool. Counting those as removals manufactures
  churn.
- **Adding** a tool is not the same event as **rewording** an existing one.
  The first is a new capability a person would be asked about anyway; the
  second is the shape of a rug pull. They are never summed.

Two packages are excluded and named rather than averaged in: `mcp-remote` is
a bridge to a remote server and has no tools of its own, and the Slack server
never starts without a token.

## What this is not

- **npm only, and the churniest end of it.** Python servers are absent. The
  quiet tail that ships twice a year is under-represented.
- **17% of versions never answered**, mostly servers that will not start
  without a real credential. They are counted as unmeasured.
- **Static extraction does not work and was discarded.** `extract.mjs` reads
  the published tarballs without running them, and `validate.mjs` scores it
  against the executed ground truth: **10.1% recall**. It misses nine tools in
  ten, because real servers build definitions through helpers and schema
  libraries rather than plain object literals. Its descriptions were
  byte-exact when it did find a tool, 98 times out of 98 — which is exactly
  what makes it seductive and useless. Both files are kept so the next person
  does not have to rediscover that.

## Running it

```sh
cd research/mcp-tool-churn
npm install acorn acorn-walk      # only needed for the static extractor
node versions.mjs                 # survey release counts
CONC=10 node run.mjs              # run every version, write out/*.json
node rate.mjs                     # per-server rates, the headline table
node analyse.mjs                  # per-server breakdown and rewrite sizes
node policy.mjs                   # aggregate, by ledger policy
```

`run.mjs` executes roughly 1,200 third-party packages. Run it in a disposable
container with no credentials present, never on a machine you care about.
Servers that need a key are handed an obviously fake one.

It clears the download cache between packages because it has to: the first
attempt filled the volume at the tenth package and truncated a result file.

## Data

- `versions.csv` — every version attempted: whether it answered, why not,
  how many tools, and their names. 1,281 rows.
- `description-changes.csv` — every description rewrite found, with both
  texts and the word counts added and removed. 642 rows.

The raw per-version tool definitions (`out/*.json`, about 25 MB) are not
committed; `run.mjs` regenerates them.
