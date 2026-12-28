/**
 * The one writer.
 *
 * `record()` used to do a read-modify-write from the content script:
 *
 *     const state = await read();
 *     state.caught += findings.length;
 *     await chrome.storage.local.set({ [KEY]: state });
 *
 * Which is correct with one tab and wrong with two. Both read the same state,
 * both compute the same total, and the second write erases the first — so
 * findings vanish from the log and the counters drift below the truth. In a
 * tool whose history is the only record of what it caught, a lost write is
 * not a performance problem.
 *
 * `chrome.storage` has no compare-and-swap, and the Web Locks API is scoped
 * per origin, so two tabs on different AI sites could not share a lock even
 * if they used one. The fix that actually holds is architectural: one place
 * owns the log. A service worker is a single instance per profile, so every
 * write from every tab arrives here and is applied in order.
 *
 * The worker is ephemeral — MV3 stops it after about thirty seconds idle and
 * starts it again on the next message. That is fine for this: it holds no
 * state between messages, and the queue below only has to serialise the
 * writes it can see, which is all of them.
 */
/*
 * These three have to match `store.js` exactly, and the first version of this
 * file got the key wrong: the worker wrote `log` while every reader asked for
 * `history`. Nothing failed — the write succeeded, the read succeeded, and
 * the popup would simply have shown an empty history for ever while the
 * fallback path wrote to a third place. There is no import to keep them in
 * step, because a service worker and a content script do not share a module
 * instance, so a unit test asserts they agree instead.
 */
const KEY = 'history';
const MAX_LOG = 120;
const EMPTY = { events: [], caught: 0, redacted: 0, sent: 0 };

/**
 * One promise chain, so two messages arriving before the first write resolves
 * are applied one after the other rather than racing inside the worker too.
 * A single instance is necessary but not sufficient: `await` yields.
 */
let queue = Promise.resolve();
const serial = (job) => {
  const next = queue.then(job, job);
  // Never let one failed write stall the chain for the rest of the session.
  queue = next.catch(() => {});
  return next;
};

async function readLog() {
  try {
    const got = await chrome.storage.local.get(KEY);
    const state = got?.[KEY];
    if (!state || typeof state !== 'object') return { ...EMPTY };
    return {
      events: Array.isArray(state.events) ? state.events : [],
      caught: Number(state.caught) || 0,
      redacted: Number(state.redacted) || 0,
      sent: Number(state.sent) || 0,
    };
  } catch {
    return { ...EMPTY };
  }
}

async function append({ events, action, count }) {
  const state = await readLog();
  state.events = [...events, ...state.events].slice(0, MAX_LOG);
  state.caught += count;
  if (action === 'redacted') state.redacted += count;
  if (action === 'sent') state.sent += count;
  try {
    await chrome.storage.local.set({ [KEY]: state });
  } catch {
    // Quota, or the profile is going away. Dropping one entry is survivable;
    // throwing here would reject a content script's await for no gain.
  }
  return { caught: state.caught };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // Only this extension's own content scripts and pages may write the log.
  if (!msg || sender.id !== chrome.runtime.id) return undefined;

  if (msg.type === 'scrim:record') {
    serial(() => append(msg)).then(reply, () => reply({ ok: false }));
    return true;                       // the reply is asynchronous
  }
  if (msg.type === 'scrim:clear') {
    serial(async () => {
      try { await chrome.storage.local.set({ [KEY]: { ...EMPTY } }); } catch { /* ignore */ }
    }).then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  return undefined;
});
