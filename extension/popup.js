import { read, clear, ago } from './store.js';
import { DEFAULTS as POLICY_DEFAULTS, readPolicy, writePolicy } from './policy.js';

const $ = (id) => document.getElementById(id);

/**
 * Which sites are covered, read from the manifest rather than restated here.
 *
 * This used to be a hand-written regular expression listing twelve hostnames
 * while the manifest injected into twenty-three. A popup that reports coverage
 * from a second, staler copy of the list is worse than one that reports none:
 * it is confidently wrong, and the person has no way to tell.
 */
function builtInMatches() {
  try {
    return (chrome.runtime.getManifest().content_scripts || [])
      .flatMap((entry) => entry.matches || []);
  } catch { return []; }
}

/** Chrome match patterns are not regular expressions; this is the subset used. */
function matchesPattern(pattern, url) {
  const m = /^(\*|https?|file|ftp):\/\/([^/]*)(\/.*)$/.exec(pattern);
  if (!m) return false;
  const [, scheme, host, path] = m;
  if (scheme !== '*' && scheme !== url.protocol.replace(':', '')) return false;
  if (host !== '*') {
    if (host.startsWith('*.')) {
      const base = host.slice(2);
      if (url.hostname !== base && !url.hostname.endsWith(`.${base}`)) return false;
    } else if (host !== url.hostname) return false;
  }
  const re = new RegExp(`^${path.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(url.pathname + url.search);
}

async function currentTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  } catch { return null; }
}

/**
 * Coverage, stated plainly.
 *
 * The single most dangerous belief a person can form about this extension is
 * "it is installed, therefore I am protected". It runs on a fixed list of AI
 * sites and is inert everywhere else — including on whatever an organisation
 * self-hosts, which is exactly where the sensitive prompts go.
 *
 * So the popup says which of the three states this tab is in, and offers to
 * fix the third. `optional_host_permissions` has been in the manifest since
 * the first version; until now nothing asked for it, which made it a claim
 * rather than a feature.
 */
async function renderCoverage(tab, on) {
  const line = $('coverageLine');
  const add = $('watchSite');
  const remove = $('unwatchSite');
  add.hidden = true;
  remove.hidden = true;

  let url = null;
  try { url = tab?.url ? new URL(tab.url) : null; } catch { /* about:blank, chrome:// */ }

  if (!url || !/^https?:$/.test(url.protocol)) {
    line.textContent = 'This is not a web page Chhanni can watch.';
    return { host: null, watching: false };
  }

  const builtIn = builtInMatches().some((p) => matchesPattern(p, url));
  const origin = `${url.origin}/*`;
  let added = false;
  try { added = !builtIn && await chrome.permissions.contains({ origins: [origin] }); } catch { /* not supported */ }

  const host = url.hostname;
  line.replaceChildren();
  const strong = document.createElement('b');
  strong.textContent = host;
  line.append(strong);

  if (builtIn || added) {
    const state = document.createElement('span');
    state.className = on ? 'ok' : 'idle';
    state.textContent = on ? ' is watched' : ' is watched, but Chhanni is switched off';
    line.append(state, document.createTextNode(
      builtIn
        ? ` — one of ${builtInMatches().length} sites Chhanni ships with.`
        : ' — you added this one.'));
    if (added) remove.hidden = false;
  } else {
    const state = document.createElement('span');
    state.className = 'idle';
    state.textContent = ' is not watched';
    line.append(state, document.createTextNode(
      ` — Chhanni ships with ${builtInMatches().length} AI sites and is idle on everything else, including anything your organisation self-hosts.`));
    add.hidden = false;
  }

  add.onclick = () => watch(origin, tab);
  remove.onclick = () => unwatch(origin, tab);
  return { host, watching: builtIn || added };
}

/**
 * What is true of *this tab*, as opposed to this configuration.
 *
 * Everything above is read from the manifest: it says which sites Chhanni is
 * set up to watch. That is a fact about configuration and the popup has
 * always been able to state it. It says nothing about whether the scanner
 * actually managed to read the page in front of you, and on a large enough
 * page the honest answer is "only part of it".
 *
 * The page-text sweep is capped — a cap is the only way an extension running
 * inside somebody else's DOM can promise not to hang it — and a cap that
 * fires silently turns "we stopped looking" into "nothing found". That
 * substitution is the single failure this product exists to prevent, so it is
 * not allowed to happen to the product itself.
 *
 * Asked of the page, not stored, because it is a property of a live tab. No
 * answer means no content script is running there, which the lines above have
 * already said in plainer words.
 */
const SWEEP_REASON = {
  nodes: 'This page is too large for Chhanni to read in full, so replies inside '
       + 'custom elements are not being watched. What you send is still checked completely.',
  roots: 'This page has more custom elements than Chhanni reads, so some replies '
       + 'are not being watched. What you send is still checked completely.',
  dom: 'Chhanni could not read this page\u2019s text, so replies here are not being '
     + 'watched. What you send is still checked completely.',
};

async function renderPageState(tab, watching) {
  const line = $('pageState');
  const test = $('selfTest');
  line.hidden = true;
  line.textContent = '';
  test.hidden = true;
  if (!tab?.id || !watching) return;

  let state = null;
  try {
    state = await chrome.tabs.sendMessage(tab.id, { type: 'chhanni:page-state' });
  } catch { return; }          // no content script in this tab
  if (!state) return;

  /**
   * The offer to prove it, which is only offered where it can be kept.
   *
   * This button appears exactly when a content script answered from this tab,
   * because that is the only case where the test can run. Offering it on a
   * page Chhanni is not in would be inviting somebody to run a test that
   * cannot produce an answer, which is worse than not offering one.
   */
  test.hidden = false;
  test.onclick = async () => {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'chhanni:self-test' });
      window.close();           // the card is on the page; the popup is in the way
    } catch {
      test.textContent = 'Could not reach this page';
    }
  };

  if (state.engine === 'failed') {
    line.textContent = 'Chhanni\u2019s engine failed to load on this page. Nothing here is being checked.';
    line.hidden = false;
    return;
  }
  if (!state.watchingResponses) return;   // the feature is off; not a surprise

  const reason = SWEEP_REASON[state.sweepLimit];
  if (reason) { line.textContent = reason; line.hidden = false; return; }

  // A conversation longer than the history budget. Saying nothing here would
  // let "Chhanni is watching this page" stand for "Chhanni has read this
  // page", and on a two-week-old thread those are different claims.
  //
  // The floor is there because a few hundred words of unread transcript is
  // not worth a line in the popup, and the rounding is to the nearest hundred
  // because the figure is an estimate — six characters to a word — and
  // printing it to the character would dress a guess up as a count.
  if (state.historyUnread > 3000) {
    const words = Math.round(state.historyUnread / 6 / 100) * 100;
    line.textContent = 'This conversation is longer than Chhanni reads back. Roughly '
      + `${words.toLocaleString()} words further up have not been checked for anything a `
      + 'reply might contain. What you send is still checked completely.';
    line.hidden = false;
  }
}

const scriptId = (origin) => `chhanni-${origin.replace(/[^a-z0-9]/gi, '-')}`;

/** Ask for the origin, then register the same content script the manifest does. */
async function watch(origin, tab) {
  let granted = false;
  try { granted = await chrome.permissions.request({ origins: [origin] }); } catch { granted = false; }
  if (!granted) return;
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId(origin)] });
    if (!existing.length) {
      await chrome.scripting.registerContentScripts([{
        id: scriptId(origin),
        matches: [origin],
        js: ['content.js'],
        css: ['panel.css'],
        runAt: 'document_idle',
        allFrames: true,
        persistAcrossSessions: true,
      }]);
    }
    // The script is registered for future loads; this page needs a reload.
    if (tab?.id) await chrome.tabs.reload(tab.id);
  } catch { /* scripting unavailable: the permission alone does nothing */ }
  render();
}

async function unwatch(origin, tab) {
  try { await chrome.scripting.unregisterContentScripts({ ids: [scriptId(origin)] }); } catch { /* not registered */ }
  try { await chrome.permissions.remove({ origins: [origin] }); } catch { /* already gone */ }
  if (tab?.id) { try { await chrome.tabs.reload(tab.id); } catch { /* closed */ } }
  render();
}


function renderRecent(events) {
  const list = $('recent');
  if (!events.length) {
    $('empty').hidden = false;
    list.replaceChildren();
    return;
  }
  $('empty').hidden = true;
  list.replaceChildren(...events.slice(0, 20).map((e) => {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'row';
    const label = document.createElement('b');
    label.className = `sev-${e.severity}`;
    label.textContent = e.label;
    const code = document.createElement('code');
    code.textContent = e.preview;
    row.append(label, code);
    const meta = document.createElement('div');
    meta.className = 'meta';
    const action = document.createElement('span');
    action.className = e.action;
    action.textContent = e.action === 'redacted' ? 'redacted' : e.action === 'sent' ? 'sent as-is' : 'dismissed';
    meta.append(document.createTextNode(`${e.host} · `), action, document.createTextNode(` · ${ago(e.at)}`));
    li.append(row, meta);
    return li;
  }));
}

async function render() {
  /**
   * Through `policy.js`, not `storage.sync` directly.
   *
   * This read `chrome.storage.sync.get('policy')` and wrote the whole object
   * straight back, which is the architecture `policy.js` was introduced to
   * replace. Today that happens not to leak the allowlist, because migration
   * has already removed it from `sync` and the popup never sees it — but
   * "happens not to" is the whole problem. Two write paths with two different
   * ideas of which fields may be replicated is exactly the drift that put the
   * allowlist in a Google-synchronised store in the first place, and the one
   * that got it wrong would be the one nobody read.
   */
  const [state, tab, own] = await Promise.all([
    read(), currentTab(), readPolicy(),
  ]);
  const policy = { ...POLICY_DEFAULTS, ...own.policy };
  const on = policy.mode !== 'off';

  const { host, watching } = await renderCoverage(tab, on);
  await renderPageState(tab, watching);
  $('site').textContent = !host ? 'no page'
    : watching ? `watching ${host}`
    : `${host} — not watched`;
  $('dot').className = `dot${on && watching ? '' : ' off'}`;
  $('statusText').textContent = !on ? 'off' : watching ? 'on' : 'idle';

  /**
   * One quiet line instead of three big numbers and a bar chart.
   *
   * "47 caught / 41 redacted / 6 distinct" took a third of the popup and
   * answered nothing anybody does something about; "distinct" was jargon for
   * a number nobody had asked for. The tally is proof the thing is working,
   * which is worth one line and not a section.
   */
  $('tally').textContent = state.caught
    ? `${state.caught} caught \u00b7 ${state.redacted} replaced`
    : '';

  renderRecent(state.events);
  renderMode(policy);
}

/** What each mode actually does, in the control itself. */
const MODE_NOTE = {
  strict: 'Stops on anything found, names and addresses included.',
  warn: 'Stops on credentials and ID numbers. Everything else is mentioned, not blocked.',
  off: 'Nothing is inspected on any site.',
};

function renderMode(policy) {
  const seg = $('seg');
  for (const b of seg.querySelectorAll('button')) {
    const on = b.dataset.mode === policy.mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
    b.onclick = async () => {
      if (b.dataset.mode === policy.mode) return;
      await writePolicy({ mode: b.dataset.mode }, policy);
      render();
    };
  }
  // Arrow keys move within a radiogroup; Tab moves past it. This is what a
  // segmented control is expected to do and a <select> got for free.
  seg.onkeydown = (e) => {
    const keys = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    const all = [...seg.querySelectorAll('button')];
    const at = all.findIndex((b) => b.classList.contains('on'));
    all[(at + keys[e.key] + all.length) % all.length].click();
  };
  $('modeNote').textContent = MODE_NOTE[policy.mode] || '';
}

$('settings').onclick = () => chrome.runtime.openOptionsPage();
$('clear').onclick = async () => { await clear(); render(); };

render();
