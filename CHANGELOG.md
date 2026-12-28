# Changelog

## Unreleased

### The panel sat exactly where the composer is

`position: fixed; right: 20px; bottom: 20px` — which on ChatGPT, Claude and
Gemini is the send button. An interruption that covers the thing it is
interrupting you about is a design failure before it is an inconvenience, and
it is the complaint that would have arrived first.

The header is now a handle. Drag it anywhere and it snaps to the nearest
corner; arrow keys move it between corners when the handle has focus; a grip
at the inner corner resizes it. The position is remembered **per origin**,
because ChatGPT centres its composer and Claude sits lower, so one remembered
corner would be wrong on two sites in three. It is stored on the device and
never synchronised: the corner that is clear on a 34-inch monitor is the one
the composer occupies on a laptop.

The geometry is in `src/placement.js` as pure functions, and the reason is
the test. A panel positioned off the edge of the window cannot be dragged
back, cannot be dismissed, and covers whatever it lands on — and the ways
that happens are ordinary: a position saved on a monitor that is now
unplugged, a window dragged to a smaller screen, a split-screen pane, a
record written by an older version. So `place()` is held to one property
across 4,000 random hostile inputs — corrupt corners, NaN insets, widths of
5,000 and −10, viewports down to 180px — and the assertion is simply that the
result is on screen. It was confirmed to fail when the final clamp is removed.

Pointer events rather than mouse events, so a trackpad, a touch screen and a
pen all work; `touch-action: none` on the header, without which the browser
claims the gesture for scrolling and the panel never moves on exactly the
devices nobody would think to test; `setPointerCapture`, so a fast drag that
leaves the panel keeps tracking. The drag itself moves a transform rather
than `left`/`top`, so dragging does not relayout somebody's chat page sixty
times a second, and the geometry is committed only on release.

### A positioning feature silently disabled the mode setting

Found by the browser suite, and worth recording because nothing else would
have caught it.

The placement state was declared beside the code that uses it, two thirds of
the way down `content.js`. `userPolicy()` runs at boot and called
`loadPlacements()` — a hoisted function, so the call worked, but the `const`
it reads was still in the temporal dead zone. It threw inside the try, the
catch threw again assigning to a `let` in the same dead zone, and the
rejection took `userPolicy()` down with it.

Every boot therefore fell through to the defaults: somebody who had chosen
`strict`, or switched Scrim `off`, silently got `warn`. No error anywhere.
Four cases went red — `strict` passing a lone email, `strict` accepting an
uninspected file, `off` raising a panel, and the self-test reporting a guard
that was not working — and the fix is that module state now lives at the top
of the file, where it is initialised before anything that runs at boot can
reach it.

### Ready to upload, checked by a script rather than by a checklist

`npm run submit` builds, regenerates the artwork and the privacy page, and
then runs the store's own arithmetic: the exact pixel size of the tile and
every screenshot, the description length, the version agreeing with itself,
no remote code, no `eval`, no source maps, no broad host permission at
install, a justification on file for each permission, and a package that is
byte-identical across two builds and under the 10 MB limit. Thirty checks. It
exits non-zero if any of them would be rejected and prints exactly what to
paste when they are not. The release gate runs it too, so a listing cannot
drift out of compliance between releases in silence.

It found two things that would have been rejected on upload.

**The promotional tile was 880×560.** The form says 440×280 and means it —
the tile had been rendered at device scale 2 and never brought back down.
Fixed with `scale: 'css'`, which keeps the render sharp and emits the file at
CSS pixel size. The tile's art was also a leftover from the previous palette,
amber accent and coloured washes included, which is the last place to ship an
identity the product no longer uses.

**Every screenshot showed the old interface**, and regenerating them exposed
a real bug rather than a stale picture: the panel ran 84px off the bottom of
an 800px frame. Positioning by `top` means knowing the height, and a
content-sized panel does not have one yet — the arithmetic used the minimum,
so a bottom-anchored panel whose content came to 380px was placed as if it
were 200. It anchors by `bottom` now and lets the browser grow it upwards,
which cannot overflow by construction. The 4,000-case property test could not
see this, because only a real browser knows what the content measures; a
browser case now walks all four corners and asserts the panel is inside the
window, and it was confirmed to go red against the old arithmetic.

`docs/privacy.html` is generated from `PRIVACY.md` on every build, because
the store form wants a URL and a second hand-written copy of a privacy policy
is a second thing to forget — which for a privacy policy is not a
documentation problem but a statement that is no longer true. `check-docs.js`
fails if the two drift.

### Dock it, or shrink it to a mark

Four corners was not enough. The panel can now take an edge — a full-height
rail on the left or right, a full-width bar across the top — or collapse to a
44px mark that sits in a corner until you click it.

Docking has no control, because it does not need one: throw the cursor at an
edge and the panel takes it, which is the gesture every desktop has had since
2009. The keyboard reaches every placement the pointer can — arrows move
between corners while floating, and while docked they move the rail between
edges, with Down undocking it back to a corner.

Minimise is a separate intention from close, and the panel used to offer only
the second. Somebody who wants to read the message underneath had to spell it
as "throw this finding away", which is how a security tool teaches people to
dismiss it. The mark keeps everything: nothing is torn down and rebuilt, so
the findings, the scroll position and the focus all survive, and coming back
costs no rescan. A dot on the mark says something is waiting without putting
a count on a 44px circle, which would be a notification badge, and this is
not a notification.

Three defects found on the way, two of them by tests:

- A right-docked rail in a 233px window came out 260px wide and sat at
  `left: -27`. The ceiling was `max(DOCK_MIN, half the window)`, which forces
  the minimum even when the window is narrower than it. Found by the property
  test, which now runs 6,000 cases across every mode rather than 4,000 across
  one; below the comfortable minimum a dock simply takes the whole width.
- The minimise button was built in `showPanel` while `minimise()` lived in
  `makePlaceable` — two scopes, so every click threw and nothing happened.
- Dock detection measured the panel's own edge. A panel grabbed by the middle
  of its header has its left edge about 190px to the left of the cursor, so
  throwing the cursor at the left of the screen left the panel's edge at -190
  and no edge test could see it. It is measured from the pointer now, which
  is also simply what the hand is aiming with.

### Six tabs recording at once were losing two of them

`record()` read the history, changed it and wrote it back, from whichever tab
raised the panel. With one tab that is correct. With six it is a lost update:
each reads the same state, each computes the same total, and the last write
erases the rest. Measured, not theorised — six tabs sending together recorded
**four** findings out of six, every time.

In a tool whose history is the only record of what it caught, that is not a
performance problem.

`chrome.storage` has no compare-and-swap, and the Web Locks API is scoped per
origin, so two tabs on different AI sites could not share a lock even if they
took one. The fix is architectural: a service worker is a single instance per
profile, so every write from every tab arrives at one place and is applied in
order, with a promise chain inside the worker because `await` yields there too.

The browser case opens six real tabs, fires them together and reads the
history back through the same `read()` the popup uses. It was confirmed to go
red against the old code.

**And the first version of that worker wrote the wrong key.** It used `log`
while every reader asked for `history`. Nothing threw: the write succeeded,
the read succeeded, and the popup would have shown an empty history for ever.
The worker and the store cannot import from each other — a service worker and
a content script do not share a module instance — so a unit test now asserts
their constants agree, and it was confirmed to catch the drift.

### 64 KB a tab that most tabs never needed

`documents.js` pulls in the ZIP reader, the OOXML parser, the PDF text
extractor and the image metadata reader: five modules and about 64 KB of
parsers that exist for one case. The content script runs in every matched
tab, so that was held in every tab for a feature most never reach. It loads
on the first attachment now, which is safe because every use is downstream of
`inspect()`, already async.

Measured rather than assumed, with and without the extension on the same
page: **0.25 MB per tab**, and 0.26 MB per tab across eight. Fifteen AI tabs
cost under 4 MB.

That measurement also stopped a change. The name dictionaries are 226 KB of
the 437 KB that still loads at boot, and rewriting them into a probabilistic
structure would have cut that substantially — but at 0.25 MB a tab there is
nothing there worth the precision risk, and optimising a number nobody
measured is the mistake this project has already made once.

### A credential in a reply is noticed in under a second, not three

The response scanner sets its own interval: a pass times itself and the gap
is sized so scanning never takes more than 2% of a core. That part was right.
The floor under it was not.

`MIN_WAIT_MS` was 3000, and it was the one number in that block derived from
nothing. The share formula already guarantees the budget — a pass costing
4 ms earns a 200 ms interval at 2% of a core — and the floor was overriding
that to three seconds. It bought no safety the formula did not already
provide, and it cost the entire latency: the scanner was burning **0.13% of
a core** and taking **2.85 seconds** to notice a credential in a reply.

750 ms instead. Below about a quarter second the timer itself starts to
matter and there is no call to go near that; at a 4 ms pass this is 0.5% of a
core, a quarter of what the policy permits.

Measured, same suite, before and after:

| conversation | before | after |
|---|---|---|
| 50 turns | 2846 ms | **764 ms** |
| 600 turns | 2855 ms | **962 ms** |
| 1500 turns | 2898 ms | **1936 ms** |
| a reply arriving while an indicator ticks | 2239 ms | **391 ms** |

Heap is unchanged at 5/7/9 MB and every budget still passes. Slow machines
and very large threads are unaffected, because for them the share formula was
always the binding constraint and still is — which is the point of deriving
the interval instead of asserting it.

- 164 tests, 50 browser cases, 20 gate criteria, and 50 decision records.

### The one step left could not have worked

For a month the answer to "what is left" was: *provider certification, about
an hour for somebody with five accounts.* `test/provider/run.mjs` opened with
this, and had since it was written:

> The first run opens a visible browser and stops, so you can sign in to
> whichever providers you want covered.

There was no such code. No `readline`, no `stdin`, no wait of any kind. A
first run launched Chromium, drove all five providers straight into their
login walls, wrote `NOT TESTED` fifty times and exited 2. It also blamed
itself on the wrong thing: a missing composer was reported as *this
provider's markup has changed*, so somebody with no ChatGPT account would
have been told ChatGPT had been redesigned.

Nothing caught it, and the reason is the point. The only thing that drives
those five entries is a person with five accounts, so this was the one path
in the project with no test, no CI step and no second reader — and the one
with the highest value per minute spent on it. A month went into proving the
engine correct and none into the path by which anybody would use it.

The phase exists now:

```console
npm run certify -- --signin     # a tab per provider; it waits while you log in
npm run certify                 # measures, rewrites the matrix
```

It probes each provider and distinguishes **signed in** from **not signed
in** from **unreachable**, prints the list, and stops with those tabs still
open, so signing in happens in the browser that measures a moment later.
Providers you have no account for stay `NOT TESTED`. With nothing drivable it
now says so in three lines instead of printing fifty identical errors.

Four tests cover it against `file://` fixtures standing in for a signed-in
composer and a login wall, and they run in CI on every push. `--wait` forces
the pause over a pipe, because a pause reachable only behind
`process.stdin.isTTY` is one no test can watch — which is how the missing one
survived. Run against the old behaviour: removing the pause fails exactly one
test, removing the login-wall diagnosis fails three.

### A checklist instead of another audit

`docs/SHIP.md`. Two gates, both human — certify the providers (~25 minutes,
once) and submit to the store (~1 hour, once) — with the decision table for
what each certification outcome means, and a freeze: between now and a live
listing, the only changes allowed are a `FAIL` cell, a reviewer's written
blocker, or a bug found by using it.

It also writes down the thing that cost the month. Product work and assurance
work had become one loop, so every change became a security analysis, then an
architecture question, then a document, then a guard on the document. They are
two loops. The gate is where they meet, and the gate already exists.

`check-docs.js` now checks that every command `SHIP.md` tells a person to run
is defined in `package.json`, because this project has shipped a documented
step with no code behind it once already.

- 148 tests, 44 browser cases, 4 certification-harness tests, 19 gate
  criteria, and 50 decision records. The harness tests are not in `npm test`:
  they launch Chromium, and the inner loop stays dependency-free.

### The proof machinery had the defect it was built to catch

The previous entry shipped a plan — a system design, a V1 contract, a provider
matrix, a finite roadmap, and `scripts/gate.js` as an executable definition of
done. The argument for making it a script was that prose cannot end an audit
loop, because prose is not run.

The plan was then audited, and four of its own criteria were not run either.

**The provider criterion was a constant.** `gate('PROVIDER', …)` returned
`blocked` without opening `docs/PROVIDERS.md`. Anybody could have certified all
five providers and the gate would still have refused, until a human edited the
gate — so the gate was never the authority on whether the product could ship.
A human editing the gate was. It parses the matrix now, counts verdicts, and
can reach `PASS`; every branch of it was exercised against a filled-in matrix,
a `FAIL` cell, an undated pass and a matrix with its markers removed.

**The third-party benchmark criterion was `existsSync('/tmp/claude-0/wild')`.**
It checked that a directory was present on whichever machine ran it, and then
reported the alarm rate as checked. It runs `bench/wild.js` now, reads the rate
out of its output, holds it to 1%, and fails below 10,000 files, because a rate
measured on a few hundred files is not a rate. Current result: **0.39% of
88,166 files**.

**The provider harness could pass by observing nothing.** With no account
signed in, or an API matcher that did not match that provider's traffic, zero
requests were seen and zero of them contained the sentinel — and "no request
contained the secret" is true of a page that never sent anything. `PASS` now
requires a control message to put a request on the wire first. If a harmless
"what is the capital of France" produces no observable request, the harness
cannot see this provider and the cell is `NOT TESTED`. Verified with no network
at all: `0 PASS, 0 FAIL, 10 NOT TESTED`.

**The matrix and the gate had no agreement.** The verdict vocabulary is now one
list in the harness, and `check-docs.js` compares the harness's V1 path set
against the matrix's markers — and counts the rows the gate can actually
select. Both of the gate's matrix criteria pick rows with `/^\| [a-z]/`, so a
path named with a capital letter would have been invisible to them, including
to the scan that fails the build when a cell says `FAIL`. A leak the gate
cannot see is worse than one it reports.

**And the harness destroyed the document it wrote into.** Found while checking
that the gate could read the harness's own output: `--matrix` replaced the
whole file, so a real certification run would have deleted the five sections
explaining what a cell means, which paths V1 promises, and why a pass expires
— while `check-docs.js` kept reporting that the documentation agreed with the
code, because every machine-readable invariant happened to live in the part
that survived. It rewrites the `## The matrix` section in place now, refuses a
file that has no such section instead of overwriting it, honours an absolute
`--matrix` path instead of silently reinterpreting it under the repository
root, and a guard asserts the other four sections are still there.

Each of the four is the same failure: a surface claiming a stronger state than
it has. That is what this product exists to catch when a composer does it.

### The gate printed PRE-PRODUCTION and exited 0

Above a document that said the exit code was the answer to "can this ship". It
was the answer to "did anything fail", and those differ exactly when a claim is
unproven rather than broken — which is the state this repository has been in
for its whole life.

Three modes now, asking three different questions:

    node scripts/gate.js            did I break anything          BLOCKED → 0
    node scripts/gate.js --full     … browser and perf included    BLOCKED → 0
    node scripts/gate.js --release   can this ship                 BLOCKED → 2

`0` the question was answered yes, `1` something is broken, `2` nothing is
broken and something is unproven. `--release` implies `--full`. CI keeps
running the default mode, because a criterion this machine cannot check is not
a regression and failing every push over it would train everybody to ignore
the gate.

### V1 was waiting on work the roadmap assigned to V1.x

`V1-CONTRACT.md` said V1 ships when all five providers are certified.
`ROADMAP.md` said V1.x delivers "all five providers certified across all ten
paths". The same sentence, so provider certification was both the last blocker
of V1 and the main content of the release after it — and V1 was waiting on
forty drivers against five products that redesign without notice. A release
criterion that cannot be met is not a high standard, it is an unfinishable
release with a high standard written on it.

The boundary is drawn where the evidence changes kind. **V1 is ten cells:**
five providers across the two paths marked `(V1)` in the matrix — paste, and
typed plus Enter — which are how every user sends and which the harness drives
with no provider-specific knowledge. **V1.x is the other forty,** plus a
re-certification cadence, and it has no exit; the roadmap now says so. A `FAIL`
in any cell still fails the gate outright, V1 path or not: a secret reaching a
provider is the product failing, and a roadmap does not make the leak later.

### `--verify` blamed the build for an edited file

`scripts/package.js --verify` compares a fresh build against the zip already
sitting in `dist/`. If the tree was rebuilt since that zip was written, the two
are not the same inputs — and the script reported "the package is not
reproducible", accusing the build of non-determinism for the ordinary act of
editing a file. The gate never saw it, because the gate writes first and
verifies second; a person running `--verify` by hand after an edit always did.
It now compares timestamps and says which of the two findings it actually has.
A verification step that reports the wrong cause is worse than one that reports
nothing, in the one script that is supposed to be the authority on whether the
upload matches the commit.

### Four invariants that nothing executed

- **Every detector lands in exactly one tier.** `tierOf()` ended
  `return 'dangerous'`, so an unclassified detector silently became dangerous
  and the test asserting full coverage could not fail. `classify()` returns
  `null` now and the test asserts `unclassifiedRules()` is empty, while
  `tierOf()` still fails closed at runtime — the invariant can fail in the
  suite without failing open in the product.
- **The allowlist is never synchronised.** `popup.js` declared its own
  `DEFAULTS` and wrote through `chrome.storage.sync` directly, bypassing the
  module that owns the split. It imports `readPolicy`/`writePolicy` now.
- **The migration moves the allowlist onto the device.** It reported success
  before the writes and regardless of whether the synchronised copy was
  deleted — so the options page could say the data had been brought back while
  a copy of it was still on Google's servers. It reads both stores back now,
  and says which half failed.
- **Two permissions, SHA-256 fingerprints.** `THREAT-MODEL.md` said three
  permissions and FNV-1a, `PUBLISHING.md` said three, and `PRIVACY.md` put the
  allowlist in `sync`. All four had been true once. `check-docs.js` now greps
  the permission count, the allowlist's storage area and the hash out of the
  prose and compares them to the manifest and the source.

No feature was added in this pass, and one user-visible behaviour changed: when
the migration cannot delete the synchronised copy, the options page says so
instead of saying the opposite.

The storage split now has a unit suite of its own, `test/policy.test.js`,
against a fake storage area that can be told to lie. The half-failure that
matters — the local write persists, the deletion silently does not — is
unreachable in a real profile, because every context that sees the change
races to perform the migration with the real API, and that is exactly the
branch where the options page would have told somebody their customer's
address had stopped being replicated while a copy of it was still on Google's
servers. All nine cases were run against the previous code first: three fail on
the unverified migration, one on the lost notice.

Every guard added here was run against the drift it was written for and
confirmed to fail before it was confirmed to pass. The synchronised-storage
guard took three attempts to get there, and the two failures are the lesson of
this pass in one regex. The first used `[^.]{0,120}` as a "same sentence"
window, which can never span `chrome.storage.sync` because that string is full
of dots. The second widened the window and excluded any containing a phrase
like "never synchronised" — wide enough that a legitimate neighbouring
sentence switched the check off. Both passed the test drift. Prose cannot be
policed by proximity, so `PRIVACY.md` now states the area in one fixed shape
and that area is compared to `LOCAL_FIELDS` in the code.

- 148 tests, 44 browser cases, 19 gate criteria, and 49 decision records.

### A lone email address was treated like an API key

The scanner had grown broad enough to find emails, phone numbers, names,
addresses, tax numbers, business context and secrets — and it interrupted for
all of them the same way. That is not a detection problem, it is a product
one: somebody who pastes "draft a reply to priya@…" does not think *excellent,
my DLP scanner found another low-severity entity*, they think *I just want the
draft*. A panel that fires equally for an AWS key and an email address teaches
people to dismiss it, and a dismissed warning protects nobody.

Findings now carry a **tier**, which answers the question severity does not:
is this abusable by whoever receives it.

    dangerous   70 detectors   credentials, payment instruments, government
                               identity numbers. Stops a send in any mode.
    personal    14 detectors   emails, phones, names, addresses, tax and
                               company numbers. Said, offered an alias, not
                               refused.
    context     18 detectors   a negotiating position, a legal hold, a
                               customer list. Describes what the text is
                               about; nothing in it to replace, never blocks.

It is enumerated rather than derived, because the mapping is not monotonic in
either direction: `email` is `low` and personal, `us_ssn` is `critical` and
dangerous, `gstin` is `medium` and personal, `pan_india` is `high` and
dangerous. A rule that lands in no tier is a bug and a test asserts every one
lands in exactly one; an unknown rule is treated as dangerous, never as quiet.

### The alias offer leads where it actually helps

"Redact and continue" was always the primary action. For a credential that is
right — there is nothing to preserve about an API key and the useful outcome
is that it is gone.

For personal data it was the wrong default, and it was quietly working against
the thing this product is best at. Redacting "Priya Nair at
priya.nair@northwind-logistics.co.in" leaves the model guessing who it is
writing to. An alias leaves it able to write the reply while never learning
the address:

    Draft a reply to Person_A at person_a@example.invalid about order 874321

The task survives, the identity does not. So when nothing abusable was found
and an alias is possible, **"Use aliases and continue" is the primary button**
and Enter does that; with anything dangerous in the message, redaction leads
as before. A browser case asserts both directions, and that the order number
survives the aliasing while the name and address do not.

Found while writing those tests: `example.com` is deliberately excluded from
the email detector as a documentation domain — so the first version of "a lone
email does not block the send" was asserting that a send went through when
there had never been a finding to stop it. Both tests use a real-shaped domain
now.


### Protecting a value cost you the formatting

`writeComposer` selected the whole composer and typed a plain string over it.
Right for a textarea; destructive for a rich one. A real AI prompt is a
question, a code block, a list of what you have tried, a link to a runbook, a
bold phrase, a closing paragraph — and "Redact 1 and continue" flattened all
of it. The value was protected and the work was gone.

That needed a position map before it needed anything else. A finding's offsets
point into the text that was scanned, and that text came from `innerText`,
which collapses whitespace and invents line breaks from layout: character 412
of it corresponds to no position in the DOM. `composerText()` now walks the
text nodes, builds the string itself, and records where every character lives,
so the text that gets scanned and the text that can be edited are the same
text by construction.

Each sensitive range is replaced where it sits — last span first, split per
text node when it crosses one, still through `execCommand('insertText')` so
ProseMirror and Quill hear the change and update their own models. A browser
case asserts a prompt keeps its `pre`, its three `li`, its `href`, its
`strong` and its `em`, and that the key is gone.

One thing got stricter rather than better, and it is worth knowing: because
reading a composer now reconstructs block structure, the old whole-composer
write no longer produces the intended text, so on a rich composer it fails the
verify step and the send is refused. Flattening your prompt is a change you
did not ask for, and refusing while saying so beats doing it quietly — but it
means a rich composer where in-place replacement cannot work has no
redact-and-send path, only "remove it yourself" or "send as-is". The panel
tells the three failure modes apart instead of blaming the editor every time.


### The allowlist was going through Google's servers

`chrome.storage.sync` is convenient and it is also a network service: Chrome
replicates it to every browser the person is signed into. The options page
wrote the whole policy there, and the policy contains the **allowlist** — the
one field made entirely of strings somebody typed *because they are
sensitive*. "Never treat this as a finding" is how you tell Scrim about a
customer's email address, an internal codename, a shared test credential, a
project whose name is not public.

The claim was never false about Scrim's own behaviour. There is no `fetch`
in this codebase, no network permission in the manifest, and CI fails the
build if a shipped module references a network API. It was false about the
**outcome**, which is the only thing anybody cares about, and "our code makes
no request" is not an answer to "does my customer's address leave this
laptop". A privacy product answering the second question with the first is
doing the thing it exists to stop.

Settings are split by what they reveal now. The interruption level and which
detectors are off still sync — they say how cautious you are, nothing about
what you work on. The allowlist is local and never leaves the profile. A
profile that already synced one is migrated on first read: the values move to
local storage and **the synced copy is deleted**, because reading from
somewhere else would have fixed the behaviour and left the exposure. The
options page says it happened instead of fixing it quietly.

Two browser cases assert this against the storage areas directly, and both
fail when the split is reverted.

### A typed credential could send in silence

`scanPolicy()` put every severity but `critical` into the warn set.
`guardSubmission()` returned early in warn mode on any verdict that was not
`block`. Neither line is wrong alone; composed, they were a hole:

    pasted Google API key     panel appears
    typed Google API key      sends, in silence

`high` is twenty-five detectors — a Slack webhook, a SendGrid key, a Twilio
key, a Notion token, an IBAN. LIMITATIONS § 15c has listed `high` in warn mode
as "panel, send stopped" since 0.4.0: the table was the specification, it was
right, and the code did not implement it.

The asymmetry is the part that matters. People do not only paste secrets, they
type them, and the weaker path was the one nobody would have noticed. The
three modes are now one table that both paths read, and a browser case asserts
the two paths *agree* whatever the mode decides.

### "Redact and continue" did not continue

The panel's primary button on a send interception says "Redact 2 and
continue". It wrote the redacted text into the composer and stopped, leaving
the person to press Send again.

It is one action now — transform, verify, send — and the middle step is the
point. Writing to a composer is a negotiation with somebody else's editor, and
if a provider changes theirs the write can silently fail to take. Replaying
the send on the strength of a write that did not land would transmit the
original secret while the panel said it had been redacted, which is worse than
doing nothing. So the composer is read back through the same accessor the send
path uses, a fresh scan has to agree the finding is gone, and only then does
the send replay. A browser case covers it with a fixture whose editor is
instrumented to refuse the write.

### What the provider actually received

`test/provider/run.mjs` drives ChatGPT, Claude, Gemini, Copilot and Perplexity
in your own signed-in profile and asserts on **the request body the provider's
own code sent**, read from the network — not on whether a panel appeared. It
cannot run in CI: it needs accounts, a browser with a display, and it sends
messages to a paid service.

Two of the ten paths are driven today. The other eight say `not tested`, and
so does every row for a provider whose composer selector no longer matches or
whose account is not signed in — with a non-zero exit rather than a green
matrix nobody earned. A false green here would be worse than a blank.


### The store package shipped a font and not its licence

The extension bundles Inter instead of loading it from
`fonts.googleapis.com`, because a webfont request would tell a third party —
every time this UI opens — that somebody is being shown a warning. That is
the right call and it has a condition attached. OFL-1.1, clause 2:

> ...may be bundled, redistributed and/or sold with any software, **provided
> that each copy contains the above copyright notice and this license**.

Each copy. The store package is a copy, and it contained `inter.woff2`,
`inter.css`, and no licence file of any kind. What stood in for one was a
comment in the CSS saying Inter is OFL-licensed and a line in the README,
neither of which is inside the ZIP. For a project whose whole argument is that
a claim must be checkable, this was that argument pointed the wrong way: it
redistributed somebody else's work on the strength of an unaccompanied
assertion about their terms.

`extension/fonts/LICENSE-Inter.txt` now carries the copyright notice and the
full licence, fetched verbatim rather than reconstructed, and `check-docs`
fails the build if a font ever sits in `extension/fonts/` without one beside
it. Verified by removing it and watching the guard fire.

And the two design questions that prompted the audit, answered in [decision
39](docs/DECISIONS.md): Google Sans Flex **is** OFL-1.1 (confirmed in
`google/fonts`, not from the coverage of its release, some of which says "no
attribution required" and is wrong in exactly the way the bug above was
wrong). It is still the wrong choice, and so is Material 3. Scrim draws a
panel on top of somebody else's product, and four of the twenty-three are
Google's. A warning rendered in Google's typeface and design language, on top
of Gemini, reads as something Google shipped — and the one thing this
extension cannot be confused about is who is making the claim, because the
whole product is a second opinion about what a provider is being sent. A
second opinion that looks like it came from the provider is worth nothing.


### "Installed" was not "working", and nothing could tell you which

The most dangerous belief a person can hold about this extension is *it is
installed, therefore I am protected*. The popup could say which sites are on
the match list — a fact about configuration — and nothing answered the
question somebody actually has: **does this work on this page, right now, in
this browser, with my settings?** The panel appearing is not proof; it appears
on a page whose send guard is broken too.

There is a test now. A button in the popup raises a card on the page with a
line to copy; you paste it into your own message box, through the real paste
path, and the card says what happened. Three things get proved separately: the
card appearing means the content script is injected here, the status means the
engine finished loading, and "Scrim stopped it" means the paste path
intercepted a known credential.

The value is `AKIAIOSFODNN7EXAMPLE`, which AWS publishes in its own
documentation. If every guard in this extension failed at once, what reaches
the provider is a string from a public manual.

Two browser tests changed the design, and neither was visible from reading the
code. The first version asked the *guard* what happened — and in `off` mode
the paste handler returns before any hook runs, so the credential went into
the composer and the card sat on "waiting for the paste" forever. A test that
cannot tell *nothing is protecting this page* from *you have not pasted yet*
is worse than no test. It watches the composer now. The second found the card
sitting on top of the message box it was asking you to paste into, because
bottom-left is where every product on the list puts its composer; it is
top-left, clear of the panel at bottom-right so both can be read at once.

Also: the page-state message the popup uses now checks that the sender is this
extension. The manifest has no `externally_connectable`, so nothing can reach
it today — but a reply naming what Scrim could not read is a small map of
where to hide something, and the day somebody adds that key for an unrelated
reason, nothing else in the file would warn them.


### A Kubernetes Secret is Base64, and Scrim could not read one

Measured on `AWS_ACCESS_KEY_ID=AKIA…`: **nine of fourteen encodings of the
same assignment produced verdict `clean`.** Base64 was one of them, and that
one matters more than the rest combined — a Secret's `data:` values are
*always* Base64, so "why isn't my pod picking this up?" followed by the
manifest was a live credential in a prompt that no pattern could see. Same for
a `Basic` auth header, `client-key-data` in a kubeconfig, a `.env` file
Base64'd for a CI variable, a `data:` URI.

The sharpest part: the engine already knew how to decode. `decodesToText()`
has been in `rules.js` since the entropy detector shipped, where it decides
that a high-entropy value is "an encoded config" and therefore *not* worth
reporting. The machinery was there and pointed at suppression.

`src/encoded.js` now finds decodable runs — Base64, Base64url,
percent-encoding, hex, HTML entities, `\x` escapes — decodes them and hands
the result to the same detectors. Nothing in it knows what a secret looks
like.

    before                                now
    plain                 caught          caught
    Base64                clean           caught
    Base64url             clean           caught
    percent-encoded       clean           caught
    hex                   clean           caught
    HTML entities         clean           caught
    \x escapes            clean           caught
    inside a data: URI    clean           caught
    Base64 of Base64      clean           caught

What it cost, on 88,166 files and 412.8 MB of real source from twenty public
repositories: **7,958 findings before and 7,958 after; 342 alarms (0.39%)
before and 342 after.** Identical detection on ordinary code, 26% slower
(6.1 → 4.5 MB/s). The threshold is what buys that — only `critical` and
`high`, nothing advisory, because an email inside a Base64 blob is a test
fixture and an AWS key inside one is a Secret.

Redaction replaces the whole encoded value, because a secret that is not
literally in the text cannot be replaced by itself: `creds: QVdTX0FDQ0VT…`
becomes `creds: <AWS_ACCESS_KEY_ID_1>`. The manifest stays readable, the value
is gone, and it is no longer valid Base64 — which the finding says.

Three cases are still missed and are not oversights: a key split across a `\`
line continuation, a key written in fullwidth characters, and a key inside a
gzip stream. The first two need a normalisation pass with a position map back
to the original, and a wrong span means redaction removing the wrong
characters — worse than a miss, because it looks like success. [Decision
36](docs/DECISIONS.md) records the design rather than half-building it.

`--no-decode` on the CLI, `{ decode: false }` in the library.


A performance suite, and the three defects it found were not performance
defects. Every fixture in the browser suite was a static page, and the
response scanner is driven by a MutationObserver — so on a static page it is
correct to do nothing, and nothing is what it had been measured doing.

### The response scanner never ran on any site it matched

The debounce was cleared and reset on every mutation, with no ceiling. Any page
that mutates more often than the interval reset the timer forever.

Every product on the match list keeps something moving in the DOM: a typing
indicator, a caret, a shimmer, a token counter. Measured in Chromium with an
indicator ticking every 400 ms, a reply carrying a credential streamed in full
and **no notice appeared** for the fifteen seconds the test waited. A
documented feature was dead on arrival on all twenty-three sites it was written
for, and 115 unit tests had nothing to say about it because there is no DOM
there.

There is a hard ceiling now: a pass runs within three seconds of the first
mutation that is still unscanned, whatever else arrives.

### The reply that just arrived was read seventy-first

The scan mark started at zero and walked forward one window per pass, which is
right for completeness and backwards for urgency. Notice latency on a streamed
credential, measured:

    50 turns      3.0 s
    600 turns     4.9 s
    1500 turns   10.6 s

— a number that grew with the length of a transcript that was already on
screen before the page loaded. Passes read forward from where the text last
ended now, which is the new text and nothing else: **2.8 / 2.9 / 3.0 s**, flat.
The transcript that was already there is read newest-first from an idle
callback, under a CPU budget, and whatever is not reached is reported as
unread rather than passed over in silence.

### Enterprise policy was on the critical path for everybody

The bootstrap awaited `chrome.storage.managed.get(null)` before the engine
would admit to being ready. That read resolves through an IPC whose reply is
dispatched on the renderer's main thread, and on a busy page that thread is not
available:

    1500-turn thread, renderer idle                      3.0 s
    the same, reply streaming and an indicator, at 4x   57.8 s

Fifty-eight seconds — not of being wrong, because the holding listeners are
attached long before and nothing leaked, but of a tool that answers every paste
with *still starting, that was held*. Open a long conversation, paste a key,
and Scrim told you to wait a minute.

Readiness depends on the person's own settings now. A profile that has never
seen managed policy reads it in the background; if it turns out to exist, that
is remembered and every later load waits for it.

### A reply only had to be critical to be worth mentioning

A Slack incoming webhook is `high`. So is a SendGrid key, a Twilio key, a
Notion token, a Grafana token, an IBAN — twenty-one shapes that are
unmistakably live credentials, every one of which a model can echo back into a
conversation, and about every one of which Scrim said nothing at all.

`high` is reported now, minus what would make it noise: the ten advisory
context detectors, `jwt` and `bearer_header` (a shape, not a vendor — a reply
explaining JWTs contains JWTs), a postal address, and anything of `possible`
confidence.

### The caps say when they fired

The page-text sweep stops at 20,000 elements and 200 shadow roots, and the
history walk at 120,000 characters or 400 ms. Every one of those used to fire
silently, so *we stopped looking* was presented exactly like *nothing found* —
the substitution this product exists to catch, committed by the product. Each
cap records why it fired and the popup says so on the tab it happened on.

### What it costs, now measured

`npm run test:perf` opens conversations of 50, 600 and 1500 turns and holds the
numbers to budgets that fail the build. Medians of three runs, each stated over
the same page with no extension loaded:

    blocking added, 5 s idle            +0 ms   +0 ms   +0 ms
    blocking added, a reply streaming   +0 ms   +0 ms   +0 ms
    paste to verdict                     -1 ms  +11 ms  +35 ms
    Send held                            +7 ms  +27 ms  +34 ms

Two notes on the method, both of which the first version of this suite got
wrong. It windows from quiet rather than from `load`, because a 1.7 MB document
spends over a second in parse and layout and that is not a cost this extension
imposes — the first version reported a 960 ms "cliff" that was entirely its own
windowing. And the budgets are deltas, because at 4x throttle that fixture
blocks for about four seconds with nothing installed at all.

The uncomfortable numbers are kept too. At 4x on the 1500-turn fixture Scrim
adds **+1,129 ms** of blocking across a streaming reply and holds a Send click
**+273 ms** longer than the page would have by itself — the second of those is
past the budget this project set, and is recorded rather than quietly
re-budgeted. [Decision 35](docs/DECISIONS.md) says what the fix is and why it
is not in this change.

- 138 tests, 43 browser cases, and a performance suite with budgets.

## 0.4.0 — 2026-10-01

A second audit, and the four worst things it found were all the same
mistake: assuming that detecting something, inspecting the whole thing,
replacing every value, and stopping it from being sent are one guarantee.

[LIMITATIONS § 0](docs/LIMITATIONS.md) now opens with those four, because
every section after it is really about the gap between two of them.

### The redact button was replacing one column out of five

The worst bug this project has had.

    6,000 rows of: id, name, email, phone, PAN, salary
    panel:  "6,000 records of personal data — person name, email address,
             phone number, pan and compensation"
    after pressing redact, still present:
       6000 phone numbers
       5500 email addresses
       5500 PANs
       4800 names

`cellSpans()` looped columns outside and rows inside with a budget of
1,200, so column one consumed the lot and columns two through five got
nothing — not a share, nothing. Rows are now the outer loop, the caps rose
to 20,000 rows and 60,000 values, and when they do bind the panel says
what it cannot finish instead of promising it.

Two things had to be fixed first. `resolveOverlaps` was O(f²), which is
why the budget was 1,200 at all; it now buckets kept spans by position and
a test asserts it matches the quadratic version exactly. And `redact()`
re-spliced the whole document once per finding — thirteen gigabytes of
copying for a 436 KB export, nine seconds. Collecting pieces and joining
once: **29 ms, and nothing left behind.**

A salary column also produced `<PERSON_NAME_2>`. It produces
`<COMPENSATION_DATA_1>` now.

### A header is part of the document

A contract's classification marking lives in `word/header1.xml`, which was
never opened. "STRICTLY CONFIDENTIAL — Northwind / Meridian, matter
2026-114" was invisible, and so was the footer's author and email.

Extraction now walks every text-bearing part — headers, footers, comments,
footnotes, endnotes, speaker notes, slide masters and layouts, chart
labels, SmartArt, OpenDocument's `styles.xml` — and **reports the parts it
did not read**. A package with anything genuinely unread is `partial`, not
`readable`:

    contract.docx  partial
      Document properties name Anita Deshpande. 3 parts read.
      1 part of this package was not read: word/embeddings/oleObject1.bin.

### Fuzzing, and two out-of-bounds reads it found

`bench/fuzz.js`: a seeded mutation fuzzer over the real fixtures, eight
mutators chained one to four deep, 200,000 inputs in about a minute, every
case reproducible with `--replay`.

The first version asserted "never throws" and passed immediately, which
should have been suspicious. `extractDocument` catches everything, so a
genuine bug inside a parser comes back as `opaque` and reads as "this file
has nothing in it" — the invariant was vacuous. It proved itself so by
accident: threading a new budget into `officedoc.js` collided with a local
variable of the same name, every `.xlsx` in the project started throwing a
TypeError, and the fuzzer had nothing to say.

With the caught message surfaced, the same corpus found **219 crashes**:

- `readIfd` admitted a 200-byte EXIF string on a bounds check that looked
  at four of them, then read to the end
- `parsePngText` read eight bytes past a chunk header it had only proved
  was present

Both reachable by a truncated image. Both fixed; 200,000 inputs clean.

### A zip bomb was bounded by what it claimed, not what it produced

A 510 KB `.docx` declaring `size = 1000` whose deflate stream expands to
512 MB **allocated the lot, in 9.1 seconds**. `new Response(stream)
.arrayBuffer()` reads to completion, so the only guard was a number the
archive wrote itself.

`inflateBounded()` reads chunk by chunk and cancels past the cap. Same
archive: refused in 441 ms, zero bytes. Three ceilings now — what a part
may declare, what decompression may emit, and the sum across one file —
and ZIP64 fields go through a check that refuses anything past
`Number.MAX_SAFE_INTEGER` rather than letting `Number()` approximate it.

### A reply could be skipped by the reply that arrived after it

Response scanning read a fixed 12,000-character tail. A credential 30,000
characters back, behind a long answer, was **MISSED** — verified in
Chromium, and verified again by reverting the fix. It now scans forward
from the last mark, so growth is always covered.

Dedupe was keyed on finding fingerprints alone, so the same secret in two
genuinely different replies was one event and the second was dropped. A
finding is now identified by its value *and* its surroundings.

### An administrator can lock the allowlist

`mergePolicy` unioned the user's allowlist with the managed one
unconditionally, so an organisation could require a detector and then
watch somebody allowlist the exact value it existed to catch. `lockAllow`
and `neverAllow` close it, both opt-in, both in the managed schema — and a
test now asserts every setting the code honours is declared there, because
one that is not cannot be deployed by GPO at all.

### Documentation drift is now a build failure

The audit found the README claiming 96 tests against a repository with 97.
Harmless on its own, and exactly the shape of the thing that is not, in a
project that leans on its documentation to explain where its boundaries
are.

`scripts/check-docs.js` checks the test count, detector count, proof
count, section counts, decision-record count, the store description
length, and that every relative link resolves. It found the drift the
audit named plus two more, including one introduced while writing this
entry. CI runs it.

115 tests. Corpus F1 100%, NER F1 98.9% names and 100% addresses.

## 0.3.0 — 2026-09-26

The release that opened the attachment, and then measured itself against
87,306 files of real source.

### It reads the file now

Five new modules, still zero dependencies. `DecompressionStream` is already in
every browser and in Node, and it does both `deflate-raw` (ZIP) and `deflate`
(PDF `FlateDecode`), which is the whole reason this is possible without
shipping a parser.

- **DOCX, XLSX, PPTX, ODT, ODS, ODP** — unzipped and parsed in the page. Tables
  and sheets are emitted as comma-separated lines so a spreadsheet of six
  employees reads as *one bulk disclosure of six records* rather than thirty
  findings. Document properties are read too: an Author field is a person's
  name.
- **PDF** — content streams inflated, `ToUnicode` CMaps applied, `TJ` kerning
  below −120 read as a space. Every `stream…endstream` block is scanned rather
  than the cross-reference table walked, so a linearised, incrementally-updated
  or slightly damaged PDF still yields its text.
- **JPEG, PNG, HEIC, AVIF, WebP, GIF** — EXIF TIFF IFDs, GPS converted to
  decimal degrees, Artist, Copyright, Owner, camera make/model/serial,
  software, capture time; PNG `tEXt`/`iTXt` chunks.
- **Routing is by magic bytes, never by extension.** A `.txt` that is really a
  ZIP and a `.jpg` that is really a PDF are exactly the cases where being wrong
  matters.

**There is no OCR, and there will not be.** Tesseract's WASM build plus one
language model is several megabytes: bundling it roughly triples the package
and invites the "obfuscated blob" question at store review, and fetching it on
demand breaks the only promise this project makes. So a screenshot's pixels
stay unread — and the panel names the file and says exactly that, rather than
letting silence imply it was checked.

### And hands it back

Four rewrite modes, and the panel says which one it will use, per file, before
the button is pressed:

- a `.env` comes back as a `.env`, redacted in place;
- a `.docx` comes back as `contract.docx.redacted.txt` — because a `.docx` is a
  ZIP of XML parts held together by relationship ids, and re-zipping a
  placeholder into one produces a file that opens differently or not at all;
- a photograph comes back as **the same photograph with its metadata gone**.
  `stripImageMetadata()` drops JPEG APPn segments and PNG ancillary chunks and
  copies the image data through untouched. Verified by Chromium's own decoder:
  16×16 before, 16×16 after, 572 bytes → 333, EXIF gone;
- a file that can be neither rewritten nor stripped comes back unchanged, and
  the panel says so.

`scrim strip photo.jpg` does the same from the command line, and
`scrim scan` reads documents too.

### Measured against 87,306 files

The benchmark now counts **alarms**, not findings — a file full of example
email addresses produces findings and no interruption, and the number that
decides whether anyone keeps this installed is how often the panel appears.

| | alarms | one every | blocking |
|---|---|---|---|
| before | 405 | 216 files | 282 |
| after | **337** | **259 files** | **212** |

Better precision *and* seven more detector classes. Nine false-positive
classes fixed, every one a real line from a real repository and every one now
pinned by a test carrying that exact string:

- **`aadhaar` 135 → 46** — the middle of a UUID, an AWS account number (also
  twelve digits), a coordinate's decimals, a timestamp. Verhoeff accepts one
  random twelve-digit number in ten and this fires at *critical*.
- **`payment_card` 96 → 9** — the fractional part of a latitude.
  `-0.6358599286615808` holds sixteen digits that pass Luhn in a Discover
  range, and `\b` does not help because `.` is not a word character. The first
  version of the fix then rejected `Card on file 4242 4242 4242 4242.` — a
  sentence-final period is not a decimal point, and the digit on the far side
  is what decides. Caught by a `.docx` fixture.
- **`isin` 21 → 0** — the last group of an uppercase UUID. An ISIN starts with
  an ISO 3166 country code; `CB` is not one.
- **`iban`** — mod-97 alone accepts about one string in ninety-seven of the
  right shape. A benchmark seed found an Indian driving licence number,
  `BB7120133083564`, validating as a Barbados IBAN; Barbados IBANs are 28
  characters. Every country's IBAN length is fixed and published, so the
  validator now checks it, which turns a one-in-97 guess into a real proof.
- **`classification_marking` 53 → 15** — "This is for internal use only" is how
  every library labels a private API.
- **`health_information` 7 → 0** — "a *prescribed* notification" in Go,
  "*symptoms of* bugs" in the Rust book, "Node.js *diagnostic report*" — all at
  *critical* severity.
- **`prompt_injection` 19 → 7** — Django's lazy object "pretends to be" the
  class it wraps; axios documents "send the token to"; Ansible logs "no system
  message:".
- **`legal_hold` 20 → 8** — S3 Object Lock has a setting called "legal hold".
- **Khmer read as an attack** — U+200B is Khmer's word separator, and Thai's,
  Lao's, Myanmar's and Tibetan's. Django's Khmer translation carries fifty in
  one file.
- **Central Kurdish read as Trojan Source** — bidi isolates U+2066–U+2069 are
  how a Latin placeholder sits inside an Arabic-script sentence. Only the two
  *overrides* force a reading order against the characters' own direction.

The last two are internationalisation bugs, and neither was findable by
reasoning about the code.

### Secrets with nothing to name them

`unlabelled_secret` closes the gap every keyword-anchored scanner has: a token
in a format that did not exist when this shipped, pasted on its own with
nothing around it to say what it is.

Tuned against the corpus, not against intuition — 5,064 findings on the first
draft, **234 on the last, in 18 files out of 87,306**. The two statistics that
earned their place: `wordiness` (runs of four-plus lowercase letters per
character, which separates a random token from a name built out of words
without needing a dictionary) and `classTransitions` (0.62 for uniform base62,
0.1 for a long identifier).

### The leak with no pattern in it

> "Our company is acquiring Acme for $46M and the announcement is scheduled for
> October 12."

Not one credential, not one identifier, not one person's name — and the most
damaging sentence in the document. Six advisory signals: unannounced
transactions, negotiating positions, trade secrets before filing, unannounced
workforce decisions, live litigation, and internal cost and margin.

### Coverage, said out loud

- The popup states which of three states the current tab is in, reading the
  list from the manifest rather than from a second copy that had already
  drifted to twelve hostnames against the manifest's twenty-three.
- Where a site is not covered, **"Watch this site too"** requests the origin
  and registers the same content script, persisted across sessions.
  `optional_host_permissions` had been in the manifest since the first version
  and nothing ever asked for it.
- Under it: four things that are never covered, named rather than implied.

### Places a composer was hiding

- **Open shadow roots.** A paste event crossing the boundary is retargeted, so
  `e.target` was the host `<div>` and every editability test failed on it.
  Every interception point now reads `composedPath()[0]`. Reverting that one
  line turns the new browser test from "caught" back to "MISSED".
- **Iframes.** `all_frames` and `match_about_blank`. A subframe holds one idle
  `MutationObserver` and imports none of the engine until something typeable
  appears in it.
- **Response scanning** had the same blind spot from the other direction:
  `innerText` stops at a shadow boundary, so a chat UI built on web components
  would have had its whole transcript invisible.

Closed shadow roots remain unreachable. That is the platform, not a bug.

### Fingerprints that mean it

SHA-256 over a per-install random salt, truncated to 128 bits, replacing a
32-bit FNV-1a hash the documentation called "one-way". Pure JS and synchronous
on purpose: `crypto.subtle` is async, and making every fingerprint a promise
would turn the whole engine async for nothing a user could see. Verified
against `node:crypto` on 512 vectors.

The salt matters more than the algorithm did — an email address has perhaps
thirty bits of real entropy, so an unsalted digest of one is recovered by
trying candidates whatever the hash.

### Both ends of a large paste

Above 2 MB the scanner took a prefix. An `.env` dump, a key block or a
signature is at the *end* of a file far more often than in the middle. The same
budget now buys a 1.4 MB head and a 600 KB tail, joined by a seam no detector
can match across, with every offset and line number mapped back onto the
original input.

Raising the prose-pass ceiling from 200 KB to 800 KB exposed a performance bug
that had been there all along: `--cpu-prof` put 73% of the scan in a function
that walked the text from position zero for every finding. One pass for the
newline offsets and a binary search per finding:

| | before | after |
|---|---|---|
| 200 KB | 798 ms | **246 ms** |
| 800 KB | 5,156 ms | **431 ms** |

### Numbers that were reading as verdicts

- The score now carries *"a priority, not a probability"* under the headline.
- The regime chips are headed **"Rules about this kind of data"** and carry a
  sentence saying that whether any regime is engaged depends on jurisdiction,
  purpose and lawful basis — none of which a content script can see.
- Advisory findings carry a **context** tag, and the panel says under the
  button what redacting will and will not do, including the case where the
  honest answer is that nothing can be replaced and this is a decision, not a
  fix.

### And a document that owns the rest

[docs/LIMITATIONS.md](docs/LIMITATIONS.md) — eighteen sections, every known gap,
each either fixed with a note on how or unfixed with a note on why. Written
because a boundary nobody states is a boundary everybody crosses.

### Also

- 115 tests, up from 66, including a document suite that runs the extractors
  against real DOCX, XLSX, PPTX, ODT, PDF, JPEG and PNG fixtures built by
  `tools/make-fixtures.py` with nothing but the Python standard library.
- The JPEG fixture is now a genuinely decodable 16×16 image. The old one was
  SOI + APP1 + EOI: enough to read EXIF out of, not enough to ask whether
  stripping it left a picture behind.
- `scripts/render-ui.mjs` drops real fixture bytes on a real composer in real
  Chromium, and checks the shadow-root and iframe paths.
- NER trims heading nouns off the ends of a candidate run, because a document
  extractor hands over the title first and "Master Services Agreement" has
  exactly the shape of a three-part name.
- Ten-seed sweep: 4,244 cases, precision and recall both 100% — and the sweep
  itself found two real bugs, on seeds 20260927 and 77777: the leading twelve
  digits of a Google OAuth client id read as an Aadhaar number, and an Indian
  driving licence number read as a Barbados IBAN. Both are fixed and both now
  have a test.
- `tools/make-fixtures.py` writes a fixed timestamp into every ZIP entry, so
  regenerating the fixtures is byte-identical and CI can check that the
  committed ones match the generator.

## 0.2.0 — 2026-09-25

The release that made every claim measurable, and then fixed what the
measurements exposed.

### Measured against real code, for the first time

`bench/wild.js` scans public repositories nobody wrote for this benchmark —
10,472 files, 23.4 MB of real source from express, flask, axios, prettier and
github/gitignore. The first run produced **601 findings, one every 17 files**.
Almost all were wrong, and none of them showed up in the synthetic corpus,
which was reporting 100%.

Seven false-positive classes, each found in real code and each now fixed and
locked behind a test:

- **`phone_india` matched any ten digits** — 411 hits in a single Prettier
  formatting fixture full of arbitrary integers. Now requires a country code,
  separator formatting, or a word nearby that says what the number is.
- **`credential_in_prose` matched JavaScript** — `password: urlPassword`,
  `credentials: isCredentialsSupported`,
  `password = utils.getSafeProp(configAuth, 'password')`. Identifier-shaped
  values are now rejected, with camelCase-from-whole-words as the test, because
  a mere case change would discard real passwords like `Xq7vTm2Lp`.
- **`prompt_injection` flagged a .gitignore** explaining "ignore rules", a
  threat model discussing "leak secrets", and API docs saying "send the token".
  Imperatives now need a deictic target ("previous instructions") and
  exfiltration needs a destination.
- **Zero-width detection flagged Devanagari, Persian and emoji.** ZWJ and ZWNJ
  are required for correct rendering in those scripts; counting them was wrong.
- **`payment_card` matched a window into a longer digit stream** — fifteen
  digits beginning `34` that passed Luhn by chance. A card must be a whole
  number.
- **A bare CVE identifier** in a changelog is public information, not incident
  detail.
- **`classification_marking` matched the verb "classified"**, and
  `health_information` matched a `Diagnosis/` build directory.

**Result: 601 → 129 findings, one every 81 files.** What remains is email
addresses in `CODE_OF_CONDUCT` files, documentation passwords indistinguishable
from real ones, and one genuine private key in a test fixture.

### Names and addresses, in eight scripts

- Non-Latin name detection for **Arabic, Hebrew, Devanagari, Bengali, Tamil,
  Telugu, Thai, Han, Hangul, kana, Cyrillic, Greek, Armenian and Georgian** —
  10,237 names. Capitalisation is a Latin-shaped assumption, and scripts
  without case need a gazetteer, not a classifier.
- Dense scripts (Han, Thai, kana) use a sliding window up to the longest
  gazetteer entry; a four-character ceiling had silently missed every Thai name.
- Cased non-Latin scripts require a gazetteer hit or real context: the
  classifier's negatives are Latin-only, so it scored every Cyrillic word as a
  name, including the verb `Говорил`.
- **Names 97.8% precision / 100% recall (F1 98.9). Addresses 100% / 100%**,
  across 34 annotated documents, 13 of them hard negatives.

### New detection

- **Indirect prompt injection** (OWASP LLM01) — the one check where the user is
  the carrier, not the leaker. Override imperatives, role reassignment,
  exfiltration requests, tool abuse, CSS-hidden text and invisible Unicode.
- **Table columns now produce findings for their own cells**, so a pasted
  export is fully redactable — including the `name` column, which no
  value-level rule could ever identify.
- **Response-side scanning**: a quiet notice when the model's reply echoes a
  credential back, or carries an injection payload aimed at whoever reads next.
- **Organisation policy** through `chrome.storage.managed` — GPO, macOS
  profiles, Chrome Enterprise, Firefox `policies.json`. Policy flows in;
  nothing flows out; no permission is added. Internal codenames are matched
  locally and never shipped in the package.

### Speed: 3.2 → 14.3 MB/s

With 95 detectors, table detection, the prose pass and injection detection all
enabled — more than four times faster while doing considerably more.

- **A single-pass shape gate.** Twenty detectors have no literal to prefilter
  on because their patterns are pure shape. One walk of the string now yields
  the longest digit, uppercase, alphanumeric and base64 runs; a pattern needing
  thirteen consecutive digits never runs on a document whose longest run is
  four.
- **Aho–Corasick** for the prefilter: one O(n) pass instead of ~250
  `String.includes` passes.
- **Regexes compiled once** at module load, not 95 times per scan.
- **Name detection matches capitalised tokens directly** rather than tokenising
  the document: 6.1 ms → 0.69 ms.
- **Address lines gated** on one regex before tokenising, and **table rows
  bounded** at 2,000 processed while still reporting the true count: a
  5,000×60 export went 3,346 ms → 504 ms.

### Also

- Generic composer detection, so the extension works on AI products that ship
  after this version does. 23 hosts in the manifest, plus optional permissions.
- Attachments that cannot be read now say so, rather than letting silence imply
  they were checked.
- Firefox build alongside Chromium, from one source.
- CI gates on both benchmarks, on the permission set, and on the absence of any
  network API.

## 0.1.0

First release. 30 detectors, checksum-verified matching, redact-don't-block,
no network permission.
