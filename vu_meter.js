// Stereo VU meter display for Max for Live (jsui + mgraphics).
// Two looks on a light panel, chosen with the VIEW parameter:
//   Paper - two flat needle dials (thin ink lines, orange accent)
//   Strip - two horizontal segment bars with the same VU ballistics
// Messages:
//   vu <ch> <float>   - ballistics-filtered level (RMS-equivalent, linear) for channel 0/1
//   pk <ch> <float>   - sample peak (linear) for channel 0/1
//   ref <index>       - index into REFS: -18 / -14 / -12 / -8 / -4 / 0 dBFS  (0 VU reference, sine peak)
//   mode <index>      - 0: L/R, 1: M/S (the patch switches the metered signals)
//   hold <index>      - index into HOLD_MS: max-hold needle off / hold time / infinite
//   view <index>      - index into VIEWS: Paper / Strip
// Click on a meter to reset the hold needles.
// Peak LED: lights when the sample peak reaches -1 dBFS, independent of REF.
// Peaks are always measured on the real L/R signal; in M/S mode both LEDs light together.
// Outlet 0 sends "bang" right after the script (re)loads; the patch routes it to the
// REF / MODE / HOLD / VIEW parameters so they report their current values again.

autowatch = 1;
inlets = 1;
outlets = 1;

mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

// Single source of truth: build_amxd.py reads this line to build the REF menu.
var REFS = [-18, -14, -12, -8, -4, 0];
// Single source of truth for the HOLD menu (read by build_amxd.py): 0 = off, -1 = infinite.
var HOLD_MS = [0, 1000, 3000, 10000, -1];
// Single source of truth for the VIEW tab (read by build_amxd.py).
var VIEWS = ["Paper", "Strip"];
var HOLD_RELEASE_MS = 150;   // after the hold time the hold needle falls back with this time constant
var PEAK_THRESH_DB = -1.0;   // LED lights when sample peak reaches this (dBFS)
var PEAK_HOLD_MS = 900;      // LED fully lit time
var PEAK_FADE_MS = 400;      // then fades out

var refDb = -18;
var level = [0, 0];
var peakTime = [-1e9, -1e9];
var lastVu = 0;               // time of the last vu message
var STALE_MS = 100;           // no vu messages for this long = audio stopped / device off
var FALL = 0.8;               // per-tick needle fall when audio stopped (~300 ms to rest)

var MAX_RATIO = Math.pow(10, 3 / 20);          // +3 VU = end of scale
var PEAK_THRESH = Math.pow(10, PEAK_THRESH_DB / 20);
var SPAN = 48;                // Paper dial: needle swings +-SPAN deg, linear in amplitude
var STRIP_MIN = -20;          // Strip bars: dB-linear scale STRIP_MIN .. +3 VU

// colours (C_BG must match the panel colour in build_amxd.py)
var C_BG = hex("#e8e6e1");
var C_FACE = hex("#f8f7f3");
var C_INK = hex("#1d1d1d");
var C_ACC = hex("#ff5a1f");
var C_MUTED = hex("#9a968c");
var C_TXT = hex("#55524b");
var C_OFF = hex("#dcd9d1");
var C_OFF_ACC = hex("#f3c9b6");
var CHANNELS = [["L", "R"], ["M", "S"]];
var msMode = 0;
var viewIdx = 0;
var holdMs = 0;               // 0 = off, -1 = infinite, else hold time in ms
var holdLv = [0, 0];          // held maximum level per channel (same units as level)
var holdTime = [0, 0];        // when the current maximum was reached
var lastHoldUpdate = 0;

function hex(s) {
    return [parseInt(s.substr(1, 2), 16) / 255, parseInt(s.substr(3, 2), 16) / 255,
            parseInt(s.substr(5, 2), 16) / 255, 1];
}

function isNum(v) { return typeof v === "number" && !isNaN(v); }

function vu(ch, v) {
    if ((ch !== 0 && ch !== 1) || !isNum(v)) return;
    level[ch] = v > 0 ? v : 0;
    lastVu = new Date().getTime();
    if (ch === 1) {
        updateHold(lastVu);
        mgraphics.redraw();
    }
}

// Track the maximum needle level; release it after holdMs (never when infinite).
function updateHold(now) {
    var dt = now - lastHoldUpdate;
    lastHoldUpdate = now;
    if (holdMs === 0) return;
    var fall = Math.exp(-Math.max(0, Math.min(dt, 200)) / HOLD_RELEASE_MS);
    for (var ch = 0; ch < 2; ch++) {
        if (level[ch] >= holdLv[ch]) {
            holdLv[ch] = level[ch];
            holdTime[ch] = now;
        } else if (holdMs > 0 && now - holdTime[ch] > holdMs) {
            holdLv[ch] = Math.max(level[ch], holdLv[ch] * fall);
        }
    }
}

function resetHold() {
    var now = new Date().getTime();
    for (var ch = 0; ch < 2; ch++) {
        holdLv[ch] = level[ch];
        holdTime[ch] = now;
    }
    mgraphics.redraw();
}

function onclick() { resetHold(); }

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

function mode(i) {
    if (!isNum(i)) return;
    msMode = (i == 1) ? 1 : 0;
    resetHold();   // the meters now show different signals
}

function hold(i) {
    if (!isNum(i)) return;
    i = Math.max(0, Math.min(HOLD_MS.length - 1, Math.floor(i)));
    holdMs = HOLD_MS[i];
    resetHold();
}

function view(i) {
    if (!isNum(i)) return;
    viewIdx = Math.max(0, Math.min(VIEWS.length - 1, Math.floor(i)));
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
    updateHold(now);
    for (ch = 0; ch < 2; ch++) {
        if (holdLv[ch] < 1e-4) holdLv[ch] = 0;
        else if (holdMs > 0) busy = true;           // hold needle still releasing
    }
    if (busy) mgraphics.redraw();
}
var ticker = new Task(tick, this);
ticker.interval = 33;
ticker.repeat();

// After every (re)compile - device load or autowatch reload - ask the patch to resend
// REF / MODE / HOLD / VIEW, otherwise the defaults above would silently disagree with the UI.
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

function mix(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1];
}

function textAt(str, x, y, align) {
    var m = mgraphics.text_measure(str);
    var dx = align === "center" ? -m[0] / 2 : (align === "right" ? -m[0] : 0);
    mgraphics.move_to(x + dx, y + m[1] * 0.35);
    mgraphics.show_text(str);
}

function font(face, size) {
    mgraphics.select_font_face(face);
    mgraphics.set_font_size(size);
}

function rrect(x, y, w, h, r) {
    mgraphics.rectangle_rounded(x, y, w, h, r * 2, r * 2);
}

// move_to first: arc() would otherwise add a line from the current point (e.g. after show_text)
function circle(x, y, r) {
    mgraphics.move_to(x + r, y);
    mgraphics.arc(x, y, r, 0, Math.PI * 2);
}

function seg(a, b, w) {
    mgraphics.set_line_width(w);
    mgraphics.move_to(a[0], a[1]);
    mgraphics.line_to(b[0], b[1]);
    mgraphics.stroke();
}

// level (linear, RMS-equivalent) -> VU relative to REF (a sine peaking at REF reads 0 VU)
function toVu(lv) {
    return lv > 0 ? 20 * Math.log(lv * Math.SQRT2 / Math.pow(10, refDb / 20)) / Math.LN10 : -Infinity;
}

function vuText(db) {
    if (db < -40) return "-inf";
    return (db > 0.05 ? "+" : "") + db.toFixed(1);
}

function ledLevel(ch, now) {
    var dt = now - peakTime[ch];
    if (dt < PEAK_HOLD_MS) return 1;
    if (dt < PEAK_HOLD_MS + PEAK_FADE_MS) return 1 - (dt - PEAK_HOLD_MS) / PEAK_FADE_MS;
    return 0;
}

function holdOn(ch) { return holdMs !== 0 && holdLv[ch] > 0; }

// ---------------------------------------------------------------- drawing

function paint() {
    var size = mgraphics.size;   // actual drawing surface (presentation or patching view)
    var now = new Date().getTime();
    src(C_BG);
    mgraphics.rectangle(0, 0, size[0], size[1]);
    mgraphics.fill();
    mgraphics.set_line_cap("round");
    if (viewIdx === 1) drawStrip(size[0], size[1], now);
    else drawPaper(size[0], size[1], now);
    mgraphics.set_line_cap("butt");
}

// ---- Paper: two flat needle dials

function drawPaper(W, H, now) {
    var pad = 10, gap = 10;
    var fw = (W - 2 * pad - gap) / 2, fh = H - pad - 2;
    for (var ch = 0; ch < 2; ch++) {
        drawDial(pad + ch * (fw + gap), pad, fw, fh, ch, now);
    }
}

// needle position 0..1 (0 = rest, 1 = +3 VU) -> angle in degrees from vertical
function dialAngle(p) { return -SPAN + 2 * SPAN * Math.max(0, Math.min(1.04, p)); }
function dbAngle(db) { return dialAngle(Math.pow(10, db / 20) / MAX_RATIO); }
function lvAngle(lv) { return dialAngle(lv * Math.SQRT2 / Math.pow(10, refDb / 20) / MAX_RATIO); }

function polar(cx, cy, r, deg) {
    var t = deg * Math.PI / 180;
    return [cx + r * Math.sin(t), cy - r * Math.cos(t)];
}

function dialArc(cx, cy, r, d0, d1) {
    var p = polar(cx, cy, r, d0);
    mgraphics.move_to(p[0], p[1]);
    mgraphics.arc(cx, cy, r, (d0 - 90) * Math.PI / 180, (d1 - 90) * Math.PI / 180);
}

function drawDial(fx, fy, fw, fh, ch, now) {
    var i, a, b, d;
    src(C_FACE);
    rrect(fx, fy, fw, fh, 10);
    mgraphics.fill();

    var cx = fx + fw / 2, cy = fy + fh - 8;
    // leave room above the arc for the numerals
    var r = Math.min(fh - 42, (fw / 2 - 18) / Math.sin(SPAN * Math.PI / 180));

    // scale line, accent band over 0 .. +3
    src(C_INK);
    mgraphics.set_line_width(1.2);
    dialArc(cx, cy, r, -SPAN, dbAngle(0));
    mgraphics.stroke();
    src(C_ACC);
    mgraphics.set_line_width(3.5);
    mgraphics.set_line_cap("butt");
    dialArc(cx, cy, r + 1.2, dbAngle(0), SPAN);
    mgraphics.stroke();
    mgraphics.set_line_cap("round");

    // dB ticks outside the arc: long ones carry a numeral above, short ones in between
    var majors = [-20, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3];
    var minors = [-15, -12, -9, -8, -6, -4, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5];
    for (i = 0; i < minors.length; i++) {
        d = dbAngle(minors[i]);
        src(minors[i] > 0 ? C_ACC : C_INK);
        seg(polar(cx, cy, r, d), polar(cx, cy, r + 4, d), 1);
    }
    font("Arial", 10);
    for (i = 0; i < majors.length; i++) {
        d = dbAngle(majors[i]);
        src(majors[i] > 0 ? C_ACC : C_INK);
        seg(polar(cx, cy, r, d), polar(cx, cy, r + 7, d), 1.2);
        src(majors[i] > 0 ? C_ACC : C_TXT);
        a = polar(cx, cy, r + 15, d);
        textAt((majors[i] > 0 ? "+" : "") + Math.abs(majors[i]), a[0], a[1], "center");
    }

    // percent-of-0-VU row inside the arc, like on a classic meter face
    src(C_MUTED);
    for (var pc = 0; pc <= 100; pc += 10) {
        d = dialAngle(pc / 100 / MAX_RATIO);
        seg(polar(cx, cy, r - 3, d), polar(cx, cy, r - (pc % 50 === 0 ? 8 : 6), d), 1);
    }
    font("Arial", 9);
    for (pc = 0; pc <= 100; pc += 50) {
        a = polar(cx, cy, r - 16, dialAngle(pc / 100 / MAX_RATIO));
        textAt(String(pc), a[0], a[1], "center");
    }
    a = polar(cx, cy, r - 16, SPAN - 3);
    textAt("%", a[0], a[1], "center");

    // channel letter, VU caption, peak LED
    font("Arial Bold", 12);
    src(C_INK);
    textAt(CHANNELS[msMode][ch], fx + 12, fy + fh - 12, "left");
    font("Arial", 11);
    src(C_MUTED);
    textAt("VU", fx + fw - 12, fy + fh - 12, "right");
    src(mix(C_OFF, C_ACC, ledLevel(ch, now)));
    circle(fx + fw - 14, fy + 14, 4);
    mgraphics.fill();

    // hold needle (thin, accent), then the main needle and pivot
    if (holdOn(ch)) {
        src(C_ACC, 0.75);
        seg([cx, cy], polar(cx, cy, r + 2, lvAngle(holdLv[ch])), 1);
    }
    src(C_INK);
    seg([cx, cy], polar(cx, cy, r + 6, lvAngle(level[ch])), 1.8);
    src(C_ACC);
    circle(cx, cy, 5);
    mgraphics.fill();
}

// ---- Strip: two horizontal segment bars

function drawStrip(W, H, now) {
    var X0 = 36, X1 = W - 36, bh = 20;
    var rows = [36, 70];
    var span = 3 - STRIP_MIN;
    function xOf(db) { return X0 + (db - STRIP_MIN) / span * (X1 - X0); }
    var ch, x, i;

    // header: title and numeric readout
    font("Arial Bold", 12);
    src(C_INK);
    textAt("VU", 14, 18, "left");
    font("Arial", 11);
    src(C_TXT);
    textAt(CHANNELS[msMode][0] + " " + vuText(toVu(level[0])) + "    " +
           CHANNELS[msMode][1] + " " + vuText(toVu(level[1])), X1, 18, "right");

    for (ch = 0; ch < 2; ch++) {
        var y = rows[ch], db = toVu(level[ch]);
        font("Arial Bold", 12);
        src(C_INK);
        textAt(CHANNELS[msMode][ch], 18, y + bh / 2, "center");

        for (x = X0; x + 6 <= X1 + 0.01; x += 8) {
            var v = STRIP_MIN + (x + 3 - X0) / (X1 - X0) * span;
            var on = v <= db;
            src(v > 0 ? (on ? C_ACC : C_OFF_ACC) : (on ? C_INK : C_OFF));
            rrect(x, y, 6, bh, 1.5);
            mgraphics.fill();
        }

        if (holdOn(ch)) {
            var hdb = toVu(holdLv[ch]);
            if (hdb > STRIP_MIN) {
                src(C_ACC);
                mgraphics.rectangle(Math.min(xOf(hdb), X1) - 1.25, y - 3, 2.5, bh + 6);
                mgraphics.fill();
            }
        }

        src(mix(C_OFF, C_ACC, ledLevel(ch, now)));
        circle(W - 20, y + bh / 2, 5);
        mgraphics.fill();
    }

    // scale
    var ticks = [-20, -15, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3];
    var labels = [-20, -10, -7, -5, -3, 0, 3];
    for (i = 0; i < ticks.length; i++) {
        src(ticks[i] > 0 ? C_ACC : C_MUTED);
        x = xOf(ticks[i]);
        seg([x, 98], [x, 102], 1);
    }
    font("Arial", 11);
    for (i = 0; i < labels.length; i++) {
        src(labels[i] > 0 ? C_ACC : C_TXT);
        textAt((labels[i] > 0 ? "+" : "") + labels[i], xOf(labels[i]), 113, "center");
    }
}
