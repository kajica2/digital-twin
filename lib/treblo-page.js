#!/usr/bin/env node
'use strict';
// lib/treblo-page.js — the JavaScript that runs INSIDE the Treblo page.
//
// The twin's Treblo tools read two kinds of thing: the facts that are in
// an API response, and the facts that are only in the PAGE. The track
// ids live in a React fiber. The Generate button is two nested <button>s
// and the real one is the leaf. The session token is chunked across
// cookies. The generating tracks are counted from their status badges.
//
// None of that can be asked over HTTP, so it is asked here — as a set of
// functions that are evaluated in the page, and as the small builder that
// turns them into the expression CDP evaluates.
//
// STANDALONE, and that is not a style preference. Every function below
// is serialised and run by itself, so it cannot reach anything in this
// module's scope and it defines the helpers it needs inside its own
// body. The upstream extension lost a whole feature to exactly this: a
// function called a top-level helper that did not exist in the injected
// context, so every check came back "button not found" — silently,
// forever.

/** The tracks rendered on the project page, with the id the site uses. */
function pageScanTracks() {
    const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

    function reactKey(dom) {
        return Object.keys(dom).find((k) => k.startsWith('__reactFiber$'));
    }
    function firstUuidInFiber(fiber, maxDepth) {
        let f = fiber;
        let depth = 0;
        while (f && depth < maxDepth) {
            const p = f.memoizedProps;
            if (p && typeof p === 'object') {
                for (const k of Object.keys(p)) {
                    const v = p[k];
                    if (typeof v === 'string' && uuidRe.test(v)) return v;
                }
            }
            f = f.return;
            depth++;
        }
        return null;
    }

    const titleBtns = Array.from(
        document.querySelectorAll('button[aria-label="Edit track title"]')
    ).filter((b) => b.offsetParent !== null);

    const seen = new Set();
    const results = [];
    for (const btn of titleBtns) {
        const title = btn.parentElement ? btn.parentElement.textContent.trim() : '';
        if (!title) continue;

        let row = btn;
        for (let i = 0; i < 4 && row; i++) row = row.parentElement;
        if (!row) continue;

        const key = reactKey(row);
        const fiber = key ? row[key] : null;
        const trackId = fiber ? firstUuidInFiber(fiber, 25) : null;
        if (!trackId) continue;

        // The ID is the identity. Two tracks with the same title are two
        // tracks — the upstream scan dropped the second one.
        if (seen.has(trackId)) continue;
        seen.add(trackId);

        // The duration is read from the track's OWN row — the same
        // ancestor that carries the fiber.
        //
        // The upstream code walked six ancestors up and took the first
        // duration-shaped text it found. That walk leaves the track: it
        // reaches the LIST, and every track then reports the FIRST
        // track's duration. Measured here against the fixture: four
        // tracks, four rows, and all four said "2:12".
        let duration = '';
        if (row) {
            const leafTexts = Array.from(row.querySelectorAll('*'))
                .map((e) => (e.children.length === 0 ? e.textContent.trim() : null))
                .filter(Boolean);
            duration = leafTexts.find((t) => /^\d+:\d{2}$/.test(t)) || '';
        }
        results.push({ title, duration, trackId });
    }
    return results;
}

/** How many tracks are still generating, and whether a click would fit. */
function pageInFlight() {
    function realGenerateButton() {
        // Treblo renders TWO nested <button> elements with the text
        // "Generate": an outer wrapper that carries no handler, wrapping
        // the real styled button. The first match in document order is the
        // inert one — the real button is the leaf.
        const candidates = Array.from(document.querySelectorAll('button')).filter(
            (b) => b.textContent.trim() === 'Generate' && b.offsetParent !== null
        );
        return candidates.find((b) => b.querySelector('button') === null)
            || candidates[candidates.length - 1]
            || null;
    }
    const statusRe = /^(Waiting in queue|Getting ready|Beginning generation|Playable\s*\(\d+%\))/;
    const nodes = Array.from(document.querySelectorAll('span'))
        .filter((el) => statusRe.test(el.textContent.trim()));
    const btn = realGenerateButton();
    return { found: !!btn, inFlight: nodes.length, canClick: nodes.length <= 4 };
}

/** Click Generate once, and report whether the site accepted it. */
function pageClickGenerate() {
    function realGenerateButton() {
        const candidates = Array.from(document.querySelectorAll('button')).filter(
            (b) => b.textContent.trim() === 'Generate' && b.offsetParent !== null
        );
        return candidates.find((b) => b.querySelector('button') === null)
            || candidates[candidates.length - 1]
            || null;
    }
    function fireClick(el) {
        const rect = el.getBoundingClientRect();
        const opts = {
            bubbles: true, cancelable: true, composed: true,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
            pointerId: 1, button: 0, buttons: 1,
        };
        el.dispatchEvent(new PointerEvent('pointerdown', opts));
        el.dispatchEvent(new MouseEvent('mousedown', opts));
        el.dispatchEvent(new PointerEvent('pointerup', opts));
        el.dispatchEvent(new MouseEvent('mouseup', opts));
        el.dispatchEvent(new MouseEvent('click', opts));
    }

    return new Promise((resolve) => {
        const btn = realGenerateButton();
        if (!btn) { resolve({ ok: false, reason: 'button_not_found' }); return; }

        // The Generate button never actually disables — Treblo refuses the
        // request with a toast instead. So the toast viewport is watched
        // for the refusal, or the click would be reported as sent when it
        // was rejected.
        const toastViewport = document.querySelector('.treblo-toast-viewport');
        const beforeCount = toastViewport ? toastViewport.children.length : 0;

        fireClick(btn);

        setTimeout(() => {
            let failReason = null;
            if (toastViewport) {
                const newToasts = Array.from(toastViewport.children).slice(beforeCount);
                const failToast = newToasts.find(
                    (t) => /failed to generate|too many concurrent/i.test(t.textContent || '')
                );
                if (failToast) failReason = failToast.textContent.trim().slice(0, 200);
            }
            resolve(failReason ? { ok: false, reason: failReason } : { ok: true });
        }, 1800);
    });
}

/** Ask the site for a direct audio URL for one track. */
async function pageRequestAudioUrl(trackId, format) {
    function getCookie(name) {
        const m = document.cookie.split('; ').find((r) => r.startsWith(name + '='));
        return m ? decodeURIComponent(m.split('=').slice(1).join('=')) : null;
    }
    function normalizeB64(s) {
        // Supabase hands out base64URL; atob wants base64.
        let t = String(s).replace(/-/g, '+').replace(/_/g, '/');
        while (t.length % 4) t += '=';
        return t;
    }
    function getAccessToken() {
        let raw = '';
        for (let i = 0; i < 12; i++) {
            const chunk = getCookie('sb-db-auth-token.' + i);
            if (chunk === null) break;
            raw += chunk;
        }
        if (!raw) raw = getCookie('sb-db-auth-token') || '';
        if (!raw) return null;
        if (raw.startsWith('base64-')) raw = raw.slice(7);
        try {
            return JSON.parse(atob(normalizeB64(raw))).access_token || null;
        } catch (e) {
            return null;
        }
    }

    const token = getAccessToken();
    if (!token) return { ok: false, reason: 'no_session_token' };

    try {
        const res = await fetch('https://p.treblo.com/process/download_audio', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
            body: JSON.stringify({ track_id: trackId, format: String(format).toLowerCase() }),
        });
        if (!res.ok) return { ok: false, reason: 'http_' + res.status };
        const data = await res.json();
        const url = data.audio_url || data.url || data.download_url;
        if (!url) return { ok: false, reason: 'no_url_in_response' };
        return { ok: true, url };
    } catch (e) {
        return { ok: false, reason: e.message || 'fetch_failed' };
    }
}

/** Configure the generation form on the editor page. */
function pageConfigureForm(cfg) {
    function fireClick(el) {
        const rect = el.getBoundingClientRect();
        const opts = {
            bubbles: true, cancelable: true, composed: true,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
            pointerId: 1, button: 0, buttons: 1,
        };
        el.dispatchEvent(new PointerEvent('pointerdown', opts));
        el.dispatchEvent(new MouseEvent('mousedown', opts));
        el.dispatchEvent(new PointerEvent('pointerup', opts));
        el.dispatchEvent(new MouseEvent('mouseup', opts));
        el.dispatchEvent(new MouseEvent('click', opts));
    }
    function setNativeValue(el, value) {
        const nativeProto = el.tagName === 'TEXTAREA'
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value')
            || Object.getOwnPropertyDescriptor(nativeProto, 'value');
        desc.set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function getVisiblePanel() {
        return Array.from(document.querySelectorAll('[role="tabpanel"]'))
            .find((p) => p.offsetParent !== null);
    }
    function clickTab(name) {
        const tab = Array.from(document.querySelectorAll('[role="tab"]'))
            .find((t) => t.textContent.trim() === name);
        if (!tab) return false;
        fireClick(tab);
        return true;
    }
    function findSwitchByLabel(panel, text) {
        const switches = Array.from(panel.querySelectorAll('button[role="switch"]'));
        for (const sw of switches) {
            const labelledBy = sw.getAttribute('aria-labelledby');
            if (labelledBy) {
                const labelEl = document.getElementById(labelledBy);
                if (labelEl && labelEl.textContent.trim() === text) return sw;
            }
        }
        const candidates = Array.from(panel.querySelectorAll('label,p,span'));
        const labelEl = candidates.find((l) => l.children.length === 0 && l.textContent.trim() === text);
        if (labelEl) {
            let container = labelEl.parentElement;
            for (let i = 0; i < 5 && container; i++) {
                const sw = container.querySelector('button[role="switch"]');
                if (sw) return sw;
                container = container.parentElement;
            }
        }
        return null;
    }
    function ensureSwitchOn(sw) {
        if (!sw) return false;
        if (sw.getAttribute('data-state') !== 'checked') fireClick(sw);
        return true;
    }

    const want = cfg || {};
    const result = { steps: [] };

    return new Promise((resolve) => {
        // 1) Simple tab -> Instrumental
        clickTab('Simple');
        setTimeout(() => {
            const simplePanel = getVisiblePanel();
            let instrumental = simplePanel ? findSwitchByLabel(simplePanel, 'Instrumental') : null;
            if (!instrumental && simplePanel) {
                const sws = Array.from(simplePanel.querySelectorAll('button[role="switch"]'));
                instrumental = sws[0] || null;
            }
            const instrumentalOk = want.instrumental === false
                ? true
                : ensureSwitchOn(instrumental);
            result.steps.push({ step: 'instrumental', ok: instrumentalOk });

            // 2) Advanced tab -> Auto Tags, Sound, Prompt Strength, Duration
            clickTab('Advanced');
            setTimeout(() => {
                const panel = getVisiblePanel();
                if (!panel) {
                    result.ok = false;
                    result.error = 'advanced_panel_not_found';
                    resolve(result);
                    return;
                }

                let autoTags = findSwitchByLabel(panel, 'Auto Tags');
                if (!autoTags) {
                    const sws = Array.from(panel.querySelectorAll('button[role="switch"]'));
                    autoTags = sws[0] || null;
                }
                const autoTagsOk = want.autoTags === false ? true : ensureSwitchOn(autoTags);
                result.steps.push({ step: 'autoTags', ok: autoTagsOk });

                let soundInput = panel.querySelector('input[placeholder="dance, pop, 1980s, female vocalist"]');
                if (!soundInput) soundInput = panel.querySelector('input[type="text"]');
                if (soundInput) {
                    soundInput.focus();
                    setNativeValue(soundInput, want.prompt || '');
                    soundInput.blur();
                }
                result.steps.push({ step: 'sound', ok: !!soundInput });

                let strengthInput = panel.querySelector('input[aria-label="Prompt strength value"]');
                if (strengthInput) {
                    strengthInput.focus();
                    setNativeValue(strengthInput, String(want.strength || '4.50'));
                    strengthInput.blur();
                }
                result.steps.push({ step: 'promptStrength', ok: !!strengthInput });

                let durationSwitch = findSwitchByLabel(panel, 'Duration Control');
                if (!durationSwitch) {
                    const sws = Array.from(panel.querySelectorAll('button[role="switch"]'));
                    durationSwitch = sws[2] || null;
                }
                const durationOk = ensureSwitchOn(durationSwitch);
                result.steps.push({ step: 'durationControl', ok: durationOk });

                setTimeout(() => {
                    let minInput = panel.querySelector('input[aria-label="Minimum duration"]');
                    if (minInput) {
                        minInput.focus();
                        setNativeValue(minInput, want.minDuration || '4:30');
                        minInput.dispatchEvent(new Event('change', { bubbles: true }));
                        minInput.blur();
                    }
                    result.steps.push({ step: 'minDuration', ok: !!minInput });
                    result.ok = result.steps.every((s) => s.ok);
                    resolve(result);
                }, 250);
            }, 350);
        }, 350);
    });
}

/** Scroll the page, so a lazily rendered list gives up more of itself. */
async function pageScrollToBottom() {
    const scrolled = [];
    const win = window;
    win.scrollTo(0, win.innerHeight);
    const containers = Array.from(document.querySelectorAll('*')).filter((el) => {
        if (el.scrollHeight <= el.clientHeight + 40) return false;
        const st = win.getComputedStyle(el);
        return /auto|scroll/.test(st.overflowY);
    });
    for (const c of containers) {
        c.scrollTop = c.scrollHeight;
        scrolled.push(c.tagName);
    }
    await new Promise((r) => setTimeout(r, 600));
    return { scrolled: scrolled.length, y: win.scrollY };
}

/**
 * The account's library tracks — the FAVORITES among them.
 *
 * MEASURED 2026-12-13: the app's own endpoint is
 * `GET https://treblo.com/api/v1/tracks?pageSize=50[&cursor=…]`, and it
 * answers `{ data: { trackIds, nextCursor }, entities: { tracks: { id: … } } }`.
 * Each track carries `favorite` (the heart), `title`, `duration`,
 * `createdAt` and `songPath` (the CDN URL of the audio).
 *
 * `&liked=true` is the app's own filter for the favourites, and it is
 * worth using: the same page is 291 KB without it and 102 KB with it.
 * (`filter=favorite` and `fields=…` are NOT understood — both are
 * ignored, measured.)
 *
 * The app's "/liked-songs" page is a DIFFERENT thing — it lists liked
 * POSTS, and for this account it answers empty. The liked TRACKS are the
 * favourites in the library.
 *
 * The entities are heavy (the prompt, the lyrics, the reference slots),
 * so only the favourites are returned, and only the fields a download
 * needs.
 */
async function pageLikedTracks(opts) {
    const o = opts || {};
    const pageSize = Number(o.pageSize) || 50;
    const maxPages = Number(o.maxPages) || 60;
    const endpoint = 'https://treblo.com/api/v1/tracks';
    const liked = [];
    let seen = 0;
    let cursor = null;

    for (let page = 0; page < maxPages; page++) {
        const url = endpoint + '?pageSize=' + pageSize + '&liked=true'
            + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
        const res = await fetch(url, { headers: { accept: 'application/json' } });
        if (!res.ok) {
            return { ok: false, reason: 'http_' + res.status, liked, seen, pages: page };
        }
        const j = await res.json();
        const ids = (j.data && j.data.trackIds) || [];
        const ents = (j.entities && j.entities.tracks) || {};
        for (const id of ids) {
            seen++;
            const t = ents[id];
            if (!t || t.favorite !== true) continue;
            liked.push({
                trackId: id,
                title: t.title || '',
                duration: t.duration || 0,
                createdAt: t.createdAt || '',
                status: t.status || '',
                songPath: t.songPath || null,
                projectId: t.projectId || null,
            });
        }
        cursor = j.data && j.data.nextCursor ? j.data.nextCursor : null;
        if (!cursor) break;
    }
    return { ok: true, liked, seen, pages: maxPages };
}

/**
 * The LIKED (heart) tracks of ONE project — "the liked songs on that page".
 *
 * Same endpoint as pageLikedTracks (`GET /api/v1/tracks?pageSize=50
 * &liked=true` — the app's own filter for the favourites, measured
 * 2026-12-13), but narrowed to the project the pasted editor link names:
 * the editor URL is /editor/<projectId>/<trackId>, and each library track
 * carries its own `projectId`.
 *
 * The walk stops at the first missing nextCursor, and returns only the
 * fields a download needs.
 */
async function pageProjectLikedTracks(opts) {
    const o = opts || {};
    const projectId = String(o.projectId || '').toLowerCase();
    const pageSize = Number(o.pageSize) || 50;
    const maxPages = Number(o.maxPages) || 60;
    const endpoint = 'https://treblo.com/api/v1/tracks';
    const liked = [];
    let seen = 0;
    let cursor = null;

    if (!projectId) {
        return { ok: false, reason: 'no_project_id', liked, seen, pages: 0 };
    }

    for (let page = 0; page < maxPages; page++) {
        const url = endpoint + '?pageSize=' + pageSize + '&liked=true'
            + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
        const res = await fetch(url, { headers: { accept: 'application/json' } });
        if (!res.ok) {
            return { ok: false, reason: 'http_' + res.status, liked, seen, pages: page };
        }
        const j = await res.json();
        const ids = (j.data && j.data.trackIds) || [];
        const ents = (j.entities && j.entities.tracks) || {};
        for (const id of ids) {
            seen++;
            const t = ents[id];
            if (!t || t.favorite !== true) continue;
            if (String(t.projectId || '').toLowerCase() !== projectId) continue;
            liked.push({
                trackId: id,
                title: t.title || '',
                duration: t.duration || 0,
                createdAt: t.createdAt || '',
                status: t.status || '',
                projectId: t.projectId || projectId,
            });
        }
        cursor = j.data && j.data.nextCursor ? j.data.nextCursor : null;
        if (!cursor) break;
    }
    return { ok: true, liked, seen, pages: maxPages };
}

// ---------------------------------------------------------------------------
// the expression builder
// ---------------------------------------------------------------------------

/**
 * A page-side function, as the string that evaluates it.
 *
 * The argument values are JSON, so a prompt with a quote in it cannot
 * break the expression.
 */
function expr(fn, ...args) {
    const list = args.map((a) => JSON.stringify(a === undefined ? null : a)).join(', ');
    return `(${fn.toString()})(${list})`;
}

module.exports = {
    expr,
    pageScanTracks,
    pageInFlight,
    pageClickGenerate,
    pageRequestAudioUrl,
    pageConfigureForm,
    pageScrollToBottom,
    pageLikedTracks,
    pageProjectLikedTracks,
};
