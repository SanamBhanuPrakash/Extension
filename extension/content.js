/**
 * Scrim content script.
 *
 * Two interception points, because secrets get into a prompt two ways:
 * people paste them, or they type them and hit send. Both are handled in the
 * capture phase so we run before the page's own submit handler.
 *
 * Everything runs locally. There is no network call in this file and the
 * manifest requests no network permission — not as a privacy nicety, but
 * because a tool that inspects your credentials has no business holding a
 * network handle.
 */
(async () => {
  const url = (p) => chrome.runtime.getURL(p);

  // ────────────────────────────────────────────────────────────── frames
  //
  // The manifest asks for all_frames, because a composer inside an iframe is
  // still a composer and a top-frame-only content script sees straight past
  // it. Several products already put the editor in one; more will.
  //
  // The cost is that every ad slot, analytics pixel and 1x1 tracker on these
  // pages loads this script too. So a subframe pays for the engine only once
  // it actually contains something a person can type into — which an ad slot
  // never does. Until then it holds one idle MutationObserver and nothing
  // else.
  const EDITABLE = 'textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

  /**
   * querySelector does not cross a shadow boundary.
   *
   * That one sentence was a hole big enough to drive the whole extension
   * through. The gate below holds a subframe until it contains something a
   * person can type into; `all_frames` puts us in the frame and the shadow-DOM
   * handling elsewhere reads the composer once we are running. Both features
   * worked. They did not compose: a composer inside an iframe inside a shadow
   * root left `document.querySelector` returning null forever, so the promise
   * never resolved, the engine never loaded, and that frame was unguarded for
   * the life of the page — with no error anywhere. Measured against a control
   * with the same composer outside a shadow root, which loaded normally.
   *
   * Bounded, because this runs on every mutation in every subframe of a page
   * we do not control.
   */
  const MAX_ROOTS_SCANNED = 100;
  const deepHasEditable = (root, depth = 0) => {
    try {
      if (root.querySelector(EDITABLE)) return true;
      if (depth > 4) return false;
      let seen = 0;
      for (const node of root.querySelectorAll('*')) {
        const sub = node.shadowRoot;          // null for closed roots
        if (!sub) continue;
        if (++seen > MAX_ROOTS_SCANNED) return false;
        if (deepHasEditable(sub, depth + 1)) return true;
      }
    } catch { /* detached or cross-origin */ }
    return false;
  };
  const hasEditable = () => {
    try { return deepHasEditable(document); } catch { return false; }
  };
  if (window !== window.top && !hasEditable()) {
    await new Promise((resolve) => {
      let obs;
      try {
        obs = new MutationObserver(() => {
          if (!hasEditable()) return;
          obs.disconnect();
          resolve();
        });
        obs.observe(document.documentElement, { childList: true, subtree: true });
      } catch { /* no documentElement yet: this frame is not a chat */ }
    });
  }

  // ───────────────────────────────────────────────── listener-first bootstrap
  //
  // The engine used to be eight sequential dynamic imports and two storage
  // round-trips, all awaited *before* the first listener was attached.
  // Measured on three cold profiles: 1,986 / 1,973 / 1,982 ms from navigation
  // to the first `addEventListener`. For two seconds the page was live, the
  // extension looked installed, and nothing was watching. Somebody who copies
  // a key, opens the tab and pastes lands inside that window.
  //
  // So the listeners go on first and the engine loads underneath them. While
  // it is loading, anything that would carry content out is held rather than
  // passed, because "not ready" is not the same as "nothing found" — the same
  // rule the whole product is built on, applied to its own startup.
  let engineState = 'loading';            // loading | ready | failed
  let engineError = null;

  const looksEditable = (el) =>
    !!el && (el.tagName === 'TEXTAREA' || el.isContentEditable === true);

  /** Cheap, engine-free: does this element carry text a person typed? */
  const rawValue = (el) => {
    try { return el.tagName === 'TEXTAREA' ? el.value : el.innerText; } catch { return ''; }
  };

  let bootNotice = null;
  function holdNotice() {
    if (bootNotice && bootNotice.isConnected) return;
    bootNotice = document.createElement('div');
    bootNotice.className = 'scrim-notice scrim-in';
    bootNotice.dataset.scrimKind = 'starting';
    bootNotice.setAttribute('role', 'status');
    bootNotice.textContent = 'Scrim is still starting \u2014 that was held, not checked. Try again in a moment.';
    try { document.body.appendChild(bootNotice); } catch { /* no body yet */ }
    setTimeout(() => { bootNotice?.remove(); bootNotice = null; }, 6000);
  }

  function holdWhileLoading(e) {
    if (engineState !== 'loading') return;
    let carries = false;
    try {
      if (e.type === 'paste' || e.type === 'drop') carries = true;
      else if (e.type === 'change') carries = e.target instanceof HTMLInputElement && e.target.type === 'file';
      else if (e.type === 'keydown') carries = e.key === 'Enter' && !e.shiftKey && !e.isComposing && looksEditable(e.target);
      else if (e.type === 'submit') carries = true;
      else if (e.type === 'click') {
        // Only a control that plausibly sends something non-empty. Holding an
        // arbitrary click for two seconds would break the page.
        const btn = e.target?.closest?.('button, [role="button"], input[type="submit"]');
        const scope = btn && (btn.closest('form') || btn.parentElement?.parentElement);
        carries = !!scope && [...scope.querySelectorAll(EDITABLE)].some((el) => rawValue(el).trim().length > 0);
      }
    } catch { carries = false; }
    if (!carries) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    holdNotice();
  }

  const BOOT_EVENTS = ['paste', 'drop', 'change', 'keydown', 'submit', 'click'];
  for (const type of BOOT_EVENTS) {
    try { document.addEventListener(type, holdWhileLoading, true); } catch { /* no document */ }
  }
  const releaseHold = () => {
    for (const type of BOOT_EVENTS) {
      try { document.removeEventListener(type, holdWhileLoading, true); } catch {}
    }
    /**
     * And stop the hold notice from lying.
     *
     * "Scrim is still starting — try again in a moment" is true when it is
     * written and false a moment later, and it sat on screen for six seconds
     * either way. Somebody who reads it after the engine is ready is being
     * told to wait for something that has already happened, which is a small
     * lie of exactly the kind this product exists not to tell.
     *
     * CI found this, and not by asserting on it: a test about a pasted
     * image read `.scrim-notice` and got this one, because it was still
     * there. Three unrelated things wear that class.
     */
    if (bootNotice && bootNotice.isConnected) {
      bootNotice.textContent = 'Scrim is ready now \u2014 that one was held, not checked. Paste it again.';
      bootNotice.dataset.scrimKind = 'started';
    }
  };

  // Parallel, not sequential: eight round-trips to the extension's own
  // resources have no reason to queue behind each other.
  let scan, groupFindings, RULES, tierOfId, exposureScore, BAND_TEXT, SCORE_NOTE, REGIME_NOTE,
      isComposer, isSendControl, SEND_SELECTOR, mergePolicy, redact, pseudonymise,
      extractDocument, rewriteMode, rewriteBytes, describeKind, store,
      readPolicy, isPolicyChange, place, fromDrag, stepCorner, resizeTo, CORNERS;
  try {
    const [detectM, riskM, regM, compM, manM, redM, storeM, polM, placeM] =
      await Promise.all([
        import(url('engine/detect.js')), import(url('engine/risk.js')),
        import(url('engine/regulations.js')), import(url('engine/composer.js')),
        import(url('engine/managed.js')), import(url('engine/redact.js')),
        import(url('store.js')),
        import(url('policy.js')), import(url('engine/placement.js')),
      ]);
    ({ scan, groupFindings, RULES, tierOfId } = detectM);
    ({ exposureScore, BAND_TEXT, SCORE_NOTE } = riskM);
    ({ REGIME_NOTE } = regM);
    ({ isComposer, isSendControl, SEND_SELECTOR } = compM);
    ({ mergePolicy } = manM);
    ({ redact, pseudonymise } = redM);
    store = storeM;
    ({ readPolicy, isPolicyChange } = polM);
    ({ place, fromDrag, stepCorner, resizeTo, CORNERS } = placeM);
  } catch (err) {
    // extension/engine/ is generated by scripts/build.js and is not in the
    // repository. A clone loaded with "Load unpacked" before running the build
    // reaches exactly here — and Chrome shows the extension as enabled with no
    // error anywhere in its UI. Saying nothing would leave a security tool
    // that is installed, trusted, and inert.
    engineState = 'failed';
    engineError = err;
    releaseHold();
    if (window === window.top) {
      const warn = () => {
        const box = document.createElement('div');
        box.className = 'scrim-notice scrim-in';
        box.dataset.scrimKind = 'engine-failed';
        box.setAttribute('role', 'alert');
        box.textContent = 'Scrim is not running on this page: its engine did not load, so nothing is being checked. '
          + 'Reload the extension — and if you are running it unpacked, run `node scripts/build.js` first.';
        try { document.body.appendChild(box); } catch {}
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', warn, { once: true });
      else warn();
    }
    return;
  }

  // panel.css is injected by the manifest, but a relative url() inside it
  // would resolve against the host page's origin. The face is declared here
  // instead, against the real extension URL.
  // panel.css is injected by the manifest, but a relative url() inside it
  // would resolve against the host page's origin. The face is declared here
  // instead, against the real extension URL.
  try {
    const face = new FontFace('Inter var', `url(${url('fonts/inter.woff2')})`,
      { weight: '100 900', display: 'block' });
    face.load().then((f) => document.fonts.add(f)).catch(() => {});
  } catch { /* no FontFace support: panel.css falls back to system sans */ }

  /*
   * Declared here, at the top, and not beside the code that uses it.
   *
   * It lived next to `makePlaceable`, two thirds of the way down the file,
   * and `userPolicy()` — which runs at boot — called `loadPlacements()`
   * before that statement had executed. A hoisted function can be *called*
   * before a `const` below it is initialised, but it cannot read one: the
   * name is in the temporal dead zone, so `PLACEMENT_KEY` threw inside the
   * try, the catch then threw again assigning to `placements`, and the
   * rejection took `userPolicy()` down with it.
   *
   * The result was that every boot fell through to the defaults, so a person
   * who had chosen `strict` or switched Scrim `off` silently got `warn`.
   * A positioning feature disabled the mode setting, with no error anywhere
   * — four browser cases caught it, and nothing else would have.
   */
  /**
   * Position memory, per origin, on this device only.
   *
   * ChatGPT centres its composer, Claude sits lower, a self-hosted tool puts
   * it anywhere — one remembered corner would be wrong on two sites in three.
   * And it is never synchronised: the corner that is clear on a 34-inch
   * monitor is the corner the composer occupies on a laptop, so syncing it
   * would be a feature that actively makes things worse.
   */
  /**
   * The document stack, loaded the first time a file is attached.
   *
   * `documents.js` pulls in the ZIP reader, the OOXML parser, the PDF text
   * extractor, the spreadsheet reader and the image metadata reader —
   * roughly 70 KB of parsers that exist for one case. Most sessions never
   * attach anything, and this content script runs in every matched tab, so
   * that was 70 KB held per tab for a feature most of them never reach.
   *
   * Deferring it is safe because every use is downstream of `inspect()`,
   * which is already async: the import is awaited once at the entry point
   * and the module-level bindings are filled in, so the synchronous uses
   * further down are unchanged.
   *
   * The promise is cached, so a second attachment does not re-import and two
   * files dropped at once share one load rather than racing.
   */
  let documentsReady = null;
  function loadDocuments() {
    if (!documentsReady) {
      documentsReady = import(url('engine/documents.js')).then((m) => {
        ({ extractDocument, rewriteMode, rewriteBytes, describeKind } = m);
        return m;
      }).catch((err) => {
        // Let the next attachment try again rather than poisoning the cache.
        documentsReady = null;
        throw err;
      });
    }
    return documentsReady;
  }

  const PLACEMENT_KEY = 'panelPlacement';
  let placements = null;

  async function loadPlacements() {
    try {
      placements = (await chrome.storage.local.get(PLACEMENT_KEY))[PLACEMENT_KEY] || {};
    } catch { placements = {}; }
    return placements;
  }

  function savePlacement(next) {
    placements = { ...(placements || {}), [location.origin]: next };
    // Fire and forget: a panel that waits on a disk write to finish moving is
    // a panel that stutters.
    try { chrome.storage.local.set({ [PLACEMENT_KEY]: placements }); } catch { /* full or gone */ }
  }

  const DEFAULTS = { mode: 'warn', disabled: [], allow: [] };
  let policy = DEFAULTS;
  let salt = '';

  /**
   * User settings, with any organisation policy merged over them.
   * `storage.managed` is populated by the browser from enterprise policy —
   * GPO, a macOS profile, Chrome Enterprise, Firefox policies.json. It is a
   * local read; no request leaves the machine.
   */
  /**
   * A random string mixed into every fingerprint, generated once per install
   * and kept in local storage — never in sync, so it does not travel between
   * this person's devices and cannot correlate them.
   *
   * Without it, a fingerprint of a low-entropy value such as an email address
   * is recoverable by anyone willing to hash candidates, however strong the
   * hash. With it there is no shared table to build. Scrim logs nothing
   * anyway; this is for the fork that adds logging.
   */
  async function loadSalt(existing) {
    try {
      if (typeof existing === 'string' && existing.length >= 22) return existing;
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      const fpSalt = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
      await chrome.storage.local.set({ fpSalt });
      return fpSalt;
    } catch { return ''; }
  }

  /**
   * Policy arrives from two places neither of which this code controls: a
   * synced value that may predate the current schema, and an administrator's
   * GPO or plist. `storage.managed` is populated by the browser from
   * enterprise policy — GPO, a macOS profile, Chrome Enterprise, Firefox
   * policies.json. Both are local reads; no request leaves the machine.
   *
   * A scalar where an array belongs used to be fatal — `new Set(5)` throws,
   * `mergePolicy` threw at load and killed the whole content script, and
   * `scan()` threw per-paste and let the paste through. Both were reachable
   * by a typo, with no attacker involved. Coerce at the boundary and the rest
   * of the engine can keep assuming arrays.
   */
  const ARRAY_FIELDS = ['disabled', 'allow', 'block', 'warn', 'requiredDetectors', 'neverAllow', 'codenames'];
  function sanitisePolicy(raw) {
    const out = (raw && typeof raw === 'object') ? { ...raw } : {};
    for (const key of ARRAY_FIELDS) {
      if (!(key in out)) continue;
      const v = out[key];
      if (Array.isArray(v)) out[key] = v.filter((x) => typeof x === 'string');
      else if (typeof v === 'string') out[key] = [v];
      else delete out[key];               // fall back to the default for that field
    }
    if (out.mode !== undefined && !['strict', 'warn', 'off'].includes(out.mode)) delete out.mode;
    return out;
  }

  /**
   * Policy, in the order it can actually be had.
   *
   * This used to be two awaits before the engine would admit to being ready:
   * `storage.sync` for the person's settings and `storage.managed` for an
   * administrator's. The second one is the problem, and the measurement is
   * stark. `storage.managed.get(null)` resolves through an IPC to the browser
   * process whose reply is dispatched on the renderer's main thread, and on a
   * busy page that thread is not available:
   *
   *   1500-turn thread, renderer idle            3.0 s
   *   1500-turn thread, a reply streaming
   *     and an indicator ticking, 4x throttle   57.8 s
   *
   * Fifty-eight seconds. Not of being wrong — the holding listeners are
   * already attached by then, so nothing leaks — but of a tool that answers
   * every paste with "still starting, that was held". A person who opens a
   * long conversation and pastes something is told to wait a minute, and what
   * they will actually do is switch Scrim off. Correct and unusable is one
   * of the ways a security product gets uninstalled.
   *
   * Nothing can be done about the renderer being busy. What can be done is to
   * stop an administrator's policy, which nine profiles in ten do not have,
   * from being on the critical path for the nine:
   *
   *   never seen managed policy   go ready on the person's own settings, and
   *                               read managed in the background. If it turns
   *                               out to exist, remember that for next time.
   *   seen it before              wait for it, because this profile is in a
   *                               managed fleet and the administrator's
   *                               policy is the one that counts — with a cap,
   *                               so a stalled policy service cannot hold the
   *                               page open forever.
   *
   * The window this leaves is one page load, once per profile, on the first
   * visit after an administrator deploys a policy — and `storage.onChanged`
   * fires for the managed area too, so even that load picks the policy up as
   * soon as it lands rather than at the next navigation.
   */
  const MANAGED_WAIT_MS = 4000;
  let policyPending = false;

  /**
   * The person's own settings, from wherever each field lives.
   *
   * `policy.js` owns that split and the migration out of `storage.sync`,
   * because the alternative was this function and the options page each
   * deciding separately which fields are safe to replicate — and the one that
   * got it wrong would be the one nobody read.
   */
  async function userPolicy() {
    // Where the remembered panel position is read, too. It has to be in
    // memory before the first panel appears, or the panel would open at the
    // default corner and jump to the remembered one a frame later — which
    // looks like a bug even when it is only a race.
    const warm = loadPlacements();
    try {
      const { policy: own } = await readPolicy();
      await warm;
      return { ...DEFAULTS, ...sanitisePolicy(own) };
    } catch { /* first run; defaults are fine */ }
    await warm.catch(() => {});
    return DEFAULTS;
  }

  async function readManaged() {
    try {
      const got = await chrome.storage.managed.get(null);
      return got && Object.keys(got).length ? sanitisePolicy(got) : null;
    } catch { return null; }      // unmanaged, or the area is unavailable
  }

  function applyPolicy(user, admin) {
    try {
      policy = mergePolicy(user, admin);
    } catch {
      // A policy we cannot merge is not a reason to stop protecting the page.
      policy = { ...DEFAULTS };
    }
    policy.fingerprintSalt = salt;
  }

  /** Re-read everything. Used by storage.onChanged, where waiting is free. */
  async function loadPolicy() {
    applyPolicy(await userPolicy(), await readManaged());
  }

  const boot = await (async () => {
    try { return await chrome.storage.local.get(['fpSalt', 'managedSeen']); }
    catch { return {}; }
  })();
  salt = await loadSalt(boot.fpSalt);
  const user = await userPolicy();

  /**
   * When the managed read lands, re-read everything rather than merging over
   * the settings captured at boot.
   *
   * The first version of this closed over `user` and applied `mergePolicy(user,
   * admin)` whenever the managed read resolved — which on a slow page can be a
   * minute later. If the person changed a setting in that minute, the merge
   * would have quietly put the old value back. Policy is cheap to re-read once
   * managed is warm, so re-read it.
   */
  const mergeWhenManagedLands = (pending) => pending
    .then(async (admin) => {
      policyPending = false;
      if (!admin) return;
      await loadPolicy();
      // Remember, so every later load on this profile waits for it.
      try { chrome.storage.local.set({ managedSeen: true }); } catch { /* quota */ }
    })
    .catch(() => { policyPending = false; });

  if (boot.managedSeen) {
    // This profile has had an administrator's policy before, so it is the one
    // that counts and it is worth waiting for — but not indefinitely.
    const pending = readManaged();
    const admin = await Promise.race([
      pending,
      new Promise((r) => setTimeout(() => r(undefined), MANAGED_WAIT_MS)),
    ]);
    if (admin === undefined) {
      // Still coming. Go on without it and merge it when it arrives, rather
      // than discarding the read and leaving the popup saying "pending" for
      // the life of the page.
      policyPending = true;
      applyPolicy(user, null);
      mergeWhenManagedLands(pending);
    } else {
      applyPolicy(user, admin);
    }
  } else {
    applyPolicy(user, null);
    policyPending = true;
    mergeWhenManagedLands(readManaged());
  }

  chrome.storage.onChanged?.addListener((changes, area) => {
    // Our own writes land in `local` — the fingerprint salt and the
    // managed-seen flag — and neither is policy. Re-reading on them would
    // mean every first run issues a second managed read for nothing. The
    // allowlist lives in `local` now, so which local keys count is a question
    // only policy.js should answer.
    if (!isPolicyChange(changes, area)) return;
    loadPolicy().catch(() => {});
  });

  // Everything the handlers need is in place. Stand the holding listeners down.
  engineState = 'ready';
  releaseHold();

  // ───────────────────────────────────────────── three outcomes, not two
  //
  // The old shape was binary: `scan()` returned, and anything it threw escaped
  // the listener before `preventDefault()` ran, so the paste went through. A
  // malformed policy was enough to do it, and the user saw a perfectly normal
  // paste. That is the worst failure a tool like this can have, because it is
  // indistinguishable from success.
  //
  //   clean              inspected, nothing found      -> pass silently
  //   finding            inspected, something found    -> stop, show, offer redact
  //   could not inspect  no information at all         -> stop, say so, explicit override
  //
  // The third one did not exist. "We could not determine whether this is
  // dangerous" is not evidence that it is safe, and it must never be rendered
  // as silence.
  /**
   * The severities that make the panel appear, for the extension.
   *
   * The engine's library default puts `low` in neither the block nor the warn
   * set, which is right for a CLI that prints every finding regardless of
   * verdict. In the extension the verdict is the only thing that decides
   * whether the user ever sees anything, so leaving `low` out meant a pasted
   * email produced a finding, a verdict of 'clean', and silence — in every
   * mode, including the one whose label reads "Everything found — including
   * emails and phone numbers". Measured across all three modes: a lone email
   * and a lone phone number raised no panel on paste, no panel on send, and
   * were sent.
   *
   * A settings page naming the two things that can never fire is not a wording
   * problem. It is the interface claiming coverage the engine does not have,
   * which is the one failure this project exists not to have.
   *
   * With `low` in the warn set both labels become true: the panel appears on
   * paste for anything at all, and the send is interrupted by `block` in warn
   * mode or by anything found in strict mode.
   */
  /**
   * The three modes, as one table, because they were three implementations.
   *
   * `scanPolicy()` put `critical` in `block` and everything else in `warn`.
   * `guardSubmission()` then returned early in warn mode on any verdict that
   * was not `block`. Compose those two lines and the result is a gap nobody
   * wrote down and nothing tested:
   *
   *   pasted Google API key   panel appears      (the paste path stops on any finding)
   *   typed Google API key    sends, silently    (warn mode only stops `block`)
   *
   * `high` is twenty-five detectors including a Slack webhook, a SendGrid key,
   * a Twilio key, a Notion token, an IBAN. LIMITATIONS § 15c said `high` in
   * warn mode was "panel, send stopped". It was not. And the asymmetry is the
   * worst part: people do not only paste secrets, they type them, and the path
   * that was weaker is the one where they are least likely to notice.
   *
   * So the modes are declared once, here, and both the paste path and the send
   * path read this instead of each deciding for themselves. The engine's own
   * library defaults stay as they are — right for a CLI that prints every
   * finding regardless of verdict, wrong for a UI where the verdict is the
   * only thing that decides whether anybody is told.
   *
   *            raises the panel on paste    stops the send
   *   strict   anything found                dangerous or personal
   *   warn     anything found                dangerous
   *   off      nothing                       nothing
   *
   * The stop column is by *tier*, not severity, and that is the substance
   * rather than a refactor. Severity ranks how bad a finding is; the tier
   * answers the question somebody about to press Send actually has, which is
   * whether what they are about to send is abusable by whoever receives it.
   * Those come apart: `email` is `low` and personal, `us_ssn` is `critical`
   * and dangerous, `gstin` is `medium` and personal.
   *
   * Stopping a send over a lone email address — which is what "warn stops
   * high" grew into once `high` meant twenty-five things — teaches people to
   * dismiss the panel, and a dismissed warning protects nobody. So warn stops
   * for the seventy detectors that find something usable against you and says
   * its piece about the other thirty-two without refusing to send. `context`
   * never stops anything in any mode: those findings describe what the text
   * is about, and there is nothing in them to replace.
   */
  const MODES = {
    strict: { panel: ['critical', 'high', 'medium', 'low'], stop: ['dangerous', 'personal'] },
    warn: { panel: ['critical', 'high', 'medium', 'low'], stop: ['dangerous'] },
    off: { panel: [], stop: [] },
  };
  const modeTable = () => MODES[policy.mode] || MODES.warn;

  /** Policy for a scan whose verdict decides whether the panel appears. */
  const scanPolicy = () => ({
    ...policy,
    block: ['critical'],
    warn: modeTable().panel.filter((s) => s !== 'critical'),
  });

  /**
   * Does this result stop a send in the current mode?
   *
   * Read from the table rather than from the verdict, because a verdict is a
   * summary and the question here is about specific severities. Advisory
   * findings never stop a send: they are judgements about sensitivity, and
   * "this mentions a negotiation" is not a reason to refuse to send a message.
   */
  const stopsSend = (result) => {
    const stop = new Set(modeTable().stop);
    return result.findings.some((f) => !f.advisory && stop.has(tierOfId(f.ruleId)));
  };

  function safeScan(text, opts) {
    const p = scanPolicy();
    try { return { ok: true, result: scan(text, opts ? { ...p, ...opts } : p) }; }
    catch (err) { return { ok: false, err }; }
  }

  /**
   * Approval bound to the exact thing that was approved.
   *
   * "Send as-is" used to open a two-second window during which *any* Enter went
   * through unchecked — measured: a completely different secret, typed and sent
   * inside the window, left with no panel. So an approval became a decision
   * about one specific thing, keyed to a 32-bit FNV-1a digest of it.
   *
   * That digest is gone. FNV-1a is a fast non-cryptographic hash with no
   * collision resistance by design — on a page that is allowed to be hostile,
   * a second input colliding with the approved one is something the page can
   * solve for rather than search for, and the reward is one unscanned send.
   * There is no reason to take that risk: the text is already in memory, so it
   * is compared exactly. Identity for the composer, identity for each File,
   * `===` for the string.
   *
   * The short expiry is a backstop for a re-dispatch that never lands, not the
   * mechanism. One shot, then gone.
   */
  let approval = null;
  const APPROVAL_MS = 4000;

  function approveSend(via, text, target) {
    approval = { kind: `send:${via}`, text, target, until: Date.now() + APPROVAL_MS };
  }
  function approvedSend(via, text, target) {
    const a = approval;
    if (!a || a.kind !== `send:${via}` || Date.now() > a.until) return false;
    if (a.target !== target || a.text !== text) return false;
    approval = null;
    return true;
  }

  function approveFiles(kind, files) {
    approval = { kind, files: [...files], until: Date.now() + APPROVAL_MS };
  }
  function approvedFiles(kind, files) {
    const a = approval;
    if (!a || a.kind !== kind || Date.now() > a.until || !a.files) return false;
    if (a.files.length !== files.length) return false;
    // Object identity: these are the very File objects handed back, not a
    // description of them that something else could reproduce.
    for (let i = 0; i < files.length; i++) if (a.files[i] !== files[i]) return false;
    approval = null;
    return true;
  }

  /** The panel for "we could not look at this", with the override made explicit. */
  function showCannotInspect({ what, detail, onProceed, onCancel }) {
    closePanel();
    panel = el('div', 'scrim-panel scrim-block scrim-band-elevated');
    panel.setAttribute('role', 'alertdialog');
    panel.setAttribute('aria-live', 'assertive');

    const head = el('div', 'scrim-head');
    const gauge = el('div', 'scrim-gauge');
    gauge.append(el('b', null, '?'), el('span', null, '/100'));
    gauge.setAttribute('aria-label', 'Exposure unknown');
    const headText = el('div', 'scrim-headtext');
    headText.append(el('strong', null, 'Scrim could not check this.'));
    headText.append(el('p', null, what));
    headText.append(el('span', 'scrim-scorenote', 'Not inspected is not the same as clean.'));
    head.append(gauge, headText);
    const close = el('button', 'scrim-x', '\u00d7');
    close.setAttribute('aria-label', 'Dismiss');
    close.onclick = () => { closePanel(); onCancel?.(); };
    head.appendChild(close);
    panel.appendChild(head);

    const body = el('div', 'scrim-body');
    const block = el('div', 'scrim-coverage');
    block.appendChild(el('h3', null, 'What went wrong'));
    const list = el('ul');
    list.appendChild(el('li', null, detail));
    block.appendChild(list);
    body.appendChild(block);
    panel.appendChild(body);

    const actions = el('div', 'scrim-actions');
    const cancelBtn = el('button', 'scrim-primary', 'Stop and let me look');
    cancelBtn.onclick = () => { closePanel(); onCancel?.(); };
    const proceedBtn = el('button', 'scrim-ghost', 'Send without checking');
    proceedBtn.onclick = () => { closePanel(); onProceed?.(); };
    actions.append(cancelBtn, proceedBtn);
    panel.appendChild(actions);
    panel.appendChild(el('div', 'scrim-foot', 'Checked on this device. Scrim made no network request.'));

    document.body.appendChild(panel);
    requestAnimationFrame(() => panel?.classList.add('scrim-in'));
    cancelBtn.focus();
    onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closePanel(); onCancel?.(); }
    };
    document.addEventListener('keydown', onKey, true);
  }

  // ------------------------------------------------------------- composer
  //
  // Identified by shape rather than by a hostname list. A new AI product ships
  // every week and a hand-maintained list is always behind — worse, the gap is
  // invisible, because the extension looks installed while watching nothing.
  const isEditable = (el) => {
    if (!el || (el.tagName !== 'TEXTAREA' && !el.isContentEditable)) return false;
    try { return isComposer(el); } catch { return true; }
  };

  /**
   * The element a person actually typed into.
   *
   * An event that crosses a shadow boundary is retargeted: paste into a
   * <textarea> inside an open shadow root arrives with `e.target` set to the
   * *host* element, which is a plain <div> and fails every editability test.
   * Verified in Chromium, not assumed. composedPath()[0] is the real one.
   *
   * A closed shadow root is not reachable at all — not by composedPath, not by
   * innerText, not by any API available to an extension's isolated world. That
   * is a genuine blind spot and it is written down in docs/LIMITATIONS.md
   * rather than papered over.
   */
  const eventTarget = (e) => {
    try {
      const path = e.composedPath && e.composedPath();
      if (path && path.length) return path[0];
    } catch { /* fall through */ }
    return e.target;
  };
  /**
   * The composer's text, and where every character of it lives.
   *
   * `innerText` was enough while the only thing done with the text was to
   * scan it and then replace the whole composer. It is not enough to replace
   * *part* of it, which is what a rich composer needs: `innerText` collapses
   * whitespace and synthesises line breaks from layout, so an offset in it
   * does not correspond to any position in the DOM. A finding at character
   * 412 of `innerText` cannot be turned back into a range.
   *
   * So the text is built here instead, by walking the text nodes in order and
   * recording the span each one occupies. The result is the same shape a
   * person sees — a newline where a block ends, one for a `<br>` — and every
   * offset in it maps back to an exact (node, offset) pair.
   *
   * The tag list rather than `getComputedStyle`: this runs on every send, on
   * somebody else's DOM, and a computed style per node is a layout read per
   * node. These are the elements a composer actually produces.
   */
  const BLOCKISH = new Set(['P', 'DIV', 'LI', 'UL', 'OL', 'PRE', 'BLOCKQUOTE', 'SECTION',
    'ARTICLE', 'TABLE', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'FIGURE', 'HR']);

  function composerText(el) {
    let text = '';
    const segments = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) {
          const data = child.data || '';
          if (!data) continue;
          segments.push({ node: child, at: text.length, length: data.length });
          text += data;
          continue;
        }
        if (child.nodeType !== 1) continue;
        if (child.tagName === 'BR') { text += '\n'; continue; }
        // Scrim's own UI is never part of the message.
        if (child.classList?.contains('scrim-panel')) continue;
        const block = BLOCKISH.has(child.tagName);
        if (block && text && !text.endsWith('\n')) text += '\n';
        walk(child);
        if (block && text && !text.endsWith('\n')) text += '\n';
      }
    };
    try { walk(el); } catch { return { text: el.innerText || '', segments: [] }; }
    return { text, segments };
  }

  const readComposer = (el) => (el.tagName === 'TEXTAREA' ? el.value : composerText(el).text);

  /**
   * These composers are React- or ProseMirror-controlled. Assigning .value or
   * .innerText desyncs the framework's own state and the next keystroke
   * restores the secret. React listens for the native setter plus a bubbling
   * input event; ProseMirror listens for execCommand.
   */
  function writeComposer(el, value) {
    if (el.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype, 'value',
      ).set;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('insertText', false, value);
  }

  /**
   * Replace only the sensitive spans, and leave the rest of the composer alone.
   *
   * `writeComposer` selects the whole composer and types a plain string over
   * it. For a textarea that is exactly right. For a rich composer it is
   * destructive in a way nobody asked for: an AI prompt is full of code
   * blocks, lists, links, bold runs, tables and several paragraphs, and
   * pressing a button labelled "Redact 1 and continue" should not flatten a
   * carefully formatted question into one line of plain text. The value is
   * protected and the work is gone.
   *
   * So each span is replaced where it sits. A replacement that crosses a
   * boundary between text nodes is split and applied per node — the
   * placeholder goes into the first, the rest are emptied — because joining
   * two text nodes across a block boundary would merge the paragraphs, which
   * is the same destruction in miniature.
   *
   * Applied last-span-first so the offsets of the earlier ones are still
   * valid as the DOM changes underneath.
   *
   * Still through `execCommand('insertText')` with a selection, not by
   * assigning `data`: ProseMirror and Quill read the DOM back on `input` and
   * update their own model, and a write they never hear about is reverted on
   * the next keystroke. The selection is the narrow range rather than the
   * whole composer; that is the entire difference.
   *
   * @returns {boolean} false when the spans could not be mapped, so the caller
   *   can fall back rather than assume this worked.
   */
  function replaceSpans(el, spans) {
    const { segments } = composerText(el);
    if (!segments.length || !spans.length) return false;
    const sel = window.getSelection();
    if (!sel) return false;
    el.focus();

    const ordered = [...spans].sort((a, b) => b.start - a.start);
    for (const span of ordered) {
      // Every text node this span touches, in order.
      const touched = segments
        .filter((seg) => span.start < seg.at + seg.length && seg.at < span.end)
        .sort((a, b) => a.at - b.at);
      if (!touched.length) return false;

      // Last to first within the span too, for the same reason.
      for (let i = touched.length - 1; i >= 0; i--) {
        const seg = touched[i];
        const from = Math.max(span.start, seg.at) - seg.at;
        const to = Math.min(span.end, seg.at + seg.length) - seg.at;
        if (to <= from) continue;
        const range = document.createRange();
        try {
          range.setStart(seg.node, from);
          range.setEnd(seg.node, to);
        } catch { return false; }
        sel.removeAllRanges();
        sel.addRange(range);
        // The placeholder lands in the first node the span touches; the
        // others lose their part of the value and keep their element.
        document.execCommand('insertText', false, i === 0 ? span.value : '');
      }
    }
    sel.removeAllRanges();
    return true;
  }

  /**
   * Excerpts of the transformed text, around each placeholder.
   *
   * Takes the plan `redact()` produced — the one the button will send — and
   * finds where each replacement ended up in the *output*, which is not where
   * it was in the input: a placeholder is a different length from the value it
   * replaced, so every span after the first is shifted by the running
   * difference. Getting that wrong is how a preview becomes a lie that looks
   * precise.
   *
   * A window either side rather than the whole message, because a prompt can
   * be thousands of characters and the question being answered is "what
   * happened to my secret", not "show me my own message back".
   */
  const PREVIEW_WINDOW = 46;
  const PREVIEW_MAX = 3;

  function buildPreview(plan) {
    if (!plan || typeof plan.text !== 'string') return null;
    const spans = plan.spans || [];
    const out = { text: plan.text, changed: plan.changed || 0, excerpts: [], more: 0 };
    let shift = 0;
    const placed = [];
    for (const span of [...spans].sort((a, b) => a.start - b.start)) {
      const at = span.start + shift;
      placed.push({ at, length: span.value.length, token: span.value });
      shift += span.value.length - (span.end - span.start);
    }
    for (const hit of placed.slice(0, PREVIEW_MAX)) {
      const before = plan.text.slice(Math.max(0, hit.at - PREVIEW_WINDOW), hit.at);
      const after = plan.text.slice(hit.at + hit.length, hit.at + hit.length + PREVIEW_WINDOW);
      const tidy = (x) => x.replace(/\s+/g, ' ');
      out.excerpts.push({
        before: (hit.at > PREVIEW_WINDOW ? '\u2026' : '') + tidy(before),
        token: hit.token,
        after: tidy(after) + (hit.at + hit.length + PREVIEW_WINDOW < plan.text.length ? '\u2026' : ''),
      });
    }
    out.more = Math.max(0, placed.length - PREVIEW_MAX);
    return out;
  }

  /** Rule ids whose value has a shape worth preserving as an alias. */
  const ALIASABLE = new Set(['person_name', 'postal_address', 'email', 'phone_india']);

  // ---------------------------------------------------------------- panel
  let panel = null;
  let onKey = null;

  const viewport = () => ({
    width: window.innerWidth || document.documentElement.clientWidth,
    height: window.innerHeight || document.documentElement.clientHeight,
  });

  /**
   * Make the panel movable and resizable.
   *
   * The geometry is in engine/placement.js and tested there against four
   * thousand hostile stored records; this is only the part that touches the
   * DOM. Pointer events rather than mouse events, so a trackpad, a touch
   * screen and a pen all work, and `setPointerCapture` so a fast drag that
   * leaves the panel keeps tracking instead of dropping it somewhere.
   */
  function makePlaceable(p) {
    if (!place) return;                       // engine failed to load; stay put
    const head = p.querySelector('.scrim-head');
    if (!head) return;

    let current = place((placements || {})[location.origin], viewport());

    /**
     * Anchor to the corner, and let the browser do the sizing.
     *
     * The first version set `left` and `top` from arithmetic. For a panel
     * with a stored height that is fine; for one sized by its content it
     * means guessing the height, and the guess was the minimum — so a
     * bottom-anchored panel whose content came to 380px was placed as if it
     * were 200 and hung 180px off the bottom of the window. Anchoring by
     * `bottom` lets it grow upwards from a fixed edge, which cannot overflow
     * by construction.
     *
     * The slide is done with FLIP rather than by animating the offsets,
     * because `left` and `right` cannot transition into each other when one
     * of them becomes `auto`: read the old box, set the new anchors, read the
     * new box, apply the difference as a transform, then animate that
     * transform away. One reflow, and the panel appears to slide.
     */
    /**
     * Apply the layout the geometry decided, and slide into it.
     *
     * `place()` returns the exact CSS rather than a position, so there is no
     * arithmetic here to get wrong — the one time there was, a panel sized by
     * its content was placed as though it were the minimum height and hung
     * 180px below the window.
     *
     * The slide is FLIP, because `left` and `right` cannot transition into
     * each other when one of them becomes `auto`, which is exactly what
     * happens moving between corners or into a dock: read the old box, set
     * the new style, read the new box, apply the difference as a transform,
     * then animate the transform away.
     */
    const apply = (next, animate) => {
      const before = animate ? p.getBoundingClientRect() : null;
      current = next;
      p.dataset.mode = next.mode;
      p.dataset.corner = next.corner;
      p.dataset.edge = next.mode === 'dock' ? next.edge : '';
      p.classList.remove('scrim-settling');
      p.style.transition = 'none';
      for (const [k, v] of Object.entries(next.style)) p.style[k] = v;
      p.style.transform = '';

      if (!before) { p.style.transition = ''; return; }
      const after = p.getBoundingClientRect();
      const dx = before.left - after.left;
      const dy = before.top - after.top;
      if (!dx && !dy) { p.style.transition = ''; return; }
      p.style.transform = `translate(${dx}px, ${dy}px)`;
      void p.offsetWidth;                       // commit the start of the slide
      p.style.transition = '';
      p.classList.add('scrim-settling');
      p.style.transform = '';
      setTimeout(() => p?.classList.remove('scrim-settling'), 260);
    };

    const store = (patch) => {
      const next = { mode: current.mode, corner: current.corner, edge: current.edge,
        insetX: 20, insetY: 20, w: current.w, h: current.h, ...patch };
      savePlacement(next);
      apply(place(next, viewport()), true);
    };

    apply(current, false);

    // ── move ────────────────────────────────────────────────────────
    const grab = el('button', 'scrim-grab');
    grab.type = 'button';
    grab.setAttribute('aria-label',
      'Move this panel. Arrow keys move it between corners.');
    grab.title = 'Drag to move \u00b7 arrow keys to move between corners';
    head.insertBefore(grab, head.firstChild);

    /*
     * The mark. One element, always present, shown only when minimised —
     * rather than tearing the panel down and rebuilding it, which would lose
     * scroll position, focus and the findings themselves.
     */
    const mark = el('button', 'scrim-mark');
    mark.type = 'button';
    mark.setAttribute('aria-label', 'Open Scrim \u2014 findings are waiting');
    mark.title = 'Open Scrim';
    p.appendChild(mark);

    /*
     * Minimise, not close. They are different intentions and the panel
     * offered only one: dismissing throws the finding away, while somebody
     * who wants to read the message underneath wants it back in a second.
     * With only a close button the second intention had to be spelled as the
     * first, which is how a security tool teaches people to dismiss it.
     *
     * It is built here rather than with the rest of the header, because the
     * first version put the button in `showPanel` and `minimise()` in this
     * function — two scopes, so every click threw and the panel never
     * minimised.
     */
    const minBtn = el('button', 'scrim-min');
    minBtn.type = 'button';
    minBtn.setAttribute('aria-label', 'Minimise to a mark');
    minBtn.title = 'Minimise \u2014 click the mark to bring it back';
    minBtn.onclick = (e) => { e.stopPropagation(); minimise(); };
    head.insertBefore(minBtn, head.querySelector('.scrim-x'));

    let restoreTo = null;
    function minimise() {
      restoreTo = { mode: current.mode, edge: current.edge, w: current.w, h: current.h };
      store({ mode: 'min' });
      // Focus moves to the mark, or the keyboard is stranded on a control
      // that is no longer on screen.
      requestAnimationFrame(() => mark.focus());
    }
    function restore() {
      const back = restoreTo || { mode: 'float' };
      restoreTo = null;
      store(back);
      requestAnimationFrame(() => p.querySelector('.scrim-primary')?.focus());
    }
    mark.onclick = (e) => { e.stopPropagation(); restore(); };
    if (current.mode === 'min') requestAnimationFrame(() => mark.focus());

    let drag = null;
    const onDown = (e) => {
      // A pointerdown on the close button, or on anything else clickable in
      // the header, is not the start of a drag.
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.target.closest('.scrim-x')) return;
      const box = p.getBoundingClientRect();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: box.left, top: box.top,
        w: box.width, h: box.height, moved: false };
      try { e.target.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
      p.classList.add('scrim-dragging');
      e.preventDefault();
    };
    const onMove = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;   // a click, not a drag
      drag.moved = true;
      // Transform while moving: it is composited, so a drag does not relayout
      // somebody's chat page sixty times a second.
      p.style.transform = `translate(${dx}px, ${dy}px)`;
    };
    const onUp = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      p.classList.remove('scrim-dragging');
      if (!drag.moved) { drag = null; return; }
      const box = p.getBoundingClientRect();
      const v = viewport();
      // Against an edge it docks; anywhere else it snaps to the nearest
      // corner. The gesture is the one every desktop has had since 2009, so
      // the edge being sticky is the whole of the discoverability.
      store(fromDrag(box, v, { w: current.w, h: current.h, corner: current.corner },
        { x: e.clientX, y: e.clientY }));
      drag = null;
    };
    grab.addEventListener('pointerdown', onDown);
    head.addEventListener('pointerdown', onDown);
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);

    /*
     * The keyboard reaches every placement the pointer can.
     *
     * Floating, the arrows move between corners. Docked, left and right move
     * the rail to that edge and up docks it to the top; down undocks it back
     * to a floating corner, which is the one move a pointer makes by
     * dragging away from the edge and a keyboard otherwise could not make at
     * all.
     */
    grab.addEventListener('keydown', (e) => {
      if (!e.key.startsWith('Arrow')) return;
      e.preventDefault();
      e.stopPropagation();                      // Esc-to-close still belongs to the panel
      if (current.mode === 'dock') {
        if (e.key === 'ArrowDown') store({ mode: 'float', corner: 'br' });
        else if (e.key === 'ArrowUp') store({ mode: 'dock', edge: 'top' });
        else store({ mode: 'dock', edge: e.key === 'ArrowLeft' ? 'left' : 'right' });
        return;
      }
      store({ mode: 'float', corner: stepCorner(current.corner, e.key) });
    });

    // ── resize ──────────────────────────────────────────────────────
    const grip = el('button', 'scrim-grip');
    grip.type = 'button';
    grip.setAttribute('aria-label', 'Resize this panel');
    grip.title = 'Drag to resize';
    p.appendChild(grip);

    let sizing = null;
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const box = p.getBoundingClientRect();
      sizing = { id: e.pointerId, x: e.clientX, y: e.clientY, w: box.width, h: box.height };
      try { grip.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
      e.preventDefault();
      e.stopPropagation();
    });
    grip.addEventListener('pointermove', (e) => {
      if (!sizing || e.pointerId !== sizing.id) return;
      const v = viewport();
      const d = { x: e.clientX - sizing.x, y: e.clientY - sizing.y };
      if (current.mode === 'dock') {
        // A rail has one dimension worth changing, and which one depends on
        // the edge it is attached to.
        const next = current.edge === 'top'
          ? { h: sizing.h + d.y }
          : { w: sizing.w + (current.edge === 'left' ? d.x : -d.x) };
        apply(place({ ...current, ...next }, v), false);
        return;
      }
      const size = resizeTo({ w: sizing.w, h: sizing.h }, d, current.corner, v);
      apply(place({ ...current, ...size }, v), false);
    });
    const endSize = (e) => {
      if (!sizing || e.pointerId !== sizing.id) return;
      sizing = null;
      savePlacement({ mode: current.mode, corner: current.corner, edge: current.edge,
        insetX: 20, insetY: 20, w: current.w, h: current.h });
    };
    grip.addEventListener('pointerup', endSize);
    grip.addEventListener('pointercancel', endSize);

    // A window that shrinks must not strand the panel outside it. This is the
    // same clamp the stored record gets, applied live.
    const onResize = () => { if (p.isConnected) apply(place(current, viewport()), false); };
    window.addEventListener('resize', onResize);
    p.addEventListener('scrim:closed', () => {
      window.removeEventListener('resize', onResize);
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
    });
  }

  function closePanel() {
    if (onKey) { document.removeEventListener('keydown', onKey, true); onKey = null; }
    // Tell the placement wiring to let go of its document-level listeners.
    // Without this a page that raises a panel a hundred times accumulates a
    // hundred pointermove handlers, which is the kind of leak that only shows
    // up after an hour of real use.
    panel?.dispatchEvent(new CustomEvent('scrim:closed'));
    panel?.remove();
    panel = null;
  }

  const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'];

  /**
   * The subtitle under the score. A count, never an enumeration: naming all
   * seven findings produced a four-line heading that pushed the findings
   * themselves below the fold.
   */
  function headline(result, where) {
    if (result.table) return `${result.table.rows.toLocaleString()} records ${where}`;
    const groups = result.groups;
    if (!groups.length) return `Nothing found ${where}`;
    if (groups.length === 1 && groups[0].occurrences === 1) return `${groups[0].label} ${where}`;
    const total = groups.reduce((n, g) => n + g.occurrences, 0);
    const sensitive = groups
      .filter((g) => g.severity === 'critical' || g.severity === 'high')
      .reduce((n, g) => n + g.occurrences, 0);
    return sensitive && sensitive < total
      ? `${total} things ${where}, ${sensitive} of them sensitive`
      : `${total} things ${where}`;
  }

  /**
   * What the scanner did not look at, when an input was too large to read
   * whole. Two million bytes is the ceiling; past it Scrim reads the front
   * and the back and says how much fell between, rather than reporting a
   * clean result over a document it only partly opened.
   */
  function scanCoverage(result, what = 'This') {
    const c = result && result.coverage;
    if (!c) return [];
    const size = (n) => `${(n / 1048576).toFixed(1)} MB`;
    return [`${what} is ${size(c.total)} \u2014 Scrim read the first ${size(c.head)} and the last ${size(c.tail)}. The ${size(c.skipped)} between them was not read.`];
  }

  const SEVERITY_TITLE = {
    critical: 'Can be used against you immediately',
    high: 'Sensitive',
    medium: 'Worth knowing about',
    low: 'Personal, lower risk',
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    // textContent everywhere: findings echo page-controlled text.
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /**
   * The panel leads with one number.
   *
   * Asked to judge a list of nine items in the two seconds before pressing
   * Enter, most people press Enter. A 0-100 score with one sentence under it
   * is a decision someone can actually make at speed; the detail below is for
   * whoever wants it.
   */
  function showPanel({ result, title, source, onRedact, onProceed, onDismiss, onPseudonymise,
                       redactLabel, proceedLabel, coverage, plan, destination, sendText,
                       preview }) {
    closePanel();
    const { risk, band, table, groups, findings, regimeNames } = result;
    const verdict = result.verdict;

    panel = el('div', `scrim-panel scrim-${verdict} scrim-band-${risk.band}`);
    panel.setAttribute('role', 'alertdialog');
    panel.setAttribute('aria-live', 'assertive');

    const tierOf = (f) => (tierOfId ? tierOfId(f.ruleId) : 'dangerous');
    const real = findings.filter((f) => !f.advisory);
    const redactable = real.length;
    const advisory = findings.length - redactable;
    const dangerous = real.filter((f) => tierOf(f) === 'dangerous');

    // ── the headline ────────────────────────────────────────────────
    //
    // This replaces a 0-100 score. The score was a ranking rendered as a
    // measurement: two digits, a denominator and a sentence underneath
    // explaining that it was not really a number — which is the tell. Nobody
    // could act on 97, and anybody could act on "an AWS access key".
    //
    // So the headline names the single worst thing and counts the rest. It is
    // the only line most people will read, so it has to carry the decision by
    // itself.
    const lead = dangerous[0] || real[0] || findings[0];
    const leadLabel = lead ? (lead.label || 'Something sensitive') : '';

    /**
     * "a" or "an", by sound rather than by letter.
     *
     * An acronym takes the article of its first letter's *name*: "an AWS key"
     * because the letter A is said "ay"; "an IFSC code", "an SSN", "an MSA".
     * A word takes the ordinary vowel rule.
     */
    const indefinite = (label) => {
      const first = label.split(' ')[0];
      if (first.length > 1 && first === first.toUpperCase()) {
        return /^[AEFHILMNORSX]/.test(first) ? 'An' : 'A';
      }
      return /^[aeiou]/i.test(first) ? 'An' : 'A';
    };

    /**
     * The label goes into the sentence exactly as written.
     *
     * Two earlier versions got this wrong in opposite directions.
     * `toLowerCase()` gave "An aws access key id". Lowercasing only the first
     * word gave "a stripe live secret key", "an indian PAN", "an aadhaar
     * number" — brands and place names flattened into common nouns.
     *
     * Nothing can reliably tell a common noun from a proper one here, so the
     * rule that is never wrong is to not try: a detector label is a name, and
     * names keep their capitals mid-sentence. "A Stripe live secret key is in
     * what you pasted" reads correctly; "a stripe live secret key" is simply
     * an error, and the sort a reader notices immediately.
     */
    const rest = findings.length - 1;
    let headline;
    if (table) {
      headline = 'A table of other people\u2019s records';
    } else if (!redactable && advisory) {
      headline = advisory === 1
        ? 'This reads as confidential material'
        : `This reads as confidential material \u2014 ${advisory} signs of it`;
    } else if (!rest) {
      headline = `${indefinite(leadLabel)} ${leadLabel}`;
    } else {
      headline = `${indefinite(leadLabel)} ${leadLabel}, and ${rest} more`;
    }

    /*
     * A kicker, then the verdict. Two decisions in one change.
     *
     * The headline used to end "\u2026 are in what you pasted", which made a
     * 45-character line in a 410px panel set in a serif, and it broke after
     * the word "5". Where something came from is a different fact from what
     * it is, and a line of micro-caps above the headline is where a hundred
     * years of editorial practice puts it.
     *
     * It also puts the source on screen for the first time. "Pasted" and
     * "About to send" are different situations, and for an attachment this
     * line is the file's own name \u2014 which the panel could never say before.
     */
    const head = el('div', 'scrim-head');
    const headText = el('div', 'scrim-headtext');
    if (source) headText.appendChild(el('div', 'scrim-kicker', source));
    headText.appendChild(el('h2', null, headline));
    head.appendChild(headText);
    const close = el('button', 'scrim-x', '\u00d7');
    close.setAttribute('aria-label', 'Back to editing');
    close.onclick = () => { closePanel(); record('dismissed'); onDismiss?.(); };
    head.appendChild(close);
    panel.appendChild(head);

    // ── what was found ──────────────────────────────────────────────
    //
    // One flat list, severity-ordered, no section headings. The headings used
    // to be category names in capitals — "CAN BE USED AGAINST YOU
    // IMMEDIATELY" sat above "Legally privileged material", which is not a
    // thing that can be used against you immediately. That is an internal
    // tier name leaking into the interface and saying something false on the
    // way out.
    //
    // The note under each label is the part worth keeping: "IAM key for AWS
    // account 5810-3995-4779, decoded offline from the key itself" is the
    // sentence that makes somebody trust this. It used to be set in the
    // smallest type on the panel, below two blocks of hedging.
    const ordered = [...groups].sort((a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
    const list = el('ul', 'scrim-found');
    const SHOWN = 4;
    for (const g of ordered.slice(0, SHOWN)) {
      const li = el('li', g.advisory ? 'scrim-ctx' : null);
      const row = el('div', 'scrim-row');
      const label = el('span', 'scrim-label', g.label);
      if (g.occurrences > 1) label.appendChild(el('i', 'scrim-count', `\u00d7${g.occurrences}`));
      row.append(label, el('code', null, g.preview));
      li.appendChild(row);
      if (g.note) li.appendChild(el('p', 'scrim-note', g.note));
      list.appendChild(li);
    }
    if (ordered.length > SHOWN) {
      const more = ordered.slice(SHOWN).map((g) => g.label);
      const li = el('li', 'scrim-more');
      li.textContent = `and ${more.length} more \u2014 ${more.slice(0, 3).join(', ')}`
        + (more.length > 3 ? '\u2026' : '');
      list.appendChild(li);
    }
    panel.appendChild(list);

    // ── the decision ────────────────────────────────────────────────
    //
    // Which button leads is decided by what was found: anything abusable and
    // redaction leads, because there is nothing to preserve about an API key.
    // Nothing abusable and an alias is possible, and the alias leads —
    // somebody pasting "draft a reply to priya.nair@example.com about order
    // 874321" wants the draft, not the email removed. `Person_A` leaves the
    // model able to write the reply while never learning the address.
    const aliasable = onPseudonymise && real.some((f) => ALIASABLE.has(f.ruleId));
    const aliasLeads = !redactLabel && !dangerous.length && aliasable;

    const actions = el('div', 'scrim-actions');
    const redactBtn = el('button', aliasLeads ? 'scrim-second' : 'scrim-primary',
      redactLabel || (redactable ? `Replace ${redactable} and send` : 'Send anyway'));
    redactBtn.dataset.action = redactable ? 'redact' : 'acknowledge';
    redactBtn.onclick = () => { closePanel(); record('redacted'); onRedact(); };
    const proceedBtn = el('button', 'scrim-ghost', proceedLabel || 'Send as-is');
    proceedBtn.dataset.action = 'send';
    proceedBtn.onclick = () => { closePanel(); record('sent'); onProceed(); };

    /**
     * Two buttons, never three.
     *
     * Replacing and aliasing are not siblings. One is a variant of the other —
     * both transform the message and send it, and they differ only in whether
     * a value becomes a placeholder or a stand-in that the model can still
     * follow. Offering them as a pair of equal buttons beside "Send as-is"
     * put three near-identical choices in front of somebody with two seconds,
     * and the row did not fit a 410px panel without crowding.
     *
     * So whichever transform leads is the primary, and the other becomes an
     * inline choice inside the sentence that explains it. That is where its
     * reasoning already lives: "only the values change \u2014 use aliases
     * instead" is one thought, and it was two controls.
     */
    let aliasBtn = null;
    if (aliasable) {
      aliasBtn = el('button', 'scrim-swap', aliasLeads ? 'Replace them instead' : 'Use aliases instead');
      aliasBtn.dataset.action = aliasLeads ? 'redact' : 'alias';
      aliasBtn.title = aliasLeads
        ? 'Replace every value with a placeholder, losing who is who.'
        : 'Replace names, emails, phone numbers and addresses with stable '
          + 'stand-ins, so the model can still follow who is who.';
      aliasBtn.onclick = () => {
        closePanel(); record('redacted');
        (aliasLeads ? onRedact : onPseudonymise)();
      };
    }

    if (aliasLeads) {
      // The alias is the primary; `redactBtn` becomes the inline alternative.
      const lead = el('button', 'scrim-primary', 'Use aliases and send');
      lead.dataset.action = 'alias';
      lead.onclick = () => { closePanel(); record('redacted'); onPseudonymise(); };
      actions.append(lead, proceedBtn);
    } else {
      actions.append(redactBtn, proceedBtn);
    }
    panel.appendChild(actions);

    /**
     * The one sentence that is the whole argument for this product.
     *
     * Every other tool in this category blocks and leaves you to rewrite the
     * message yourself. The reason somebody keeps this one installed is that
     * the task still works afterwards — the key becomes a placeholder, the
     * customer becomes `Person_A`, and the model answers the question anyway.
     *
     * It was nowhere in the interface. The panel explained five regulations
     * and never once said the thing that makes pressing the button safe.
     */
    const promise = el('p', 'scrim-promise');
    if (redactable && !advisory) {
      promise.textContent = aliasLeads
        ? 'Your question still works \u2014 the model follows who is who, without the real names.'
        : 'Your question still works \u2014 only the values change.';
    } else if (redactable && advisory) {
      promise.textContent = `Replacing changes ${redactable} value${redactable === 1 ? '' : 's'}. `
        + `The ${advisory} marked as context stay \u2014 they are what the text is about.`;
    } else {
      promise.textContent = 'Nothing here can be replaced with a placeholder. '
        + 'This is a decision, not a fix.';
    }
    if (aliasBtn) {
      promise.append(document.createTextNode(' '), aliasBtn);
    }
    panel.appendChild(promise);

    /**
     * The text that will actually be sent, under the sentence that promises
     * it — and taken from the very object the button sends, not recomputed.
     *
     * This was briefly folded into a disclosure with everything else, which
     * was wrong. The promise line above is a claim; these lines are the only
     * evidence for it on the surface, and a claim whose evidence is one click
     * away is a claim most people will never check. `VERIFIED` and
     * `DELIVERED` are separate states in this product precisely because the
     * gap between them is where every interesting bug has lived, and this is
     * the one place a person can see across it.
     *
     * Three excerpts, each a placeholder with the words around it. It is
     * safe by construction: every value that raised this panel has already
     * been replaced in the object being rendered.
     */
    if (preview && preview.excerpts?.length) {
      const shown = el('div', 'scrim-preview');
      for (const part of preview.excerpts.slice(0, 3)) {
        const line = el('div', 'scrim-preview-line');
        if (part.before) line.appendChild(el('span', null, part.before));
        line.appendChild(el('mark', 'scrim-preview-token', part.token));
        if (part.after) line.appendChild(el('span', null, part.after));
        shown.appendChild(line);
      }
      if (preview.more > 0) {
        shown.appendChild(el('div', 'scrim-preview-more',
          `and ${preview.more} more ${preview.more === 1 ? 'replacement' : 'replacements'}`));
      }
      panel.appendChild(shown);
    }

    const hint = el('div', 'scrim-hint');
    hint.append(el('kbd', null, 'Enter'),
      document.createTextNode(aliasLeads ? ' use aliases  \u00b7  '
        : redactable ? ' replace  \u00b7  ' : ' send  \u00b7  '),
      el('kbd', null, 'Esc'), document.createTextNode(' back to editing'));
    panel.appendChild(hint);

    // ── everything else, folded away ────────────────────────────────
    //
    // All of this was open on the panel at once: a bulk-disclosure note, five
    // regulation chips, a list of what could not be read, a description of
    // what the provider would receive, excerpts of the outbound text, and a
    // per-file plan. Ten sections. The panel overflowed its own height and
    // clipped the buttons, which is the one thing an interruption must never
    // do.
    //
    // None of it is deleted, because each answers a real question. It is
    // folded, because none of it is the question being asked in the two
    // seconds before Enter.
    const details = [];

    if (typeof preview?.text === 'string') {
      const what = el('p', 'scrim-sub',
        `${preview.text.length.toLocaleString()} characters in all, of which `
        + `${preview.changed} ${preview.changed === 1 ? 'is a placeholder' : 'are placeholders'}.`);
      details.push([destination ? `What ${destination} receives` : 'What the model receives', what]);
    }

    // What was *not* read, named file by file. Silence here would be the worst
    // outcome this extension can produce: a screenshot nobody could look
    // inside, reported the same way as one that came back clean. So it is
    // folded, never dropped — and the summary line says how many, so the fold
    // itself carries the warning.
    if (coverage && coverage.length) {
      const block = el('ul', 'scrim-plain');
      for (const line of coverage.slice(0, 6)) block.appendChild(el('li', null, line));
      details.push([`${coverage.length} ${coverage.length === 1 ? 'thing' : 'things'} could not be read`, block]);
    }

    if (plan && plan.length) {
      const block = el('ul', 'scrim-plain');
      for (const line of plan.slice(0, 6)) block.appendChild(el('li', null, line));
      details.push(['What happens to each file', block]);
    }

    if (table) {
      details.push(['Bulk disclosure', el('p', 'scrim-sub', table.description)]);
    }

    for (const [summary, content] of details) {
      const d = el('details', 'scrim-detail');
      d.appendChild(el('summary', null, summary));
      d.appendChild(content);
      panel.appendChild(d);
    }

    // Precise about the subject. Scrim made no request; the prompt itself is
    // still on its way to whichever provider this page belongs to the moment
    // the person continues, and "nothing was sent anywhere" would be read as a
    // claim about that. It is the one sentence on this surface that the reader
    // has no way to check, so it has to be the one that is exactly true.
    panel.appendChild(el('div', 'scrim-foot',
      'Checked on this device. Scrim made no network request.'));
    document.body.appendChild(panel);
    makePlaceable(panel);
    requestAnimationFrame(() => panel?.classList.add('scrim-in'));
    panel.querySelector('.scrim-primary')?.focus();

    function record(action) {
      store.record(findings.filter((f) => !f.advisory), { host: location.hostname, action })
        .catch(() => {});
    }

    onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closePanel(); record('dismissed'); onDismiss?.(); }
      else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault(); e.stopImmediatePropagation();
        // Enter does what the primary button does, whichever that is.
        closePanel(); record('redacted');
        if (aliasLeads) onPseudonymise(); else onRedact();
      }
    };
    document.addEventListener('keydown', onKey, true);
  }


  // ═══════════════════════════════════════════════════ what comes back
  //
  // Nobody scans the response. Two things there are worth catching:
  //
  //   1. the model echoing your own credential back into a transcript that is
  //      now shared, logged and often exported; and
  //   2. an indirect prompt-injection payload arriving in the answer, aimed at
  //      whatever reads it next — a teammate, or an agent with tools.
  //
  // This is a notice, not a panel. The text has already arrived; blocking it
  // would be theatre. What the person can still do is not paste it onward.

  let noticeEl = null;
  let noticeTimer = null;

  /**
   * @param {string} message
   * @param {string} kind  what this notice is about, as a stable handle for
   *   tests and for the panel's own hit-testing. Three unrelated things wear
   *   the `scrim-notice` class — the boot hold, the engine-failure banner
   *   and this — and a test that asserted on the class alone passed against
   *   a build where the response scanner never ran at all.
   */
  function showNotice(message, kind = 'general') {
    clearTimeout(noticeTimer);
    noticeEl?.remove();
    noticeEl = el('div', 'scrim-notice');
    noticeEl.dataset.scrimKind = kind;
    noticeEl.setAttribute('role', 'status');
    noticeEl.append(el('span', 'scrim-notice-dot'), el('span', null, message));
    const close = el('button', 'scrim-notice-x', '\u00d7');
    close.setAttribute('aria-label', 'Dismiss');
    close.onclick = () => { noticeEl?.remove(); noticeEl = null; };
    noticeEl.appendChild(close);
    document.body.appendChild(noticeEl);
    requestAnimationFrame(() => noticeEl?.classList.add('scrim-in'));
    noticeTimer = setTimeout(() => { noticeEl?.remove(); noticeEl = null; }, 14000);
  }

  // ─────────────────────────────────────────────────────── the clean state
  //
  // Silence meant six different things: everything is fine, the extension is
  // not running, the site is not watched, the engine is still loading, the
  // scan failed, or the page changed shape. A security tool cannot let its
  // success and its failure look identical — and this audit found two cases
  // where the difference mattered and nobody could see it.
  //
  // So a check that found nothing says so, once, briefly, and gets out of the
  // way. It is deliberately not a badge that sits there: a permanent green
  // tick is read as a guarantee, and what this can honestly report is "I
  // looked at this, just now, and here is how much of it I saw".
  let cleanPill = null;
  let cleanTimer = null;

  function markClean(result) {
    if (policy.showClean === false) return;
    const gaps = scanCoverage(result, 'This');
    clearTimeout(cleanTimer);
    cleanPill?.remove();
    cleanPill = el('div', `scrim-clean${gaps.length ? ' scrim-clean-partial' : ''}`);
    cleanPill.setAttribute('role', 'status');
    cleanPill.append(el('span', 'scrim-clean-tick', gaps.length ? '\u25cb' : '\u2713'));
    cleanPill.appendChild(el('span', null, gaps.length
      ? 'Checked \u2014 part of it was too large to read'
      : 'Checked \u2014 nothing found'));
    try { document.body.appendChild(cleanPill); } catch { return; }
    requestAnimationFrame(() => cleanPill?.classList.add('scrim-in'));
    cleanTimer = setTimeout(() => { cleanPill?.remove(); cleanPill = null; }, gaps.length ? 4200 : 1900);
  }

  // ──────────────────────────────────────────────── proving it works, here
  //
  // The most dangerous belief a person can hold about this extension is "it is
  // installed, therefore I am protected". The popup can say which sites are on
  // the list, and that is a fact about configuration. It cannot answer the
  // question somebody actually has, which is *does it work on this page, right
  // now, in this browser, with my settings*.
  //
  // Nothing else answers it either. The panel appearing is not proof — it
  // appears on a page where the send guard is broken too. A green CI badge is
  // not proof; it is a claim about a machine that is not this one.
  //
  // So: a test anybody can run in ten seconds, on the real page, through the
  // real paste path, with a credential that is safe to lose. The value is
  // `AKIAIOSFODNN7EXAMPLE` — AWS publishes it in their own documentation —
  // which is what makes this honest rather than reckless. If every guard in
  // this extension fails at once, what reaches the provider is a string from a
  // public manual.
  //
  // What it proves, and the three are deliberately separate:
  //
  //   the card appears      the content script is injected on this page
  //   the status says ready the engine finished loading
  //   "stopped it"          the paste path intercepted a known credential
  //
  // A failing self-test is the most useful thing this feature can produce, so
  // it says so plainly rather than timing out into silence.
  const TEST_VALUE = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
  const TEST_LINE = `AWS_ACCESS_KEY_ID=${TEST_VALUE}`;
  let selfTest = null;

  /**
   * Did the test value land somewhere a person types?
   *
   * This exists because the first version of the card asked the *guard* what
   * happened, and a browser test found the hole: in `off` mode the paste
   * handler returns before any hook runs, so the credential went into the
   * composer and the card sat on "waiting for the paste" forever. A self-test
   * that cannot tell "nothing is protecting this page" from "you have not
   * pasted yet" is worse than no self-test, because the person reads the
   * second one and the truth is the first.
   *
   * Editable elements only, never the page's text, so the card's own copy of
   * the line cannot be mistaken for a leak. Bounded the way every other
   * traversal in this file is.
   */
  function testValueInComposer() {
    const look = (root, depth) => {
      try {
        for (const node of root.querySelectorAll(EDITABLE)) {
          if (node.closest && node.closest('.scrim-selftest')) continue;
          const v = node.tagName === 'TEXTAREA' ? node.value : node.innerText;
          if (v && v.includes(TEST_VALUE)) return true;
        }
        if (depth > 3) return false;
        let seen = 0;
        for (const node of root.querySelectorAll('*')) {
          const sub = node.shadowRoot;
          if (!sub) continue;
          if (++seen > 100) return false;
          if (look(sub, depth + 1)) return true;
        }
      } catch { /* detached or cross-origin */ }
      return false;
    };
    return look(document, 0);
  }

  /** Called from the paste path when the guard stopped the test value. */
  function noteSelfTest(text, outcome) {
    if (!selfTest || !text || !text.includes(TEST_VALUE)) return;
    if (outcome !== 'stopped') return;      // the composer watch reports the rest
    clearTimeout(selfTest.timer);
    clearInterval(selfTest.watch);
    selfTest.setStatus('ok', 'Scrim stopped it. The paste path on this page is working — '
      + 'the key never reached the message box. Close the panel behind this to discard it.');
  }

  function closeSelfTest() {
    clearTimeout(selfTest?.timer);
    clearInterval(selfTest?.watch);
    selfTest?.box.remove();
    selfTest = null;
  }

  function showSelfTest() {
    closeSelfTest();
    const box = el('div', 'scrim-selftest');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Test Scrim');

    const head = el('div', 'scrim-selftest-head');
    head.appendChild(el('b', null, 'Does Scrim work on this page?'));
    const close = el('button', 'scrim-notice-x', '×');
    close.setAttribute('aria-label', 'Close');
    close.onclick = closeSelfTest;
    head.appendChild(close);
    box.appendChild(head);

    box.appendChild(el('p', null, 'This is a key from Amazon’s own documentation, not a real one. '
      + 'Nothing here is sent anywhere.'));

    const row = el('div', 'scrim-selftest-row');
    const code = el('code', 'scrim-selftest-value', TEST_LINE);
    row.appendChild(code);
    const copy = el('button', 'scrim-selftest-copy', 'Copy');
    copy.onclick = async () => {
      // A content script shares the page's clipboard permission, and this runs
      // inside a click, so the async API is allowed. The fallback is a
      // selection the person can copy themselves — never a silent failure,
      // because the whole point of this card is that it does not pretend.
      try {
        await navigator.clipboard.writeText(TEST_LINE);
        copy.textContent = 'Copied';
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        copy.textContent = 'Press ⌘/Ctrl+C';
      }
      setTimeout(() => { copy.textContent = 'Copy'; }, 2500);
    };
    row.appendChild(copy);
    box.appendChild(row);

    box.appendChild(el('p', null, 'Now paste it into the message box.'));

    const status = el('p', 'scrim-selftest-status');
    box.appendChild(status);
    document.body.appendChild(box);

    const setStatus = (kind, text) => {
      status.className = `scrim-selftest-status scrim-selftest-${kind}`;
      status.textContent = text;
    };

    selfTest = { box, setStatus, timer: null, watch: null };

    // The composer watch, not a callback. In `off` mode the paste handler
    // returns before any hook runs, so the only way to tell "nothing is
    // protecting this page" from "you haven't pasted yet" is to look.
    selfTest.watch = setInterval(() => {
      if (!selfTest || !testValueInComposer()) return;
      clearInterval(selfTest.watch);
      clearTimeout(selfTest.timer);
      selfTest.setStatus('bad', 'Scrim did NOT stop it \u2014 a known credential is sitting in the '
        + 'message box unchallenged. Nothing is protecting this page. Check that Scrim is not '
        + 'switched off, then reload the page.');
    }, 250);

    if (engineState === 'failed') {
      setStatus('bad', 'Scrim’s engine did not load on this page, so nothing is being checked. '
        + 'Reload the extension.');
      return;
    }
    if (engineState === 'loading') {
      setStatus('wait', 'Scrim is still starting. Give it a moment, then paste.');
    } else {
      setStatus('wait', 'Waiting for the paste…');
    }
    selfTest.timer = setTimeout(() => {
      // Not a failure. Saying "nothing is protecting this page" because
      // nobody pasted anything would be the same overclaim in the other
      // direction.
      setStatus('wait', 'Nothing pasted yet. Copy the line above and paste it into the message box.');
    }, 45000);
  }

  const seenResponses = new Set();

  /**
   * The page's rendered text, including open shadow roots.
   *
   * `document.body.innerText` stops at a shadow boundary — measured in
   * Chromium, where text inside an open root is rendered on screen and absent
   * from innerText. A chat UI built on web components would therefore have had
   * its entire transcript invisible to the response scanner.
   *
   * The sweep is capped, and the caps are the point of `sweepLimit`. A limit
   * that is hit silently turns "we stopped looking" into "nothing found",
   * which is the one failure mode this whole product exists to prevent. So
   * each cap records why it fired, and the popup says so.
   */
  const MAX_SWEEP_NODES = 20000;
  const MAX_SHADOW_ROOTS = 200;

  /** null when the last read was complete; otherwise why it was not. */
  let sweepLimit = null;

  function visibleText() {
    sweepLimit = null;
    let text = '';
    try { text = document.body?.innerText || ''; } catch { sweepLimit = 'dom'; return ''; }
    let nodes;
    try { nodes = document.body?.querySelectorAll('*'); } catch { sweepLimit = 'dom'; return text; }
    if (!nodes) { sweepLimit = 'dom'; return text; }
    if (nodes.length > MAX_SWEEP_NODES) { sweepLimit = 'nodes'; return text; }
    let roots = 0;
    for (const node of nodes) {
      const root = node.shadowRoot;   // null for closed roots, and for most nodes
      if (!root) continue;
      if (++roots > MAX_SHADOW_ROOTS) { sweepLimit = 'roots'; break; }
      try { text += '\n' + (root.textContent || ''); } catch { /* detached */ }
    }
    return text;
  }

  /**
   * When a pass runs.
   *
   * A trailing debounce is right: a streamed reply mutates the DOM dozens of
   * times a second and scanning per token would be absurd. What was missing
   * was a ceiling. The timer was cleared and reset on *every* mutation, so a
   * page that mutates more often than the interval reset it forever and the
   * scanner never ran at all — not late, never.
   *
   * That is not hypothetical. Every product on the match list keeps something
   * moving in the DOM: a typing indicator, a caret, a shimmer, a token
   * counter. Measured in Chromium against a 600-turn fixture with an
   * indicator ticking every 400 ms, a reply carrying a credential streamed in
   * full and no notice appeared for the fifteen seconds the test waited. The
   * feature shipped, was documented, and was dead on the pages it was for.
   *
   * So: the same debounce, with a hard ceiling. A pass runs within MAX_WAIT_MS
   * of the first mutation that is still unscanned, whatever else arrives.
   */
  const DEBOUNCE_MS = 1200;

  /**
   * How often a pass may run, decided by what a pass costs here.
   *
   * A fixed ceiling is a bet on the machine, and this file has already paid
   * for one of those. Reading the page's text is the expensive part and it
   * scales with the conversation: 12 ms on a 1500-turn thread on a desktop,
   * 64 ms with the renderer throttled 4x. A three-second ceiling is 0.4% of
   * the main thread in the first case and 2% in the second, and on a machine
   * slower still it would keep climbing.
   *
   * So the ceiling is derived from the measurement instead of asserted: a
   * pass times itself, and the interval is set so the scanner never takes
   * more than SHARE of one core. On a 1.7 MB thread on a slow machine it
   * stretches, and the notice about a credential in a reply arrives later.
   * That is the honest trade — later, and stated in the popup, rather than a
   * page that stutters while somebody is reading it.
   *
   * The floor used to be three seconds, and that was the one number here not
   * derived from anything. The share formula already guarantees the budget:
   * a pass costing 4 ms earns a 200 ms interval at 2% of a core, and the
   * floor was overriding that to 3000 ms. It bought no safety the formula
   * did not already provide, and it cost the whole latency — a credential in
   * a reply took 2.85 s to be noticed on an ordinary conversation when the
   * scanner was using 0.13% of a core to wait.
   *
   * 750 ms instead. Below about a quarter second the timer itself starts to
   * matter, and there is no call to go near that: at a 4 ms pass this is
   * 0.5% of a core, a quarter of what the policy allows, and the notice
   * arrives in well under a second. Slow machines and huge threads are
   * unaffected, because for them the share formula was always the binding
   * constraint and still is.
   */
  const MIN_WAIT_MS = 750;
  const MAX_WAIT_CAP_MS = 20000;
  const SHARE = 0.02;
  let passCost = 0;
  let maxWait = MIN_WAIT_MS;
  let responseTimer = null;
  let ceilingTimer = null;

  function notePassCost(ms) {
    // Weighted toward history rather than the latest sample: one slow pass
    // during a layout storm should not retune the whole session.
    passCost = passCost ? passCost * 0.7 + ms * 0.3 : ms;
    maxWait = Math.min(MAX_WAIT_CAP_MS, Math.max(MIN_WAIT_MS, Math.round(passCost / SHARE)));
  }

  /**
   * A tab nobody is looking at does no work.
   *
   * This content script runs in every matched tab, and somebody with a day's
   * worth of AI tabs open has fifteen of them. Each one held a
   * MutationObserver feeding a scanner that read the transcript, ran the
   * engine over it and raised a notice — in a tab whose notice nobody could
   * see. A reply that streams on in a background tab kept that loop running
   * for as long as it streamed.
   *
   * The work is not dropped, it is deferred. The point of the response
   * scanner is to tell somebody about a credential in a reply they are
   * reading; if they are not reading it, it can wait until they are, and the
   * unread-history walk already exists to catch up on whatever accumulated.
   *
   * Only this scanner pauses. Paste, typing and send interception are driven
   * by user interaction, which cannot happen in a tab that is not frontmost,
   * so they need no gate and must not have one.
   */
  let deferredWhileHidden = false;
  const tabHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

  function schedulePass(delay = DEBOUNCE_MS) {
    if (tabHidden()) {
      // No timers at all while hidden: a pending one would fire on a throttled
      // background clock and do the work anyway, just later and less
      // predictably.
      clearTimeout(responseTimer);
      clearTimeout(ceilingTimer);
      responseTimer = null;
      ceilingTimer = null;
      deferredWhileHidden = true;
      return;
    }
    clearTimeout(responseTimer);
    responseTimer = setTimeout(runPass, delay);
    if (ceilingTimer === null) ceilingTimer = setTimeout(runPass, maxWait);
  }

  function runPass() {
    clearTimeout(responseTimer);
    clearTimeout(ceilingTimer);
    responseTimer = null;
    ceilingTimer = null;
    if (tabHidden()) { deferredWhileHidden = true; return; }
    const t0 = performance.now();
    try { inspectResponses(); } catch { /* never let a pass break the page */ }
    notePassCost(performance.now() - t0);
  }

  document.addEventListener('visibilitychange', () => {
    if (tabHidden() || !deferredWhileHidden) return;
    deferredWhileHidden = false;
    // Straight away rather than on the debounce: whatever arrived while the
    // tab was in the background is already old, and the person is looking at
    // it now.
    schedulePass(0);
  });


  /**
   * What gets scanned, in what order, and how much is promised.
   *
   * Three measurements shaped this, and the second one was the author's own
   * fix making things worse.
   *
   * The mark used to start at zero and walk forward one window per pass. That
   * is the right instinct for completeness and exactly backwards for urgency:
   * on a 1.7-million-character thread the reply that *just arrived* was the
   * seventy-first thing the scanner looked at. Measured notice latency on a
   * streamed reply carrying a credential — 3.0 s at 50 turns, 4.9 s at 600,
   * 10.6 s at 1500 — a number that grew with the length of a transcript that
   * was already on screen before the page loaded.
   *
   * Inverting it fixed the latency, and the first attempt paid for that by
   * backfilling the whole transcript from an idle callback. On this machine
   * that was free. With the renderer throttled 4x — a shared CI runner, a
   * Chromebook, a laptop with a build running — it was 5,705 ms of main-thread
   * blocking on a 1500-turn page, because 71 chunks of 24 KB is seconds of
   * scanning however politely it is scheduled, and an idle callback that
   * overruns a frame is a long task like any other.
   *
   * So the budget is explicit and small:
   *
   *   a pass reads forward from where the text last ended, which is the new
   *   text and nothing else, in slices small enough to stay a short task;
   *
   *   the transcript that was already there is read newest-first, because
   *   that is where anything worth saying is, up to MAX_HISTORY_BYTES; and
   *
   *   whatever is above that line is not read, and the popup says so. A cap
   *   that is stated is a limitation. A cap that is silent is this product
   *   telling the same lie it exists to catch.
   */
  const RESCAN_OVERLAP = 1000;
  const PASS_BYTES = 6000;        // one scan unit; small enough not to jank
  const SLICE_BUDGET_MS = 20;     // how long one pass may hold the thread
  const MAX_HISTORY_BYTES = 120000;

  let started = false;      // has a pass anchored the marks on this page yet
  let growthFrom = -1;      // -1 until the first pass sets the waterline
  let waterline = 0;        // text length at the first pass: below it is old
  let historyFrom = 0;      // the history cursor, descending from waterline
  let historyFloor = 0;     // and where it stops
  let historyHandle = null;

  /**
   * How much of this conversation has not been read.
   *
   * Derived, not stored. An earlier version recorded the budget's floor once
   * and reported that, which was wrong in the direction that matters: on a
   * page that never goes idle the walk does not progress, and a fixed number
   * would have claimed the recent history was read when the cursor had not
   * moved at all. Everything below the cursor is unread, whether because the
   * budget stops there or because the page has been too busy to get to it.
   */
  const unreadHistory = () => (started ? Math.max(0, historyFrom) : 0);

  /**
   * The page's text, read as rarely as it can be.
   *
   * `document.body.innerText` forces a synchronous layout of the whole
   * document: 19 ms on a 1500-turn thread on this machine, 115 ms with the
   * renderer throttled 4x. That is the single most expensive thing this file
   * does, and the first two attempts at the scanner both paid it far more
   * often than they needed to — once per chained pass, and once per history
   * slice, which together were most of the blocking the budgets caught.
   *
   * So there are two caches with two different lifetimes, because there are
   * two different claims being made:
   *
   *   the live page   may have changed since the last read, so the cache is
   *                   good for CACHE_MS — long enough to cover a chain of
   *                   passes 60 ms apart, short enough that a mutation-driven
   *                   pass a second later gets fresh text.
   *   the history     is the transcript below the waterline, which by
   *                   definition was there before the page finished loading
   *                   and does not change. One snapshot serves the whole
   *                   walk, and is dropped when it ends.
   */
  let cached = '';
  let cachedAt = 0;
  const CACHE_MS = 400;

  function pageText(force) {
    const t = Date.now();
    if (!force && cached && t - cachedAt < CACHE_MS) return cached;
    cached = visibleText();
    cachedAt = t;
    return cached;
  }

  function inspectResponses() {
    if (policy.watchResponses === false || policy.mode === 'off') return;
    // Not forced. A pass chained 60 ms behind the last one is reading text
    // that has grown by perhaps twenty characters, and `growthFrom` never
    // advances past what was actually read, so anything the stale read missed
    // is still ahead of the mark for the next pass.
    const body = pageText(false);
    if (body.length < 40) return;

    // A page that is shorter than the mark has had text taken out of it, and
    // there are two very different reasons for that.
    //
    // A wobble — a "stop generating" button's label coming and going is
    // enough, and so is an indicator that blinks — invalidates the growth
    // mark and nothing else. The first version treated it as a full reset,
    // which restarted the history walk every time, so on a live page the walk
    // never finished: measured on a 1500-turn thread, 1.68 million characters
    // still unread because the cursor kept going back to the top.
    //
    // A page that has lost most of its text is a different conversation. That
    // invalidates everything, including the dedupe set — which is keyed on a
    // finding's value and the text around it, so keeping it is exactly what
    // stops a wobbling page from announcing the same key over and over, and
    // dropping it is exactly right when the same key turns up in a new
    // thread.
    if (!started) {
      started = true;
      growthFrom = Math.max(0, body.length - PASS_BYTES);
      waterline = growthFrom;
      historyFrom = waterline;
      historyFloor = Math.max(0, waterline - MAX_HISTORY_BYTES);
      queueHistory();
    } else if (body.length < growthFrom) {
      if (body.length < growthFrom / 2) {
        seenResponses.clear();
        resetMarks();
        return;                       // the next pass re-anchors from scratch
      }
      growthFrom = Math.max(0, body.length - PASS_BYTES);
    }

    // Forward through whatever arrived, in slices, for as long as one pass is
    // allowed to hold the thread. Only the mark advances, so a reply that grew
    // faster than the budget is finished by the next slice rather than skipped.
    const until = Date.now() + SLICE_BUDGET_MS;
    while (growthFrom < body.length) {
      const from = Math.max(0, growthFrom - RESCAN_OVERLAP);
      const to = Math.min(body.length, from + PASS_BYTES);
      if (to <= growthFrom) break;
      growthFrom = to;
      examine(body.slice(from, to));
      if (Date.now() >= until) break;
    }
    if (growthFrom < body.length) schedulePass(60);
  }

  /**
   * The transcript that was already on screen.
   *
   * Newest first, because a credential in the reply above the one that just
   * arrived is worth saying and one from two weeks ago is not news. Idle
   * work, one slice at a time, because it was there before the page finished
   * loading and so has no claim on a frame the person is using.
   *
   * It still gets read, within the budget, because a credential in a reply
   * from yesterday is in the history being sent back to the model today.
   */
  let historyText = null;      // one snapshot for the whole walk

  /**
   * A budget in milliseconds, not only in characters.
   *
   * 120,000 characters is a fixed amount of work and therefore a variable
   * amount of time: free on a desktop, and on a 1500-turn thread at 4x
   * throttle it put 92 ms of blocking into five seconds of a page doing
   * nothing. A byte budget decides how much is read; a CPU budget decides
   * what that is allowed to cost, and only the second one holds on a machine
   * nobody has measured. Whatever is not reached stays unread, and
   * `unreadHistory()` reports it rather than the budget's floor.
   */
  const HISTORY_CPU_MS = 400;
  let historySpent = 0;

  /**
   * Forget where we were.
   *
   * All five pieces of state, because four of them were a bug: an earlier
   * version reset the scan mark and left the history walk's cursor, its
   * snapshot, its spent budget and its outstanding idle callback alone. A
   * profile that had already spent its 400 ms on one conversation would then
   * never read the history of the next one, and the pending callback made
   * `queueHistory()` return immediately for the rest of the page's life.
   */
  function resetMarks() {
    started = false;
    growthFrom = -1;
    historyFrom = 0;
    historyFloor = 0;
    historyText = null;
    historySpent = 0;
    if (historyHandle !== null) {
      try {
        if (typeof cancelIdleCallback === 'function') cancelIdleCallback(historyHandle);
        else clearTimeout(historyHandle);
      } catch { /* already run */ }
      historyHandle = null;
    }
  }

  function queueHistory() {
    if (historyHandle !== null || historyFrom <= historyFloor) return;
    if (historySpent >= HISTORY_CPU_MS) return;
    const run = () => {
      historyHandle = null;
      if (policy.watchResponses === false || policy.mode === 'off') { historyText = null; return; }
      const t0 = performance.now();
      if (historyText === null) historyText = pageText(false);
      const body = historyText;
      if (body.length < waterline) { historyText = null; return; }   // the page changed under us
      const to = historyFrom;
      const from = Math.max(historyFloor, to - PASS_BYTES);
      if (to <= from) { historyText = null; return; }
      historyFrom = from;
      try {
        examine(body.slice(from, Math.min(body.length, to + RESCAN_OVERLAP)));
      } catch { /* keep going */ }
      historySpent += performance.now() - t0;
      if (historyFrom <= historyFloor || historySpent >= HISTORY_CPU_MS) { historyText = null; return; }
      queueHistory();
    };
    // No `timeout`. An idle callback with one is not idle work: it fires
    // whether or not there is a spare frame, which is how the first version
    // of this walk put 290 ms of blocking into five seconds of a page doing
    // nothing. Without one, a page too busy to spare a frame simply has not
    // read its history yet, and `unreadHistory()` reports exactly that.
    historyHandle = typeof requestIdleCallback === 'function'
      ? requestIdleCallback(run)
      : setTimeout(run, 300);
  }

  /**
   * What a reply is worth mentioning for.
   *
   * This was `critical` only, and the rule table says why that was too narrow.
   * A Slack incoming webhook is `high`. So is a SendGrid key, a Twilio key, a
   * Notion token, a Grafana token, an IBAN — twenty-one shapes that are
   * unmistakably live credentials, every one of which the model could echo
   * back into a conversation, and about every one of which Scrim said
   * nothing at all. "Critical" is a severity ranking for the person's own
   * outgoing message; it was never a definition of what matters in a reply.
   *
   * Three exclusions, each for a reason rather than for tidiness:
   *
   *   advisory      the ten context detectors — a negotiating position, a
   *                 legal hold, a customer list — are judgements about
   *                 sensitivity, not matches. An assistant discussing a
   *                 negotiation would trip one every time.
   *   generic       `jwt` and `bearer_header` match a shape, not a vendor. A
   *                 reply explaining how JWTs work contains JWTs.
   *   prose         a postal address in an answer is usually the answer.
   *
   *   confidence `possible` is excluded too: for text the person did not
   *   write, a maybe is not worth interrupting them for.
   *
   * The same set tells the engine what not to compute. The findings this
   * filter discards were being produced on every pass and thrown away.
   */
  const REPLY_RULES = new Set((RULES || []).filter((r) => {
    if (r.synthetic || r.advisory) return false;
    if (r.severity === 'critical') return true;        // includes prompt_injection
    if (r.severity !== 'high') return false;
    if (r.category === 'generic' || r.category === 'prose') return false;
    return r.confidence !== 'possible';
  }).map((r) => r.id));
  const REPLY_DISABLED = (RULES || []).filter((r) => !REPLY_RULES.has(r.id)).map((r) => r.id);

  /** Scan one window of page text and say something if it matters. */
  function examine(chunk) {
    let result;
    const off = Array.isArray(policy.disabled) ? policy.disabled : [];
    try {
      result = scan(chunk, {
        ...policy, ner: false, tables: false, disabled: [...off, ...REPLY_DISABLED],
      });
    } catch { return; }

    const worth = result.findings.filter((f) => !f.advisory && REPLY_RULES.has(f.ruleId));
    if (!worth.length) return;

    /**
     * What makes two findings the same event.
     *
     * Keying on the fingerprints alone meant the same secret in two genuinely
     * different replies was one event, and the second was silently dropped —
     * which is the wrong way round for a tool whose entire job is to say when
     * something sensitive has appeared. A finding is identified by its value
     * *and* the text it sits in, so a re-render of the same reply is quiet and
     * a second reply carrying the same key is not.
     */
    const context = (f) => chunk
      .slice(Math.max(0, f.start - 30), f.start + (f.end - f.start) + 30)
      .replace(/\s+/g, ' ').trim();
    const key = worth.map((f) => `${f.fingerprint}@${context(f)}`).sort().join('|');
    if (seenResponses.has(key)) return;
    // Oldest out, rather than wiping the lot: clearing meant the first
    // sixty-four findings all notified a second time.
    seenResponses.add(key);
    if (seenResponses.size > 64) seenResponses.delete(seenResponses.values().next().value);

    const injection = worth.find((f) => f.ruleId === 'prompt_injection');
    if (injection) {
      showNotice('The reply on this page contains instructions aimed at an assistant. If you forward it, they travel with it.', 'reply');
    } else {
      const labels = [...new Set(worth.map((f) => f.label))].join(', ');
      showNotice(`The reply contains ${labels}. It is now in this conversation’s history.`, 'reply');
    }
  }

  const observer = new MutationObserver(() => schedulePass());
  try {
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    // A page that is already long when we arrive has a transcript nobody has
    // read. Without this, a thread opened fresh and left alone is never
    // scanned at all, because nothing mutates.
    schedulePass(DEBOUNCE_MS);
  } catch { /* no body yet; the page is not a chat */ }

  /**
   * What the popup is allowed to say about this tab.
   *
   * The popup can report which sites are watched from the manifest, which is
   * a fact about configuration. It cannot see whether the scanner actually
   * managed to read this page, which is a fact about this tab — and that is
   * the one a person needs, because the honest answer is sometimes "only
   * partly". Answered by the top frame only; a subframe replying too would
   * make the result a race.
   */
  if (window === window.top) {
    try {
      chrome.runtime.onMessage.addListener((msg, sender, reply) => {
        /**
         * Only this extension may ask.
         *
         * The manifest has no `externally_connectable`, so a page cannot
         * reach this listener and another extension cannot either — the
         * check is not closing a hole that is open today. It is here because
         * the day somebody adds `externally_connectable` for some unrelated
         * reason, this listener would start answering questions about the
         * page to whoever asked, and nothing else in the file would change
         * to warn them. A reply that names what Scrim could not read is a
         * small map of where to hide something.
         */
        if (!sender || sender.id !== chrome.runtime.id) return undefined;
        if (msg && msg.type === 'scrim:self-test') {
          try { showSelfTest(); reply({ shown: true, engine: engineState }); }
          catch { reply({ shown: false }); }
          return true;
        }
        if (!msg || msg.type !== 'scrim:page-state') return undefined;
        reply({
          engine: engineState,
          watchingResponses: policy?.watchResponses !== false && policy?.mode !== 'off',
          sweepLimit,
          // Characters of transcript above the history budget. Not a
          // performance statistic: it is the part of this conversation
          // Scrim has not read and is not going to.
          historyUnread: unreadHistory(),
          // True while an administrator's policy has not been read yet, so
          // what is running is the person's own settings.
          policyPending,
          // What a pass costs here, and therefore how often one runs. Not
          // decoration: the latency of a notice about a reply is this
          // number, so anything asserting a bound on that latency has to
          // read it rather than assume a constant.
          passCost: Math.round(passCost),
          maxWait,
        });
        return true;
      });
    } catch { /* no runtime messaging in this context */ }
  }

  // ----------------------------------------------------------- intercept
  document.addEventListener('paste', (e) => {
    const target = eventTarget(e);
    if (!isEditable(target) || policy.mode === 'off') return;

    // ── a clipboard can carry a file, and a screenshot is the commonest one ──
    //
    // This read `getData('text/plain')` and returned when it was empty, which
    // is exactly what an image clipboard produces. Measured: a pasted PNG
    // reached the page as an attachment with no panel, no coverage line and no
    // mention. Meanwhile the drop and file-picker paths already knew how to
    // inspect an image. The clipboard was simply a third door into the same
    // room, and nobody was watching it.
    const pasted = [...(e.clipboardData?.files || [])];
    if (pasted.length) {
      if (approvedFiles('paste-files', pasted)) return;
      e.preventDefault();
      e.stopPropagation();
      guardFiles(pasted, {
        onAllow: (allowed) => {
          // A synthetic ClipboardEvent cannot carry clipboardData in Chromium —
          // verified, it comes back null — so the paste cannot simply be
          // replayed. Hand the files over as a drop, which every composer that
          // accepts a pasted image also accepts, and keep a one-shot approval
          // so that pressing Ctrl+V again works if this page does not.
          approveFiles('paste-files', allowed);
          try {
            target.dispatchEvent(new DragEvent('drop', {
              dataTransfer: fileListFrom(allowed), bubbles: true, cancelable: true,
            }));
          } catch { /* the approval above is the fallback */ }
        },
        onCancel: () => {},
      });
      return;
    }

    const text = e.clipboardData?.getData('text/plain');
    if (!text) return;

    // ── what the composer keeps is not always what text/plain shows ──
    //
    // Chromium's paste sanitiser drops a display:none span, so that vector is
    // not real. An href and an alt attribute both survive, and neither appears
    // in text/plain or in innerText — measured: a pasted link carrying a key
    // in its query string landed in a contenteditable composer with nothing to
    // see at either interception point. Products that serialise the composer
    // to Markdown then send the URL.
    //
    // So the HTML flavour is scanned too, as *extra* text rather than instead:
    // the plain text is what the person sees and must still be reported
    // normally, and the attributes are the part nobody can see.
    let hidden = '';
    try {
      const html = e.clipboardData?.getData('text/html') || '';
      if (html && html.length < 1_000_000) {
        const attrs = [];
        const re = /\s(?:href|src|alt|title|data-[\w-]+)\s*=\s*("[^"]*"|'[^']*')/gi;
        let m;
        while ((m = re.exec(html)) !== null && attrs.length < 500) {
          attrs.push(m[1].slice(1, -1));
        }
        const extra = attrs.join('\n');
        // Only the part that is not already visible in the plain text.
        if (extra && !text.includes(extra)) hidden = extra;
      }
    } catch { /* no HTML flavour on this clipboard */ }

    const insert = (value) => {
      if (target.tagName === 'TEXTAREA') {
        const start = target.selectionStart ?? target.value.length;
        const end = target.selectionEnd ?? start;
        writeComposer(target, target.value.slice(0, start) + value + target.value.slice(end));
      } else {
        target.focus();
        document.execCommand('insertText', false, value);
      }
    };

    const scanned = safeScan(hidden ? `${text}\n${hidden}` : text);
    if (!scanned.ok) {
      e.preventDefault();
      e.stopPropagation();
      showCannotInspect({
        what: 'This paste was held, not checked.',
        detail: `The scanner failed on this text: ${String(scanned.err?.message || scanned.err).slice(0, 160)}`,
        onProceed: () => insert(text),
      });
      return;
    }

    const result = scanned.result;
    if (result.verdict === 'clean') {
      // A self-test paste that comes back clean is the failure the test is
      // for, and it has to be reported before the reassuring pill appears.
      noteSelfTest(text, 'clean');
      markClean(result);
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    noteSelfTest(text, 'stopped');

    showPanel({
      result,
      title: headline(result, 'in what you pasted'),
      source: 'Pasted',
      coverage: scanCoverage(result, 'What you pasted'),
      destination: location.hostname,
      sendText: text,
      // Findings located in the hidden attributes have offsets past the end of
      // the visible text; redacting against `text` would corrupt it. Replace
      // within the visible part, and drop the markup entirely when the only
      // problem was in an attribute — pasting the plain text is the fix.
      onRedact: () => insert(redact(text, result.findings.filter((f) => f.end <= text.length)).text),
      onPseudonymise: () => insert(
        pseudonymise(text, result.findings.filter((f) => f.end <= text.length)).text),
      onProceed: () => insert(text),
    });
  }, true);

  const isSubmitKey = (e) => e.key === 'Enter' && !e.shiftKey && !e.isComposing && !e.altKey;


  // ═══════════════════════════════════════════════════════════ attachments
  //
  // The documented biggest gap in every tool of this kind: people do not only
  // paste secrets, they attach them. A dragged .env or a downloaded
  // credentials.json never touches the composer, so a composer-only scanner
  // sees nothing.
  //
  // Text-like attachments are read locally, scanned with the same engine, and —
  // this is the part no other tool offers — can be replaced in place by a
  // redacted copy that still carries everything the model needs to help.

  const MAX_FILE = 16 * 1024 * 1024;
  const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

  const nothingFound = () => ({
    findings: [], groups: [], advisories: [], table: null,
    regimeNames: [], verdict: 'clean', counts: {},
  });

  /**
   * Reads every attachment as bytes and extracts whatever text it holds.
   *
   * Routing is by magic number, not by extension. A `.txt` that is really a
   * ZIP and a `.jpg` that is really a PDF are exactly the cases where being
   * wrong matters, and an extension is only a claim the file makes about
   * itself.
   */
  async function inspect(files) {
    await loadDocuments();
    const reports = [];
    for (const file of files) {
      if (file.size > MAX_FILE) {
        reports.push({
          file, ...nothingFound(), status: 'opaque', kind: 'oversize', text: '',
          reason: `${mb(file.size)} is past the ${mb(MAX_FILE)} Scrim will read inside a page, so this file was not inspected at all.`,
        });
        continue;
      }
      let bytes;
      try { bytes = new Uint8Array(await file.arrayBuffer()); } catch {
        reports.push({
          file, ...nothingFound(), status: 'opaque', kind: 'unreadable', text: '',
          reason: 'The browser would not hand this file over, so it was not inspected.',
        });
        continue;
      }
      let doc;
      try { doc = await extractDocument(bytes, file.name); } catch {
        doc = { status: 'opaque', kind: 'unreadable', text: '',
                reason: 'This file could not be parsed, so it was not inspected.' };
      }
      const result = doc.text ? scan(doc.text, scanPolicy()) : nothingFound();
      reports.push({
        file, bytes, ...result,
        text: doc.text || '', status: doc.status, kind: doc.kind,
        note: doc.note || null, reason: doc.reason || null,
        strippable: doc.strippable || false, doc,
      });
    }
    return reports;
  }

  /** Same file, rewritten as honestly as its format allows. */
  function redactedCopy(report) {
    if (!report.bytes) return report.file;
    const plan = rewriteMode(report.doc);
    if (plan.mode === 'none') return report.file;
    // Nothing found and nothing to strip: hand back exactly what was given.
    if (plan.mode !== 'strip' && !report.findings.length) return report.file;

    const cleaned = report.text ? redact(report.text, report.findings).text : '';
    const out = rewriteBytes(report.bytes, report.doc, cleaned);
    if (!out) return report.file;
    const name = out.name(report.file.name);
    const type = plan.mode === 'convert' ? 'text/plain'
      : (report.file.type || (plan.mode === 'text' ? 'text/plain' : ''));
    return new File([out.bytes], name, { type, lastModified: report.file.lastModified });
  }

  /** One line per file that was not fully read, naming the file and the reason. */
  function coverageLines(reports) {
    const out = [];
    for (const r of reports) {
      if (r.status === 'readable') continue;
      const detail = [r.note, r.reason].filter(Boolean).join(' ');
      out.push(detail ? `${r.file.name} \u2014 ${detail}` : r.file.name);
    }
    // A single attachment can also be too large to read whole.
    for (const r of reports) out.push(...scanCoverage(r, r.file.name));
    return out;
  }

  /** One line per file the redact button will change, saying how. */
  function planLines(reports) {
    const out = [];
    for (const r of reports) {
      const plan = rewriteMode(r.doc);
      if (plan.mode === 'strip') {
        out.push(`${r.file.name} \u2014 ${plan.explain}`);
      } else if (r.findings.length && (plan.mode === 'convert' || plan.mode === 'none')) {
        out.push(`${r.file.name} \u2014 ${plan.explain}`);
      }
    }
    return out;
  }

  function fileListFrom(files) {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);
    return dt;
  }

  /** Shared flow for drop, file-input selection and a pasted image. */
  async function guardFiles(files, { onAllow, onCancel }) {
    await loadDocuments();
    let reports;
    try {
      reports = await inspect(files);
    } catch (err) {
      // This used to be `catch { onAllow(files); return; }` — an inspection
      // that crashed handed the files straight on, silently. The whole point
      // of the four-status model is that "could not read" is an outcome the
      // user gets to see, and that has to hold when the failure is ours.
      showCannotInspect({
        what: files.length === 1 ? files[0].name : `${files.length} files were held, not checked.`,
        detail: `Inspection failed: ${String(err?.message || err).slice(0, 160)}`,
        onProceed: () => onAllow(files),
        onCancel,
      });
      return;
    }

    const all = reports.flatMap((r) => r.findings);
    const coverage = coverageLines(reports);
    const strippable = reports.filter((r) => rewriteMode(r.doc).mode === 'strip');

    // Nothing found, but something could not be read: say so rather than
    // letting silence imply the file was checked.
    //
    // In strict mode a notice is not enough. "Everything found" reads as a
    // promise about findings, and an artifact nobody could open has none by
    // definition — measured: a 20 MB opaque binary was accepted in strict mode
    // with a toast. The mode that calls itself safest is the one where "I could
    // not look at this" has to be a decision rather than a notification.
    if (!all.length && !strippable.length) {
      if (coverage.length && policy.mode === 'strict') {
        showCannotInspect({
          what: files.length === 1 ? files[0].name : `${files.length} files`,
          detail: coverage.length === 1 ? coverage[0]
            : `${coverage.length} of these could not be read: ${coverage.slice(0, 3).join('; ')}`,
          onProceed: () => onAllow(files),
          onCancel,
        });
        return;
      }
      if (coverage.length && policy.mode !== 'off') {
        showNotice(coverage.length === 1
          ? coverage[0]
          : `Scrim could not read ${coverage.length} of these files. Check them yourself before sending.`,
        'coverage');
      }
      onAllow(files);
      return;
    }

    const dirty = reports.filter((r) => r.findings.length);
    const names = dirty.map((r) => r.file.name).join(', ');

    // Merge the per-file scans into one result the panel can render.
    const merged = {
      findings: all,
      groups: groupFindings(all),
      verdict: all.some((f) => f.severity === 'critical') ? 'block' : 'warn',
      risk: exposureScore(all, reports.find((r) => r.table)?.table || null),
      table: reports.find((r) => r.table)?.table || null,
      regimeNames: [...new Set(reports.flatMap((r) => r.regimeNames || []))],
    };
    merged.band = BAND_TEXT[merged.risk.band];

    // When nothing was readable and the only problem is metadata, this is not
    // a warning, it is a one-click fix — so the button says what it does. A
    // photograph's EXIF still produces findings (an Artist field is a person's
    // name), which is why this tests where the text came from rather than
    // whether there was any.
    const metadataOnly = strippable.length > 0 && reports.every((r) => r.status !== 'readable');
    // The score band reads "nothing worth stopping for" at this level, which
    // contradicts a panel that is, visibly, stopping. When the reason we are
    // here is metadata, say that instead.
    if (metadataOnly) merged.band = 'An image carries more than its picture.';
    const title = metadataOnly
      ? `${strippable.length === 1 ? strippable[0].file.name : `${strippable.length} images`} carr${strippable.length === 1 ? 'ies' : 'y'} metadata`
      : all.length === 1
        ? `${all[0].label} in ${names}`
        : `${all.length} things in ${dirty.length === 1 ? names : `${dirty.length} attached files`}`;

    showPanel({
      result: merged,
      title,
      source: dirty.length === 1 ? dirty[0].name : `${dirty.length} attachments`,
      redactLabel: metadataOnly
        ? 'Remove the metadata and attach'
        : `Attach redacted ${dirty.length === 1 && !strippable.length ? 'copy' : 'copies'}`,
      proceedLabel: 'Attach as-is',
      coverage,
      plan: planLines(reports),
      onRedact: () => onAllow(reports.map(redactedCopy)),
      onProceed: () => onAllow(files),
      onDismiss: onCancel,
    });
  }

  document.addEventListener('drop', (e) => {
    if (policy.mode === 'off') return;
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    if (approvedFiles('drop', files)) return;

    const target = eventTarget(e);
    e.preventDefault();
    e.stopPropagation();

    guardFiles(files, {
      onAllow: (allowed) => {
        approveFiles('drop', allowed);
        target.dispatchEvent(new DragEvent('drop', {
          dataTransfer: fileListFrom(allowed), bubbles: true, cancelable: true,
        }));
      },
      onCancel: () => {},
    });
  }, true);

  document.addEventListener('change', (e) => {
    const input = eventTarget(e);
    if (policy.mode === 'off') return;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file') return;
    const files = [...(input.files || [])];
    if (!files.length) return;
    if (approvedFiles('pick', files)) return;

    e.stopPropagation();
    // Detach the selection while we look at it, so nothing uploads underneath us.
    input.files = fileListFrom([]).files;

    guardFiles(files, {
      onAllow: (allowed) => {
        approveFiles('pick', allowed);
        input.files = fileListFrom(allowed).files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      },
      onCancel: () => { input.value = ''; },
    });
  }, true);

  // ══════════════════════════════════════════════════════ sending a message
  //
  // There are three ways a person sends what they have typed, and until now
  // exactly one of them was watched.
  //
  //   Enter          guarded
  //   click Send     not guarded  — measured: the key went straight through
  //   submit a form  not guarded  — measured: the key went straight through
  //
  // Enter is the one a developer tests with. It is not the one most people
  // use, and on a touch device it does not exist at all. So the decision now
  // lives in one function and all three paths call it, which is also the only
  // way to be sure they cannot drift apart again.

  /**
   * @param {Event} e            the event to cancel if we stop
   * @param {Element} target     the composer being sent
   * @param {() => void} resend  replays the original action after approval
   * @param {string} via         names the path, so an approval for one is not an approval for another
   */
  function guardSubmission(e, target, resend, via) {
    if (panel) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    const text = readComposer(target);
    if (!text || !text.trim()) return;

    // Bound to this text, on this path. "Send as-is" used to open a two-second
    // window in which any Enter went through unchecked — measured with a
    // completely different secret, which left with no panel.
    if (approvedSend(via, text, target)) return;

    const scanned = safeScan(text);
    if (!scanned.ok) {
      e.preventDefault();
      e.stopImmediatePropagation();
      showCannotInspect({
        what: 'This message was held, not checked.',
        detail: `The scanner failed on it: ${String(scanned.err?.message || scanned.err).slice(0, 160)}`,
        onProceed: () => { approveSend(via, text, target); resend(); },
      });
      return;
    }

    const result = scanned.result;
    if (result.verdict === 'clean') { markClean(result); return; }
    // From the mode table, not from the verdict. See MODES above for what
    // this used to let through.
    //
    // Silently, deliberately. `markClean()` says "checked, nothing found",
    // and something *was* found — it just is not severe enough to stop a send
    // in this mode. Saying "nothing found" there would be the same
    // substitution this product exists to catch, committed to make a pill
    // read nicely. A lone email address deserves a quieter signal than this,
    // and that is a separate piece of work rather than a reason to lie now.
    if (!stopsSend(result)) return;

    e.preventDefault();
    e.stopImmediatePropagation();

    /**
     * Transform, verify, then send — in that order, as one action.
     *
     * The button says "Redact 2 and continue". It used to write the redacted
     * text into the composer and stop there, leaving the person to press Send
     * again. That is not what "and continue" means, and the gap between a
     * label and its handler is the kind of thing this project treats as a
     * defect rather than a rough edge.
     *
     * The verify step is the part that matters and it is why this is not
     * simply `write(); resend()`. Writing to a composer is a negotiation with
     * somebody else's editor: a React textarea has internal state, a
     * ProseMirror surface has a document model, and `writeComposer` reaches
     * both through the paths that worked when this was written. If a provider
     * changes its editor tomorrow, the write can silently fail to take — and
     * replaying the send after a failed write would transmit the original
     * secret while the panel said it had been redacted. That is strictly
     * worse than doing nothing.
     *
     * So: write, read the composer back, and require that what is there now
     * is the transformed text and that a fresh scan of it no longer carries
     * the finding that stopped us. Only then replay. If the read-back
     * disagrees, the send does not happen and the panel says why.
     */
    /**
     * Computed once, here, and used for both the preview and the send.
     *
     * Not recomputed inside the handler. `redact()` is deterministic, so a
     * second call would return an equal object — but "equal because the
     * function is pure" is a weaker guarantee than "the same object", and the
     * whole point of the preview is that it is not a separate estimate of
     * what will happen. If these ever diverge it should be impossible rather
     * than unlikely.
     */
    const redactPlan = redact(text, result.findings);
    const aliasPlan = pseudonymise(text, result.findings);

    const transformAndSend = (plan, what) => {
      // In place where that is possible, so a formatted prompt survives being
      // protected; whole-composer otherwise. Either way the read-back below
      // is what decides whether it worked, which is why trying the careful
      // path first costs nothing.
      const inPlace = target.tagName !== 'TEXTAREA' && replaceSpans(target, plan.spans);
      if (!inPlace) writeComposer(target, plan.text);
      const wanted = plan.text;

      // Read back through the same accessor the send path uses, so this
      // checks what would actually be transmitted rather than what we think
      // we wrote.
      const got = readComposer(target);
      const recheck = safeScan(got);
      const stillThere = recheck.ok && stopsSend(recheck.result);

      if (got !== wanted || stillThere) {
        // Three different things go wrong here and they are not the same news.
        const detail = stillThere
          ? 'The change did not remove everything that stopped the send. '
            + 'Edit the message yourself before sending.'
          : !inPlace && target.tagName !== 'TEXTAREA'
            ? 'Scrim could not edit this message box in place, and replacing it '
              + 'wholesale would have flattened the formatting — code blocks, lists, '
              + 'links. Your message is untouched. Remove the value yourself, or send '
              + 'as-is if you meant to.'
            : 'The message box did not accept the change — this editor may have '
              + 'reverted it. Edit the message yourself before sending.';
        showCannotInspect({
          what: `Scrim could not ${what} this safely, so it did not send.`,
          detail,
          onProceed: () => { approveSend(via, readComposer(target), target); resend(); },
        });
        return;
      }
      approveSend(via, got, target);
      resend();
    };

    showPanel({
      result,
      title: headline(result, 'about to be sent'),
      source: 'About to send',
      coverage: scanCoverage(result, 'This message'),
      destination: location.hostname,
      sendText: text,
      preview: buildPreview(redactPlan),
      onRedact: () => transformAndSend(redactPlan, 'redact'),
      onPseudonymise: () => transformAndSend(aliasPlan, 'replace the names in'),
      onProceed: () => { approveSend(via, text, target); resend(); },
    });
  }

  document.addEventListener('keydown', (e) => {
    if (!isSubmitKey(e) || policy.mode === 'off') return;
    const target = eventTarget(e);
    if (!isEditable(target)) return;
    guardSubmission(e, target, () => {
      target.focus();
      target.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true,
      }));
    }, 'enter');
  }, true);

  /** The composer this send control belongs to, if any. */
  function composerFor(control) {
    const roots = [];
    const form = control.closest('form');
    if (form) roots.push(form);
    if (control.parentElement?.parentElement) roots.push(control.parentElement.parentElement);
    const host = control.getRootNode?.();
    if (host && host !== document) roots.push(host);
    roots.push(document);
    for (const root of roots) {
      let candidates;
      try { candidates = root.querySelectorAll(EDITABLE); } catch { continue; }
      for (const el of candidates) {
        try {
          if (isEditable(el) && readComposer(el).trim()) return el;
        } catch { /* detached */ }
      }
    }
    return null;
  }

  document.addEventListener('click', (e) => {
    // Deliberately not gated on e.isTrusted. A page — or an agent driving it —
    // calling .click() on the send button is a real way for content to leave,
    // and measured: a synthetic submit went straight through. The one-shot,
    // content-bound approval is what stops our own replay from looping, which
    // is a tighter guarantee than trusting the event's provenance.
    if (policy.mode === 'off') return;
    const hit = eventTarget(e);
    if (!hit || !hit.closest) return;
    // Never act on our own surface.
    if (hit.closest('.scrim-panel, .scrim-notice')) return;
    let control;
    try { control = hit.closest(SEND_SELECTOR); } catch { return; }
    if (!control || !isSendControl(control)) return;
    const target = composerFor(control);
    if (!target) return;
    guardSubmission(e, target, () => { try { control.click(); } catch { /* detached */ } }, 'click');
  }, true);

  document.addEventListener('submit', (e) => {
    if (policy.mode === 'off') return;
    const form = eventTarget(e)?.closest?.('form') || e.target;
    if (!form || form.tagName !== 'FORM') return;
    const target = composerFor(form);
    if (!target) return;
    guardSubmission(e, target, () => {
      try { if (typeof form.requestSubmit === 'function') form.requestSubmit(); else form.submit(); }
      catch { /* detached */ }
    }, 'submit');
  }, true);
})();
