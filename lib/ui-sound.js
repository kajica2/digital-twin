/* ui-sound.js — Twin UI sound: interaction blips + a tone that follows the sweep.
 *
 * Drop it into any tool page:  <script src="../lib/ui-sound.js"></script>
 *
 * What it does on its own (no wiring needed):
 *   - lazy AudioContext, unlocked by the first pointerdown / keydown (browser autoplay rule)
 *   - every <input type="range"> input  → a short blip at the slider's normalised value (0..1)
 *     and, while you drag, a continuous tone that SWEEPS with the slider (fades ~0.5 s after)
 *   - checkboxes → a soft click; buttons / chips / pads / links (.btn, .tool …) → a click blip
 *   - waveform: sine · triangle · square (selectable), volume, on/off — all remembered
 *     in localStorage (twin-sound, twin-sound-wave, twin-sound-vol)
 *   - mounts a small floating bar bottom-right unless a page mounts it itself (TwinSound.mount)
 *     or opts out with <html data-twin-sound="off">
 *
 * Public API (window.TwinSound):
 *   TwinSound.blip(v, {dur, wave, gain})      one note, v = 0..1 → 98 Hz … 784 Hz (G2 … G5)
 *   TwinSound.chirp(v0, v1, dur, wave)        glide between two values
 *   TwinSound.follow(v)                       set the sweeping tone explicitly (null = silent)
 *   TwinSound.setFollow(fn)                   a getter returning 0..1 (e.g. the evolver's live value)
 *   TwinSound.mount(el)                       render the control bar (on/off · wave · volume) into el
 *   TwinSound.state()                         {on, wave, vol, freq, blips, hasCtx, following}
 */
(function () {
    'use strict';
    if (window.TwinSound) return;

    var WAVES = ['sine', 'triangle', 'square'];
    var K_ON = 'twin-sound', K_WAVE = 'twin-sound-wave', K_VOL = 'twin-sound-vol';

    function load(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
    function store(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
    function clamp01(v) { v = Number(v); return !isFinite(v) ? 0 : Math.max(0, Math.min(1, v)); }
    function hz(v) { return 98 * Math.pow(2, 3 * clamp01(v)); }       // G2 … G5

    var S = {
        enabled: load(K_ON, '1') !== '0',
        wave: WAVES.indexOf(load(K_WAVE, 'sine')) >= 0 ? load(K_WAVE, 'sine') : 'sine',
        vol: clamp01(parseFloat(load(K_VOL, '0.4'))),
        ctx: null, master: null, osc: null, oscGain: null,
        freq: 0, blips: 0, log: [],
        followVal: null, dragUntil: 0, getter: null,
        mounted: false,
    };
    if (!parseFloat(load(K_VOL, '0.4'))) S.vol = 0.4;

    function dbg(o) { o.at = Date.now(); S.log.push(o); if (S.log.length > 80) S.log.shift(); }

    // ---------------------------------------------------------------- audio graph (lazy)
    function ensure() {
        if (S.ctx) {
            if (S.ctx.state === 'suspended') { try { S.ctx.resume(); } catch (e) {} }
            return S.ctx;
        }
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        try {
            var ctx = new Ctx();
            var master = ctx.createGain();
            master.gain.value = S.vol * 0.5;
            master.connect(ctx.destination);
            var osc = ctx.createOscillator();
            osc.type = S.wave;
            osc.frequency.value = 220;
            var g = ctx.createGain();
            g.gain.value = 0.0001;
            osc.connect(g); g.connect(master); osc.start();
            S.ctx = ctx; S.master = master; S.osc = osc; S.oscGain = g;
        } catch (e) { S.ctx = null; }
        return S.ctx;
    }

    function blip(v, o) {
        o = o || {};
        var f = hz(v), w = (o.wave && WAVES.indexOf(o.wave) >= 0) ? o.wave : S.wave;
        var d = o.dur || 0.07, amp = (o.gain == null ? 0.22 : o.gain) * S.vol;
        S.blips += 1; dbg({ k: 'blip', hz: Math.round(f), wave: w, dur: d });
        if (!S.enabled || !S.ctx) return;
        try {
            var ctx = S.ctx, t = ctx.currentTime;
            var osc = ctx.createOscillator(); osc.type = w; osc.frequency.value = f;
            var g = ctx.createGain();
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp), t + 0.008);
            g.gain.exponentialRampToValueAtTime(0.0001, t + d);
            osc.connect(g); g.connect(S.master);
            osc.start(t); osc.stop(t + d + 0.03);
        } catch (e) {}
    }

    function chirp(v0, v1, dur, wave) {
        dur = dur || 0.18;
        var w = (wave && WAVES.indexOf(wave) >= 0) ? wave : S.wave;
        var f0 = hz(v0), f1 = hz(v1);
        S.blips += 1; dbg({ k: 'chirp', from: Math.round(f0), to: Math.round(f1), wave: w, dur: dur });
        if (!S.enabled || !S.ctx) return;
        try {
            var ctx = S.ctx, t = ctx.currentTime;
            var osc = ctx.createOscillator(); osc.type = w;
            osc.frequency.setValueAtTime(f0, t);
            osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
            var g = ctx.createGain();
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.22 * S.vol), t + 0.012);
            g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
            osc.connect(g); g.connect(S.master);
            osc.start(t); osc.stop(t + dur + 0.03);
        } catch (e) {}
    }

    // ---------------------------------------------------------------- the sweeping tone
    function follow(v) { S.followVal = v == null ? null : clamp01(v); S.dragUntil = 0; }
    function setFollow(fn) { S.getter = typeof fn === 'function' ? fn : null; }
    function current() {
        var now = Date.now();
        if (S.followVal !== null) {
            if (S.dragUntil && now > S.dragUntil) { S.followVal = null; S.dragUntil = 0; }
            else return S.followVal;
        }
        if (S.getter) {
            try {
                var v = S.getter();
                if (v !== null && v !== undefined && isFinite(Number(v))) return clamp01(v);
            } catch (e) {}
        }
        return null;
    }
    function tick() {
        var v = current();
        if (v !== null && S.enabled) {
            S.freq = hz(v);
            if (S.osc && S.ctx) {
                var t = S.ctx.currentTime;
                if (S.osc.type !== S.wave) S.osc.type = S.wave;
                S.osc.frequency.setTargetAtTime(S.freq, t, 0.03);
                S.oscGain.gain.setTargetAtTime(0.12, t, 0.06);
            }
        } else if (S.oscGain && S.ctx) {
            S.oscGain.gain.setTargetAtTime(0.0001, S.ctx.currentTime, 0.08);
        }
        setTimeout(tick, 90);
    }

    // ---------------------------------------------------------------- auto interaction hooks
    function num(el) {
        var min = parseFloat(el.min), max = parseFloat(el.max), val = parseFloat(el.value);
        if (!isFinite(min)) min = 0;
        if (!isFinite(max) || max <= min) max = min + 1;
        if (!isFinite(val)) val = min;
        return clamp01((val - min) / (max - min));
    }
    window.addEventListener('pointerdown', function () { if (S.enabled) ensure(); }, { capture: true, passive: true });
    window.addEventListener('keydown', function () { if (S.enabled) ensure(); }, { capture: true, passive: true });
    document.addEventListener('input', function (e) {
        var el = e.target;
        if (!el || el.type !== 'range') return;
        var v = num(el);
        blip(v, { dur: 0.06 });
        S.followVal = v; S.dragUntil = Date.now() + 550;      // sweep while you drag, fade after
    }, true);
    document.addEventListener('change', function (e) {
        var el = e.target;
        if (el && el.type === 'checkbox') blip(el.checked ? 0.72 : 0.32, { dur: 0.05 });
    }, true);
    document.addEventListener('click', function (e) {
        var t = e.target && e.target.closest ? e.target.closest('button, [role="button"], .btn, .chip, .pad, a.tool, a.btn, summary') : null;
        if (!t) return;
        if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'OPTION') return;
        blip(0.5, { dur: 0.045, gain: 0.16 });
    }, true);

    // ---------------------------------------------------------------- control bar (on/off · wave · volume)
    var CSS = '.tws{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font:11px ui-monospace,Menlo,monospace;}' +
        '.tws button,.tws select{font:11px ui-monospace,Menlo,monospace;padding:6px 9px;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit;opacity:.85;cursor:pointer}' +
        '.tws button[aria-pressed="false"]{opacity:.45}' +
        '.tws input[type=range]{width:74px;height:3px;accent-color:currentColor;vertical-align:middle}' +
        '.tws-float{position:fixed;right:10px;bottom:calc(10px + env(safe-area-inset-bottom,0px));z-index:60;padding:6px 8px;border-radius:12px;background:var(--bg-card,#fff);color:var(--text-secondary,#333);border:1px solid var(--line,#ccc);box-shadow:0 2px 10px rgba(0,0,0,.12);opacity:.9}';

    function addCSS() { if (document.getElementById('tws-css')) return; var st = document.createElement('style'); st.id = 'tws-css'; st.textContent = CSS; document.head.appendChild(st); }

    function buildBar() {
        addCSS();
        var bar = document.createElement('div');
        bar.className = 'tws';
        var btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'tws-btn'; btn.setAttribute('aria-pressed', S.enabled ? 'true' : 'false');
        btn.textContent = S.enabled ? '🔊 on' : '🔇 off';
        btn.title = 'Twin sound on/off';
        btn.addEventListener('click', function () {
            S.enabled = !S.enabled; store(K_ON, S.enabled ? '1' : '0');
            btn.setAttribute('aria-pressed', S.enabled ? 'true' : 'false');
            btn.textContent = S.enabled ? '🔊 on' : '🔇 off';
            if (S.enabled) { ensure(); blip(0.5, { dur: 0.06 }); }
            else if (S.ctx && S.oscGain) { S.oscGain.gain.setTargetAtTime(0.0001, S.ctx.currentTime, 0.05); }
        });
        var wave = document.createElement('select');
        wave.className = 'tws-wave'; wave.setAttribute('aria-label', 'Waveform');
        WAVES.forEach(function (w) { var o = document.createElement('option'); o.value = w; o.textContent = w; wave.appendChild(o); });
        wave.value = S.wave;
        wave.addEventListener('change', function () {
            S.wave = WAVES.indexOf(wave.value) >= 0 ? wave.value : 'sine'; store(K_WAVE, S.wave);
            if (S.osc) S.osc.type = S.wave;
            blip(0.5, { dur: 0.09, wave: S.wave });
        });
        var vol = document.createElement('input');
        vol.type = 'range'; vol.min = '0'; vol.max = '100'; vol.value = String(Math.round(S.vol * 100));
        vol.className = 'tws-vol'; vol.setAttribute('aria-label', 'Volume');
        vol.addEventListener('input', function () {
            S.vol = clamp01(parseFloat(vol.value) / 100); store(K_VOL, String(S.vol));
            if (S.master && S.ctx) S.master.gain.setTargetAtTime(S.vol * 0.5, S.ctx.currentTime, 0.03);
        });
        bar.appendChild(btn); bar.appendChild(wave); bar.appendChild(vol);
        return bar;
    }

    function mount(el) {
        var host = typeof el === 'string' ? document.querySelector(el) : el;
        if (!host) return null;
        S.mounted = true;
        host.appendChild(buildBar());
        return host;
    }

    function autoFloat() {
        if (S.mounted) return;
        if (document.documentElement && document.documentElement.getAttribute('data-twin-sound') === 'off') return;
        if (document.querySelector('.tws-float')) return;
        addCSS();
        var d = document.createElement('div');
        d.className = 'tws-float';
        d.appendChild(buildBar());
        document.body.appendChild(d);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(autoFloat, 0); });
    else setTimeout(autoFloat, 0);

    window.TwinSound = {
        waves: WAVES.slice(),
        blip: blip,
        chirp: chirp,
        follow: follow,
        setFollow: setFollow,
        mount: mount,
        state: function () {
            return { on: S.enabled, wave: S.wave, vol: S.vol, freq: Math.round(S.freq), blips: S.blips,
                     hasCtx: !!S.ctx, following: current(), log: S.log.slice(-12) };
        },
    };

    setTimeout(tick, 90);
})();
