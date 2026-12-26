#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build data/ref.json, data/links.json and data/credits.json for Bex Motors.

Run with python3 -I (isolated mode, stdlib only). Inputs are untrusted data:
they are read as text and parsed; nothing from them is executed.

Usage:
  python3 -I tools/build_ref.py \
      --wiki-dir DIR            directory holding the FineWiki *.jsonl extract
      --links-in FILE           scratch links.json (research list)
      --out-dir DIR             output directory (data/)
      --licence NAME=PATH ...   LICENSE files copied verbatim into credits.json
                                (names: wal33d, vininfo, globalcars)

Rules this script enforces:
  * ref.json rows are either parsed from the wikitext (DIN 72552, VIN year
    codes) or hand-entered from the article and then checked: every number
    and code token in a hand-entered row must occur in its source article.
  * No wikitext, HTML or template markup may remain in any output string.
  * Notes are trimmed to under 160 characters for links.json.
"""

import argparse
import glob
import json
import os
import re
import sys
from collections import OrderedDict
from urllib.parse import urlsplit

NOTE_CAR = "Generic reference. A real car can differ: check the wiring diagram or handbook."

# ---------------------------------------------------------------- wiki input

def load_wiki(wiki_dir):
    """Return {(lang, title): record}; for duplicates keep the newest snapshot."""
    recs = {}
    for path in sorted(glob.glob(os.path.join(wiki_dir, "*.jsonl"))):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                if r.get("kind") != "electrical":
                    continue
                key = (r["lang"], r["title"])
                old = recs.get(key)
                if old is None or (r.get("date_modified") or "") > (old.get("date_modified") or ""):
                    recs[key] = r
    return recs


def wt(recs, lang, title):
    r = recs.get((lang, title))
    if r is None:
        sys.exit("missing source article: %s:%s" % (lang, title))
    return r["wikitext"], r["url"]


# ---------------------------------------------------------------- cleaning

def clean(s):
    """Strip wiki markup from one cell and return plain text."""
    s = re.sub(r"<ref[^>]*/>|<ref[^>]*>.*?</ref>", "", s, flags=re.S)
    s = re.sub(r"\{\{[^{}]*\}\}", "", s)
    s = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", s)
    s = s.replace("'''", "").replace("''", "")
    s = s.replace("&nbsp;", " ").replace("<br />", "; ").replace("<br>", "; ")
    s = re.sub(r"<[^>]+>", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def check_plain(text):
    bad = re.search(r"\[\[|\]\]|\{\{|\}\}|''|<[a-zA-Z/!]|&[a-z]+;|\|", text)
    if bad:
        sys.exit("wikitext left in output: %r" % text)


# ---------------------------------------------------------------- DIN 72552

DIN_IDS = {
    "Ignition system": "din72552-ignition",
    "Preheat (Diesel engines)": "din72552-preheat",
    "Starter": "din72552-starter",
    "Battery": "din72552-battery",
    "Electric motors": "din72552-motors",
    "Indicators": "din72552-indicators",
    "AC generator": "din72552-ac-generator",
    "Generator, voltage regulator": "din72552-generator",
    "Lights": "din72552-lights",
    "Window wiper/washer": "din72552-wipers",
    "Acoustic warning": "din72552-acoustic",
    "Switches": "din72552-switches",
    "Relay": "din72552-relay",
    "Relay contacts": "din72552-relay-contacts",
    "Additional": "din72552-additional",
}

DIN_NOTES = {
    "Lights": ("Disagreement not resolved: the English article lists 54g twice (lights, and magnetic "
               "valves for trailer brakes under Additional). The German Klemmenbezeichnung page says "
               "54g is the rear fog lamp. The ISO 11446 table says 54G is rear fog or +12 V."),
    "Acoustic warning": ("The German page calls terminal 71 the horn (Horn), the English article says beeper."),
    "Switches": ("Wording differs from the German page (81/82: opener and normally open, Wechsler/Öffner, "
                 "Schließer). Not resolved here."),
    "Relay": ("Coil terminals agree with the German page (85 minus, 86 plus)."),
    "Relay contacts": ("Disagreement not resolved: this DIN table gives 87 as the common contact (old 30/51), "
                       "87a normally closed, 87b normally open. The English Relay article says 87 is "
                       "normally open and 87a normally closed. The German page says 87 is the input of the "
                       "working circuit (changeover and normally closed), 87a is its output (normally closed), "
                       "and 88 is the input for normally open. See relay-terminals-en."),
    "Ignition system": ("Terminal 15 agrees with the German page (geschaltetes Plus, switched +)."),
    "Battery": ("Terminals 30 and 31 agree with the German page (direct battery + and −)."),
}


def parse_din(wikitext):
    lines = wikitext.split("\n")
    start = next(i for i, l in enumerate(lines) if l.startswith("{|"))
    end = next(i for i in range(start + 1, len(lines)) if lines[i].startswith("|}"))
    sections = OrderedDict()
    cur = None
    cells = []
    hdr = re.compile(r'!\s*colspan="3"\s*\|\s*(.*)$')

    def flush():
        if cur is None:
            return
        if len(cells) % 3:
            sys.exit("DIN parse: section %r has %d cells" % (cur, len(cells)))
        for i in range(0, len(cells), 3):
            sections[cur].append([clean(c) for c in cells[i:i + 3]])
        cells.clear()

    for l in lines[start + 1:end]:
        if l.startswith("|-"):
            continue
        m = hdr.match(l)
        if m:
            flush()
            cur = clean(m.group(1))
            sections[cur] = []
            continue
        if l.startswith("|") and cur is not None:
            cells.append(l[1:])
    flush()
    return sections


def build_din(recs):
    text, url = wt(recs, "en", "DIN 72552")
    secs = parse_din(text)
    out = []
    total = 0
    for name, rows in secs.items():
        if not rows:
            continue
        total += len(rows)
        for row in rows:
            for c in row:
                check_plain(c)
        note = NOTE_CAR
        if name in DIN_NOTES:
            note += " " + DIN_NOTES[name]
        entry = OrderedDict()
        entry["id"] = DIN_IDS.get(name, "din72552-" + re.sub(r"\W+", "-", name.lower()).strip("-"))
        entry["t"] = "DIN 72552 terminals: " + name.lower()
        entry["g"] = "Terminals"
        entry["intro"] = "Labels on automotive wiring (DIN 72552). Old designation is the older label where given."
        entry["cols"] = ["Terminal", "Meaning", "Old designation"]
        entry["rows"] = [[r[0], r[1], r[2]] for r in rows]
        entry["note"] = note
        entry["src"] = url
        out.append(entry)
    print("DIN 72552: %d sections, %d rows parsed" % (len(out), total))
    return out


# ---------------------------------------------------------------- VIN year codes

def build_vin_years(recs):
    text, url = wt(recs, "en", "Vehicle identification number")
    pairs = re.findall(r"\|\s*([A-Z0-9])\s*\|\|\s*(\d{4})", text)
    years = {}
    for code, y in pairs:
        y = int(y)
        if 1980 <= y <= 2039:
            years.setdefault(code, []).append(y)
    if len(pairs) != 60 or any(len(v) != 2 for v in years.values()) or len(years) != 30:
        sys.exit("VIN year table: unexpected shape (%d pairs, %d codes)" % (len(pairs), len(years)))
    rows = []
    for code, ys in sorted(years.items(), key=lambda kv: min(kv[1])):
        a, b = sorted(ys)
        rows.append([code, str(a), str(b)])
    rows.sort(key=lambda r: int(r[1]))
    entry = OrderedDict()
    entry["id"] = "vin-year-codes"
    entry["t"] = "VIN model year codes"
    entry["g"] = "VIN"
    entry["intro"] = "Position 10 of the VIN. Each code appears in two 30-year cycles, so the car's age decides the year."
    entry["cols"] = ["Code", "Year (1980-2009 cycle)", "Year (2010-2039 cycle)"]
    entry["rows"] = rows
    entry["note"] = NOTE_CAR + " Codes I, O, Q, U, Z and 0 do not appear in the source table."
    entry["src"] = url
    print("VIN year codes: %d rows" % len(rows))
    return entry


# ---------------------------------------------------------------- hand-entered tables

class Table(object):
    """A hand-entered ref.json entry with its source article for checking."""

    def __init__(self, id_, title, group, cols, rows, note, src_key, intro=None):
        self.id = id_
        self.title = title
        self.group = group
        self.cols = cols
        self.rows = rows
        self.note = note
        self.src_key = src_key
        self.intro = intro


TOKEN = re.compile(r"[A-Za-z]*\d+[A-Za-z]*")


def check_tokens(table, source_text):
    """Every number or code token in a hand-entered row must occur in the source."""
    problems = []
    for row in table.rows:
        if len(row) != len(table.cols):
            problems.append("%s: row has %d cells, expected %d: %r" % (table.id, len(row), len(table.cols), row))
        for cell in row:
            for tok in TOKEN.findall(cell):
                variants = {tok, tok.replace(".", ","), tok.replace(",", ".")}
                if not any(v in source_text for v in variants):
                    problems.append("%s: token %r from cell %r not found in source" % (table.id, tok, cell))
    if problems:
        sys.exit("\n".join(problems))


def emit(table, src_url):
    entry = OrderedDict()
    entry["id"] = table.id
    entry["t"] = table.title
    entry["g"] = table.group
    if table.intro:
        entry["intro"] = table.intro
    entry["cols"] = table.cols
    entry["rows"] = table.rows
    entry["note"] = table.note
    entry["src"] = src_url
    for row in table.rows:
        for c in row:
            check_plain(c)
    return entry


def hand_tables():
    T = []

    T.append(Table(
        "obd-j1962-pins", "OBD-II connector (SAE J1962) pins", "Connectors",
        ["Pin", "Signal", "Notes"],
        [
            ["1", "Manufacturer discretion", "GM: GMLAN single-wire CAN. Audi and VW: switched +12 V (ignition on)"],
            ["2", "Bus positive (SAE J1850)", "PWM and VPW protocols"],
            ["3", "Manufacturer discretion", "Ford DCL(+), Chrysler CCD bus(+), Ethernet TX+ on some cars"],
            ["4", "Chassis ground", ""],
            ["5", "Signal ground", ""],
            ["6", "CAN high", "ISO 15765-4 and SAE J2284"],
            ["7", "K-line", "ISO 9141-2 and ISO 14230-4"],
            ["8", "Manufacturer discretion", "Ethernet activation on some cars; many BMWs: second K-line; Mercedes: ignition"],
            ["9", "Manufacturer discretion", "GM: 8192-baud ALDL where fitted; BMW and Toyota: RPM signal"],
            ["10", "Bus negative (SAE J1850 PWM only)", ""],
            ["11", "Manufacturer discretion", "Ford DCL(−), Chrysler CCD bus(−), Ethernet TX−"],
            ["12", "Manufacturer discretion", "Ethernet RX+ (diagnostics over IP)"],
            ["13", "Manufacturer discretion", "Ethernet RX−; Ford: programming PCM voltage"],
            ["14", "CAN low", "ISO 15765-4 and SAE J2284"],
            ["15", "L-line", "ISO 9141-2 and ISO 14230-4 (optional)"],
            ["16", "Battery voltage", "+12 V for type A connector; +24 V for type B"],
        ],
        NOTE_CAR + " Pins 1, 3, 8, 9, 11, 12 and 13 are set by each maker. Pin 4 (ground) and pin 16 (battery) are the same on all OBD-II. "
        "Sources agree on the list; the German page merges pins 2 and 10 under J1850 (the English article separates them).",
        ("en", "On-board diagnostics"),
        intro="Female 16-pin connector, SAE J1962, within reach of the driver."))

    T.append(Table(
        "obd-protocols", "OBD-II signal protocols and their pins", "Connectors",
        ["Protocol", "Pins", "Notes"],
        [
            ["SAE J1850 PWM (Ford)", "2 (bus+), 10 (bus−)", "41.6 kB/s; high level +5 V; 12-byte message limit"],
            ["SAE J1850 VPW (GM)", "2 (bus+) only", "10.4 or 41.6 kB/s; high level +7 V"],
            ["ISO 9141-2 (K-line)", "7 (K), 15 (L, optional)", "K-line idles high through 510 Ω to battery voltage"],
            ["ISO 14230-4 (KWP2000)", "7 (K), 15 (L, optional)", "1.2 to 10.4 kBaud; up to 255 data bytes"],
            ["ISO 15765-4 (CAN)", "6 (CAN high), 14 (CAN low)", "250 or 500 kbit/s"],
        ],
        NOTE_CAR + " The pins present on the connector hint at the protocol (English article).",
        ("en", "On-board diagnostics")))

    T.append(Table(
        "iso10487-block-a", "ISO 10487 radio plug, block A (power)", "Connectors",
        ["Pin", "Function (ISO 10487)", "DIN 72552"],
        [
            ["1", "GALA / SCV (speed-dependent volume)", ""],
            ["2", "Mute", ""],
            ["3", "Remote in, or not used", ""],
            ["4", "+12 V battery", "30"],
            ["5", "Remote out (power antenna)", ""],
            ["6", "Illumination", "58d"],
            ["7", "+12 V ignition (accessory; S, X or R on some cars, cut during cranking)", "15"],
            ["8", "Ground", "31"],
        ],
        "Translated from the German Wikipedia article ISO 10487 (CC BY-SA 4.0). Black plug. The German page says makers "
        "often swap 15 and 30. See the makers table. " + NOTE_CAR,
        ("de", "ISO 10487")))

    T.append(Table(
        "iso10487-block-b", "ISO 10487 radio plug, block B (speakers)", "Connectors",
        ["Pin", "Speaker output"],
        [
            ["1", "Rear right, +"],
            ["2", "Rear right, −"],
            ["3", "Front right, +"],
            ["4", "Front right, −"],
            ["5", "Front left, +"],
            ["6", "Front left, −"],
            ["7", "Rear left, +"],
            ["8", "Rear left, −"],
        ],
        "Translated from the German Wikipedia article ISO 10487. Brown plug with a centre latch; the German page says "
        "this is the same for all makers. " + NOTE_CAR,
        ("de", "ISO 10487")))

    T.append(Table(
        "iso10487-makers", "ISO 10487 block A: maker differences", "Connectors",
        ["Pin", "ISO 10487 standard", "Blaupunkt", "Grundig", "VW before 1993"],
        [
            ["1", "GALA / SCV", "GALA / SCV (not all models)", "SCV (GALA)", "SCV (GALA)"],
            ["2", "Mute", "Mute", "Mute", "30 (battery +)"],
            ["3", "Remote in, or not used", "Sub out (not all models)", "Not used", "15 (switched +) or not used"],
            ["4", "30 (battery +)", "30 (battery +)", "15 (ignition switched +)", "86s (S contact, + when key in)"],
            ["5", "Remote out / external amp", "Antenna or switched output", "Antenna or switched output", "Antenna or switched output"],
            ["6", "58d (illumination)", "58 (illumination)", "58 (illumination)", "58 (illumination)"],
            ["7", "15 (ignition switched +)", "15 (ignition switched +)", "30 (battery +)", "30 (battery +)"],
            ["8", "31 (ground)", "31 (ground)", "31 (ground)", "31 (ground)"],
        ],
        "Translated from the German ISO 10487 article, section on maker-specific pin use. Grundig swaps 15 and 30 "
        "(pins 4 and 7) compared with the standard. The source lists 30 on pins 2 and 7 for VW before 1993; kept as "
        "given. Check the radio's own pinout before connecting. " + NOTE_CAR,
        ("de", "ISO 10487")))

    T.append(Table(
        "iso11446-13pin", "13-pin trailer socket (ISO 11446, Jaeger)", "Connectors",
        ["Pin", "Function", "DIN 72552", "Colour", "mm²", "AWG"],
        [
            ["1", "Left turn signal", "L", "Yellow", "1.5", "15"],
            ["2", "Rear fog lamp", "", "Blue", "1.5", "15"],
            ["3", "Ground (pins 1–8)", "31", "White", "2.5", "13"],
            ["4", "Right turn signal", "R", "Green", "1.5", "15"],
            ["5", "Right tail lamp", "58R", "Brown", "1.5", "15"],
            ["6", "Brake lamp", "54", "Red", "1.5", "15"],
            ["7", "Left tail lamp", "58L", "Black", "1.5", "15"],
            ["8", "Reversing lamp", "", "Pink", "1.5", "15"],
            ["9", "Permanent +12 V", "30", "Orange", "2.5", "13"],
            ["10", "+12 V via ignition (fridge)", "15", "Grey", "2.5", "13"],
            ["11", "Ground for pin 10", "31", "Black/white", "2.5", "13"],
            ["12", "Reserved (see note)", "", "Light grey", "1.5", "15"],
            ["13", "Ground for pin 9", "31", "Red/white", "2.5", "13"],
        ],
        "Source: English ISO standards for trailer connectors (ISO 11446 table) and the ISO 11446 infobox. The German "
        "trailer-socket table agrees on pins 1–11 and 13 except where noted. Disagreements not resolved: pin 12 is "
        "'trailer presence detection' in the ISO 11446 infobox (assigned before 2012) but 'reserved, removed 2004' in "
        "the ISO standards article and the German page. Pin 3 cross-section is 2.5 mm² in the English table, and at "
        "least 1.5 mm² in the German table. Pin 10 is +12 V via ignition in the English table; the German page says 30g or 15. "
        "Pins 3, 11 and 13 must not be joined in the trailer. Pins 5 and 7 must not be joined without diodes "
        "(infobox) or in the trailer at all (table note). " + NOTE_CAR,
        ("en", "ISO standards for trailer connectors"),
        intro="Europe. Pin 2 was normally unused or permanent +12 V before 1991 (German page)."))

    T.append(Table(
        "iso1724-7pin-12n", "7-pin trailer socket (ISO 1724, type N)", "Connectors",
        ["Pin", "Function", "DIN 72552", "Colour", "mm²", "AWG"],
        [
            ["1", "Left turn signal", "L", "Yellow", "1.5", "15"],
            ["2", "+12 V from battery or rear fog lamp", "54G", "Blue", "1.5", "15"],
            ["3", "Ground connected to chassis", "31", "White or grey", "2.5", "13"],
            ["4", "Right turn signal", "R", "Green", "1.5", "15"],
            ["5", "Right tail lamp", "58R", "Brown", "1.5", "15"],
            ["6", "Stop lamps", "54", "Red", "1.5", "15"],
            ["7", "Left tail lamp", "58L", "Black", "1.5", "15"],
        ],
        "Source: English ISO standards for trailer connectors (type 12N, ISO 1724). The German trailer-socket table gives "
        "the same terminals and colours for pins 1 and 3–7. Pin 2: the German table says rear fog since 1 January 1991 "
        "(before: permanent +12 V or unused). Type S (ISO 3732) and the Australian case are not included. " + NOTE_CAR,
        ("en", "ISO standards for trailer connectors")))

    T.append(Table(
        "na-4pin-flat", "4-pin flat trailer plug (North America, light vehicles)", "Connectors",
        ["Signal", "DIN 72552", "Colour", "mm²", "AWG"],
        [
            ["Ground connected to chassis", "31", "White", "1.5", "16"],
            ["Tail lamps, clearance and registration plate", "58", "Brown", "1.0", "18"],
            ["Left turn signal and stop lamps", "L54", "Yellow", "1.0", "18"],
            ["Right turn signal and stop lamps", "R54", "Green", "1.0", "18"],
        ],
        "Source: English Trailer connectors in North America (light vehicles). The article gives no pin numbers, so none "
        "are shown. It says colour coding varies and the connector should be measured. " + NOTE_CAR,
        ("en", "Trailer connectors in North America")))

    T.append(Table(
        "na-7pin-round-j2863", "7-pin round trailer plug (SAE J2863, North America)", "Connectors",
        ["Signal", "DIN 72552", "Colour", "mm²", "AWG"],
        [
            ["Ground connected to chassis", "31", "White", "4", "12"],
            ["Left turn signal and stop lamps", "L54", "Yellow", "1.5", "16"],
            ["Tail lamps, clearance and registration plate", "58", "Brown", "1.5", "16"],
            ["+12 V via ignition lock", "15", "Black", "4", "12"],
            ["Right turn signal and stop lamps", "R54", "Green", "1.5", "16"],
            ["Electric brake control", "", "Blue", "4", "12"],
            ["Reversing lamps; control current to block surge brakes", "", "Purple", "1.5", "16"],
        ],
        "Source: English Trailer connectors in North America (SAE J2863). The article gives no pin numbers, so none are "
        "shown. Heavy-duty SAE J560 and the SAE J560-like 7-pin types are not included: the article says J560-like "
        "types are not electrically compatible. " + NOTE_CAR,
        ("en", "Trailer connectors in North America")))

    T.append(Table(
        "fuse-blade-sizes", "Blade fuse sizes", "Fuses",
        ["Size", "Blade group", "L × W × H (mm)", "Common ratings (A)"],
        [
            ["Micro2", "APT, ATR", "9.1 × 3.8 × 15.3", "5, 7.5, 10, 15, 20, 25, 30"],
            ["Micro3", "ATL", "14.4 × 4.2 × 18.1", "5, 7.5, 10, 15"],
            ["LP-Mini (low profile)", "APS, ATT", "10.9 × 3.81 × 8.73", "2, 3, 4, 5, 7.5, 10, 15, 20, 25, 30"],
            ["Mini", "APM, ATM", "10.9 × 3.6 × 16.3", "2, 3, 4, 5, 7.5, 10, 15, 20, 25, 30"],
            ["Regular (standard, ATO)", "APR, ATC, ATO, ATS", "19.1 × 5.1 × 18.5", "0.5, 1, 2, 3, 4, 5, 7.5, 10, 15, 20, 25, 30, 35, 40"],
            ["Maxi", "APX", "29.2 × 8.5 × 34.3", "20, 25, 30, 35, 40, 50, 60, 70, 80, 100, 120"],
        ],
        "Source: English Automotive fuse (blade type). Cross-checked with the German Schmelzsicherung table (KFZ-"
        "Flachstecksicherungen). Disagreements not resolved: Micro2 — German list adds 3 A. LP-Mini — German list has "
        "no 3 A or 4 A. Regular — the English article says 0.5 A is not in DIN; German list starts at 1 A. "
        "Use the ratings on the fuse box lid or in the handbook. " + NOTE_CAR,
        ("en", "Automotive fuse")))

    T.append(Table(
        "fuse-blade-colours", "Blade fuse colours and ratings", "Fuses",
        ["Colour", "Rating (A)", "Sizes (source)"],
        [
            ["Dark blue", "0.5", "Regular"],
            ["Black", "1", "Regular"],
            ["Grey", "2", "LP-Mini, Mini, Regular"],
            ["Violet", "3", "LP-Mini, Mini, Regular"],
            ["Pink", "4", "LP-Mini, Mini, Regular"],
            ["Tan", "5", "Micro2, Micro3, LP-Mini, Mini, Regular"],
            ["Brown", "7.5", "Micro2, Micro3, LP-Mini, Mini, Regular"],
            ["Red", "10", "Micro2, Micro3, LP-Mini, Mini, Regular"],
            ["Blue", "15", "Micro2, Micro3, LP-Mini, Mini, Regular, Maxi"],
            ["Yellow", "20", "Micro2, LP-Mini, Mini, Regular, Maxi"],
            ["Transparent", "25", "Micro2, LP-Mini, Mini, Regular (Maxi 25 A is grey)"],
            ["Green", "30", "Micro2, LP-Mini, Mini, Regular, Maxi"],
            ["Blue-green", "35", "LP-Mini, Mini, Regular (Maxi 35 A is brown)"],
            ["Orange", "40", "LP-Mini, Mini, Regular, Maxi"],
            ["Red", "50", "Maxi"],
            ["Blue", "60", "Maxi"],
            ["Amber / tan", "70", "Maxi"],
            ["Transparent", "80", "Maxi"],
            ["Violet", "100", "Maxi"],
            ["Purple", "120", "Maxi"],
        ],
        "Source: English Automotive fuse, colour coding table. German table disagrees: 25 A is 'matt' (not transparent); "
        "30 A is blue-green (English: green; the English article puts blue-green at 35 A); 70 A is light brown; 80 A is "
        "clear; no 35 A or 120 A. Colours are not unique (red appears at 10 A and 50 A): read the rating printed on the "
        "fuse. " + NOTE_CAR,
        ("en", "Automotive fuse")))

    T.append(Table(
        "fuse-bosch-torpedo", "Bosch (torpedo) ceramic fuse colours", "Fuses",
        ["Colour", "Rating (A)", "Notes"],
        [
            ["Yellow", "5", ""],
            ["White", "8", ""],
            ["Green", "10", "German table only; not in the English list"],
            ["Red", "16", ""],
            ["Blue", "25", ""],
            ["Grey", "40", ""],
        ],
        "Source: English Automotive fuse (Bosch type: 6 × 25 mm, conical ends, DIN 72581/1). The German Schmelzsicherung "
        "page lists 10 A green (torpedo table); the English article omits 10 A. Not resolved here. " + NOTE_CAR,
        ("en", "Automotive fuse")))

    awg_rows = [
        ["0000", "11.684", "107", "195", "230", "260"],
        ["000", "10.405", "85.0", "165", "200", "225"],
        ["00", "9.266", "67.4", "145", "175", "195"],
        ["0", "8.251", "53.5", "125", "150", "170"],
        ["1", "7.348", "42.4", "110", "130", "145"],
        ["2", "6.544", "33.6", "95", "115", "130"],
        ["3", "5.827", "26.7", "85", "100", "115"],
        ["4", "5.189", "21.2", "70", "85", "95"],
        ["5", "4.621", "16.8", "—", "—", "—"],
        ["6", "4.115", "13.3", "55", "65", "75"],
        ["7", "3.665", "10.5", "—", "—", "—"],
        ["8", "3.264", "8.37", "40", "50", "55"],
        ["9", "2.906", "6.63", "—", "—", "—"],
        ["10", "2.588", "5.26", "30", "35", "40"],
        ["11", "2.305", "4.17", "—", "—", "—"],
        ["12", "2.053", "3.31", "20", "25", "30"],
        ["13", "1.828", "2.62", "—", "—", "—"],
        ["14", "1.628", "2.08", "15", "20", "25"],
        ["15", "1.450", "1.65", "—", "—", "—"],
        ["16", "1.291", "1.31", "—", "—", "—"],
        ["17", "1.150", "1.04", "—", "—", "—"],
        ["18", "1.024", "0.823", "—", "—", "—"],
        ["19", "0.912", "0.653", "—", "—", "—"],
        ["20", "0.812", "0.518", "—", "—", "—"],
    ]
    T.append(Table(
        "wire-awg", "Copper wire: AWG size, diameter, area and current", "Wire",
        ["AWG", "Diameter (mm)", "Area (mm²)", "Current 60 °C (A)", "75 °C (A)", "90 °C (A)"],
        awg_rows,
        "Source: English American wire gauge (solid copper; diameter and area from its table). Current columns are the "
        "article's NEC-based ampacity for enclosed wire at 30 °C ambient: building wiring, not automotive. Shown only for "
        "0000 to 14 AWG; for 16 to 20 AWG the article's values are not used here. — means not shown: the source has no current value for odd sizes. "
        "A real car can differ: use the wire size the maker gives for each circuit and the fuse rating. " ,
        ("en", "American wire gauge")))

    iec = [["0.5"], ["0.75"], ["1"], ["1.5"], ["2.5"], ["4"], ["6"], ["10"], ["16"], ["25"], ["35"],
           ["50"], ["70"], ["95"], ["120"], ["150"], ["185"], ["240"], ["300"], ["400"], ["500"],
           ["630"], ["800"], ["1000"], ["1200"], ["1400"], ["1600"], ["1800"], ["2000"], ["2500"]]
    T.append(Table(
        "wire-iec60228", "Standard conductor sizes (IEC 60228, mm²)", "Wire",
        ["Nominal area (mm²)"],
        iec,
        "Source: English IEC 60228, the article's list of standard cross-sections. The article marks 1400 and 1800 mm² as "
        "non-preferred sizes; all are listed as given. Current ratings are not in this source. " + NOTE_CAR,
        ("en", "IEC 60228")))

    T.append(Table(
        "relay-terminals-en", "Relay terminal numbers (DIN 72552, as quoted by the English Relay article)", "Terminals",
        ["Terminal", "Meaning (Relay article)"],
        [
            ["85", "Relay coil −"],
            ["86", "Relay coil +"],
            ["87", "To load, normally open"],
            ["87a", "To load, normally closed"],
            ["30", "Battery +"],
        ],
        "Disagreement not resolved: this article says 87 is normally open, but the DIN 72552 table (see Relay contacts) "
        "gives 87 as the common contact (old 30/51) with 87a normally closed and 87b normally open. The German page: "
        "87 is the input of the working circuit (changeover and normally closed), 87a is its output, and 88 is the "
        "normally open input. Check the markings on the actual relay. " + NOTE_CAR,
        ("en", "Relay")))

    T.append(Table(
        "vin-positions", "VIN character positions", "VIN",
        ["Position", "Meaning", "Note"],
        [
            ["1–3", "World manufacturer identifier (WMI): region, then maker", "Third character 9 means the maker builds fewer than 1,000 vehicles a year; then positions 12–14 hold a second part of the identifier"],
            ["4–8", "Vehicle attributes (descriptor section), North America", "Europe: positions 4–9 are the descriptor section"],
            ["9", "Check digit", "Compulsory in North America and China; not used in Europe (article)"],
            ["10", "Model year (see the year table)", ""],
            ["11", "Plant code", ""],
            ["12–17", "Sequential number (North America)", "Europe: positions 10–17 are the vehicle identifier section"],
        ],
        "Source: English Vehicle identification number (ISO 3779 layout, North American and European layouts). "
        "Layouts vary by maker. " + NOTE_CAR,
        ("en", "Vehicle identification number")))

    T.append(Table(
        "brake-fluid", "Brake fluid standards: boiling points and viscosity", "Other",
        ["Fluid", "Dry boiling point (°C)", "Wet boiling point (°C)", "Max viscosity at −40 °C (mm²/s)", "Base"],
        [
            ["DOT 3", "205", "140", "1500", "Glycol ether"],
            ["DOT 4", "230", "155", "1800", "Glycol ether / borate ester"],
            ["DOT 4+", "230", "155", "750", "Glycol ether / borate ester"],
            ["DOT 5", "260", "180", "900", "Silicone"],
            ["DOT 5.1", "260", "180", "900", "Glycol ether / borate ester"],
            ["DOT 5.1 ESP", "260", "180", "750", "Glycol ether / borate ester"],
            ["ISO 4925 Class 3", "205", "140", "1500", ""],
        ],
        "Source: English Brake fluid (table citing FMVSS 116 / DOT). Wet boiling point assumes 3.7% water by volume. "
        "Viscosity at 100 °C is at least 1.5 mm²/s for all rows. DOT 5 is silicone-based and must not be mixed with the "
        "other fluids (article). Use the grade in the car's handbook. " + NOTE_CAR,
        ("en", "Brake fluid")))

    return T


def build_hand(recs):
    out = []
    for t in hand_tables():
        text, url = wt(recs, *t.src_key)
        check_tokens(t, text)
        out.append(emit(t, url))
    print("hand-entered tables: %d, all numeric tokens checked against source" % len(out))
    return out


# ---------------------------------------------------------------- links

CANON = {
    "Vauxhall/Opel": "Vauxhall/Opel",
}


def canon_make(make, model, title):
    if make is None:
        return None
    if make == "Seat/Cupra":
        # Titles carry a generic "Seat/Cupra" prefix, so look past it.
        text = " ".join([model or "", (title or "").replace("Seat/Cupra", "")]).lower()
        return "Cupra" if "cupra" in text else "Seat"
    return CANON.get(make, make)


def http_url(u):
    if not isinstance(u, str) or re.search(r"\s", u):
        return False
    p = urlsplit(u)
    return p.scheme in ("http", "https") and bool(p.netloc)


def trim_note(n, limit=160):
    n = (n or "").strip()
    if len(n) < limit:
        return n
    cut = n[: limit - 4].rsplit(" ", 1)[0]
    return cut + "..."


def build_links(path):
    with open(path, encoding="utf-8") as fh:
        raw = json.load(fh)
    out = []
    seen = set()
    dropped = []
    for x in raw:
        url = x.get("url")
        if not http_url(url):
            dropped.append(("not http/https", url))
            continue
        key = url.strip()
        if key in seen:
            dropped.append(("duplicate", url))
            continue
        seen.add(key)
        make = canon_make(x.get("make"), x.get("model"), x.get("title"))
        entry = OrderedDict()
        entry["m"] = make
        entry["mo"] = x.get("model") or None
        entry["y"] = x.get("years") or None
        entry["cat"] = x.get("category")
        entry["t"] = (x.get("title") or "").strip()
        entry["u"] = key
        note = trim_note(x.get("note"))
        if note:
            entry["n"] = note
        if x.get("registration_needed") is not None:
            entry["reg"] = bool(x["registration_needed"])
        for k in ("t", "n", "mo", "m", "y"):
            if entry.get(k):
                check_plain(entry[k])
        out.append(entry)
    print("links: %d in, %d kept, dropped %d %s" % (len(raw), len(out), len(dropped), dropped[:3]))
    return out


# ---------------------------------------------------------------- credits

def read_licence(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def build_credits(licences, article_urls):
    c = []
    c.append(OrderedDict([
        ("name", "OBDex"),
        ("licence", "CC0 1.0 (data); MIT (code). Only the data is used."),
        ("licenceUrl", "https://creativecommons.org/publicdomain/zero/1.0/"),
        ("url", "https://github.com/foerbsnavi/OBDex"),
        ("attribution", "OBDex contributors, github.com/foerbsnavi/OBDex"),
        ("files", ["codes.json", "code-steps.json", "pids.json"]),
        ("changes", "YAML converted to minified JSON; German text and source lists removed."),
    ]))
    wiki_entry = OrderedDict([
        ("name", "Wikipedia"),
        ("licence", "CC BY-SA 4.0"),
        ("licenceUrl", "https://creativecommons.org/licenses/by-sa/4.0/"),
        ("url", "https://en.wikipedia.org/ and https://de.wikipedia.org/"),
        ("attribution", "Wikipedia contributors. Per article: title, link to the article (see articles), CC BY-SA 4.0. "
                        "Derived tables stay CC BY-SA 4.0."),
        ("files", ["ref.json"]),
        ("changes", "Extracted from the FineWiki snapshot; translated from German where marked; reformatted into "
                    "short cells; wikitext markup removed; rows checked against the source article."),
        ("articles", article_urls),
    ])
    c.append(wiki_entry)
    c.append(OrderedDict([
        ("name", "OBDb"),
        ("licence", "CC BY-SA 4.0"),
        ("licenceUrl", "https://creativecommons.org/licenses/by-sa/4.0/"),
        ("url", "https://github.com/OBDb"),
        ("attribution", "OBDb contributors, github.com/OBDb/<repo>, CC BY-SA 4.0"),
        ("files", ["makes.json"]),
        ("changes", "Model and generation names and years taken from generations.yaml; prose descriptions not used."),
    ]))
    c.append(OrderedDict([
        ("name", "Wal33D/dtc-database"),
        ("licence", "MIT"),
        ("licenceUrl", "https://opensource.org/license/mit"),
        ("url", "https://github.com/Wal33D/dtc-database"),
        ("attribution", "Copyright (c) 2024 Wal33D (Waleed Judah)"),
        ("files", ["codes-make.json"]),
        ("changes", "Only non-GENERIC rows kept; read from SQLite and reformatted."),
        ("text", licences["wal33d"]),
    ]))
    c.append(OrderedDict([
        ("name", "vininfo"),
        ("licence", "BSD-3-Clause"),
        ("licenceUrl", "https://opensource.org/license/bsd-3-clause"),
        ("url", "https://github.com/idlesign/vininfo"),
        ("attribution", "Copyright (c) 2018-2026, Igor `idle sign` Starikov"),
        ("files", ["vin.json"]),
        ("changes", "WMI, country and region tables read from Python dict literals with ast (not imported) and reformatted."),
        ("text", licences["vininfo"]),
    ]))
    c.append(OrderedDict([
        ("name", "Compza"),
        ("licence", "CC BY 4.0"),
        ("licenceUrl", "https://creativecommons.org/licenses/by/4.0/"),
        ("url", "https://huggingface.co/datasets/compza/obd2-trouble-codes"),
        ("attribution", "Compza (compzallc.com), https://compzallc.com"),
        ("files", ["code-steps.json"]),
        ("changes", "Ordered diagnostic steps taken and reformatted; summary text kept as given."),
    ]))
    c.append(OrderedDict([
        ("name", "global-car-models"),
        ("licence", "MIT"),
        ("licenceUrl", "https://opensource.org/license/mit"),
        ("url", "https://github.com/serhatkildaci/global-car-models"),
        ("attribution", "Copyright (c) 2025 Global Car Models"),
        ("files", ["makes.json"]),
        ("changes", "Brand and model names only; reformatted."),
        ("text", licences["globalcars"]),
    ]))
    return c


# ---------------------------------------------------------------- main

def walk_strings(obj):
    """Yield every string value in a nested structure (keys are ours, not checked)."""
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from walk_strings(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from walk_strings(v)


def dump(path, obj):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write("\n")


def workshop_fixes(ref):
    """Make the table a mechanic actually needs the obvious one."""
    by = {r["id"]: r for r in ref}
    r = by["relay-terminals-en"]
    r["t"] = "Plug-in car relay pins (4 and 5 pin)"
    r["intro"] = ("Start here for an ordinary plug-in relay. 30 is the feed. With the coil off, 30 connects to 87a. "
                  "With the coil on, 30 connects to 87.")
    r["note"] = ("Read the diagram printed on the relay itself before wiring: pin positions vary between relays, and a "
                 "few have a diode across the coil, so 85 and 86 must not be swapped.")
    c = by["din72552-relay-contacts"]
    c["t"] = "DIN 72552 terminals: relay contacts (formal list)"
    c["note"] = ("Not the numbering on ordinary plug-in car relays, where 30 is common, 87 is normally open and 87a is "
                 "normally closed. Use the table 'Plug-in car relay pins' for those. This is the formal DIN list, and "
                 "sources disagree on it.")
    w = by["wire-awg"]
    w["t"] = "Copper wire: AWG to mm\u00b2"
    w["cols"] = w["cols"][:3]
    w["rows"] = [x[:3] for x in w["rows"]]
    w["note"] = ("Size conversion only. For current, use the maker's wire size and fuse, "
                 "and check the voltage drop over the length of the run.")
    ref.remove(r)
    ref.insert(0, r)
    return ref


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--wiki-dir", required=True)
    ap.add_argument("--links-in", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--licence", action="append", default=[], metavar="NAME=PATH")
    args = ap.parse_args()

    licences = {}
    for item in args.licence:
        name, _, path = item.partition("=")
        licences[name] = read_licence(path)
    for need in ("wal33d", "vininfo", "globalcars"):
        if need not in licences:
            sys.exit("missing --licence %s=PATH" % need)

    recs = load_wiki(args.wiki_dir)
    ref = []
    ref.extend(build_din(recs))
    ref.extend(build_hand(recs))
    ref.append(build_vin_years(recs))

    ids = [r["id"] for r in ref]
    if len(ids) != len(set(ids)):
        sys.exit("duplicate ref ids")
    article_urls = []
    used = set()
    for r in ref:
        if r["src"] not in used:
            used.add(r["src"])
            article_urls.append(r["src"])
    for r in ref:
        for text in walk_strings(r):
            check_plain(text)

    links = build_links(args.links_in)
    credits = build_credits(licences, article_urls)

    os.makedirs(args.out_dir, exist_ok=True)
    ref = workshop_fixes(ref)
    dump(os.path.join(args.out_dir, "ref.json"), ref)
    dump(os.path.join(args.out_dir, "links.json"), links)
    dump(os.path.join(args.out_dir, "credits.json"), credits)

    print("ref.json: %d entries, %d rows" % (len(ref), sum(len(r["rows"]) for r in ref)))
    print("links.json: %d links" % len(links))
    print("credits.json: %d entries" % len(credits))


if __name__ == "__main__":
    main()
