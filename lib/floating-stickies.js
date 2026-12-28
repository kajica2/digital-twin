// lib/floating-stickies.js — a floating, resizable stickies window that
// records every interaction as a sticky note.
//
//   <script src="/lib/floating-stickies.js"></script>
//   <floating-stickies></floating-stickies>
//
// Drop it on a page and call `.add(text, kind)` (or let the page's
// interaction logger call it). Each note keeps its time, kind and text;
// the newest is on top; the last MAX_NOTES stay (persisted in
// localStorage, so a reload keeps them).
//
// The window is:
//   - floating   — fixed, draggable by its chrome bar (pointer or arrows)
//   - resizable  — bottom-right grip; clampRect keeps it on screen
//   - macOS-chrome styled, shadow DOM, skin tokens inherited like the
//     floating toolset (no host CSS collisions, re-tints with --primary)
//
// API (element):
//   .add(text, kind?)     append one sticky; returns the note or null
//   .notes                a copy of the current notes (newest first)
//   .clear()              drop every note
//   .open() / .close()    show / hide (close leaves a restore tab)
//   .toggleCollapse()     body folds to the chrome bar
//   .closed               true while the window is closed
//
// Events: 'stickies:add' { text, kind, at }, 'stickies:clear',
//         'stickies:move' { x, y }, 'stickies:resize' { w, h },
//         'stickies:open', 'stickies:close', 'stickies:collapse' { collapsed }.
//
// No build step, no dependencies. Pure helpers are exported for Node tests.

(function () {
    'use strict';

    var HAS_DOM = typeof window !== 'undefined' && typeof document !== 'undefined';

    var STORAGE_LOG = 'dt-floating-stickies-log';
    var STORAGE_RECT = 'dt-floating-stickies-rect';
    var MAX_NOTES = 80;
    var MAX_TEXT = 240;
    var DEFAULT_W = 320;
    var DEFAULT_H = 420;
    var MIN_W = 240;
    var MIN_H = 200;

    // ---- pure helpers (exported for the unit suite) ----------------------

    function two(n) { return n < 10 ? '0' + n : '' + n; }

    function formatStamp(ms) {
        var d = new Date(ms);
        if (isNaN(d.getTime())) return '';
        return two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
    }

    function cleanKind(kind) {
        var k = String(kind == null ? '' : kind).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
        return k || 'interaction';
    }

    /** Build one note from raw input. Empty text -> null (no blank stickies). */
    function makeNote(text, kind, at) {
        var t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
        if (!t) return null;
        if (t.length > MAX_TEXT) t = t.slice(0, MAX_TEXT - 1) + '\u2026';
        var when = (typeof at === 'number' && isFinite(at)) ? at : Date.now();
        return { text: t, kind: cleanKind(kind), at: when, time: formatStamp(when) };
    }

    /** Newest first, capped at `max`. Returns a NEW array (never mutates). */
    function appendNote(notes, note, max) {
        var cap = (typeof max === 'number' && max > 0) ? Math.floor(max) : MAX_NOTES;
        var base = Array.isArray(notes) ? notes.slice() : [];
        if (!note) return base.slice(0, cap);
        return [note].concat(base).slice(0, cap);
    }

    /** Keep a window rect inside the viewport and above the minimums. */
    function clampRect(rect, vw, vh, opts) {
        opts = opts || {};
        var minW = opts.minW || MIN_W;
        var minH = opts.minH || MIN_H;
        var r = rect || {};
        var w = Math.min(vw, Math.max(minW, Math.round(r.w || DEFAULT_W)));
        var h = Math.min(vh, Math.max(minH, Math.round(r.h || DEFAULT_H)));
        var x = Math.min(Math.max(0, Math.round(r.x || 0)), Math.max(0, vw - w));
        var y = Math.min(Math.max(0, Math.round(r.y || 0)), Math.max(0, vh - h));
        return { x: x, y: y, w: w, h: h };
    }

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function renderNote(note) {
        if (!note) return '';
        var kind = escapeHtml(note.kind || 'interaction');
        var time = escapeHtml(note.time || formatStamp(note.at));
        return '<div class="note" data-kind="' + kind + '">' +
            '<div class="note-top"><span class="note-kind">' + kind + '</span>' +
            '<span class="note-time">' + time + '</span></div>' +
            '<div class="note-text">' + escapeHtml(note.text) + '</div></div>';
    }

    function renderNotes(notes) {
        var list = Array.isArray(notes) ? notes : [];
        if (!list.length) {
            return '<div class="empty">No interactions yet — every click lands here as a sticky.</div>';
        }
        return list.map(renderNote).join('');
    }

    // ---- styles (shadow root) --------------------------------------------

    var STYLE = [
        ':host {',
        '  position: fixed;',
        '  right: 24px; bottom: 24px;',
        '  z-index: 950;',
        '  display: block;',
        '  font-family: var(--font-body, var(--sans, system-ui, sans-serif));',
        '  color: var(--text-primary, #14171e);',
        '}',
        ':host([hidden]) { display: none; }',
        '.win {',
        '  width: 320px; height: 420px;',
        '  display: flex; flex-direction: column;',
        '  background: var(--bg-card, #fff);',
        '  border: 1px solid var(--line, #e9e3d6);',
        '  border-radius: var(--radius-lg, 14px);',
        '  box-shadow: var(--shadow-lg, 0 16px 48px rgba(0,0,0,.14));',
        '  overflow: hidden;',
        '  user-select: none;',
        '}',
        '.bar {',
        '  display: flex; align-items: center; gap: 10px;',
        '  padding: 9px 12px;',
        '  background: var(--bg-soft, #f4f0e7);',
        '  border-bottom: 1px solid var(--line, #e9e3d6);',
        '  cursor: grab; flex: 0 0 auto;',
        '}',
        '.bar:active { cursor: grabbing; }',
        '.lights { display: flex; gap: 6px; flex: 0 0 auto; }',
        '.light {',
        '  width: 11px; height: 11px; border-radius: 50%;',
        '  border: none; padding: 0; cursor: pointer;',
        '  font-size: 0; line-height: 0;',
        '}',
        '.light.red { background: #ff5f57; }',
        '.light.yellow { background: #febc2e; }',
        '.light.green { background: #28c840; }',
        '.light:focus-visible { outline: 2px solid var(--accent, #2f6f5e); outline-offset: 2px; }',
        '.bar-title {',
        '  flex: 1 1 auto; min-width: 0;',
        '  font-family: var(--mono, ui-monospace, monospace);',
        '  font-size: 11.5px; letter-spacing: .01em;',
        '  color: var(--text-secondary, #3a4256);',
        '  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;',
        '}',
        '.count {',
        '  flex: 0 0 auto; font-family: var(--mono, ui-monospace, monospace);',
        '  font-size: 10.5px; color: var(--text-tertiary, #7c7a72);',
        '}',
        '.body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 10px; }',
        '.list { display: flex; flex-direction: column; gap: 8px; }',
        '.note {',
        '  background: var(--bg-soft, #f4f0e7);',
        '  border: 1px solid var(--line, #e9e3d6);',
        '  border-left: 4px solid var(--primary, #c97b3f);',
        '  border-radius: 8px;',
        '  padding: 7px 9px 8px;',
        '  box-shadow: 0 1px 0 rgba(0,0,0,.04);',
        '}',
        '.note[data-kind="note"] { border-left-color: var(--accent, #2f6f5e); }',
        '.note[data-kind="interaction"] { border-left-color: var(--primary, #c97b3f); }',
        '.note-top {',
        '  display: flex; justify-content: space-between; gap: 8px;',
        '  font-family: var(--mono, ui-monospace, monospace);',
        '  font-size: 9.5px; letter-spacing: .08em; text-transform: uppercase;',
        '  color: var(--text-tertiary, #7c7a72); margin-bottom: 3px;',
        '}',
        '.note-text { font-size: 12.5px; line-height: 1.45; word-break: break-word; }',
        '.empty {',
        '  padding: 22px 10px; text-align: center;',
        '  font-size: 12.5px; color: var(--text-tertiary, #7c7a72);',
        '}',
        '.composer {',
        '  display: flex; gap: 6px; flex: 0 0 auto;',
        '  padding: 8px 10px;',
        '  border-top: 1px solid var(--line, #e9e3d6);',
        '  background: var(--bg-soft, #f4f0e7);',
        '}',
        '.composer input {',
        '  flex: 1 1 auto; min-width: 0;',
        '  border: 1px solid var(--line, #e9e3d6); border-radius: 8px;',
        '  background: var(--bg-card, #fff); color: var(--text-primary, #14171e);',
        '  font: inherit; font-size: 12.5px; padding: 6px 8px;',
        '}',
        '.composer button {',
        '  flex: 0 0 auto; cursor: pointer;',
        '  border: 1px solid var(--line, #e9e3d6); border-radius: 8px;',
        '  background: var(--bg-card, #fff); color: var(--text-secondary, #3a4256);',
        '  font: inherit; font-size: 11.5px; padding: 6px 10px;',
        '}',
        '.grip {',
        '  position: absolute; right: 3px; bottom: 3px;',
        '  width: 16px; height: 16px; cursor: nwse-resize;',
        '  background: linear-gradient(135deg, transparent 0 50%, var(--line, #e9e3d6) 50% 56%, transparent 56% 70%, var(--line, #e9e3d6) 70% 76%, transparent 76%);',
        '}',
        ':host([collapsed]) .body, :host([collapsed]) .composer { display: none; }',
        ':host([collapsed]) .win { height: auto; }',
        ':host([closed]) .win { display: none; }',
        '.restore {',
        '  position: fixed; right: 24px; bottom: 24px; z-index: 950;',
        '  font-family: var(--mono, ui-monospace, monospace); font-size: 11px;',
        '  letter-spacing: .06em; padding: 8px 13px;',
        '  border-radius: var(--radius-pill, 999px);',
        '  border: 1px solid var(--line, #e9e3d6); background: var(--bg-card, #fff);',
        '  color: var(--text-secondary, #3a4256); cursor: pointer;',
        '  box-shadow: var(--shadow-lg, 0 16px 48px rgba(0,0,0,.12));',
        '}',
        '.restore[hidden] { display: none; }',
        '@media (prefers-reduced-motion: reduce) { .bar { cursor: default; } }'
    ].join('\n');

    // ---- the element ------------------------------------------------------

    if (HAS_DOM) {

    function FloatingStickies() {
        return Reflect.construct(HTMLElement, [], FloatingStickies);
    }
    FloatingStickies.prototype = Object.create(HTMLElement.prototype);
    FloatingStickies.prototype.constructor = FloatingStickies;
    Object.setPrototypeOf(FloatingStickies, HTMLElement);

    FloatingStickies.prototype.connectedCallback = function () {
        if (this._mounted) return;
        this._mounted = true;

        var root = this.attachShadow({ mode: 'open' });
        var style = document.createElement('style');
        style.textContent = STYLE;
        root.appendChild(style);

        this._win = document.createElement('div');
        this._win.className = 'win';
        this._win.setAttribute('role', 'region');
        this._win.setAttribute('aria-label', 'Stickies — every interaction');
        root.appendChild(this._win);

        this._restore = document.createElement('button');
        this._restore.className = 'restore';
        this._restore.type = 'button';
        this._restore.textContent = 'stickies';
        this._restore.setAttribute('aria-label', 'Restore the stickies window');
        this._restore.hidden = true;
        this._restore.addEventListener('click', this.open.bind(this));
        root.appendChild(this._restore);

        this._notes = loadNotes(this);
        this._closed = false;
        this._collapsed = false;

        this._win.innerHTML =
            '<div class="bar" data-bar tabindex="0" role="toolbar" aria-label="Stickies window controls">' +
              '<div class="lights">' +
                '<button type="button" class="light red" data-act="close" aria-label="Close stickies"></button>' +
                '<button type="button" class="light yellow" data-act="collapse" aria-label="Collapse stickies"></button>' +
              '</div>' +
              '<div class="bar-title">stickies — every interaction</div>' +
              '<span class="count" data-count>0</span>' +
            '</div>' +
            '<div class="body" data-body><div class="list" data-list></div></div>' +
            '<form class="composer" data-form>' +
              '<input type="text" data-input placeholder="Pin a sticky — press enter" aria-label="Pin a sticky note" autocomplete="off" maxlength="200" />' +
              '<button type="submit">pin</button>' +
            '</form>' +
            '<div class="grip" data-grip aria-hidden="true"></div>';

        this._bar = this._win.querySelector('[data-bar]');
        this._list = this._win.querySelector('[data-list]');
        this._count = this._win.querySelector('[data-count]');
        this._form = this._win.querySelector('[data-form]');
        this._input = this._win.querySelector('[data-input]');
        this._grip = this._win.querySelector('[data-grip]');
        this._win.style.position = 'relative';

        var self = this;
        this._win.addEventListener('click', function (ev) {
            var btn = ev.target.closest && ev.target.closest('[data-act]');
            if (!btn) return;
            var act = btn.getAttribute('data-act');
            if (act === 'close') self.close();
            else if (act === 'collapse') self.toggleCollapse();
        });

        this._form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var note = self.add(self._input.value, 'note');
            if (note) self._input.value = '';
            self._input.focus();
        });

        this._bar.addEventListener('pointerdown', function (ev) {
            if (ev.target.closest && ev.target.closest('[data-act]')) return;
            self._startDrag(ev);
        });
        this._bar.addEventListener('keydown', function (ev) {
            var step = ev.shiftKey ? 24 : 8;
            var dx = 0, dy = 0;
            if (ev.key === 'ArrowLeft') dx = -step;
            else if (ev.key === 'ArrowRight') dx = step;
            else if (ev.key === 'ArrowUp') dy = -step;
            else if (ev.key === 'ArrowDown') dy = step;
            else return;
            ev.preventDefault();
            var r = self._win.getBoundingClientRect();
            self._setPosition(r.left + dx, r.top + dy);
        });
        this._grip.addEventListener('pointerdown', function (ev) {
            self._startResize(ev);
        });

        this._restoreRect();
        this.render();

        this._onResize = function () { self._clampToViewport(); };
        window.addEventListener('resize', this._onResize);
    };

    FloatingStickies.prototype.disconnectedCallback = function () {
        if (this._onResize) window.removeEventListener('resize', this._onResize);
    };

    // ---- notes -------------------------------------------------------------

    FloatingStickies.prototype.add = function (text, kind) {
        var note = makeNote(text, kind || 'interaction', Date.now());
        if (!note) return null;
        this._notes = appendNote(this._notes, note, MAX_NOTES);
        saveNotes(this, this._notes);
        this.render();
        this.dispatchEvent(new CustomEvent('stickies:add', { detail: note }));
        return note;
    };

    FloatingStickies.prototype.clear = function () {
        this._notes = [];
        saveNotes(this, this._notes);
        this.render();
        this.dispatchEvent(new CustomEvent('stickies:clear'));
        return this;
    };

    Object.defineProperty(FloatingStickies.prototype, 'notes', {
        get: function () { return (this._notes || []).slice(); }
    });

    FloatingStickies.prototype.render = function () {
        if (!this._mounted || !this._list) return;
        this._list.innerHTML = renderNotes(this._notes);
        this._list.parentNode.scrollTop = 0;
        this._count.textContent = String((this._notes || []).length);
    };

    // ---- window state ------------------------------------------------------

    FloatingStickies.prototype.open = function () {
        this._closed = false;
        this.removeAttribute('closed');
        this.removeAttribute('hidden');
        this.style.display = '';
        if (this._restore) this._restore.hidden = true;
        this.dispatchEvent(new CustomEvent('stickies:open'));
        return this;
    };

    FloatingStickies.prototype.close = function () {
        this._closed = true;
        this.setAttribute('closed', '');
        if (this._restore) this._restore.hidden = false;
        this.dispatchEvent(new CustomEvent('stickies:close'));
        return this;
    };

    Object.defineProperty(FloatingStickies.prototype, 'closed', {
        get: function () { return this._closed === true; }
    });

    FloatingStickies.prototype.toggleCollapse = function () {
        this._collapsed = !this._collapsed;
        if (this._collapsed) this.setAttribute('collapsed', '');
        else this.removeAttribute('collapsed');
        this.dispatchEvent(new CustomEvent('stickies:collapse', { detail: { collapsed: this._collapsed } }));
        return this;
    };

    // ---- drag + resize -------------------------------------------------------

    FloatingStickies.prototype._startDrag = function (ev) {
        var self = this;
        var rect = this._win.getBoundingClientRect();
        var dx = ev.clientX - rect.left;
        var dy = ev.clientY - rect.top;
        var moved = false;
        function move(e) {
            moved = true;
            self._setPosition(e.clientX - dx, e.clientY - dy);
        }
        function up() {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            if (moved) {
                var r = self._win.getBoundingClientRect();
                self._saveRect(r.left, r.top, r.width, r.height);
                self.dispatchEvent(new CustomEvent('stickies:move', {
                    detail: { x: Math.round(r.left), y: Math.round(r.top) }
                }));
            }
        }
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        ev.preventDefault();
    };

    FloatingStickies.prototype._startResize = function (ev) {
        var self = this;
        var rect = this._win.getBoundingClientRect();
        var startX = ev.clientX, startY = ev.clientY;
        var startW = rect.width, startH = rect.height;
        var moved = false;
        function move(e) {
            moved = true;
            var next = clampRect(
                { x: rect.left, y: rect.top, w: startW + (e.clientX - startX), h: startH + (e.clientY - startY) },
                window.innerWidth, window.innerHeight, { minW: MIN_W, minH: MIN_H });
            self._win.style.width = next.w + 'px';
            self._win.style.height = next.h + 'px';
            self._win.style.left = next.x + 'px';
            self._win.style.top = next.y + 'px';
            self._win.style.right = 'auto';
            self._win.style.bottom = 'auto';
        }
        function up() {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            if (moved) {
                var r = self._win.getBoundingClientRect();
                self._saveRect(r.left, r.top, r.width, r.height);
                self.dispatchEvent(new CustomEvent('stickies:resize', {
                    detail: { w: Math.round(r.width), h: Math.round(r.height) }
                }));
            }
        }
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        ev.preventDefault();
    };

    FloatingStickies.prototype._setPosition = function (x, y) {
        var r = this._win.getBoundingClientRect();
        var next = clampRect({ x: x, y: y, w: r.width, h: r.height },
            window.innerWidth, window.innerHeight, { minW: MIN_W, minH: MIN_H });
        this.style.left = next.x + 'px';
        this.style.top = next.y + 'px';
        this.style.right = 'auto';
        this.style.bottom = 'auto';
    };

    FloatingStickies.prototype._clampToViewport = function () {
        if (!this._win || !this._win.style.left) return;
        var r = this._win.getBoundingClientRect();
        var next = clampRect({ x: r.left, y: r.top, w: r.width, h: r.height },
            window.innerWidth, window.innerHeight, { minW: MIN_W, minH: MIN_H });
        this._win.style.width = next.w + 'px';
        this._win.style.height = next.h + 'px';
        this._setPosition(next.x, next.y);
    };

    FloatingStickies.prototype._saveRect = function (x, y, w, h) {
        try {
            localStorage.setItem(STORAGE_RECT, JSON.stringify({
                x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h),
                collapsed: this._collapsed
            }));
        } catch (e) { /* storage may be unavailable — the panel still works */ }
    };

    FloatingStickies.prototype._restoreRect = function () {
        var raw = null;
        try { raw = localStorage.getItem(STORAGE_RECT); } catch (e) { raw = null; }
        if (!raw) return;
        var saved;
        try { saved = JSON.parse(raw); } catch (e) { return; }
        if (!saved || typeof saved !== 'object') return;
        if (saved.collapsed) { this._collapsed = true; this.setAttribute('collapsed', ''); }
        var next = clampRect(saved, window.innerWidth, window.innerHeight, { minW: MIN_W, minH: MIN_H });
        this.style.left = next.x + 'px';
        this.style.top = next.y + 'px';
        this.style.right = 'auto';
        this.style.bottom = 'auto';
        this._win.style.width = next.w + 'px';
        this._win.style.height = next.h + 'px';
        this._win.style.position = 'relative';
    };

    // ---- persistence helpers ------------------------------------------------

    function loadNotes(el) {
        var raw = null;
        try { raw = localStorage.getItem(STORAGE_LOG); } catch (e) { raw = null; }
        if (!raw) return [];
        var arr;
        try { arr = JSON.parse(raw); } catch (e) { return []; }
        if (!Array.isArray(arr)) return [];
        var out = [];
        for (var i = 0; i < arr.length && out.length < MAX_NOTES; i++) {
            var n = arr[i];
            if (!n || typeof n !== 'object' || typeof n.text !== 'string') continue;
            if (!n.text.trim()) continue;
            out.push({
                text: String(n.text).slice(0, MAX_TEXT),
                kind: cleanKind(n.kind),
                at: typeof n.at === 'number' ? n.at : Date.now(),
                time: typeof n.time === 'string' && n.time ? n.time : formatStamp(typeof n.at === 'number' ? n.at : Date.now())
            });
        }
        return out;
    }

    function saveNotes(el, notes) {
        try { localStorage.setItem(STORAGE_LOG, JSON.stringify((notes || []).slice(0, MAX_NOTES))); } catch (e) { /* ignore */ }
    }

    if (window.customElements && !window.customElements.get('floating-stickies')) {
        window.customElements.define('floating-stickies', FloatingStickies);
    }

    } // end HAS_DOM

    // Node export for the unit suite — the pure helpers only.
    if (typeof module === 'object' && module.exports) {
        module.exports = {
            MAX_NOTES: MAX_NOTES,
            MAX_TEXT: MAX_TEXT,
            formatStamp: formatStamp,
            cleanKind: cleanKind,
            makeNote: makeNote,
            appendNote: appendNote,
            clampRect: clampRect,
            escapeHtml: escapeHtml,
            renderNote: renderNote,
            renderNotes: renderNotes
        };
    }
})();
