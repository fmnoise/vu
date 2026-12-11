// Stereo VU meter display for Max for Live (jsui + mgraphics).
// Look: backlit amber vintage VU meters in black housings on a gray panel.
// Messages:
//   vu <ch> <float>   - ballistics-filtered level (RMS-equivalent, linear) for channel 0/1
//   pk <ch> <float>   - sample peak (linear) for channel 0/1
//   ref <index>       - index into REFS: -18 / -14 / -12 / -8 / -4 / 0 dBFS  (0 VU reference, sine peak)
//   peak <index>      - 0: peak LED on, 1: peak LED off
//   mode <index>      - 0: L/R, 1: M/S (the patch switches the metered signals)
// Peak LED: lights when the sample peak reaches -1 dBFS, independent of REF.
// Peaks are always measured on the real L/R signal; in M/S mode both LEDs light together.
// Outlet 0 sends "bang" right after the script (re)loads; the patch routes it to the
// REF / MODE / PEAK parameters so they report their current values again.

autowatch = 1;
inlets = 1;
outlets = 1;

mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

// Single source of truth: build_amxd.py reads this line to build the REF menu.
var REFS = [-18, -14, -12, -8, -4, 0];
var PEAK_THRESH_DB = -1.0;   // LED lights when sample peak reaches this (dBFS)
var PEAK_HOLD_MS = 900;      // LED fully lit time
var PEAK_FADE_MS = 400;      // then fades out

var refDb = -18;
var peakOn = 1;
var level = [0, 0];
var peakTime = [-1e9, -1e9];
var lastVu = 0;               // time of the last vu message
var STALE_MS = 100;           // no vu messages for this long = audio stopped / device off
var FALL = 0.8;               // per-tick needle fall when audio stopped (~300 ms to rest)

var MAX_RATIO = Math.pow(10, 3 / 20);          // +3 VU = end of scale
var PEAK_THRESH = Math.pow(10, PEAK_THRESH_DB / 20);
// scale parameter t (deg from vertical) = A0 + p * AR, p = ratio / MAX_RATIO (0 = needle rest)
// chosen so that -20 VU and +3 VU sit symmetrically at +-65 deg
var AR = 139.9;
var A0 = -0.5354 * AR;

// colours
var C_BG = [0.29, 0.29, 0.30, 1];
var C_INK = [0.10, 0.08, 0.06, 1];
var C_RED = [0.80, 0.12, 0.09, 1];
var CHANNELS = [["L", "R"], ["M", "S"]];
var msMode = 0;

function isNum(v) { return typeof v === "number" && !isNaN(v); }

function vu(ch, v) {
    if ((ch !== 0 && ch !== 1) || !isNum(v)) return;
    level[ch] = v > 0 ? v : 0;
    lastVu = new Date().getTime();
    if (ch === 1) mgraphics.redraw();
}

function pk(ch, v) {
    if ((ch !== 0 && ch !== 1) || !isNum(v)) return;
    if (v < PEAK_THRESH) return;
    var t = new Date().getTime();
    if (msMode) peakTime[0] = peakTime[1] = t;
    else peakTime[ch] = t;
}

function ref(i) {
    if (!isNum(i)) return;
    i = Math.max(0, Math.min(REFS.length - 1, Math.floor(i)));
    refDb = REFS[i];
    mgraphics.redraw();
}

function peak(i) {
    if (!isNum(i)) return;
    peakOn = (i == 0) ? 1 : 0;
    mgraphics.redraw();
}

function mode(i) {
    if (!isNum(i)) return;
    msMode = (i == 1) ? 1 : 0;
    mgraphics.redraw();
}

function bang() { mgraphics.redraw(); }

// When vu messages stop (device switched off, audio engine stopped) let the needle fall
// back and the peak LED fade out instead of freezing on the last frame.
function tick() {
    var now = new Date().getTime();
    if (now - lastVu < STALE_MS) return;          // vu() is driving the redraws
    var busy = false;
    for (var ch = 0; ch < 2; ch++) {
        level[ch] = level[ch] * FALL;
        if (level[ch] < 1e-4) level[ch] = 0; else busy = true;   // ~ -80 dBFS: needle at rest
        if (now - peakTime[ch] < PEAK_HOLD_MS + PEAK_FADE_MS + 100) busy = true;
    }
    if (busy) mgraphics.redraw();
}
var ticker = new Task(tick, this);
ticker.interval = 33;
ticker.repeat();

// After every (re)compile - device load or autowatch reload - ask the patch to resend
// REF / MODE / PEAK, otherwise the defaults above would silently disagree with the UI.
var requestState = new Task(function () { outlet(0, "bang"); }, this);
requestState.schedule(0);

function notifydeleted() {
    ticker.cancel();
    requestState.cancel();
}

// ---------------------------------------------------------------- helpers

function src(c, a) {
    mgraphics.set_source_rgba(c[0], c[1], c[2], a === undefined ? c[3] : a);
}

function dbToP(db) { return Math.pow(10, db / 20) / MAX_RATIO; }

function textAt(str, x, y, align) {
    var m = mgraphics.text_measure(str);
    var dx = align === "center" ? -m[0] / 2 : (align === "right" ? -m[0] : 0);
    mgraphics.move_to(x + dx, y + m[1] * 0.35);
    mgraphics.show_text(str);
}

function rrect(x, y, w, h, r) {
    mgraphics.rectangle_rounded(x, y, w, h, r * 2, r * 2);
}

function circle(x, y, r) {
    mgraphics.arc(x, y, r, 0, Math.PI * 2);
}

function seg(a, b, w) {
    mgraphics.set_line_width(w);
    mgraphics.move_to(a[0], a[1]);
    mgraphics.line_to(b[0], b[1]);
    mgraphics.stroke();
}

// The scale is a flat ellipse (like a real meter face) centred above the needle pivot.
// S.pt(k, p): point on the ellipse grown by k (in face units) at needle position p.
function Scale(cx, cy, u) {
    this.cx = cx;
    this.sy = cy - 0.30 * u;     // ellipse centre
    this.rx = 0.88 * u;
    this.ry = 0.38 * u;
    this.u = u;
}
Scale.prototype.pt = function (k, p) {
    var t = (A0 + p * AR) * Math.PI / 180;
    var g = k * this.u;
    return [this.cx + (this.rx + g) * Math.sin(t), this.sy - (this.ry + g) * Math.cos(t)];
};

// ---------------------------------------------------------------- drawing

function paint() {
    var size = mgraphics.size;   // actual drawing surface (presentation or patching view)
    drawAll(size[0], size[1]);
}

function drawAll(W, H) {
    src(C_BG);
    mgraphics.rectangle(0, 0, W, H);
    mgraphics.fill();

    var pad = 4, gap = 8;
    var mh = H - 2 * pad;
    var mw = Math.min((W - 2 * pad - gap) / 2, mh * 1.7);   // keep the meter proportions
    var x0 = (W - 2 * mw - gap) / 2;
    var now = new Date().getTime();
    for (var ch = 0; ch < 2; ch++) {
        drawMeter(x0 + ch * (mw + gap), pad, mw, mh, ch, now);
    }
    // thin divider between the meters
    mgraphics.set_source_rgba(1, 1, 1, 0.18);
    mgraphics.rectangle(W / 2 - 0.5, pad + mh * 0.08, 1, mh * 0.84);
    mgraphics.fill();
}

function ledLevel(ch, now) {
    if (!peakOn) return 0;
    var dt = now - peakTime[ch];
    if (dt < PEAK_HOLD_MS) return 1;
    if (dt < PEAK_HOLD_MS + PEAK_FADE_MS) return 1 - (dt - PEAK_HOLD_MS) / PEAK_FADE_MS;
    return 0;
}

function drawHousing(x, y, w, h, hMain, tw) {
    var g, cx = x + w / 2;
    var r = h * 0.11;
    // drop shadow
    mgraphics.set_source_rgba(0, 0, 0, 0.35);
    rrect(x + 1, y + 2, w, hMain, r);
    mgraphics.fill();
    rrect(cx - tw / 2 + 1, y + h * 0.55 + 2, tw, h * 0.45 - 1, r * 0.6);
    mgraphics.fill();

    g = mgraphics.pattern_create_linear(0, y, 0, y + h);
    g.add_color_stop_rgba(0, 0.20, 0.20, 0.20, 1);
    g.add_color_stop_rgba(0.5, 0.11, 0.11, 0.11, 1);
    g.add_color_stop_rgba(1, 0.06, 0.06, 0.06, 1);
    mgraphics.set_source(g);
    rrect(x, y, w, hMain, r);
    mgraphics.fill();
    rrect(cx - tw / 2, y + h * 0.55, tw, h * 0.45, r * 0.6);
    mgraphics.fill();

    // raised lip highlight
    mgraphics.set_source_rgba(1, 1, 1, 0.10);
    mgraphics.set_line_width(1);
    rrect(x + 0.5, y + 0.5, w - 1, hMain - 1, r);
    mgraphics.stroke();
    // inner groove
    var b = h * 0.045;
    mgraphics.set_source_rgba(0, 0, 0, 0.6);
    mgraphics.set_line_width(Math.max(1, h * 0.012));
    rrect(x + b, y + b, w - 2 * b, hMain - 2 * b, r * 0.75);
    mgraphics.stroke();
}

function drawFace(fx, fy, fw, fh) {
    var g, u = fh;
    var cx = fx + fw / 2;
    // warm backlight
    g = mgraphics.pattern_create_radial(cx, fy + fh * 0.45, 0, cx, fy + fh * 0.45, fw * 0.62);
    g.add_color_stop_rgba(0, 1.00, 0.89, 0.70, 1);
    g.add_color_stop_rgba(0.55, 0.98, 0.80, 0.55, 1);
    g.add_color_stop_rgba(1, 0.82, 0.56, 0.30, 1);
    mgraphics.set_source(g);
    rrect(fx, fy, fw, fh, u * 0.07);
    mgraphics.fill();

    // soft vertical light streaks
    var streaks = [[0.18, 0.10, 0.10], [0.47, 0.16, 0.08], [0.70, 0.08, 0.07]];
    for (var i = 0; i < streaks.length; i++) {
        var sx = fx + fw * streaks[i][0], sw = fw * streaks[i][1];
        g = mgraphics.pattern_create_linear(sx, 0, sx + sw, 0);
        g.add_color_stop_rgba(0, 1, 1, 1, 0);
        g.add_color_stop_rgba(0.5, 1, 0.97, 0.9, streaks[i][2]);
        g.add_color_stop_rgba(1, 1, 1, 1, 0);
        mgraphics.set_source(g);
        mgraphics.rectangle(sx, fy, sw, fh);
        mgraphics.fill();
    }

    // shadow from the housing along the top and sides
    g = mgraphics.pattern_create_linear(0, fy, 0, fy + fh * 0.16);
    g.add_color_stop_rgba(0, 0.25, 0.12, 0, 0.45);
    g.add_color_stop_rgba(1, 0.25, 0.12, 0, 0);
    mgraphics.set_source(g);
    mgraphics.rectangle(fx, fy, fw, fh * 0.16);
    mgraphics.fill();
    g = mgraphics.pattern_create_linear(fx, 0, fx + fw * 0.06, 0);
    g.add_color_stop_rgba(0, 0.25, 0.12, 0, 0.30);
    g.add_color_stop_rgba(1, 0.25, 0.12, 0, 0);
    mgraphics.set_source(g);
    mgraphics.rectangle(fx, fy, fw * 0.06, fh);
    mgraphics.fill();
    g = mgraphics.pattern_create_linear(fx + fw, 0, fx + fw * 0.94, 0);
    g.add_color_stop_rgba(0, 0.25, 0.12, 0, 0.30);
    g.add_color_stop_rgba(1, 0.25, 0.12, 0, 0);
    mgraphics.set_source(g);
    mgraphics.rectangle(fx + fw * 0.94, fy, fw * 0.06, fh);
    mgraphics.fill();
}

function drawScale(S, u) {
    var i, a, b, p;
    var lw = Math.max(1, u * 0.022);

    // red zone band 0 .. +3
    var p0 = dbToP(0), p3 = dbToP(3), steps = 24;
    src(C_RED);
    for (i = 0; i <= steps; i++) {
        p = p0 + (p3 - p0) * i / steps;
        a = S.pt(-0.035, p);
        if (i === 0) mgraphics.move_to(a[0], a[1]); else mgraphics.line_to(a[0], a[1]);
    }
    for (i = steps; i >= 0; i--) {
        p = p0 + (p3 - p0) * i / steps;
        a = S.pt(0.02 + 0.015 * i / steps, p);
        mgraphics.line_to(a[0], a[1]);
    }
    mgraphics.close_path();
    mgraphics.fill();

    // major dashes
    var majors = [-20, -10, -7, -5, -3, -2, -1, 0];
    src(C_INK);
    for (i = 0; i < majors.length; i++) {
        p = dbToP(majors[i]);
        seg(S.pt(-0.03, p), S.pt(0.04, p), lw * 1.4);
    }
    // red ticks
    src(C_RED);
    var reds = [1, 2, 3];
    for (i = 0; i < reds.length; i++) {
        p = dbToP(reds[i]);
        seg(S.pt(0.02, p), S.pt(0.075, p), lw);
    }
    // minor dots
    src(C_INK);
    var minors = [-15, -12, -8.5, -6, -4, -2.5, -1.5, -0.5];
    for (i = 0; i < minors.length; i++) {
        a = S.pt(0.0, dbToP(minors[i]));
        circle(a[0], a[1], u * 0.017);
        mgraphics.fill();
    }

    // dB numerals
    mgraphics.select_font_face("Arial Bold");
    mgraphics.set_font_size(Math.max(7, u * 0.135));
    var labels = [[-20, "20"], [-10, "10"], [-7, "7"], [-5, "5"], [-3, "3"], [-2, "2"],
                  [-1, "1"], [0, "0"], [1, "1"], [2, "2"], [3, "3"]];
    for (i = 0; i < labels.length; i++) {
        src(labels[i][0] > 0 ? C_RED : C_INK);
        a = S.pt(0.13, dbToP(labels[i][0]));
        textAt(labels[i][1], a[0], a[1], "center");
    }

    // percent row
    src(C_INK);
    for (var pc = 0; pc <= 100; pc += 10) {
        a = S.pt(-0.11, pc / 100 / MAX_RATIO);
        circle(a[0], a[1], u * (pc % 20 === 0 ? 0.014 : 0.009));
        mgraphics.fill();
    }
    mgraphics.select_font_face("Arial");
    mgraphics.set_font_size(Math.max(5, u * 0.07));
    for (pc = 0; pc <= 100; pc += 20) {
        a = S.pt(-0.19, pc / 100 / MAX_RATIO);
        textAt(String(pc), a[0], a[1], "center");
    }
}

function drawLed(x, y, r, lvl) {
    var g;
    if (lvl > 0) {
        g = mgraphics.pattern_create_radial(x, y, r * 0.5, x, y, r * 3.2);
        g.add_color_stop_rgba(0, 1, 0.15, 0.05, 0.55 * lvl);
        g.add_color_stop_rgba(1, 1, 0.15, 0.05, 0);
        mgraphics.set_source(g);
        circle(x, y, r * 3.2);
        mgraphics.fill();
    }
    mgraphics.set_source_rgba(0.12, 0.08, 0.05, 1);
    circle(x, y, r * 1.25);
    mgraphics.fill();
    g = mgraphics.pattern_create_radial(x - r * 0.3, y - r * 0.3, 0, x, y, r);
    g.add_color_stop_rgba(0, 0.30 + 0.70 * lvl, 0.12 + 0.55 * lvl, 0.10 + 0.40 * lvl, 1);
    g.add_color_stop_rgba(1, 0.10 + 0.80 * lvl, 0.04 + 0.06 * lvl, 0.03 + 0.03 * lvl, 1);
    mgraphics.set_source(g);
    circle(x, y, r);
    mgraphics.fill();
}

function drawMeter(x, y, w, h, ch, now) {
    var hMain = h * 0.86;
    var tw = w * 0.30;
    drawHousing(x, y, w, h, hMain, tw);

    var b = h * 0.075;
    var fx = x + b, fy = y + b, fw = w - 2 * b, fh = hMain - 2 * b;
    var u = fh;
    var cx = fx + fw / 2;
    var cy = fy + fh;               // needle pivot at the bottom edge of the face
    drawFace(fx, fy, fw, fh);

    var S = new Scale(cx, cy, u);
    drawScale(S, u);

    // corner signs
    mgraphics.select_font_face("Arial Bold");
    mgraphics.set_font_size(Math.max(9, u * 0.22));
    src(C_INK, 0.85);
    seg([fx + u * 0.08, fy + u * 0.16], [fx + u * 0.22, fy + u * 0.16], Math.max(1.2, u * 0.025));
    src(C_RED);
    var px = fx + fw - u * 0.15, py = fy + u * 0.16, ps = u * 0.07;
    seg([px - ps, py], [px + ps, py], Math.max(1.2, u * 0.025));
    seg([px, py - ps], [px, py + ps], Math.max(1.2, u * 0.025));

    // channel letter and VU caption
    mgraphics.select_font_face("Arial");
    mgraphics.set_font_size(Math.max(9, u * 0.21));
    src(C_INK, 0.85);
    textAt(CHANNELS[msMode][ch], cx, cy - u * 0.32, "center");
    mgraphics.select_font_face("Arial Bold");
    mgraphics.set_font_size(Math.max(8, u * 0.17));
    src(C_INK);
    textAt("VU", fx + fw - u * 0.06, cy - u * 0.12, "right");

    // peak LED under the +3 mark
    drawLed(fx + fw - u * 0.10, cy - u * 0.31, u * 0.035, ledLevel(ch, now));

    // needle (shadow first)
    var ratio = level[ch] * Math.SQRT2 / Math.pow(10, refDb / 20);
    var pn = Math.max(0, Math.min(1.05, ratio / MAX_RATIO));
    var tip = S.pt(0.07, pn);
    mgraphics.set_line_cap("round");
    mgraphics.set_source_rgba(0.35, 0.18, 0.02, 0.22);
    seg([cx + u * 0.03, cy], [tip[0] + u * 0.04, tip[1] + u * 0.03], Math.max(1.2, u * 0.018));
    mgraphics.set_source_rgba(0.04, 0.04, 0.04, 1);
    seg([cx, cy], tip, Math.max(1, u * 0.013));
    mgraphics.set_line_cap("butt");

    // glass pivot dome
    var dr = u * 0.20, g;
    g = mgraphics.pattern_create_radial(cx - dr * 0.25, cy - dr * 0.6, 0, cx, cy, dr);
    g.add_color_stop_rgba(0, 0.86, 0.86, 0.82, 1);
    g.add_color_stop_rgba(0.6, 0.50, 0.50, 0.47, 1);
    g.add_color_stop_rgba(1, 0.20, 0.20, 0.19, 1);
    mgraphics.set_source(g);
    mgraphics.arc(cx, cy, dr, Math.PI, 0);
    mgraphics.close_path();
    mgraphics.fill();
    mgraphics.set_source_rgba(0.08, 0.08, 0.08, 1);
    mgraphics.set_line_width(Math.max(1, u * 0.03));
    mgraphics.arc(cx, cy, dr, Math.PI, 0);
    mgraphics.stroke();

    // glass reflection over the face
    g = mgraphics.pattern_create_linear(0, fy, 0, fy + fh * 0.45);
    g.add_color_stop_rgba(0, 1, 1, 1, 0.14);
    g.add_color_stop_rgba(1, 1, 1, 1, 0);
    mgraphics.set_source(g);
    rrect(fx, fy, fw, fh * 0.45, u * 0.07);
    mgraphics.fill();

    // screw in the bottom tab
    var sy = y + hMain + (h - hMain) * 0.35, sr = Math.max(3, h * 0.055);
    g = mgraphics.pattern_create_radial(cx - sr * 0.3, sy - sr * 0.3, 0, cx, sy, sr);
    g.add_color_stop_rgba(0, 0.32, 0.32, 0.32, 1);
    g.add_color_stop_rgba(1, 0.05, 0.05, 0.05, 1);
    mgraphics.set_source(g);
    circle(cx, sy, sr);
    mgraphics.fill();
    mgraphics.set_source_rgba(0.55, 0.55, 0.55, 0.9);
    seg([cx - sr * 0.55, sy], [cx + sr * 0.55, sy], Math.max(1, sr * 0.22));
    seg([cx, sy - sr * 0.55], [cx, sy + sr * 0.55], Math.max(1, sr * 0.22));
}
