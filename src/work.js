/* Work page demos. Each one starts when it scrolls into view and pauses when it leaves. */
(function () {
    'use strict';
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var GREEN = '#22c55e';

    function onView(el, enter, leave) {
        new IntersectionObserver(function (entries) {
            entries.forEach(function (e) { e.isIntersecting ? enter() : (leave && leave()); });
        }, { threshold: 0.2 }).observe(el);
    }
    function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    function rand(a, b) { return a + Math.random() * (b - a); }
    function fitCanvas(c) {
        var dpr = window.devicePixelRatio || 1, r = c.getBoundingClientRect();
        c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
        var ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return { ctx: ctx, w: r.width, h: r.height };
    }
    function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
    /* Async loops that pause off-screen and resume when the element comes back. */
    function loopWhenVisible(root, run) {
        var state = { active: false, busy: false };
        onView(root, function () {
            state.active = true;
            if (!state.busy) { state.busy = true; run(state).then(function () { state.busy = false; }); }
        }, function () { state.active = false; });
    }

    /* ---------- 01 VISION: three scenes, three techniques ---------- */
    var LITE = window.Vision && window.Vision.lite;
    var SCENES = [
        { label: 'Airport', src: '/media/airport.mp4', mode: 'detect', only: 'airplane', tiles: { y: 0.4, h: 0.42, n: LITE ? 3 : 4 },
          tech: 'object detection · SSD MobileNet v2, trained on COCO · the runway band is scanned in ' + (LITE ? 3 : 4) + ' tiles' },
        { label: 'Packing line', src: '/media/boxes.mp4', mode: 'count',
          tech: 'background subtraction + tracking · learns the empty line, then counts what crosses it · no neural network',
          counter: { learn: 1.8, top: 0.1, minArea: 0.03, boxW: 0.52, line: 0.62 } },
        { label: 'City square', src: '/media/plaza.mp4', mode: 'street', grid: LITE ? { rows: 1, cols: 3, y0: 0.1, y1: 0.9 } : { rows: 2, cols: 4, y0: 0.1, y1: 0.9 },
          tech: 'object detection + tracking · SSD MobileNet v2 · the frame is scanned in ' + (LITE ? 3 : 8) + ' tiles to catch small people' }
    ];
    /* Keeps an identity for each detected object across frames, with its recent path and whether it moves.
       Movement is measured against the frame, with hysteresis so the state does not flicker. */
    function Tracker(fw, thr) { this.tracks = []; this.next = 0; this.fw = fw; this.thr = thr === 0 ? 0 : (thr || 0.008); }
    Tracker.prototype.update = function (preds, now) {
        var tracks = this.tracks, used = {}, self = this;
        preds.forEach(function (d) {
            var b = d.bbox, cx = b[0] + b[2] / 2, cy = b[1] + b[3] / 2, best = null, bd = Infinity, kind = group(d.class);
            tracks.forEach(function (t) {
                if (used[t.id] || t.kind !== kind) return;
                var dd = Math.hypot(t.cx - cx, t.cy - cy);
                if (dd < Math.max(b[2], b[3], t.w) * 0.7 && dd < bd) { bd = dd; best = t; }
            });
            if (!best) { best = { id: self.next++, first: now, hist: [], trail: [], moving: false, since: now, kind: kind }; tracks.push(best); }
            used[best.id] = 1;
            best.cls = d.class; best.cx = cx; best.cy = cy; best.w = b[2]; best.bbox = b; best.seen = now;
            best.hist.push([now, cx, cy]); while (best.hist.length && now - best.hist[0][0] > 3000) best.hist.shift();
            var tl = best.trail[best.trail.length - 1];
            if (tl && Math.hypot(tl[0] - cx, tl[1] - (cy + b[3] / 2)) > b[3] * 0.6) best.trail = [];   /* big jump: start a fresh trail */
            best.trail.push([cx, cy + b[3] / 2]); if (best.trail.length > 45) best.trail.shift();
            /* compare the average position at the start and the end of the window, to ignore box jitter */
            var h = best.hist, k3 = Math.max(1, Math.floor(h.length / 3));
            function avg(from) { var x = 0, y = 0; for (var q = from; q < from + k3; q++) { x += h[q][1]; y += h[q][2]; } return [x / k3, y / k3]; }
            var a0 = avg(0), a1 = avg(h.length - k3);
            var says = h.length > 1 && h[h.length - 1][0] - h[0][0] > 1200 && Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) > self.fw * self.thr;
            if (self.thr && says !== best.moving) { if (!best.flip) best.flip = now; if (now - best.flip > 1000) { best.moving = says; best.flip = 0; best.since = now; } }
            else best.flip = 0;
        });
        this.tracks = tracks.filter(function (t) { return now - t.seen < 2500; });
        return this.tracks.filter(function (t) { return used[t.id]; });
    };
    /* Is a plane really moving? Compare the pixels inside its box with the same spot ~0.8 s earlier.
       Taxiing planes change 5–25% of their pixels, parked ones under 3%, even when the box barely shifts. */
    function MotionProbe() {
        this.W = 240; this.H = 135; this.c = document.createElement('canvas'); this.c.width = this.W; this.c.height = this.H;
        this.x = this.c.getContext('2d', { willReadFrequently: true }); this.buf = []; this.lastT = -1;
    }
    MotionProbe.prototype.update = function (video, tracks, vw) {
        var W = this.W, H = this.H, t = video.currentTime;
        if (t < this.lastT) this.buf = [];                        /* the clip looped */
        if (t === this.lastT) return; this.lastT = t;
        this.x.drawImage(video, 0, 0, W, H);
        var d = this.x.getImageData(0, 0, W, H).data, g = new Float32Array(W * H);
        for (var i = 0; i < W * H; i++) g[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
        this.buf.push({ t: t, g: g });
        var old = null;
        while (this.buf.length > 1 && t - this.buf[1].t >= 0.8) this.buf.shift();
        if (t - this.buf[0].t >= 0.6) old = this.buf[0].g;
        if (!old) return;
        var gn = 0, gh = 0, y, x;
        for (y = Math.round(H * 0.5); y < Math.round(H * 0.78); y += 2) for (x = 0; x < W; x += 2) { gn++; if (Math.abs(old[y * W + x] - g[y * W + x]) > 18) gh++; }
        var shake = gh / gn;
        if (shake > 0.08) return;                                  /* camera cut or shake: keep the last verdict */
        var S = W / vw;
        tracks.forEach(function (tr) {
            var b = tr.bbox, x0 = Math.max(0, Math.round(b[0] * S)), x1 = Math.min(W, Math.round((b[0] + b[2]) * S));
            var y0 = Math.max(0, Math.round(b[1] * S)), y1 = Math.min(H, Math.round((b[1] + b[3]) * S)), n = 0, h = 0;
            for (y = y0; y < y1; y++) for (x = x0; x < x1; x++) { n++; if (Math.abs(old[y * W + x] - g[y * W + x]) > 18) h++; }
            if (!n) return;
            var f = h / n - Math.max(0, shake - 0.03);
            tr.motion = tr.motion == null ? f : tr.motion * 0.6 + f * 0.4;
            var was = tr.moving;
            if (!tr.moving && tr.motion > 0.05) tr.moving = true;
            else if (tr.moving && tr.motion < 0.03) tr.moving = false;
            if (was !== tr.moving) tr.since = performance.now();
        });
    };

    function group(c) { return c === 'person' ? 'person' : (c === 'bicycle' || c === 'motorcycle') ? 'bike' : 'vehicle'; }
    function tag(id) { return String.fromCharCode(65 + (id % 26)); }
    /* Made-up schedule: the notes show how a language model turns detections + schedule into plain words. */
    var SCHED = [
        { stand: '12', dep: '14:05', late: 0 }, { stand: '7', dep: '14:20', late: 15 }, { stand: '3', dep: '14:10', late: 0 },
        { stand: '9', dep: '14:35', late: 0 }, { stand: '15', dep: '14:15', late: 25 }, { stand: '4', dep: '14:50', late: 0 }
    ];
    function note(t, now) {
        var s = SCHED[t.id % SCHED.length], n = tag(t.id), secs = Math.round((now - t.since) / 1000);
        if (t.moving) return '<b>' + n + '</b> is moving' + (s.late ? '. Its departure was due at ' + s.dep + ', so it is leaving about <span class="late">' + s.late + ' min late</span>.' : ', in line with its ' + s.dep + ' departure: <span class="ok">on time</span>.');
        if (secs > 8 && s.late) return '<b>' + n + '</b> has been still for ' + secs + ' s and was due out at ' + s.dep + ': expect a <span class="late">delay of about ' + s.late + ' min</span>.';
        return '<b>' + n + '</b> is standing still. Next departure ' + s.dep + ', <span class="ok">on schedule</span>.';
    }

    function vision(root) {
        var V = window.Vision;
        var video = root.querySelector('video'), canvas = root.querySelector('canvas');
        var status = root.querySelector('.hud-status'), fpsEl = root.querySelector('.hud-fps');
        var tabs = root.querySelector('.vision-tabs'), big = root.querySelector('.vision-big');
        var tech = root.querySelector('.vi-tech'), out = root.querySelector('.vi-out');
        var probe = null, opsStart = 0, ops = root.querySelector('.ops'), opsBody = root.querySelector('.ops-body'), tracker = null, lastNote = 0, live = [];
        var scene = null, model = null, counter = null, running = false, frames = 0, lastT = 0, token = 0, busy = false;

        /* Start downloading both models before the visitor reaches the demo. */
        new IntersectionObserver(function (e, obs) {
            if (!e[0].isIntersecting) return; obs.disconnect();
            V.coco().catch(function () {});
        }, { rootMargin: '900px 0px' }).observe(root);

        SCENES.forEach(function (s, i) {
            var b = el('button', null, s.label); b.type = 'button'; b.setAttribute('role', 'tab');
            b.addEventListener('click', function () { select(i); });
            tabs.appendChild(b);
        });

        function select(i) {
            var my = ++token;
            scene = SCENES[i]; model = null; counter = null; big.textContent = ''; out.textContent = '';
            tracker = null; lastNote = 0; opsStart = performance.now(); opsBody.innerHTML = '<p class="wait">Reading the detections and the flight schedule…</p>'; ops.style.display = scene.mode === 'detect' ? '' : 'none';
            [].forEach.call(tabs.children, function (b, j) { b.classList.toggle('on', i === j); });
            tech.textContent = scene.tech;
            root.classList.remove('ready');
            var c = canvas.getContext('2d'); c.clearRect(0, 0, canvas.width, canvas.height);
            video.src = scene.src; video.load();
            if (running) video.play().catch(function () {});
            status.textContent = scene.mode === 'count' ? 'live · in your browser' : 'loading model…';
            var p = (scene.mode === 'detect' || scene.mode === 'street') ? V.coco() : Promise.resolve('counter');
            p.then(function (m) {
                if (my !== token) return;
                if (m === 'counter') counter = new V.BoxCounter(scene.counter); else model = m;
                root.classList.add('ready'); status.textContent = 'live · in your browser';
            }).catch(function () { if (my === token) status.textContent = 'model unavailable · video only'; });
        }

        function tick() {
            if (!running) return;
            if (busy || video.readyState < 2 || video.paused || !(model || counter)) { requestAnimationFrame(tick); return; }
            busy = true;
            var vw = video.videoWidth, vh = video.videoHeight, mode = scene.mode;
            Promise.resolve().then(function () {
                if (mode === 'detect' && model) return V.detectTiled(model, video, vw, vh, 0.3, scene.tiles).then(function (preds) {
                    if (scene.only) preds = preds.filter(function (p) { return p.class === scene.only; });
                    var now = performance.now(), m = V.fit(canvas, vw, vh);
                    if (!tracker) { tracker = new Tracker(vw, 0); probe = new MotionProbe(); }
                    live = tracker.update(preds, now);
                    probe.update(video, live, vw);
                    var narrow = m.w < 520;   /* small screens: just the letter, the colour says moving (green) or still (grey) */
                    live.forEach(function (t) { var b = t.bbox; V.box(m, b[0], b[1], b[2], b[3], tag(t.id) + (narrow ? '' : t.moving ? ' · moving' : ' · still'), narrow && !t.moving ? '#cbd5e1' : undefined); });
                    var n = live.length;
                    big.innerHTML = '<b>' + n + '</b><span>airplane' + (n === 1 ? '' : 's') + ' in view</span>';
                    out.innerHTML = '<b>' + live.filter(function (t) { return t.moving; }).length + '</b> moving · <b style="color:#cbd5e1">' + live.filter(function (t) { return !t.moving; }).length + '</b> still';
                    if ((lastNote === 0 ? now - opsStart > 1500 : now - lastNote > 5000) && live.length) {
                        lastNote = now;
                        var pick = live.slice().sort(function (a, b) { return (b.moving - a.moving) || (b.w - a.w); }).slice(0, 3);
                        opsBody.innerHTML = pick.map(function (t) { return '<p>' + note(t, now) + '</p>'; }).join('');
                        opsBody.classList.remove('fresh'); void opsBody.offsetWidth; opsBody.classList.add('fresh');
                    }
                });
                if (mode === 'street' && model) return V.detectGrid(model, video, vw, vh, 0.35, scene.grid).then(function (preds) {
                    preds = preds.filter(function (p) {
                        if (!/^(person|car|bus|truck|bicycle|motorcycle)$/.test(p.class)) return false;
                        /* a person box is tall and narrow; drop the odd box that swallows a whole group */
                        return p.class !== 'person' || (p.bbox[3] > p.bbox[2] * 1.2 && p.bbox[3] < vh * 0.5);
                    });
                    var now = performance.now(), m = V.fit(canvas, vw, vh), ctx = m.ctx;
                    if (!tracker) tracker = new Tracker(vw);
                    live = tracker.update(preds, now);
                    var people = 0, vehicles = 0;
                    live.forEach(function (t) {
                        var col = t.kind === 'person' ? '#38bdf8' : t.kind === 'bike' ? '#a78bfa' : '#22c55e';
                        if (t.kind === 'person') people++; else vehicles++;
                        if (t.trail.length > 2) {
                            ctx.lineWidth = 2; ctx.lineCap = 'round';
                            for (var k = 1; k < t.trail.length; k++) {
                                ctx.strokeStyle = col; ctx.globalAlpha = k / t.trail.length * 0.8;
                                ctx.beginPath(); ctx.moveTo(m.ox + t.trail[k - 1][0] * m.s, m.oy + t.trail[k - 1][1] * m.s);
                                ctx.lineTo(m.ox + t.trail[k][0] * m.s, m.oy + t.trail[k][1] * m.s); ctx.stroke();
                            }
                            ctx.globalAlpha = 1;
                        }
                        var b = t.bbox; V.box(m, b[0], b[1], b[2], b[3], t.kind === 'person' ? '' : t.cls, col);
                    });
                    big.innerHTML = '<b>' + people + '</b><span>' + (people === 1 ? 'person' : 'people') + ' in the square</span>';
                    var mv = live.filter(function (t) { return t.moving; }).length; out.innerHTML = live.length ? '<b>' + mv + '</b> walking · <b>' + (live.length - mv) + '</b> standing' : 'square empty';
                });
                if (mode === 'count' && counter) {
                    counter.step(video);
                    var m = V.fit(canvas, vw, vh); counter.draw(m);
                    if (counter.ready()) {
                        big.innerHTML = '<b>' + counter.count + '</b><span>boxes counted</span>';
                        out.innerHTML = '<b>' + counter.boxes.length + '</b> on the line';
                    } else { big.textContent = ''; out.textContent = 'learning the empty line'; }
                    return;
                }
            }).catch(function () {}).then(function () {
                busy = false; frames++;
                var now = performance.now();
                if (now - lastT > 1000) { fpsEl.textContent = frames + ' fps'; frames = 0; lastT = now; }
                /* on phones, pause between detections so video and scrolling stay smooth */
                if (LITE && mode !== 'count') setTimeout(function () { requestAnimationFrame(tick); }, 260);
                else requestAnimationFrame(tick);
            });
        }

        select(0);
        onView(root, function () {
            if (running) return; running = true;
            video.play().catch(function () {}); requestAnimationFrame(tick);
        }, function () { running = false; video.pause(); });
    }

    /* ---------- 02 DATASET + TRAINING: collect, label, train, deploy ---------- */
    function train(root) {
        var V = window.Vision;
        var video = root.querySelector('video'), boxEl = root.querySelector('.label-box'), cur = root.querySelector('.label-cursor');
        var steps = root.querySelectorAll('.pipeline li'), stage = root.querySelector('.label-stage'), live = root.querySelector('.label-live');
        var B = { x: 0.45, y: 0.2, w: 0.52, h: 0.56 };   /* where the box sits in the frame at 4.6 s */
        /* In the deploy step the boxes are found automatically, frame by frame, with no cursor. */
        var finder = V && V.BoxCounter ? new V.BoxCounter({ learn: 1.8, top: 0.1, minArea: 0.03, boxW: 0.52, line: 0.62 }) : null;
        var feeding = false, showing = false, lastT = -1;
        function feed() {
            if (!feeding) return;
            if (finder && video.readyState >= 2 && video.currentTime !== lastT) {
                lastT = video.currentTime; finder.step(video);
                var m = V.fit(live, video.videoWidth, video.videoHeight);
                if (showing && finder.ready()) finder.boxes.forEach(function (b) {
                    V.box(m, b.x0 * finder.vw / finder.W, b.y0 * finder.vh / finder.H, (b.x1 - b.x0 + 1) * finder.vw / finder.W, (b.y1 - b.y0 + 1) * finder.vh / finder.H, 'box', '#22c55e');
                });
            }
            requestAnimationFrame(feed);
        }
        function step(i) { steps.forEach(function (s, j) { s.classList.toggle('on', j === i); s.classList.toggle('done', j < i); }); stage.dataset.step = i; }
        function place(el, x, y) { el.style.left = (x * 100) + '%'; el.style.top = (y * 100) + '%'; }
        function seek(t) { return new Promise(function (r) { video.currentTime = t; video.addEventListener('seeked', r, { once: true }); setTimeout(r, 800); }); }
        async function run(st) {
            feeding = true; requestAnimationFrame(feed);
            while (st.active) {
                step(0); showing = false; boxEl.className = 'label-box'; boxEl.style.width = boxEl.style.height = '0'; cur.style.opacity = 0;
                await seek(0); video.play().catch(function () {});
                await sleep(4500); video.pause(); await seek(4.6); if (!st.active) break;
                step(1); place(cur, 0.25, 0.85); cur.style.opacity = 1; await sleep(500);
                place(cur, B.x, B.y); await sleep(700);
                place(boxEl, B.x, B.y); boxEl.classList.add('drawing');
                boxEl.style.width = (B.w * 100) + '%'; boxEl.style.height = (B.h * 100) + '%'; place(cur, B.x + B.w, B.y + B.h);
                await sleep(900); boxEl.classList.add('tagged'); await sleep(900); cur.style.opacity = 0; if (!st.active) break;
                step(2); await sleep(2600); if (!st.active) break;
                step(3); stage.classList.add('ship'); await sleep(2400); stage.classList.remove('ship'); if (!st.active) break;
                boxEl.className = 'label-box'; boxEl.style.width = boxEl.style.height = '0';
                showing = true; video.play().catch(function () {}); await sleep(3400); video.pause(); showing = false;
                await sleep(400);
                live.getContext('2d').clearRect(0, 0, live.width, live.height);
            }
            feeding = false;
        }
        if (reduced) { step(1); video.addEventListener('loadedmetadata', function () { video.currentTime = 4.6; }); place(boxEl, B.x, B.y); boxEl.style.width = (B.w * 100) + '%'; boxEl.style.height = (B.h * 100) + '%'; boxEl.className = 'label-box tagged'; return; }
        loopWhenVisible(root, run);
    }

    /* ---------- 03 LLM: the same question, generic vs fine-tuned ---------- */
    var QA = [
        ['Filler 02 shows E-214. What do I check first?',
         'E-214 can indicate a range of issues. Please refer to the machine manual or contact the manufacturer.',
         'E-214 is low pressure on the CO₂ line. Check the regulator first (it should read 2.5 bar), then the inlet filter. Procedure M-12.'],
        ['Can we run the 0.5 L bottle on line 3?',
         'It depends on the configuration of your production line. Please check with your team.',
         'Yes, with change-parts kit C. Changeover takes about 25 minutes; the last run on line 3 was in March.']
    ];
    function ft(root) {
        var btns = root.querySelectorAll('.chat-toggle button'), q = root.querySelector('.bubble.q'), a = root.querySelector('.bubble.a');
        var item = 0, mode = 'base', typing = 0, auto = true, timer = 0, visible = false;
        /* Each step waits for the previous answer to finish typing, so the two never overlap. */
        function show(m, animate, done) {
            mode = m; var my = ++typing, text = QA[item][m === 'base' ? 1 : 2];
            btns.forEach(function (b) { b.classList.toggle('on', b.dataset.mode === m); });
            a.className = 'bubble a ' + m; q.textContent = QA[item][0];
            if (!animate || reduced) { a.textContent = text; if (done) done(); return; }
            var i = 0; a.textContent = '\u200b';
            (function tick() {
                if (my !== typing) return;
                i = Math.min(text.length, i + 2); a.textContent = text.slice(0, i);
                if (i < text.length) setTimeout(tick, 22); else if (done) done();
            })();
        }
        function next() {
            clearTimeout(timer); if (!auto || !visible) return;
            if (mode === 'tuned') item = (item + 1) % QA.length;
            show(mode === 'tuned' ? 'base' : 'tuned', true, function () { timer = setTimeout(next, 3200); });
        }
        btns.forEach(function (b) { b.addEventListener('click', function () { auto = false; clearTimeout(timer); show(b.dataset.mode, true); }); });
        show('base', false);
        if (reduced) return;
        onView(root, function () {
            if (visible) return; visible = true;
            if (auto) { clearTimeout(timer); timer = setTimeout(next, 2600); }
        }, function () { visible = false; clearTimeout(timer); });
    }

    /* ---------- 06 TERMINAL: provision, then audit ---------- */
    var TERM = [
        ['$ ansible-playbook -i prod harden.yml', 'cmd'],
        ['PLAY [harden edge nodes] ***', 'h'],
        ['TASK [ssh · disable password auth]', 'ok'],
        ['TASK [firewall · default deny]', 'chg'],
        ['TASK [nvidia · driver + container toolkit]', 'ok'],
        ['TASK [monitoring · node exporter]', 'chg'],
        ['PLAY RECAP  edge-01  ok=24 changed=2 failed=0', 'h'],
        ['', ''],
        ['$ sudo chihuaudit audit', 'cmd'],
        ['--- SECURITY ---', 'h'],
        ['Firewall: active (ufw)', 'ok'],
        ['SSH password auth: disabled', 'ok'],
        ['Localhost-only ports: [5432, 6379]', 'ok'],
        ['SSL certificates: 5 (all valid)', 'ok'],
        ['--- BACKUPS ---', 'h'],
        ['Last snapshot: 26h ago (threshold 24h)', 'warn'],
        ['', ''],
        ['Score: 96/100 · 1 warning · 0 critical', 'h']
    ];
    function term(root) {
        var body = root.querySelector('.term-body');
        function render(n, partial) {
            body.innerHTML = TERM.slice(0, n).map(function (l, i) {
                var typing = i === n - 1 && partial != null;
                var txt = typing ? l[0].slice(0, partial) : l[0];
                var mark = typing ? '' : l[1] === 'ok' ? ' <b class="ok">ok</b>' : l[1] === 'warn' ? ' <b class="warn">!</b>' : l[1] === 'chg' ? ' <b class="chg">changed</b>' : '';
                return '<span class="' + l[1] + '">' + txt.replace(/</g, '&lt;') + '</span>' + mark;
            }).join('\n') + '<span class="cursor"></span>';
        }
        async function run(st) {
            while (st.active) {
                for (var n = 1; n <= TERM.length && st.active; n++) {
                    if (TERM[n - 1][1] === 'cmd') { for (var c = 0; c <= TERM[n - 1][0].length && st.active; c++) { render(n, c); await sleep(38); } await sleep(400); }
                    else { render(n); await sleep(TERM[n - 1][1] === 'h' ? 300 : 140); }
                }
                await sleep(4500);
            }
        }
        if (reduced) { render(TERM.length); return; }
        loopWhenVisible(root, run);
    }

    var map = { vision: vision, train: train, ft: ft, term: term };
    document.querySelectorAll('[data-demo]').forEach(function (e) { map[e.dataset.demo](e); });
})();
