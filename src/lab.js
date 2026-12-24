/* Lab experiments. Camera frames and photos are processed locally and never uploaded. */
(function () {
    'use strict';
    var V = window.Vision, current = null;

    function stopCurrent() { if (current) { current.stop(); current = null; } }

    /* Grab game: open hand over the box, close the fist to grab it, open the hand to let it go where it is. */
    function Game() {
        this.zone = { x: 0.08, y: 0.22, w: 0.3, h: 0.56 };      /* display coordinates (mirrored view), 0..1 */
        this.placed = 0; this.held = false; this.closed = false; this.spawn();
    }
    Game.prototype.spawn = function () { this.b = { x: 0.6 + Math.random() * 0.18, y: 0.32 + Math.random() * 0.32, s: 0.2 }; this.held = false; this.done = 0; this.counted = false; };
    Game.prototype.inside = function () {
        var b = this.b, z = this.zone, h = b.s / 2;
        return b.x - h > z.x && b.x + h < z.x + z.w && b.y - h > z.y && b.y + h < z.y + z.h;
    };
    function D(a, b, ar) { return Math.hypot((a.x - b.x) * ar, a.y - b.y); }
    Game.prototype.update = function (res, ar) {
        var p = (res.landmarks || [])[0], b = this.b;
        if (!p) { this.hand = null; this.closed = false; return; }        /* hand lost: the box stays where it is */
        var palm = D(p[0], p[9], ar);
        var tips = [8, 12, 16, 20].reduce(function (s, k) { return s + D(p[k], p[0], ar); }, 0) / 4;
        var ratio = tips / palm;
        var wasClosed = this.closed;
        if (this.closed && ratio > 1.55) this.closed = false;               /* hysteresis between open and fist */
        else if (!this.closed && ratio < 1.15) this.closed = true;
        var c = [0, 5, 9, 13, 17].reduce(function (s, k) { s.x += p[k].x / 5; s.y += p[k].y / 5; return s; }, { x: 0, y: 0 });
        this.hand = { x: 1 - c.x, y: c.y, closed: this.closed };
        if (this.done) { if (--this.done === 0) this.spawn(); return; }
        var near = Math.abs(this.hand.x - b.x) < b.s * 0.8 && Math.abs(this.hand.y - b.y) < b.s * 0.8 * ar;
        if (!wasClosed && this.closed && near) { this.held = true; this.off = { x: b.x - this.hand.x, y: b.y - this.hand.y }; }
        if (this.held && this.closed) { b.x += (this.hand.x + this.off.x - b.x) * 0.6; b.y += (this.hand.y + this.off.y - b.y) * 0.6; }
        if (this.held && !this.closed) {
            this.held = false;
            if (this.inside() && !this.counted) { this.counted = true; this.placed++; this.done = 45; }
        }
    };
    Game.prototype.draw = function (m, vw, vh) {
        var ctx = m.ctx, z = this.zone, b = this.b, ins = this.inside();
        function P(u, v) { return [m.ox + u * vw * m.s, m.oy + v * vh * m.s]; }
        var z0 = P(z.x, z.y), z1 = P(z.x + z.w, z.y + z.h);
        ctx.setLineDash([8, 6]); ctx.lineWidth = 2; ctx.strokeStyle = ins ? '#22c55e' : 'rgba(255,255,255,0.85)';
        ctx.fillStyle = ins ? 'rgba(34,197,94,0.18)' : 'rgba(255,255,255,0.06)';
        ctx.fillRect(z0[0], z0[1], z1[0] - z0[0], z1[1] - z0[1]); ctx.strokeRect(z0[0], z0[1], z1[0] - z0[0], z1[1] - z0[1]); ctx.setLineDash([]);
        ctx.font = '500 12px ui-monospace, Menlo, monospace'; ctx.fillStyle = ins ? '#22c55e' : '#fff';
        ctx.fillText(this.done ? 'placed ✓' : 'drop zone', z0[0] + 8, z0[1] - 8);
        /* the box */
        var side = b.s * vh * m.s, c = P(b.x, b.y), x = c[0] - side / 2, y = c[1] - side / 2;
        ctx.fillStyle = '#c8a06a'; ctx.strokeStyle = this.held ? '#fff' : '#8a6a3f'; ctx.lineWidth = this.held ? 3 : 1.5;
        ctx.fillRect(x, y, side, side); ctx.strokeRect(x, y, side, side);
        ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fillRect(x + side * 0.42, y, side * 0.16, side);
        ctx.font = '600 12px ui-monospace, Menlo, monospace'; ctx.fillStyle = ins ? '#22c55e' : '#fff';
        ctx.fillText(ins ? 'inside' : 'outside', x, y - 8);
        /* fingertips */
        if (this.hand) {
            var h = P(this.hand.x, this.hand.y);
            ctx.beginPath(); ctx.arc(h[0], h[1], this.hand.closed ? 12 : 22, 0, 6.3);
            ctx.lineWidth = 2.5; ctx.strokeStyle = this.hand.closed ? '#22c55e' : 'rgba(255,255,255,0.8)'; ctx.stroke();
            if (this.hand.closed) { ctx.fillStyle = 'rgba(34,197,94,0.35)'; ctx.fill(); }
            ctx.font = '500 11px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#fff';
            ctx.fillText(this.held ? 'holding' : this.hand.closed ? 'fist' : 'open hand', h[0] + 26, h[1] + 4);
        }
    };

    function camera(root, mode) {
        var video = root.querySelector('video'), canvas = root.querySelector('canvas'), btn = root.querySelector('.lab-start');
        var status = root.querySelector('.hud-status'), fpsEl = root.querySelector('.hud-fps'), out = root.querySelector('.vi-out');
        var stream = null, model = null, running = false, frames = 0, lastT = 0, game = null, facing = "user";
        var self = {
            stop: function () {
                running = false;
                if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
                stream = null; video.srcObject = null; root.classList.remove('live', 'ready');
                btn.textContent = 'Start camera'; btn.hidden = false; status.textContent = 'camera off'; fpsEl.textContent = '';
                var c = canvas.getContext('2d'); c.clearRect(0, 0, canvas.width, canvas.height);
            }
        };
        /* Start downloading the model as soon as the experiment is close, so "Start camera" is quick. */
        new IntersectionObserver(function (e, obs) {
            if (!e[0].isIntersecting) return; obs.disconnect();
            (mode === 'detect' ? V.coco() : V.hands()).catch(function () {});
        }, { rootMargin: '600px 0px' }).observe(root);
        function tick() {
            if (!running) return;
            if (!model || video.readyState < 2) { requestAnimationFrame(tick); return; }
            var vw = video.videoWidth, vh = video.videoHeight;
            if (V.lite && mode === 'detect' && performance.now() - (self.lastRun || 0) < 300) { requestAnimationFrame(tick); return; }
            self.lastRun = performance.now();
            var p = mode === 'detect' ? model.detect(video) : Promise.resolve(model.detectForVideo(video, performance.now()));
            p.then(function (res) {
                var m = V.fit(canvas, vw, vh); m.mirror = facing === 'user';
                if (mode === 'detect') {
                    var counts = V.drawDetections(m, res, 0.5);
                    out.innerHTML = Object.keys(counts).map(function (k) { return '<b>' + counts[k] + '</b> ' + k; }).join(' · ') || 'nothing recognised yet';
                } else {
                    V.drawHands(m, res, vw, vh, null);
                    game.update(res, vw / vh); m.mirror = false; game.draw(m, vw, vh);
                    var n = (res.landmarks || []).length;
                    out.innerHTML = (n ? (game.held ? '<b>holding the box</b>' : game.hand && game.hand.closed ? 'fist' : 'open hand') : 'show your hand') +
                        ' · box ' + (game.inside() ? '<b>inside</b>' : '<em>outside</em>') + ' · placed <b>' + game.placed + '</b>';
                }
                frames++; var now = performance.now();
                if (now - lastT > 1000) { fpsEl.textContent = frames + ' fps'; frames = 0; lastT = now; }
                requestAnimationFrame(tick);
            }).catch(function () { requestAnimationFrame(tick); });
        }
        btn.addEventListener('click', function () {
            if (running) return;
            stopCurrent(); current = self;
            btn.textContent = 'Starting…'; game = new Game();
            var load = mode === 'detect' ? V.coco() : V.hands();
            /* on a phone, object detection uses the back camera: you point it at the room */
            facing = mode === 'detect' && V.lite ? 'environment' : 'user'; root.classList.toggle('rear', facing !== 'user');
            navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: V.lite ? 640 : 960 } }, audio: false })
                .then(function (s) {
                    stream = s; video.srcObject = s; video.play(); running = true; btn.hidden = true; root.classList.add('live');
                    status.textContent = 'loading model…';
                    return load;
                })
                .then(function (m) { model = m; root.classList.add('ready'); status.textContent = 'live · on your device'; requestAnimationFrame(tick); })
                .catch(function () { btn.textContent = 'Camera not available'; current = null; });
        });
        /* Stop the camera when the experiment scrolls away. */
        new IntersectionObserver(function (e) { if (!e[0].isIntersecting && running) self.stop(); }, { threshold: 0 }).observe(root);
    }

    function photo(root) {
        var input = root.querySelector('input'), img = root.querySelector('img'), canvas = root.querySelector('canvas');
        var drop = root.querySelector('.lab-drop'), out = root.querySelector('.vi-out');
        function run(file) {
            if (!file || !/^image\//.test(file.type)) return;
            var url = URL.createObjectURL(file);
            img.onload = function () {
                drop.classList.add('has');
                out.textContent = 'loading model…';
                V.coco().then(function (model) {
                    /* detect on a full-size copy: the model reads an <img> at its on-screen size */
                    var c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
                    c.getContext('2d').drawImage(img, 0, 0); return model.detect(c);
                }).then(function (preds) {
                    var m = V.fit(canvas, img.naturalWidth, img.naturalHeight, 'contain');
                    var counts = V.drawDetections(m, preds, 0.45);
                    out.innerHTML = Object.keys(counts).map(function (k) { return '<b>' + counts[k] + '</b> ' + k; }).join(' · ') || 'nothing recognised';
                }).catch(function () { out.textContent = 'detector unavailable'; });
            };
            img.src = url;
        }
        input.addEventListener('change', function () { run(input.files[0]); });
        ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
        ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
        drop.addEventListener('drop', function (e) { run(e.dataTransfer.files[0]); });
    }

    document.querySelectorAll('[data-lab]').forEach(function (el) {
        var k = el.dataset.lab;
        if (k === 'photo') photo(el); else camera(el, k);
    });
})();
