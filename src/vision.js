/* Shared computer-vision helpers for Work and Lab.
   Everything runs in the visitor's browser: no server, no API, nothing uploaded. */
(function () {
    'use strict';
    var GREEN = '#22c55e', RED = '#ef4444', INK = '#04140a';
    var FONT = '500 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    /* Models and libraries are served by this site (see /models): no third-party server is involved. */
    var M = new URL('/models/', location.href).href;
    /* Phones and small machines get a lighter version of every demo. */
    var LITE = window.matchMedia('(max-width: 820px), (pointer: coarse)').matches || (navigator.hardwareConcurrency || 8) <= 4;
    /* On light devices, wait until the page has loaded and settled before starting heavy work. */
    var idleP = new Promise(function (res) {
        function go() { setTimeout(res, LITE ? 900 : 0); }
        if (document.readyState === 'complete') go(); else window.addEventListener('load', go, { once: true });
    });
    function idle() { return idleP; }
    /* Give the browser a moment to scroll and paint between heavy steps. */
    function breathe() { return new Promise(function (r) { setTimeout(r, 0); }); }

    function loadScript(src) {
        return new Promise(function (res, rej) {
            var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej;
            document.head.appendChild(s);
        });
    }

    /* Object detector: SSD Lite MobileNet v2 trained on COCO (80 everyday classes), via TensorFlow.js. */
    var cocoP = null;
    function coco() {
        if (!cocoP) cocoP = idle().then(function () { return loadScript(M + 'lib/tf.min.js'); })
            .then(function () { try { window.tf.enableProdMode(); } catch (e) {} return loadScript(M + 'lib/coco-ssd.min.js'); })
            .then(function () { return window.cocoSsd.load({ base: 'lite_mobilenet_v2', modelUrl: M + 'coco/model.json' }); })
            .then(function (model) {
                /* one warm-up run compiles the GPU shaders now, instead of freezing the first live frame */
                var c = document.createElement('canvas'); c.width = c.height = 300;
                return model.detect(c).then(function () { return model; }, function () { return model; });
            });
        return cocoP;
    }

    /* Hand landmarks: MediaPipe Hand Landmarker (21 points per hand). */
    var handsP = null;
    function hands() {
        if (!handsP) handsP = import(M + 'mp/vision_bundle.mjs')
            .then(function (mp) {
                return mp.FilesetResolver.forVisionTasks(M + 'mp/wasm')
                    .then(function (fs) {
                        return mp.HandLandmarker.createFromOptions(fs, {
                            baseOptions: { modelAssetPath: M + 'hands/hand_landmarker.task', delegate: 'GPU' },
                            runningMode: 'VIDEO', numHands: LITE ? 1 : 2, minHandDetectionConfidence: 0.4, minTrackingConfidence: 0.4
                        });
                    });
            });
        return handsP;
    }

    /* Map source pixels to a canvas that shows the media with object-fit: cover (or contain). */
    function fit(canvas, sw, sh, mode) {
        var dpr = Math.min(window.devicePixelRatio || 1, LITE ? 1.5 : 2), r = canvas.getBoundingClientRect();
        if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) {
            canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
        }
        var ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, r.width, r.height);
        var s = (mode === 'contain' ? Math.min : Math.max)(r.width / sw, r.height / sh);
        return { ctx: ctx, w: r.width, h: r.height, s: s, ox: (r.width - sw * s) / 2, oy: (r.height - sh * s) / 2, mirror: false };
    }
    function X(m, x) { var v = x * m.s + m.ox; return m.mirror ? m.w - v : v; }
    function Y(m, y) { return y * m.s + m.oy; }

    function box(m, x, y, w, h, text, color) {
        var ctx = m.ctx, x0 = X(m, x), x1 = X(m, x + w), y0 = Y(m, y);
        var bx = Math.min(x0, x1), bw = Math.abs(x1 - x0), bh = h * m.s;
        ctx.strokeStyle = color || GREEN; ctx.lineWidth = 1.5; ctx.strokeRect(bx, y0, bw, bh);
        if (!text) return;
        ctx.font = FONT; var tw = ctx.measureText(text).width + 8, ty = y0 < 18 ? y0 + 16 : y0;
        ctx.fillStyle = color || GREEN; ctx.fillRect(bx - 0.75, ty - 16, tw, 16);
        ctx.fillStyle = INK; ctx.fillText(text, bx + 3.5, ty - 4.5);
    }

    function drawDetections(m, preds, min) {
        var counts = {};
        preds.forEach(function (p) {
            if (p.score < (min || 0.4)) return;
            counts[p.class] = (counts[p.class] || 0) + 1;
            box(m, p.bbox[0], p.bbox[1], p.bbox[2], p.bbox[3], p.class + ' ' + Math.round(p.score * 100) + '%');
        });
        return counts;
    }

    var BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
    /* Draws hands and returns true if any point is inside the zone (normalized rect). */
    function drawHands(m, res, sw, sh, zone) {
        var ctx = m.ctx, inside = false;
        (res.landmarks || []).forEach(function (pts) {
            pts.forEach(function (p) { if (zone && p.x > zone.x && p.x < zone.x + zone.w && p.y > zone.y && p.y < zone.y + zone.h) inside = true; });
        });
        var col = inside ? RED : GREEN;
        if (zone) {
            ctx.setLineDash([6, 5]);
            box(m, zone.x * sw, zone.y * sh, zone.w * sw, zone.h * sh, inside ? "hand in the robot area · robot stops" : "robot area clear", col);
            ctx.setLineDash([]);
        }
        (res.landmarks || []).forEach(function (pts) {
            ctx.strokeStyle = col; ctx.lineWidth = 2;
            BONES.forEach(function (b) {
                ctx.beginPath(); ctx.moveTo(X(m, pts[b[0]].x * sw), Y(m, pts[b[0]].y * sh)); ctx.lineTo(X(m, pts[b[1]].x * sw), Y(m, pts[b[1]].y * sh)); ctx.stroke();
            });
            ctx.fillStyle = '#fff';
            pts.forEach(function (p) { ctx.beginPath(); ctx.arc(X(m, p.x * sw), Y(m, p.y * sh), 2.6, 0, 6.3); ctx.fill(); });
        });
        return inside;
    }

    /* Object detection on a grid of overlapping tiles, for crowds of small objects. */
    function detectGrid(model, src, sw, sh, min, g) {
        if (!tileCv) { tileCv = document.createElement('canvas'); tileCv.width = 300; tileCv.height = 300; }
        var c = tileCv.getContext('2d'), rows = g.rows, cols = g.cols, y0 = (g.y0 || 0) * sh, bh = ((g.y1 || 1) - (g.y0 || 0)) * sh;
        var th = Math.min(bh, bh / rows * 1.25), tw = Math.min(sw, sw / cols * 1.25), jobs = [];
        for (var r = 0; r < rows; r++) for (var q = 0; q < cols; q++) jobs.push([cols > 1 ? q * (sw - tw) / (cols - 1) : 0, y0 + (rows > 1 ? r * (bh - th) / (rows - 1) : 0)]);
        var all = [];
        return jobs.reduce(function (p, j) {
            return p.then(breathe).then(function () {
                c.drawImage(src, j[0], j[1], tw, th, 0, 0, 300, 300);
                return model.detect(tileCv, 30, min).then(function (res) {
                    res.forEach(function (d) { all.push({ class: d.class, score: d.score, bbox: [j[0] + d.bbox[0] * tw / 300, j[1] + d.bbox[1] * th / 300, d.bbox[2] * tw / 300, d.bbox[3] * th / 300] }); });
                });
            });
        }, Promise.resolve()).then(function () { return merge(all); });
    }

    /* Object detection on a wide frame, in three square tiles: small far-away objects get more pixels.
       Results are merged with non-maximum suppression. */
    var tileCv = null;
    /* r = { y, h, n }: the horizontal band of the frame to scan (fractions) and the number of tiles across it. */
    function detectTiled(model, src, sw, sh, min, r) {
        if (!tileCv) { tileCv = document.createElement('canvas'); tileCv.width = 300; tileCv.height = 300; }
        r = r || { y: 0, h: 1, n: 3 };
        var th = sh * r.h, ty = sh * r.y, tw = Math.min(sw, Math.max(th, sw / r.n * 1.15));
        var step = r.n > 1 ? (sw - tw) / (r.n - 1) : 0, xs = [], all = [], c = tileCv.getContext('2d');
        for (var i = 0; i < r.n; i++) xs.push(i * step);
        return xs.reduce(function (p, x) {
            return p.then(breathe).then(function () {
                c.drawImage(src, x, ty, tw, th, 0, 0, 300, 300);
                return model.detect(tileCv, 20, min || 0.35).then(function (preds) {
                    preds.forEach(function (d) {
                        var kx = tw / 300, ky = th / 300;
                        all.push({ class: d.class, score: d.score, bbox: [x + d.bbox[0] * kx, ty + d.bbox[1] * ky, d.bbox[2] * kx, d.bbox[3] * ky] });
                    });
                });
            });
        }, Promise.resolve()).then(function () { return merge(all); });
    }
    function merge(all) {
        all.sort(function (a, b) { return b.score - a.score; });
        var keep = [];
        all.forEach(function (d) { if (!keep.some(function (k) { return k.class === d.class && (iou(k.bbox, d.bbox) > 0.3 || inside(d.bbox, k.bbox)); })) keep.push(d); });
        return keep;
    }
    function inside(a, b) { /* a mostly inside b */
        var x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
        return Math.max(0, x2 - x1) * Math.max(0, y2 - y1) > 0.7 * a[2] * a[3];
    }
    function iou(a, b) {
        var x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
        var i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
        return i / (a[2] * a[3] + b[2] * b[3] - i);
    }

    /* Box counter for a fixed camera. For the first seconds it learns what the empty line looks like;
       after that, anything that differs from it is a box. Boxes are tracked and counted when they
       cross a line. Classical computer vision: no neural network. */
    function BoxCounter(o) {
        this.o = o; this.count = 0; this.boxes = []; this.tracks = []; this.nextId = 1; this.flash = 0;
        this.W = 192; this.H = 108; this.bg = null; this.acc = null; this.n = 0; this.lastT = 0;
        this.c = document.createElement('canvas'); this.c.width = this.W; this.c.height = this.H;
        this.x = this.c.getContext('2d', { willReadFrequently: true });
    }
    BoxCounter.prototype.ready = function () { return !!this.bg; };
    BoxCounter.prototype.step = function (video) {
        var W = this.W, H = this.H, N = W * H, o = this.o, t = video.currentTime;
        this.vw = video.videoWidth; this.vh = video.videoHeight;
        this.x.drawImage(video, 0, 0, W, H);
        var d = this.x.getImageData(0, 0, W, H).data;
        if (t < this.lastT - 0.5) this.tracks = [];          /* the clip looped */
        this.lastT = t;
        if (!this.bg) {                                       /* learning the empty line */
            if (!this.acc) this.acc = new Float32Array(N * 3);
            if (t < o.learn) { for (var p = 0; p < N; p++) { this.acc[p * 3] += d[p * 4]; this.acc[p * 3 + 1] += d[p * 4 + 1]; this.acc[p * 3 + 2] += d[p * 4 + 2]; } this.n++; return; }
            if (!this.n) return;
            this.bg = this.acc.map(function (v) { return v / this.n; }, this);
        }
        /* a pixel belongs to a box if it changed from the empty line AND has the colour of cardboard */
        var bg = this.bg, m = new Uint8Array(N), y0 = Math.round(o.top * H);
        for (var q = y0 * W; q < N; q++) {
            var r = d[q * 4], g = d[q * 4 + 1], b = d[q * 4 + 2];
            var df = Math.abs(r - bg[q * 3]) + Math.abs(g - bg[q * 3 + 1]) + Math.abs(b - bg[q * 3 + 2]);
            if (df > 50 && r > 90 && g > 0.6 * r && g < 0.97 * r && b < 0.9 * g && r - b > 28) m[q] = 1;
        }
        m = morph(morph(m, W, H, 2, false), W, H, 2, true);   /* remove thin strips (reflections on the rollers) */
        m = morph(morph(m, W, H, 1, true), W, H, 1, false);   /* close small holes */
        var blobs = components(m, W, H).filter(function (bb) { return bb.a > o.minArea * N; });
        /* Boxes on this line all have the same size (a calibration value, as on a real line).
           A blob much wider than one box is two boxes touching: split it. */
        var bw = o.boxW * W, out = [];
        blobs.forEach(function (bb) {
            var w = bb.x1 - bb.x0 + 1, atRight = bb.x1 >= W - 2;
            if (atRight && w > bw * 1.08) out.push({ x0: bb.x0, x1: bb.x0 + bw - 1, y0: bb.y0, y1: bb.y1 }, { x0: bb.x0 + bw, x1: bb.x1, y0: bb.y0, y1: bb.y1 });
            else if (w > bw * 1.25) out.push({ x0: bb.x0, x1: bb.x1 - bw, y0: bb.y0, y1: bb.y1 }, { x0: bb.x1 - bw + 1, x1: bb.x1, y0: bb.y0, y1: bb.y1 });
            else out.push(bb);
        });
        out.forEach(function (bb) { bb.x0 = Math.round(bb.x0); bb.x1 = Math.round(bb.x1); });
        /* track (by overlap with the previous position) and count when the centre crosses the line */
        var line = o.line * W, tracks = this.tracks, self = this, used = {};
        out.sort(function (p1, p2) { return p2.x1 - p1.x1; });
        out.forEach(function (bx) {
            bx.cx = (bx.x0 + bx.x1) / 2; var best = null, bo = 0;
            tracks.forEach(function (tr) {
                if (used[tr.id]) return;
                var ov = Math.min(tr.x1, bx.x1) - Math.max(tr.x0, bx.x0);
                if (ov > bo && ov > 0.3 * Math.min(tr.x1 - tr.x0, bx.x1 - bx.x0)) { bo = ov; best = tr; }
            });
            if (best) {
                used[best.id] = 1;
                if (!best.counted && best.cx < line && bx.cx >= line) { best.counted = true; self.count++; self.flash = 12; }
                best.cx = bx.cx; best.x0 = bx.x0; best.x1 = bx.x1; best.seen = 0; bx.id = best.id; bx.counted = best.counted;
            } else {
                var tr = { id: self.nextId++, cx: bx.cx, x0: bx.x0, x1: bx.x1, seen: 0, counted: bx.cx >= line };
                tracks.push(tr); used[tr.id] = 1; bx.id = tr.id; bx.counted = tr.counted;
            }
        });
        this.tracks = tracks.filter(function (tr) { return used[tr.id] || ++tr.seen < 8; });
        this.boxes = out;
    };
    BoxCounter.prototype.draw = function (m) {
        var ctx = m.ctx, sx = m.s * (this.vw / this.W), self = this, lx = X(m, this.o.line * this.vw);
        if (!this.bg) {
            ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(0, 0, m.w, m.h);
            ctx.font = FONT; ctx.fillStyle = '#fff'; ctx.fillText('learning the empty line…', 16, m.h / 2);
            return;
        }
        ctx.strokeStyle = this.flash > 0 ? '#ffffff' : 'rgba(255,255,255,0.75)'; ctx.lineWidth = this.flash > 0 ? 3 : 1.5; ctx.setLineDash([8, 6]);
        ctx.beginPath(); ctx.moveTo(lx, 0); ctx.lineTo(lx, m.h); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = FONT; ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillText('count line', lx + 6, m.h - 12);
        if (this.flash > 0) this.flash--;
        this.boxes.forEach(function (b) {
            box(m, b.x0 * self.vw / self.W, b.y0 * self.vh / self.H, (b.x1 - b.x0 + 1) * self.vw / self.W, (b.y1 - b.y0 + 1) * self.vh / self.H,
                'box #' + b.id + (b.counted ? ' · counted' : ''));
        });
    };
    function morph(src, W, H, r, grow) {
        var a = new Uint8Array(W * H), out = new Uint8Array(W * H), x, y, k, v;
        for (y = 0; y < H; y++) for (x = 0; x < W; x++) { v = grow ? 0 : 1; for (k = -r; k <= r; k++) { var xx = x + k; var s = (xx >= 0 && xx < W) ? src[y * W + xx] : (grow ? 0 : 1); if (grow ? s : !s) { v = grow ? 1 : 0; break; } } a[y * W + x] = v; }
        for (y = 0; y < H; y++) for (x = 0; x < W; x++) { v = grow ? 0 : 1; for (k = -r; k <= r; k++) { var yy = y + k; var s2 = (yy >= 0 && yy < H) ? a[yy * W + x] : (grow ? 0 : 1); if (grow ? s2 : !s2) { v = grow ? 1 : 0; break; } } out[y * W + x] = v; }
        return out;
    }
    function components(m, W, H) {
        var lab = new Int32Array(W * H), out = [], st = [], n = 0;
        for (var i = 0; i < W * H; i++) {
            if (!m[i] || lab[i]) continue;
            n++; var b = { x0: 1e9, y0: 1e9, x1: -1, y1: -1, a: 0 }; st.push(i); lab[i] = n;
            while (st.length) {
                var j = st.pop(), x = j % W, y = (j - x) / W; b.a++;
                if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
                if (x > 0 && m[j - 1] && !lab[j - 1]) { lab[j - 1] = n; st.push(j - 1); }
                if (x < W - 1 && m[j + 1] && !lab[j + 1]) { lab[j + 1] = n; st.push(j + 1); }
                if (y > 0 && m[j - W] && !lab[j - W]) { lab[j - W] = n; st.push(j - W); }
                if (y < H - 1 && m[j + W] && !lab[j + W]) { lab[j + W] = n; st.push(j + W); }
            }
            out.push(b);
        }
        return out;
    }

    window.Vision = { coco: coco, hands: hands, fit: fit, box: box, drawDetections: drawDetections, drawHands: drawHands, BoxCounter: BoxCounter, detectTiled: detectTiled, detectGrid: detectGrid, loadScript: loadScript, lite: LITE, idle: idle };
})();
