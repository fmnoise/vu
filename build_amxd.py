#!/usr/bin/env python3
"""Generate "VU Meter.amxd" (Max for Live audio effect) next to this script.

Signal flow per channel:
  plugin~ -> [L/R or M/S selector~] -> abs~ -> onepole~ 3.537 -> onepole~ 3.537 -> *~ 1.1107 -> snapshot~ 16 -> jsui
  (two cascaded 45 ms one-poles = critically damped needle, ~300 ms to 99 %,
   average-responding and scaled to read RMS on a sine, like a real VU meter)
  plugin~ -> peakamp~ 16 -> jsui (peak LED, always on the real L/R signal)
STRIP toggle: off = Paper (needle dials), on = Strip (horizontal bars), drawn by the same jsui.
HOLD menu: max-hold needle off / hold time / infinite; click a meter to reset it.
M/S mode: M = (L + R) / 2, S = (L - R) / 2, chosen by the MODE tab.
Audio is passed through untouched.

The display script vu_meter.js is NOT embedded: keep it next to the .amxd, or open the
device in Max and press Freeze before sharing the .amxd on its own.
"""
import json
import os
import re
import struct

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "VU Meter.amxd")
JS_NAME = "vu_meter.js"

# REF and HOLD values come from vu_meter.js (single source of truth: the menus send an
# index into these lists)
_JS = open(os.path.join(HERE, JS_NAME), encoding="utf-8").read()


def js_int_list(name):
    m = re.search(r"var " + name + r" = \[([^\]]*)\];", _JS)
    if not m:
        raise SystemExit(f"cannot find 'var {name} = [...]' in {JS_NAME}")
    return [int(v) for v in m.group(1).split(",")]


def js_str_list(name):
    m = re.search(r"var " + name + r" = \[([^\]]*)\];", _JS)
    if not m:
        raise SystemExit(f"cannot find 'var {name} = [...]' in {JS_NAME}")
    return re.findall(r'"([^"]*)"', m.group(1))


def hold_label(ms):
    return "Off" if ms == 0 else ("\u221e" if ms < 0 else f"{ms / 1000:g} s")


REFS = js_int_list("REFS")
HOLDS = js_int_list("HOLD_MS")
VIEWS = js_str_list("VIEWS")

DEVICE_W = 440
JSUI_H = 136

boxes = []
lines = []


def box(id_, maxclass, rect, **kw):
    b = {"id": id_, "maxclass": maxclass, "patching_rect": rect}
    b.update(kw)
    boxes.append({"box": b})
    return id_


def obj(id_, text, rect, ins, outs):
    return box(id_, "newobj", rect, text=text, numinlets=ins,
               numoutlets=len(outs), outlettype=outs)


def wire(src, so, dst, di):
    lines.append({"patchline": {"source": [src, so], "destination": [dst, di]}})


def rgba(hexstr, a=1.0):
    h = hexstr.lstrip("#")
    return [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)] + [a]


BG = rgba("#e8e6e1")  # same as C_BG in vu_meter.js
BTN_OFF = rgba("#dcd9d1")
BTN_ON = rgba("#1d1d1d")
TXT = rgba("#2a2a2a")
TXT_ON = rgba("#f8f7f3")
LABEL = rgba("#55524b")
ACCENT = rgba("#ff5a1f")

# ---- background + display
box("obj-bg", "panel", [700, 20, 120, 40],
    background=1, presentation=1, presentation_rect=[0, 0, DEVICE_W, 169],
    bgcolor=BG, bgfillcolor_type="color", bgfillcolor_color=BG,
    border=0, rounded=0, mode=0, numinlets=1, numoutlets=0, ignoreclick=1)

box("obj-jsui", "jsui", [40, 460, DEVICE_W, JSUI_H],
    filename=JS_NAME, numinlets=1, numoutlets=1, outlettype=[""],
    ignoreclick=0,  # click on a meter resets the hold needles
    border=0, presentation=1, presentation_rect=[0, 0, DEVICE_W, JSUI_H],
    parameter_enable=0)

# ---- audio i/o
obj("obj-in", "plugin~", [40, 20, 60, 22], 2, ["signal", "signal"])
obj("obj-out", "plugout~", [40, 560 + JSUI_H, 60, 22], 2, ["signal", "signal"])
wire("obj-in", 0, "obj-out", 0)
wire("obj-in", 1, "obj-out", 1)

# ---- M/S matrix + source selectors (input 1 = L/R, input 2 = M/S)
obj("obj-sum", "+~", [140, 50, 40, 22], 2, ["signal"])
obj("obj-dif", "-~", [360, 50, 40, 22], 2, ["signal"])
obj("obj-mid", "*~ 0.5", [140, 80, 50, 22], 2, ["signal"])
obj("obj-side", "*~ 0.5", [360, 80, 50, 22], 2, ["signal"])
for ch, ms in ((0, "obj-mid"), (1, "obj-side")):
    wire("obj-in", 0, "obj-sum" if ch == 0 else "obj-dif", 0)
    wire("obj-in", 1, "obj-sum" if ch == 0 else "obj-dif", 1)
    wire("obj-sum" if ch == 0 else "obj-dif", 0, ms, 0)
    obj(f"obj-sel{ch}", "selector~ 2 1", [140 + ch * 220, 115, 80, 22], 3, ["signal"])
    wire("obj-in", ch, f"obj-sel{ch}", 1)
    wire(ms, 0, f"obj-sel{ch}", 2)

# ---- metering chains
for ch in (0, 1):
    x = 140 + ch * 220
    ids = [f"obj-{n}{ch}" for n in ("abs", "lp1", "lp2", "gain", "snap", "pvu", "pk", "ppk")]
    obj(ids[0], "abs~", [x, 150, 40, 22], 1, ["signal"])
    obj(ids[1], "onepole~ 3.537", [x, 180, 90, 22], 2, ["signal"])
    obj(ids[2], "onepole~ 3.537", [x, 210, 90, 22], 2, ["signal"])
    obj(ids[3], "*~ 1.1107", [x, 240, 70, 22], 2, ["signal"])
    obj(ids[4], "snapshot~ 16", [x, 270, 80, 22], 2, ["float"])
    obj(ids[5], f"prepend vu {ch}", [x, 300, 90, 22], 1, [""])
    obj(ids[6], "peakamp~ 16", [x + 100, 240, 80, 22], 2, ["float"])
    obj(ids[7], f"prepend pk {ch}", [x + 100, 300, 90, 22], 1, [""])
    wire(f"obj-sel{ch}", 0, ids[0], 0)
    for a, b in zip(ids[0:5], ids[1:6]):
        wire(a, 0, b, 0)
    wire("obj-in", ch, ids[6], 0)
    wire(ids[6], 0, ids[7], 0)
    wire(ids[5], 0, "obj-jsui", 0)
    wire(ids[7], 0, "obj-jsui", 0)

# ---- controls
BY = 143  # button row y in presentation


def label(id_, text, prect, rect):
    box(id_, "live.comment", rect, text=text, presentation=1, presentation_rect=prect,
        textcolor=LABEL, fontname="Arial Bold", fontsize=11.0, fontface=1,
        textjustification=0, numinlets=1, numoutlets=0)


def tab(id_, name, items, initial, prect, rect):
    box(id_, "live.tab", rect,
        varname=name, presentation=1, presentation_rect=prect,
        num_lines_patching=1, num_lines_presentation=1,
        numinlets=1, numoutlets=3, outlettype=["", "", "float"],
        parameter_enable=1, spacing_x=5.0,
        fontname="Arial Bold", fontsize=11.0,
        bgcolor=BTN_OFF, bgoncolor=BTN_ON, activebgcolor=BTN_OFF, activebgoncolor=BTN_ON,
        textcolor=TXT, textoncolor=TXT_ON, activetextcolor=TXT, activetextoncolor=TXT_ON,
        bordercolor=BTN_OFF, focusbordercolor=ACCENT,
        saved_attribute_attributes={"valueof": {
            "parameter_enum": items,
            "parameter_initial": [initial],
            "parameter_initial_enable": 1,
            "parameter_longname": name,
            "parameter_shortname": name,
            "parameter_mmax": len(items) - 1,
            "parameter_type": 2,
            "parameter_unitstyle": 9,
        }})


def toggle(id_, name, text, items, prect, rect):
    box(id_, "live.text", rect,
        varname=name, presentation=1, presentation_rect=prect,
        mode=1, text=text, texton=text,
        numinlets=1, numoutlets=2, outlettype=["", ""],
        parameter_enable=1,
        fontname="Arial Bold", fontsize=11.0,
        bgcolor=BTN_OFF, bgoncolor=BTN_ON, activebgcolor=BTN_OFF, activebgoncolor=BTN_ON,
        textcolor=TXT, textoncolor=TXT_ON, activetextcolor=TXT, activetextoncolor=TXT_ON,
        bordercolor=BTN_OFF, focusbordercolor=ACCENT,
        saved_attribute_attributes={"valueof": {
            "parameter_enum": items,
            "parameter_initial": [0],
            "parameter_initial_enable": 1,
            "parameter_longname": name,
            "parameter_shortname": name,
            "parameter_mmax": 1,
            "parameter_type": 2,
            "parameter_unitstyle": 9,
        }})


def menu(id_, name, items, initial, prect, rect):
    box(id_, "live.menu", rect,
        varname=name, presentation=1, presentation_rect=prect,
        numinlets=1, numoutlets=3, outlettype=["", "", "float"],
        parameter_enable=1,
        fontname="Arial Bold", fontsize=11.0,
        # Live draws the open popup list with activebgcolor: keep it the plain button colour
        bgcolor=BTN_OFF, activebgcolor=BTN_OFF,
        textcolor=TXT, activetextcolor=TXT,
        tricolor=ACCENT, activetricolor=ACCENT,
        saved_attribute_attributes={"valueof": {
            "parameter_enum": items,
            "parameter_initial": [initial],
            "parameter_initial_enable": 1,
            "parameter_longname": name,
            "parameter_shortname": name,
            "parameter_mmax": len(items) - 1,
            "parameter_type": 2,
            "parameter_unitstyle": 9,
        }})


label("obj-lref", "REF", [8, BY + 2, 30, 18], [580, 330, 40, 18])
menu("obj-ref", "Ref", [f"{r} dBFS" for r in REFS], 0,
     # live.menu is always 15 px tall: centre it on the 20 px tabs
     [38, BY + 3, 82, 15], [580, 360, 90, 15])
label("obj-lhold", "HOLD", [132, BY + 2, 36, 18], [580, 400, 40, 18])
menu("obj-hold", "Hold", [hold_label(ms) for ms in HOLDS], 0,
     [168, BY + 3, 62, 15], [580, 430, 70, 15])
label("obj-lmode", "MODE", [244, BY + 2, 40, 18], [800, 330, 40, 18])
tab("obj-mode", "Mode", ["L/R", "M/S"], 0, [284, BY, 76, 20], [800, 360, 100, 20])
# STRIP toggle: index into VIEWS (0 = Paper, 1 = Strip)
toggle("obj-view", "View", VIEWS[1].upper(), VIEWS, [372, BY, 60, 20], [960, 360, 60, 20])

# MODE: index 0/1 -> selector~ input 1/2, and tell the display
obj("obj-mode1", "+ 1", [800, 390, 40, 22], 2, ["int"])
obj("obj-pmode", "prepend mode", [850, 390, 80, 22], 1, [""])
wire("obj-mode", 0, "obj-mode1", 0)
wire("obj-mode1", 0, "obj-sel0", 0)
wire("obj-mode1", 0, "obj-sel1", 0)
wire("obj-mode", 0, "obj-pmode", 0)
wire("obj-pmode", 0, "obj-jsui", 0)

# live.text in toggle mode may flip on bang, so the state request goes to an [i] that
# remembers the last value instead of to the toggle itself
obj("obj-viewi", "i", [960, 390, 30, 22], 2, ["int"])
obj("obj-pview", "prepend view", [960, 420, 80, 22], 1, [""])
wire("obj-view", 0, "obj-viewi", 0)
wire("obj-viewi", 0, "obj-pview", 0)
wire("obj-pview", 0, "obj-jsui", 0)

obj("obj-pref", "prepend ref", [580, 390, 80, 22], 1, [""])
obj("obj-phold", "prepend hold", [580, 455, 80, 22], 1, [""])
wire("obj-ref", 0, "obj-pref", 0)
wire("obj-hold", 0, "obj-phold", 0)
wire("obj-pref", 0, "obj-jsui", 0)
wire("obj-phold", 0, "obj-jsui", 0)

# jsui asks for the current parameter values after every (re)load: bang makes each
# live.* object output its value again
for target in ("obj-ref", "obj-mode", "obj-hold", "obj-viewi"):
    wire("obj-jsui", 0, target, 0)

patcher = {"patcher": {
    "fileversion": 1,
    "appversion": {"major": 8, "minor": 6, "revision": 0,
                   "architecture": "x64", "modernui": 1},
    "classnamespace": "box",
    "rect": [100.0, 100.0, 1100.0, 760.0],
    "openrect": [0.0, 0.0, 0.0, 169.0],
    "bglocked": 0,
    "openinpresentation": 1,
    "default_fontsize": 10.0,
    "default_fontface": 0,
    "default_fontname": "Arial Bold",
    "gridonopen": 1,
    "gridsize": [8.0, 8.0],
    "gridsnaponopen": 1,
    "objectsnaponopen": 0,
    "statusbarvisible": 2,
    "toolbarvisible": 1,
    "boxanimatetime": 500,
    "enablehscroll": 1,
    "enablevscroll": 1,
    "devicewidth": float(DEVICE_W),
    "description": "Stereo VU meter: needle dials or horizontal bars",
    "digest": "",
    "tags": "",
    "style": "",
    "subpatcher_template": "",
    "assistshowspatchername": 0,
    "boxes": boxes,
    "lines": lines,
    "dependency_cache": [
        {"name": JS_NAME, "bootpath": ".", "patcherrelativepath": ".",
         "type": "TEXT", "implicit": 1}
    ],
    "latency": 0,
    # Same project block as Live's own "Max Audio Effect.amxd" template; without it
    # Max opens the device with saving disabled and no Freeze button.
    "project": {
        "version": 1,
        "creationdate": 3590052493,
        "modificationdate": 3590052493,
        "viewrect": [0.0, 0.0, 300.0, 500.0],
        "autoorganize": 1,
        "hideprojectwindow": 1,
        "showdependencies": 1,
        "autolocalize": 0,
        "contents": {"patchers": {}},
        "layout": {},
        "searchpath": {},
        "detailsvisible": 0,
        "amxdtype": 1633771873,  # 'aaaa' = audio effect
        "readonly": 0,
        "devpathtype": 0,
        "devpath": ".",
        "sortmode": 0,
        "viewmode": 0,
    },
    "autosave": 0,
}}

body = (json.dumps(patcher, indent=1) + "\n").encode("utf-8") + b"\x00"
data = (b"ampf" + struct.pack("<I", 4) + b"aaaa"
        + b"meta" + struct.pack("<I", 4) + b"\x00\x00\x00\x00"
        + b"ptch" + struct.pack("<I", len(body)) + body)

with open(OUT, "wb") as f:
    f.write(data)
print("wrote", OUT, len(data), "bytes")
