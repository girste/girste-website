/* Digital twin of a street junction.
   Left: the real camera. Right: a 3D plan of the same junction.
   Every person and car the detector finds in the video is placed on the plan through a homography
   (four points of the road measured once on the image), so the 3D copy moves with the video. */
(function () {
    'use strict';
    var root = document.querySelector('[data-twin]');
    if (!root) return;
    var V = window.Vision;
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var video = root.querySelector('.twin-video video'), overlay = root.querySelector('.twin-video canvas');
    var stage = root.querySelector('.twin-stage'), cv = root.querySelector('.twin-3d');
    var aiText = root.querySelector('.twin-ai p');
    var stat = function (k) { return root.querySelector('[data-stat=' + k + ']'); };
    var threeP = null, started = false, api = null;

    function three() {
        if (!threeP) threeP = import(new URL('/models/lib/three.module.min.js', location.href).href);
        return threeP;
    }
    new IntersectionObserver(function (e, o) {
        if (!e[0].isIntersecting) return; o.disconnect();
        three().catch(function () {}); V.coco().catch(function () {});
    }, { rootMargin: '900px 0px' }).observe(root);
    new IntersectionObserver(function (e) {
        if (e[0].isIntersecting && !started) { started = true; Promise.all([three(), V.coco()]).then(function (r) { build(r[0], r[1]); }).catch(function () { root.classList.add('twin-fail'); }); }
        if (api) api.visible(e[0].isIntersecting);
    }, { threshold: 0.15 }).observe(root);

    /* ---- image → ground plane ----
       Road corners on the 960×540 frame: the stop line at the top and the crosswalk line at the bottom.
       On the plan they become a rectangle ROAD_W wide and ROAD_L long (metres). */
    var IMG = [[288, 175], [620, 175], [750, 440], [185, 440]];
    var ROAD_W = 9, ROAD_L = 11;
    var GROUND = [[-ROAD_W / 2, 0], [ROAD_W / 2, 0], [ROAD_W / 2, ROAD_L], [-ROAD_W / 2, ROAD_L]];
    function homography(src, dst) {
        var A = [], b = [];
        for (var i = 0; i < 4; i++) {
            var x = src[i][0], y = src[i][1], X = dst[i][0], Y = dst[i][1];
            A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
            A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
        }
        for (var c = 0; c < 8; c++) {                       /* Gaussian elimination */
            var p = c; for (var r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
            var t = A[c]; A[c] = A[p]; A[p] = t; t = b[c]; b[c] = b[p]; b[p] = t;
            for (r = c + 1; r < 8; r++) { var f = A[r][c] / A[c][c]; for (var k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
        }
        var h = new Array(8);
        for (c = 7; c >= 0; c--) { var s = b[c]; for (k = c + 1; k < 8; k++) s -= A[c][k] * h[k]; h[c] = s / A[c][c]; }
        return function (x, y) { var w = h[6] * x + h[7] * y + 1; return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]; };
    }
    var toGround = homography(IMG, GROUND);

    /* ---- tracking: keep an identity per person / car so they glide on the plan ---- */
    var tracks = [], nextId = 0;
    function track(preds, now, sx) {
        var used = {};
        preds.forEach(function (d) {
            var b = d.bbox, fx = (b[0] + b[2] / 2) * sx, fy = (b[1] + b[3]) * sx, kind = d.class === 'person' ? 'person' : 'car';
            var g = toGround(fx, fy - (kind === 'car' ? b[3] * sx * 0.35 : 0));
            var best = null, bd = kind === 'car' ? 4 : 1.6;
            tracks.forEach(function (t) { if (used[t.id] || t.kind !== kind) return; var dd = Math.hypot(t.gx - g[0], t.gz - g[1]); if (dd < bd) { bd = dd; best = t; } });
            if (!best) { best = { id: nextId++, kind: kind, gx: g[0], gz: g[1], born: now, trail: [] }; tracks.push(best); }
            used[best.id] = 1; best.gx = g[0]; best.gz = g[1]; best.seen = now; best.bbox = b;
        });
        tracks = tracks.filter(function (t) { return now - t.seen < (V.lite ? 1600 : 900); });
    }

    function build(T, model) {
        var renderer = new T.WebGLRenderer({ canvas: cv, antialias: !V.lite, alpha: true, powerPreference: 'low-power' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, V.lite ? 1.5 : 2));
        var scene = new T.Scene();
        var cam = new T.PerspectiveCamera(32, 1, 0.1, 400);
        scene.add(new T.HemisphereLight(0xffffff, 0xc9d1dc, 1.7));
        var sun = new T.DirectionalLight(0xffffff, 1.3); sun.position.set(-10, 25, 12); scene.add(sun);

        var EDGE = new T.LineBasicMaterial({ color: 0x1e3a5f, transparent: true, opacity: 0.35 });
        function plane(w, d, color, x, z, y) {
            var m = new T.Mesh(new T.PlaneGeometry(w, d), new T.MeshLambertMaterial({ color: color }));
            m.rotation.x = -Math.PI / 2; m.position.set(x, y || 0, z); scene.add(m); return m;
        }
        function block(w, h, d, color, x, y, z) {
            var g = new T.BoxGeometry(w, h, d), m = new T.Mesh(g, new T.MeshLambertMaterial({ color: color }));
            m.position.set(x, y, z); m.add(new T.LineSegments(new T.EdgesGeometry(g), EDGE)); scene.add(m); return m;
        }
        /* pavement, road, cross street */
        plane(70, 60, 0xe7eaee, 0, 3);
        plane(ROAD_W, 44, 0x9aa3ae, 0, 3, 0.01);
        plane(70, 6.2, 0x9aa3ae, 0, 3.1, 0.012);
        /* road markings: stop line, crosswalks, centre line */
        function stripe(w, d, x, z) { plane(w, d, 0xffffff, x, z, 0.03); }
        stripe(ROAD_W * 0.92, 0.25, 0, 0);
        for (var k = 0; k < 7; k++) stripe(0.5, 1.9, -ROAD_W / 2 + 0.8 + k * 1.25, ROAD_L - 0.9);       /* bottom crosswalk */
        for (k = 0; k < 7; k++) stripe(0.5, 1.9, -ROAD_W / 2 + 0.8 + k * 1.25, -1.6);                   /* top crosswalk */
        for (k = 0; k < 6; k++) stripe(0.15, 1.4, 0, -6 - k * 3);
        for (k = 0; k < 3; k++) stripe(0.15, 1.4, 0, ROAD_L + 2 + k * 3);
        /* buildings on the corners */
        [[-14, -9, 0xdbe4f0], [13.5, -9, 0xe9edf2], [-14, 17, 0xe3e8ee], [13.5, 17, 0xdde3ea]].forEach(function (b) {
            block(12, 4 + (b[0] > 0 ? 1.5 : 0), 9, b[2], b[0], 2.2, b[1]);
        });
        /* traffic lights where the camera sees them */
        var lights = [toGround(53, 288), toGround(860, 270)].map(function (g) {
            block(0.18, 3.2, 0.18, 0x374151, g[0], 1.6, g[1]);
            block(0.45, 1.0, 0.4, 0x111827, g[0], 3.2, g[1]);
            var lamp = new T.Mesh(new T.SphereGeometry(0.16, 14, 10), new T.MeshBasicMaterial({ color: 0xef4444 }));
            lamp.position.set(g[0], 3.45, g[1] + 0.22); scene.add(lamp); return lamp;
        });

        /* figures */
        var PERSON = new T.MeshLambertMaterial({ color: 0x0ea5e9 }), PERSON_ROAD = new T.MeshLambertMaterial({ color: 0xf59e0b });
        var bodyG = new T.CylinderGeometry(0.22, 0.26, 1.15, 12), headG = new T.SphereGeometry(0.2, 12, 10);
        var CARS = [0xf8fafc, 0x64748b, 0x1f2937, 0xb91c1c];
        var meshes = {};
        function personMesh() {
            var g = new T.Group(), b = new T.Mesh(bodyG, PERSON), h = new T.Mesh(headG, PERSON);
            b.position.y = 0.6; h.position.y = 1.4; g.add(b); g.add(h); g.scale.setScalar(1.3); g.userData.parts = [b, h]; scene.add(g); return g;
        }
        function carMesh(id) {
            var g = new T.Group(), col = CARS[id % CARS.length];
            var bodyGeo = new T.BoxGeometry(1.9, 0.75, 4.2), body = new T.Mesh(bodyGeo, new T.MeshLambertMaterial({ color: col }));
            body.position.y = 0.55; body.add(new T.LineSegments(new T.EdgesGeometry(bodyGeo), EDGE)); g.add(body);
            var top = new T.Mesh(new T.BoxGeometry(1.6, 0.6, 2.2), new T.MeshLambertMaterial({ color: 0x334155 })); top.position.set(0, 1.2, 0.1); g.add(top);
            scene.add(g); return g;
        }
        var trailMat = new T.LineBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.45 });

        /* the 3D camera: high, looking down the road the same way as the real one; drag to turn */
        var userAz = 0, drag = null;
        cv.addEventListener('pointerdown', function (e) { drag = { x: e.clientX, a: userAz }; cv.setPointerCapture(e.pointerId); stage.classList.add('drag'); });
        cv.addEventListener('pointermove', function (e) { if (drag) userAz = Math.max(-1.5, Math.min(1.5, drag.a + (e.clientX - drag.x) * 0.008)); });
        function endDrag() { drag = null; stage.classList.remove('drag'); }
        cv.addEventListener('pointerup', endDrag); cv.addEventListener('pointercancel', endDrag);

        var t = 0, notes = { last: -99, key: '' };
        function say(key, html) {
            if (key === notes.key || t - notes.last < 4) return;
            notes.key = key; notes.last = t; aiText.innerHTML = html; aiText.classList.remove('fresh'); void aiText.offsetWidth; aiText.classList.add('fresh');
        }
        aiText.innerHTML = 'Watching the junction: people on the pavements, on the crossings and cars in the lanes.';

        function render(dt) {
            t += dt;
            var w = stage.clientWidth, h = stage.clientHeight;
            if (cv.width !== Math.round(w * renderer.getPixelRatio()) || cv.height !== Math.round(h * renderer.getPixelRatio())) {
                renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
            }
            var a = userAz + (reduced ? 0 : Math.sin(t * 0.1) * 0.12), dist = w < 420 ? 38 : 31;
            cam.position.set(Math.sin(a) * dist * 0.75, dist * 0.82, 5 + Math.cos(a) * dist * 0.75);
            cam.lookAt(0, 0, 2.5);

            var crossing = 0, kerb = 0, cars = 0, alive = {};
            tracks.forEach(function (tr) {
                alive[tr.id] = 1;
                var m = meshes[tr.id];
                if (!m) { m = meshes[tr.id] = tr.kind === 'person' ? personMesh() : carMesh(tr.id); m.position.set(tr.gx, 0, tr.gz); }
                var k = Math.min(1, dt * 6);
                var px = m.position.x, pz = m.position.z;
                m.position.x += (tr.gx - m.position.x) * k; m.position.z += (tr.gz - m.position.z) * k;
                if (tr.kind === 'car') {
                    cars++;
                    var dx = m.position.x - px, dz = m.position.z - pz;
                    if (Math.hypot(dx, dz) > 0.01) m.rotation.y = Math.atan2(dx, dz);
                } else {
                    var onRoad = Math.abs(m.position.x) < ROAD_W / 2 - 0.2 && m.position.z > -3 && m.position.z < ROAD_L + 0.5;
                    if (onRoad) crossing++; else kerb++;
                    m.userData.parts.forEach(function (p) { p.material = onRoad ? PERSON_ROAD : PERSON; });
                    var last = tr.trail[tr.trail.length - 1];
                    if (!last || Math.hypot(last[0] - m.position.x, last[1] - m.position.z) > 0.25) {
                        tr.trail.push([m.position.x, m.position.z]); if (tr.trail.length > 24) tr.trail.shift();
                        if (m.userData.trail) { scene.remove(m.userData.trail); m.userData.trail.geometry.dispose(); }
                        if (tr.trail.length > 1) {
                            m.userData.trail = new T.Line(new T.BufferGeometry().setFromPoints(tr.trail.map(function (p) { return new T.Vector3(p[0], 0.06, p[1]); })), trailMat);
                            scene.add(m.userData.trail);
                        }
                    }
                }
            });
            Object.keys(meshes).forEach(function (id) {
                if (alive[id]) return;
                var m = meshes[id]; scene.remove(m); if (m.userData.trail) scene.remove(m.userData.trail); delete meshes[id];
            });
            lights.forEach(function (l) { l.material.color.setHex(crossing > 0 && cars === 0 ? 0x22c55e : 0xef4444); });
            renderer.render(scene, cam);

            stat('crossing').textContent = crossing; stat('kerb').textContent = kerb; stat('cars').textContent = cars;
            if (crossing >= 2) say('cross', '<b>People are on the crossing.</b> A car turning in has to wait: I would hold the vehicle green until they are across.');
            else if (cars > 0 && kerb >= 6) say('wait', '<b>A crowd is waiting on the pavements</b> while cars pass. If this keeps up, the pedestrian green should come sooner.');
            else if (cars > 0 && crossing === 0) say('cars', '<b>The crossing is clear</b> and traffic is moving through the junction.');
            else if (crossing === 0 && cars === 0 && kerb > 0) say('idle', '<b>Nobody on the road right now.</b> People are on the pavements, no cars in the junction.');
        }

        /* detection loop on the video, drawing boxes on the camera side */
        var busy = false, last = 0, running = false, nextAt = 0;
        function detect() {
            if (busy || video.readyState < 2 || video.paused || performance.now() < nextAt) return;
            busy = true;
            var vw = video.videoWidth, vh = video.videoHeight;
            V.detectGrid(model, video, vw, vh, 0.35, V.lite ? { rows: 1, cols: 2, y0: 0, y1: 1 } : { rows: 2, cols: 3, y0: 0, y1: 1 }).then(function (preds) {
                preds = preds.filter(function (p) {
                    if (p.class === 'person') return p.bbox[3] > p.bbox[2] * 1.1 && p.bbox[3] < vh * 0.4;
                    return /^(car|truck|bus)$/.test(p.class);
                });
                track(preds, performance.now(), 960 / vw);
                var m = V.fit(overlay, vw, vh), now = performance.now();
                tracks.forEach(function (tr) { if (now - tr.seen < 50 || (V.lite && now - tr.seen < 700)) { var b = tr.bbox; V.box(m, b[0], b[1], b[2], b[3], tr.kind === 'car' ? 'car' : '', tr.kind === 'car' ? '#22c55e' : '#38bdf8'); } });
            }).catch(function () {}).then(function () { busy = false; nextAt = performance.now() + (V.lite ? 300 : 0); });
        }
        function loop(now) {
            if (!running) return;
            var dt = Math.min(0.05, (now - (last || now)) / 1000); last = now;
            detect(); render(dt);
            requestAnimationFrame(loop);
        }
        video.addEventListener('seeked', function () { tracks = []; });
        api = {
            visible: function (on) {
                if (on && !running) {
                    running = true; last = 0; video.play().catch(function () {});
                    if (reduced) { render(0); running = false; return; }
                    requestAnimationFrame(loop);
                } else if (!on && running) { running = false; video.pause(); }
            }
        };
        root.classList.add('twin-ready');
        api.visible(true);
        window.addEventListener('resize', function () { if (!running) render(0); });
    }
})();
