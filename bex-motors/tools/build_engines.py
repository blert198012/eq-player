#!/usr/bin/env python3
"""Build data/engines.json and data/makes.json for Bex Motors.

Usage (run with -I so nothing in the source folders is imported):
  python3 -I tools/build_engines.py \
      --wiki  <dir with wiki_extract/*.jsonl> \
      --obdb  <dir with OBDb__<Make>-<Model> folders> \
      --models <global-car-models data/models.json> \
      --out   <bex-motors data dir> \
      [--debug <provenance.jsonl>]

Sources are read as data only. Nothing is executed or imported from them.
Engine values are taken only from the cell, row or line that names them.
Rows whose column cannot be identified are dropped. Values outside the
sanity limits drop the whole record.

Licences: Wikipedia text (FineWiki extract) is CC BY-SA 4.0. OBDb generation
lists are CC BY-SA 4.0. global-car-models is MIT. Outputs are CC BY-SA 4.0.
"""

import argparse
import glob
import html
import json
import os
import re
import sys
from collections import OrderedDict

# ---------------------------------------------------------------- limits
KW_RANGE = (20, 800)
NM_RANGE = (50, 1500)
CC_RANGE = (500, 8500)

# ---------------------------------------------------------------- makes
# Canonical make names (SPEC: makes.json). Keys are lower-cased match forms.
MAKE_CANON = {
    "audi": "Audi",
    "volkswagen": "Volkswagen", "vw": "Volkswagen",
    "skoda": "Skoda", "škoda": "Skoda",
    "seat": "Seat", "cupra": "Cupra",
    "ford": "Ford",
    "peugeot": "Peugeot",
    "citroen": "Citroen", "citroën": "Citroen",
    "ds": "DS", "ds automobiles": "DS",
    "renault": "Renault",
    "dacia": "Dacia",
    "toyota": "Toyota",
    "vauxhall": "Vauxhall/Opel", "opel": "Vauxhall/Opel",
    "vauxhall/opel": "Vauxhall/Opel",
    "bmw": "BMW",
    "mini": "Mini",
    "mercedes-benz": "Mercedes-Benz", "mercedes": "Mercedes-Benz",
    "nissan": "Nissan", "honda": "Honda", "hyundai": "Hyundai", "kia": "Kia",
    "fiat": "Fiat", "volvo": "Volvo", "mazda": "Mazda",
    "alfa romeo": "Alfa Romeo", "lancia": "Lancia", "abarth": "Abarth",
    "suzuki": "Suzuki", "subaru": "Subaru", "mitsubishi": "Mitsubishi",
    "lexus": "Lexus", "daihatsu": "Daihatsu", "jaguar": "Jaguar",
    "land rover": "Land Rover", "land-rover": "Land Rover",
    "tesla": "Tesla", "chevrolet": "Chevrolet", "saab": "Saab",
    "smart": "Smart", "lada": "Lada", "porsche": "Porsche",
    "rover": "Rover", "mg": "MG", "tata": "Tata", "dodge": "Dodge",
    "jeep": "Jeep", "chrysler": "Chrysler", "cadillac": "Cadillac",
    "buick": "Buick", "gmc": "GMC", "isuzu": "Isuzu", "ssangyong": "SsangYong",
    "polestar": "Polestar", "cadillac": "Cadillac", "tofas": "Tofaş", "tofaş": "Tofaş",
    "holden": "Holden", "proton": "Proton", "daewoo": "Daewoo",
    "lotus": "Lotus", "triumph": "Triumph", "maserati": "Maserati",
}
# Longest first, so "Land Rover" wins over "Rover" and "Alfa Romeo" over nothing.
MAKE_PREFIXES = sorted(MAKE_CANON.keys(), key=len, reverse=True)


def canon_make(name):
    if not name:
        return None
    return MAKE_CANON.get(name.strip().lower())


def split_make_prefix(title):
    """'VW Golf VII' -> ('Volkswagen', 'Golf VII'). None if no known make."""
    low = title.lower()
    for p in MAKE_PREFIXES:
        if low == p or low.startswith(p + " "):
            return MAKE_CANON[p], title[len(p):].strip()
    return None, title


# ---------------------------------------------------------------- wikitext cleaning
def strip_comments_refs(t):
    t = re.sub(r"<!--.*?-->", "", t, flags=re.S)
    t = re.sub(r"<ref[^>]*/>", "", t)
    t = re.sub(r"<ref[^>]*>.*?</ref>", "", t, flags=re.S)
    return t


def replace_templates(t, lang):
    """Replace the common unit templates with plain 'value unit' text; drop other templates."""
    # innermost-first loop for nested templates
    unit_re = re.compile(r"\{\{\s*(cvt|convert)\s*\|([^{}]*)\}\}", re.I)

    def unit_sub(m):
        parts = [p.strip() for p in m.group(2).split("|")]
        if len(parts) < 2:
            return ""
        return "%s %s" % (parts[0], parts[1])

    prev = None
    while prev != t:
        prev = t
        t = unit_re.sub(unit_sub, t)
        # keep the last argument of wrapper templates
        t = re.sub(r"\{\{\s*(nowrap|small|nobr|abbr|lang|sup|sub|smallcaps)\s*\|([^{}]*)\}\}",
                   lambda m: m.group(2).split("|")[-1], t, flags=re.I)
        t = re.sub(r"\{\{[^{}]*\}\}", "", t)
    return t


def clean_inline(t, lang):
    t = strip_comments_refs(t)
    t = replace_templates(t, lang)
    # links: [[target|text]] -> text ; [[target]] -> target
    t = re.sub(r"\[\[(?:[^\[\]|]*\|)?([^\[\]]*)\]\]", lambda m: m.group(1), t)
    t = re.sub(r"\[https?://\S+\s*([^\]]*)\]", lambda m: m.group(1), t)
    t = re.sub(r"<br\s*/?>", " ", t, flags=re.I)
    t = re.sub(r"</?(small|sup|sub|span|div|center|abbr|nowiki|big|font)[^>]*>", "", t, flags=re.I)
    t = re.sub(r"<[^>]+>", "", t)
    t = t.replace("'''", "").replace("''", "")
    t = re.sub(r"\{\{[^{}]*\}\}", "", t)
    t = html.unescape(t).replace("\xa0", " ")
    t = re.sub(r"\s+", " ", t)
    return t.strip()


def link_targets(t):
    """[[Target|text]] -> list of (target, parenthetical-following) before cleaning."""
    out = []
    for m in re.finditer(r"\[\[([^\[\]|#]+)(?:#[^\[\]|]*)?(?:\|[^\[\]]*)?\]\](\s*\([^()]*\))?", t):
        out.append((m.group(1).strip(), (m.group(2) or "").strip()))
    return out


# ---------------------------------------------------------------- numbers
def parse_number(s, lang):
    s = s.strip()
    if lang == "de":
        if re.fullmatch(r"\d{1,3}(\.\d{3})+", s):
            s = s.replace(".", "")
        s = s.replace(",", ".")
    else:
        if re.fullmatch(r"\d{1,3}(,\d{3})+(\.\d+)?", s):
            s = s.replace(",", "")
    try:
        return float(s)
    except ValueError:
        return None


NUM = r"(\d{1,3}(?:[.,\u202f ]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)"


def find_value(text, units, lang):
    """The value with this unit. None if the text gives conflicting values (e.g. manual and DSG)."""
    vals = set()
    for m in re.finditer(NUM + r"\s*(?:" + units + r")\b", text):
        before = text[max(0, m.start() - 3):m.start()]
        if re.search(r"[–-]\s*$", before):
            # second half of a range such as "35–42 kW": neither end can be chosen
            vals.add(None)
            continue
        v = parse_number(m.group(1).replace("\u202f", ""), lang)
        if v is not None:
            vals.add(v)
    if len(vals) != 1 or None in vals:
        return None
    return vals.pop()


def kw_of(text, lang):
    return find_value(text, r"kW|kw", lang)


def nm_of(text, lang):
    return find_value(text, r"Nm|N·m|N⋅m|N\.m", lang)


def cc_of(text, lang):
    v = find_value(text, r"cm³|cm3|cc|ccm", lang)
    if v is None:
        litre = find_value(text, r"L|l", lang)
        if litre is not None and 0.4 <= litre <= 9.5 and re.search(r"displacement|hubraum", text, re.I):
            v = litre * 1000.0
    return v


FUEL_WORDS = [
    (r"\b(diesel|dieselmotor|tdi|hdi|jtd|dci|d-?4d)\b", "diesel"),
    (r"\b(petrol|gasoline|benzin|ottomotor|otto|spark-ignition|benzinmotor)\b", "petrol"),
]


def fuel_of(text):
    t = text.lower()
    for pat, name in FUEL_WORDS:
        if re.search(pat, t):
            return name
    return None


def sane(kw=None, nm=None, cc=None):
    if kw is not None and not (KW_RANGE[0] <= kw <= KW_RANGE[1]):
        return False
    if nm is not None and not (NM_RANGE[0] <= nm <= NM_RANGE[1]):
        return False
    if cc is not None and not (CC_RANGE[0] <= cc <= CC_RANGE[1]):
        return False
    return True


# ---------------------------------------------------------------- tables
def split_top(text, sep):
    """Split on sep (|| or !!) at bracket depth 0."""
    parts, buf, depth, i = [], [], 0, 0
    while i < len(text):
        two = text[i:i + 2]
        if two in ("[[", "{{"):
            depth += 1
            buf.append(two)
            i += 2
            continue
        if two in ("]]", "}}"):
            depth = max(0, depth - 1)
            buf.append(two)
            i += 2
            continue
        if depth == 0 and text.startswith(sep, i):
            parts.append("".join(buf))
            buf = []
            i += len(sep)
            continue
        buf.append(text[i])
        i += 1
    parts.append("".join(buf))
    return parts


def split_attr(cell):
    """'style="x" | content' -> (attrs, content). Only a single '|' at depth 0 counts."""
    depth, i = 0, 0
    while i < len(cell):
        two = cell[i:i + 2]
        if two in ("[[", "{{"):
            depth += 1
            i += 2
            continue
        if two in ("]]", "}}"):
            depth = max(0, depth - 1)
            i += 2
            continue
        if cell[i] == "|" and depth == 0:
            return cell[:i], cell[i + 1:]
        i += 1
    return "", cell


def parse_tables(wt):
    """Yield tables as list of rows; each row is list of (text_raw, is_header, colspan, rowspan)."""
    lines = wt.split("\n")
    tables, cur, depth = [], None, 0
    for line in lines:
        s = line.strip()
        if s.startswith("{|"):
            depth += 1
            if depth == 1:
                cur = []
            continue
        if depth == 0:
            continue
        if s.startswith("|}"):
            depth -= 1
            if depth == 0 and cur is not None:
                tables.append(cur)
                cur = None
            continue
        if depth > 1:
            continue
        if s.startswith("|+"):
            continue
        if s.startswith("|-"):
            cur.append([])
            continue
        if cur is None:
            continue
        if not cur:
            cur.append([])
        if s.startswith("!"):
            # header lines may separate cells with !! or with || (both are valid MediaWiki)
            cells = [x for piece in split_top(s[1:], "!!") for x in split_top(piece, "||")]
            hdr = True
        elif s.startswith("|"):
            cells = split_top(s[1:], "||")
            hdr = False
        else:
            if cur[-1]:
                prev_text, prev_hdr, cs, rs = cur[-1][-1]
                cur[-1][-1] = (prev_text + " " + s, prev_hdr, cs, rs)
            continue
        for c in cells:
            attrs, content = split_attr(c)
            cs = re.search(r'colspan\s*=\s*"?(\d+)', attrs)
            rs = re.search(r'rowspan\s*=\s*"?(\d+)', attrs)
            cur[-1].append((content, hdr, int(cs.group(1)) if cs else 1, int(rs.group(1)) if rs else 1))
    return [[row for row in t if row] for t in tables]


def build_grid(rows):
    """Expand colspan/rowspan. Returns rows of (raw_text, is_header), one entry per column."""
    grid, pending = [], {}
    for r, row in enumerate(rows):
        out, c = [], 0
        for raw, hdr, cs, rs in row:
            while (r, c) in pending:
                out.append(pending[(r, c)])
                c += 1
            text = (raw, hdr)
            for dc in range(cs):
                out.append(text)
                for dr in range(1, rs):
                    pending[(r + dr, c + dc)] = text
            c += cs
        while (r, c) in pending:
            out.append(pending[(r, c)])
            c += 1
        grid.append(out)
    return grid


# ---------------------------------------------------------------- field classification
def years_of(text):
    ys = re.findall(r"(19\d\d|20\d\d)", text)
    if not ys:
        return None
    first, last = ys[0], ys[-1]
    if len(ys) == 1 and re.search(r"(bis\s*heute|->|–\s*heute|present|seit|since|\bab\b|from|[–-]\s*$)", text, re.I):
        return first + "-"
    if first == last:
        return first
    return "%s-%s" % (first, last)


# ---------------------------------------------------------------- record emission
# ---------------------------------------------------------------- table → records
# ---------------------------------------------------------------- section (list) layout
HEAD_RE = re.compile(r"^(={2,6})\s*(.*?)\s*\1\s*$")


# ---------------------------------------------------------------- driver
# ---------------------------------------------------------------- makes
CODE_RE = re.compile(r"^[A-Z][A-Z0-9]{1,5}$")
TRIM_WORDS = {"TD", "TDI", "TDCI", "SE", "SX", "SR", "SV", "ST", "XS", "XT", "RS", "GT", "GTI", "GTD", "GLI", "GLX",
              "GTX", "TSI", "TFSI", "HDI", "JTD", "DCI", "CDI", "CDTI", "CRDI", "SRI", "LE", "LX", "LS", "EX", "DI",
              "CI", "CC", "VTEC", "DOHC", "SOHC", "OHV", "EU", "MI", "ECO", "KW", "PS", "NM", "VVT", "VVTI", "FSI",
              "MPI", "SDI", "AT", "MT", "DSG", "CVT", "BLUE", "BHP", "ID", "TURBO", "ZR", "RT", "CS", "MK",
              "TE", "TD", "TDS"}
ENGINE_NAME_RE = re.compile(r"^[A-Z]{1,4}[0-9][A-Z0-9]{0,8}(?: [A-Z0-9]{1,4})?$|^[A-Z0-9]{3,6}-[A-Z]{2,4}[0-9]*$")


def codes_from(text):
    """Engine ID codes from a cell or line. Strips notes, footnotes and trim words."""
    text = re.sub(r"\([^()]*\)", " ", text)
    text = re.sub(r"\*+", "", text)
    out = []
    for tok in re.split(r"[,;/\s]+", text):
        tok = tok.strip().strip(".")
        if not CODE_RE.match(tok) or not re.search(r"[A-Z]", tok):
            continue
        if tok in TRIM_WORDS or re.fullmatch(r"(EU|R|V|I)\d|(EA)?\d+[A-Z]*|J\d{1,2}[A-Z]?", tok):
            continue
        if tok not in out:
            out.append(tok)
    return out


DIESEL_RE = re.compile(r"diesel|tdi|hdi|jtd|dci|cdti|crdi|xud|\bdv\d|\bdw\d|duratorq|ecoblue|dld|ecotorq", re.I)
PETROL_RE = re.compile(r"petrol|gasoline|benzin|ottomotor|\botto\b|ecoboost|duratec|zetec|sigma|\bxu\d|\btu\d|\bew\d|\bep\d|\bes\d", re.I)
# PSA engine codes carry the fuel: XUD/TUD/DV/DW/DT/DH* are diesel, XU/TU/EW/EP/ES are petrol
CODE_FUEL_RE = [(re.compile(r"^(XUD|TUD|DV|DW|DT|DH[A-Z]?)\d"), "diesel"),
                (re.compile(r"^(XU|TU|EW|EP|ES)\d"), "petrol")]


def fuel_from_code(code):
    for pat, f in CODE_FUEL_RE:
        if pat.match(code or ""):
            return f
    return None


def cc_value(text, lang):
    """Displacement from a cell: 'cm³' or 'cc' value, or a bare four-digit number in a Hubraum column."""
    v = cc_of(text, lang)
    if v is None:
        m = re.fullmatch(r"\s*(\d{3,4})\s*", text or "")
        if m:
            v = float(m.group(1))
    return v


def fuel_from_text(t):
    if not t:
        return None
    if DIESEL_RE.search(t):
        return "diesel"
    if PETROL_RE.search(t):
        return "petrol"
    return None


PAGE_FUEL = {
    # PSA-TU-Motor and PSA-XU-Motor hold both petrol and diesel: fuel comes from the engine code
    "List of discontinued Volkswagen Group diesel engines": "diesel",
    "List of discontinued Volkswagen Group petrol engines": "petrol",
    "VW EA189": "diesel", "VW EA288": "diesel", "VW EA288 evo": "diesel", "VW EA288 evo 2": "diesel",
    "VW EA897": "diesel",
    "VW EA111": "petrol", "VW EA113": "petrol", "VW EA211": "petrol", "VW EA211 evo": "petrol",
    "VW EA211 evo 2": "petrol", "VW EA888": "petrol",
    "Toyota Dynamic Force engine": "petrol",
    "PSA TU engine": "petrol",
    "PSA HDi engine": "diesel", "PSA XUD engine": "diesel", "PSA-DV-Motor": "diesel",
    "Ford Duratorq engine": "diesel", "Ford EcoBlue engine": "diesel", "Ford DLD engine": "diesel",
    "Ford Ecotorq engine": "diesel",
    "Ford Duratec engine": "petrol", "Ford Zetec engine": "petrol", "Ford EcoBoost engine": "petrol",
    "Ford Sigma engine": "petrol", "Ford Duratec": "petrol", "Ford Zetec": "petrol",
    "Ford EcoBoost": "petrol", "Ford Sigma": "petrol",
}

# Makes a page's rows may name. The first list is the default when a row names none.
GROUP_PAGES = [
    (lambda t: t.startswith("PSA") or t.startswith("Peugeot"), ["Peugeot", "Citroen"],
     ["Peugeot", "Citroen"]),
    (lambda t: t.startswith("VW ") or t.startswith("Volkswagen EA") or t.startswith("List of discontinued Volkswagen"),
     ["Volkswagen"], ["Volkswagen", "Audi", "Seat", "Skoda"]),
]
GROUP_WORDS = {"peugeot": "Peugeot", "citroën": "Citroen", "citroen": "Citroen", "audi": "Audi", "seat": "Seat",
               "škoda": "Skoda", "skoda": "Skoda", "vw": "Volkswagen", "volkswagen": "Volkswagen",
               "ford": "Ford", "renault": "Renault", "toyota": "Toyota", "dacia": "Dacia",
               "opel": "Vauxhall/Opel", "vauxhall": "Vauxhall/Opel"}


def group_of(title):
    for test, default, allowed in GROUP_PAGES:
        if test(title):
            return default, allowed
    return None, None


def makes_in_text(text, allowed):
    found = []
    low = text.lower()
    for word, mk in GROUP_WORDS.items():
        if re.search(r"(?<![a-zé])" + re.escape(word) + r"(?![a-zé])", low) and mk not in found:
            if allowed is None or mk in allowed:
                found.append(mk)
    return found


def table_headings(wt):
    """Heading text in force before each top-level table, in the order parse_tables returns them."""
    heads, cur, depth = [], "", 0
    for line in wt.split("\n"):
        s = line.strip()
        m = HEAD_RE.match(s)
        if depth == 0 and m:
            cur = clean_inline(m.group(2), "en")
            continue
        if s.startswith("{|"):
            depth += 1
            if depth == 1:
                heads.append(cur)
        elif s.startswith("|}") and depth:
            depth -= 1
    return heads


def classify_label(label):
    l = label.lower()
    if re.search(r"verbrauch|consumption|co2|emission|kosten|price|preis", l):
        return None
    if re.search(r"chassis|fahrzeug|car\(s\)|^cars?$|application|modelle|^modell|model of car|verwendung|vehicle|anwendung", l):
        return "cars"
    if re.search(r"^(motor|engine|model|version|typ|name|engine types)$", l.strip()):
        return "name"
    if re.search(r"kennbuchstab|motorcode|engine code|motorkenn|motor code|engine id|motorbezeichnung|kürzel|kuerzel|^code$|\bcode\b", l):
        return "code"
    if re.search(r"leistung|power|kw|\bps\b", l):
        return "kw"
    if re.search(r"drehmoment|torque|\bnm\b", l):
        return "nm"
    if re.search(r"hubraum|displacement|cubic|cm³|ccm", l):
        return "cc"
    if re.search(r"motorart|kraftstoff|fuel|motor type", l):
        return "fuel"
    if re.search(r"bauzeit|production|produced|years|baujahr|built|produktion|year", l):
        return "years"
    return None


def cell_items(raw):
    parts = re.split(r"<br\s*/?>|\n", raw or "")  # not ';': it is inside &ndash; and other entities
    out = []
    for p in parts:
        c = clean_inline(p, "en")
        if c and len(c) <= 60 and c not in out:
            out.append(c)
    return out


def has_value_text(t):
    return bool(re.search(r"[A-Za-z0-9✓✔]", t or ""))


def kw_value(text, label_has_kw, lang):
    """kW from a cell. Falls back to a bare first number when the row label says kW (PS)."""
    v = kw_of(text, lang)
    if v is None and label_has_kw:
        m = re.match(r"\s*(\d{1,3}(?:[.,]\d+)?)\s*(?:\(|$)", text or "")
        if m and "kW" not in text:
            v = parse_number(m.group(1), lang)
    return v


class Out:
    def __init__(self, debug):
        self.records = []
        self.debug = debug

    def add(self, rec, prov):
        self.records.append(rec)
        if self.debug is not None:
            self.debug.write(json.dumps({"code": rec["code"], "m": rec["m"], "kw": rec.get("kw"), "nm": rec.get("nm"),
                                         "cc": rec.get("cc"), "fuel": rec.get("fuel"), "src": rec["src"],
                                         "prov": prov}, ensure_ascii=False) + "\n")


def make_record(code, makes, src, kw=None, nm=None, cc=None, fuel=None, years=None, cars=None):
    if not makes or not code:
        return None
    if kw is None and nm is None and cc is None:
        return None
    rec = {"code": code, "m": sorted(set(makes))}
    if fuel:
        rec["fuel"] = fuel
    if cc is not None:
        rec["cc"] = int(round(cc))
    if kw is not None:
        rec["kw"] = int(round(kw))
    if nm is not None:
        rec["nm"] = int(round(nm))
    if years:
        rec["years"] = years
    if cars:
        rec["cars"] = sorted(set(c for c in cars if c))
    rec["src"] = src
    return rec


def merge_records(records):
    """Merge records with the same code when every field both sides give agrees. Missing fields fill in."""
    merged = []
    by_code = {}
    for rec in records:
        group = by_code.setdefault(rec["code"], [])
        target = None
        for e in group:
            if all(e.get(f) is None or rec.get(f) is None or e.get(f) == rec.get(f) for f in ("kw", "nm", "cc", "fuel")):
                target = e
                break
        if target is None:
            e = {"code": rec["code"], "m": set(rec["m"]), "srcs": set([rec["src"]]), "cars": set(rec.get("cars", [])),
                 "kw": rec.get("kw"), "nm": rec.get("nm"), "cc": rec.get("cc"), "fuel": rec.get("fuel"),
                 "years": rec.get("years")}
            group.append(e)
            merged.append(e)
        else:
            target["m"] |= set(rec["m"])
            target["srcs"].add(rec["src"])
            target["cars"] |= set(rec.get("cars", []))
            for f in ("kw", "nm", "cc", "fuel", "years"):
                if target.get(f) is None:
                    target[f] = rec.get(f)
    out = []
    for e in merged:
        r = {"code": e["code"], "m": sorted(e["m"])}
        if e["fuel"]:
            r["fuel"] = e["fuel"]
        if e["cc"] is not None:
            r["cc"] = e["cc"]
        if e["kw"] is not None:
            r["kw"] = e["kw"]
        if e["nm"] is not None:
            r["nm"] = e["nm"]
        if e["years"]:
            r["years"] = e["years"]
        if e["cars"]:
            r["cars"] = sorted(e["cars"])
        srcs = sorted(e["srcs"])
        if len(srcs) == 1:
            r["src"] = srcs[0]
        else:
            r["srcs"] = srcs
        out.append(r)
    return out


def title_model(title):
    _, rest = split_make_prefix(title)
    rest = re.sub(r"\(.*?\)", "", rest).strip()
    return rest or None


def table_records(wt, lang, title, src, out, default_makes, allowed, page_fuel, kind):
    is_psa = title.startswith("PSA") or title.startswith("Peugeot")
    tables = parse_tables(wt)
    heads = table_headings(wt)
    car_model = title_model(title) if kind == "vehicle" else None
    for t_index, rows in enumerate(tables):
        if len(rows) < 2:
            continue
        grid_raw = build_grid(rows)
        grid = [[(clean_inline(txt, lang), hdr) for (txt, hdr) in row] for row in grid_raw]
        head = heads[t_index] if t_index < len(heads) else ""
        fuel_default = fuel_from_text(head) or page_fuel
        labels = {}
        for r, row in enumerate(grid):
            if row and row[0][1] and row[0][0]:
                f = classify_label(row[0][0])
                if f and f not in labels:
                    labels[f] = r
        ncols = max(len(r) for r in grid)
        header_codes = all(codes_from(grid[0][c][0]) == [grid[0][c][0]] for c in range(1, len(grid[0]))) if len(grid[0]) > 1 else False
        if "kw" in labels and ("code" in labels or header_codes) and ncols >= 2:
            emit_transposed(grid, grid_raw, labels, lang, car_model, src, out, default_makes, allowed, fuel_default, t_index)
            continue
        # Layout B: one row per engine, header row names the columns
        cols, mk_cols = {}, {}
        for c, (txt, hdr) in enumerate(grid[0]):
            f = classify_label(txt)
            if f and f not in cols:
                cols[f] = c
            mk = canon_make(txt)
            if mk:
                mk_cols[c] = mk
        if "kw" not in cols and "nm" not in cols and "cc" not in cols:
            continue
        for r in range(1, len(grid)):
            row, raw = grid[r], grid_raw[r]
            if len(row) < ncols:
                continue
            codes = []
            if "code" in cols:
                if "<sup" in raw[cols["code"]][0] or "<sub" in raw[cols["code"]][0]:
                    continue
                codes = codes_from(row[cols["code"]][0])
            elif "name" in cols and kind == "engine":
                nm_txt = row[cols["name"]][0]
                if ENGINE_NAME_RE.match(nm_txt) and "<sup" not in raw[cols["name"]][0]:
                    codes = [nm_txt]
            if not codes:
                continue
            kw = kw_value(row[cols["kw"]][0], "kw" in cols and "kW" in grid[0][cols["kw"]][0], lang) if "kw" in cols else None
            nm = nm_of(row[cols["nm"]][0], lang) if "nm" in cols else None
            cc = cc_value(row[cols["cc"]][0], lang) if "cc" in cols else None
            if not sane(kw, nm, cc):
                kw = kw if sane(kw, None, None) else None
                nm = nm if sane(None, nm, None) else None
                cc = cc if sane(None, None, cc) else None
            if kw is None and nm is None and cc is None:
                continue
            cars = []
            if "cars" in cols:
                cars = cell_items(raw[cols["cars"]][0])
            if mk_cols:
                makes = [mk_cols[c] for c in mk_cols if has_value_text(row[c][0])]
            else:
                makes = makes_in_text(" ".join(cars) + " " + " ".join(row[c][0] for c in range(len(row))), allowed) \
                    if allowed else []
            if not makes:
                makes = default_makes
            if not makes:
                continue
            row_fuel = fuel_from_text(row[cols["fuel"]][0]) if "fuel" in cols else None
            psa_fuel = fuel_from_code(codes[0]) if is_psa else None
            name_fuel = fuel_from_text(row[cols["name"]][0]) if "name" in cols else None
            fuel = row_fuel or psa_fuel or name_fuel or fuel_default
            years = years_of(row[cols["years"]][0]) if "years" in cols else None
            for code in codes:
                rec = make_record(code, makes, src, kw=kw, nm=nm, cc=cc, fuel=fuel, years=years,
                                  cars=cars or ([car_model] if car_model else []))
                if rec:
                    out.add(rec, {"table": t_index, "row": r, "raw": {f: raw[cols[f]][0][:300] for f in cols
                                                                         if cols[f] < len(raw)}})


def emit_transposed(grid, grid_raw, labels, lang, model, src, out, default_makes, allowed, fuel_default, t_index):
    variant_row = grid[0]
    for c in range(1, len(variant_row)):
        def cell(f):
            return grid[labels[f]][c][0] if f in labels and c < len(grid[labels[f]]) else ""

        def raw_cell(f):
            return grid_raw[labels[f]][c][0][:300] if f in labels and c < len(grid_raw[labels[f]]) else ""

        if "code" in labels:
            code_raw = raw_cell("code")
            code_txt = cell("code")
        else:
            code_raw = grid_raw[0][c][0]
            code_txt = grid[0][c][0]
        if "<sup" in code_raw or "<sub" in code_raw:
            continue  # superscript or subscript in a code: a footnote or variant mark, cannot tell the code
        codes = codes_from(code_txt)
        if not codes:
            continue
        kw_label = grid[labels["kw"]][0][0] if "kw" in labels else ""
        kw = kw_value(cell("kw"), "kw" in kw_label.lower(), lang) if "kw" in labels else None
        if kw is None and "kw" not in labels:
            kw = kw_of(grid[0][c][0], lang)  # kW given in the variant name, e.g. "1.2 TDI (55 kW)"
        nm = nm_of(cell("nm"), lang) if "nm" in labels else None
        cc = cc_value(cell("cc"), lang) if "cc" in labels else None
        if not sane(kw, nm, cc):
            kw = kw if sane(kw, None, None) else None
            nm = nm if sane(None, nm, None) else None
            cc = cc if sane(None, None, cc) else None
        if kw is None and nm is None and cc is None:
            continue
        fuel = (fuel_from_text(cell("fuel")) if "fuel" in labels else None) or fuel_default
        years = years_of(cell("years")) if "years" in labels else None
        makes = default_makes
        if allowed:
            named = makes_in_text(grid[0][c][0] + " " + " ".join(grid[labels[f]][c][0] for f in labels), allowed)
            makes = named or default_makes
        if not makes:
            continue
        prov_raw = {f: raw_cell(f) for f in labels}
        if "code" not in labels:
            prov_raw["code"] = grid_raw[0][c][0][:300]
        if kw is not None and "kw" not in labels:
            prov_raw["kw"] = grid_raw[0][c][0][:300]
        for code in codes:
            rec = make_record(code, makes, src, kw=kw, nm=nm, cc=cc, fuel=fuel, years=years,
                              cars=[model] if model else [])
            if rec:
                out.add(rec, {"table": t_index, "col": c, "raw": prov_raw})


def parse_apps(text, lang, default_codes):
    results = []
    for m in re.finditer(r"\[\[([^\[\]|#]+)(?:#[^\[\]|]*)?(?:\|[^\[\]]*)?\]\](\s*\(([^()]*)\))?", text):
        target = m.group(1).strip()
        paren = m.group(3) or ""
        make, model = split_make_prefix(target)
        if not make or not model:
            continue
        if re.search(r"engine|motor|group|company|werk|motorsport|racing|f1|formula", model, re.I):
            continue
        app_codes = re.findall(r"\b([A-Z][A-Z0-9]{1,5})\s*:", paren)
        if app_codes:
            codes = [c for c in app_codes if c in default_codes]
        elif len(default_codes) == 1:
            codes = list(default_codes)
        else:
            codes = []
        if not codes:
            continue
        model_clean = re.sub(r"\s*\(.*?\)\s*$", "", model).strip()
        results.append((make, model_clean, codes))
    return results


def section_records(wt, lang, title, src, out, page_fuel):
    lines = wt.split("\n")
    blocks = []
    cur = {"head": "", "lines": []}
    for line in lines:
        m = HEAD_RE.match(line.strip())
        if m:
            blocks.append(cur)
            cur = {"head": clean_inline(m.group(2), "en"), "lines": []}
        else:
            cur["lines"].append(line.strip())
    blocks.append(cur)
    for bi, b in enumerate(blocks):
        block_fuel = fuel_from_text(b["head"]) or page_fuel
        lines = [clean_raw(l) for l in b["lines"]]
        cc_val, apps_text, id_raw = None, None, ""
        id_codes = []
        power = []
        for raw, l in zip(b["lines"], lines):
            low = l.lower()
            if low.startswith(";") and ("displacement" in low or "hubraum" in low) and cc_val is None:
                cc_val = cc_of(l, lang)
            if low.startswith(";") and re.match(r";\s*(application|applications|anwendung|anwendungen|verwendet in|verbaut in)", low):
                apps_text = raw
            idm = re.search(r"\bid codes?\s*:\s*(.*)$", l, re.I) if low.startswith(";") else None
            if idm:
                id_codes += codes_from(idm.group(1))
                id_raw = raw
            if (low.startswith(":") or low.startswith(";")) and kw_of(l, lang) is not None and "application" not in low:
                tail = None
                mm = re.search(r"[—–-]\s*([A-Z][A-Z0-9, ]+)$", l)
                if mm:
                    tail = codes_from(mm.group(1))
                bold = re.match(r"^:\s*'''([A-Z][A-Z0-9]{1,5})'''", raw.strip())
                power.append((raw, l, tail, bold.group(1) if bold else None))
        if not power:
            continue
        recs = []
        for raw, l, tail, bold in power:
            if tail:
                codes = tail
            elif bold:
                codes = [bold]
            elif len(power) == 1 and id_codes:
                codes = id_codes
            else:
                continue
            kw = kw_of(l, lang)   # None when the line gives several values
            nm = nm_of(l, lang)
            if not sane(kw, nm, cc_val):
                kw = kw if sane(kw, None, None) else None
                nm = nm if sane(None, nm, None) else None
            cc = cc_val if sane(None, None, cc_val) else None
            if kw is None and nm is None and cc is None:
                continue
            recs.append((codes, kw, nm, cc, raw))
        if not recs:
            continue
        apps = parse_apps(apps_text, lang, set(c for codes, *_ in recs for c in codes)) if apps_text else []
        for codes, kw, nm, cc, raw in recs:
            for code in codes:
                makes = [mk for mk, md, cs in apps if code in cs]
                cars = [md for mk, md, cs in apps if code in cs]
                if not makes:
                    continue
                prov = {"block": bi, "heading": b["head"][:120], "raw": raw[:400], "id_raw": id_raw[:300]}
                rec = make_record(code, makes, src, kw=kw, nm=nm, cc=cc, fuel=block_fuel, cars=cars)
                if rec:
                    out.add(rec, prov)


def clean_raw(l):
    return clean_inline(l, "en")


def page_fuel_for(title):
    return PAGE_FUEL.get(title)


def is_non_engine_vehicle(title):
    return bool(re.search(r"\b(Konzept|Concept|Prototyp|Studie|Studio|Rennwagen|Racing|Rallye|Lkw|Truck|Bus|Motorrad|Motorcycle)\b", title, re.I))


def infer_engine_make(wt):
    m = re.search(r"manufacturer\s*=\s*\[\[([^\]|]+)", wt)
    if m:
        mk, _ = split_make_prefix(m.group(1))
        return mk
    return None


def load_wiki(wiki_dir):
    seen = set()
    pages = []
    for f in sorted(glob.glob(os.path.join(wiki_dir, "*.jsonl"))):
        with open(f, encoding="utf-8") as fh:
            for line in fh:
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                key = (r.get("lang"), r.get("title"))
                if key in seen:
                    continue
                seen.add(key)
                pages.append(r)
    return pages


def build_engines(wiki_dir, out_dir, debug):
    pages = load_wiki(wiki_dir)

    def rank(p):
        t = p["title"]
        if t.startswith("List of discontinued Volkswagen Group") or t.startswith("VW EA") or t.startswith("Volkswagen EA") or t.startswith("Volkswagen Group"):
            return 0
        for i, pre in enumerate(["Ford", "PSA", "Renault", "Toyota"], start=1):
            if t.startswith(pre):
                return i
        return 9
    engine_pages = [p for p in pages if p.get("kind") == "engine"]
    engine_pages.sort(key=lambda p: (rank(p), p["lang"], p["title"]))
    vehicle_pages = [p for p in pages if p.get("kind") == "vehicle"]
    out = Out(debug)
    stats = {"pages": 0}
    for p in engine_pages + vehicle_pages:
        title, lang, wt, src = p["title"], p["lang"], p["wikitext"], p["url"]
        kind = p.get("kind")
        if kind == "vehicle":
            article_make, _ = split_make_prefix(title)
            if not article_make or is_non_engine_vehicle(title):
                continue
            default_makes, allowed = [article_make], None
        else:
            group_default, allowed = group_of(title)
            if group_default:
                default_makes = group_default
            else:
                mk, _ = split_make_prefix(title)
                default_makes = [mk] if mk else []
        pf = page_fuel_for(title)
        stats["pages"] += 1
        if kind == "engine":
            section_records(wt, lang, title, src, out, pf)
        table_records(wt, lang, title, src, out, default_makes, allowed, pf, kind)
    return merge_records(out.records), stats



# ---------------------------------------------------------------- makes
WIKI_ADDED, GAPS = [], []


def norm_key(name):
    return re.sub(r"[^a-z0-9]", "", name.lower())


COMMON_MODELS = {
    "Audi": ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "Q2", "Q3", "Q4 e-tron", "Q5", "Q7", "Q8", "TT", "R8", "e-tron"],
    "Volkswagen": ["Golf", "Polo", "Passat", "Tiguan", "T-Roc", "T-Cross", "Up", "Touran", "Sharan", "Touareg", "Arteon",
                   "ID.3", "ID.4", "Caddy", "Transporter", "Amarok", "Crafter", "Lupo", "Fox", "Bora", "Jetta", "Scirocco",
                   "Eos", "Beetle", "Vento", "Golf Plus"],
    "Skoda": ["Fabia", "Octavia", "Superb", "Scala", "Kamiq", "Karoq", "Kodiaq", "Enyaq", "Citigo", "Rapid", "Roomster",
              "Yeti", "Felicia", "Favorit", "Elroq"],
    "Seat": ["Ibiza", "Leon", "Arona", "Ateca", "Tarraco", "Alhambra", "Altea", "Toledo", "Cordoba", "Mii", "Marbella"],
    "Ford": ["Fiesta", "Focus", "Mondeo", "Kuga", "Puma", "EcoSport", "Galaxy", "S-MAX", "C-MAX", "Mustang", "Transit",
             "Ranger", "Escort", "Ka", "B-MAX", "Tourneo"],
    "Peugeot": ["106", "107", "108", "205", "206", "207", "208", "306", "307", "308", "406", "407", "508", "2008", "3008",
                "5008", "1007", "4007", "4008", "Partner", "Expert", "Boxer", "Rifter", "Traveller", "e-208", "Bipper"],
    "Citroen": ["C1", "C2", "C3", "C3 Aircross", "C4", "C4 Cactus", "C5", "C5 Aircross", "C6", "Berlingo", "Jumpy",
                "Jumper", "Xsara", "Saxo", "Xantia", "C4 Picasso", "Nemo", "Ami", "e-C4"],
    "Renault": ["Clio", "Megane", "Scenic", "Captur", "Kadjar", "Kangoo", "Twingo", "Zoe", "Laguna", "Espace", "Talisman",
                "Koleos", "Arkana", "Austral", "Master", "Trafic", "Modus", "Thalia", "Fluence", "Latitude", "Avantime"],
    "Dacia": ["Sandero", "Duster", "Logan", "Lodgy", "Dokker", "Jogger", "Spring", "Bigster"],
    "Toyota": ["Yaris", "Corolla", "Aygo", "Auris", "Avensis", "Prius", "C-HR", "RAV4", "Camry", "Hilux", "Proace",
               "Verso", "Land Cruiser", "iQ", "bZ4X", "GT86", "Supra", "Celica"],
    "Vauxhall/Opel": ["Corsa", "Astra", "Insignia", "Mokka", "Crossland", "Grandland", "Zafira", "Meriva", "Vivaro",
                      "Combo", "Movano", "Adam", "Agila", "Vectra", "Omega", "Tigra", "Frontera", "Signum", "Antara",
                      "Kadett", "Ampera", "Karl"],
}


def build_makes(obdb_dir, models_json, wiki_dir):
    import yaml  # noqa: E402  (system package; read-only YAML parse)

    gcm = json.load(open(models_json, encoding="utf-8"))
    models = {}   # make -> OrderedDict(model_name -> gens list)
    norm_index = {}

    def add_model(make, name, gens=None):
        models.setdefault(make, OrderedDict())
        if name not in models[make]:
            models[make][name] = []
        if gens:
            for g in gens:
                if g not in models[make][name]:
                    models[make][name].append(g)
        norm_index[(make, re.sub(r"[^a-z0-9]", "", name.lower()))] = name

    for brand, names in gcm.items():
        make = canon_make(brand)
        if not make:
            make = brand
        for n in names:
            add_model(make, n)

    # OBDb: generations and model folders
    for folder in sorted(os.listdir(obdb_dir)):
        full = os.path.join(obdb_dir, folder)
        if not os.path.isdir(full) or folder.startswith(".") or "-" not in folder:
            continue
        # folder format: Make-Model (Make may be multiword such as Land-Rover)
        make, rest = None, None
        for p in MAKE_PREFIXES:
            pref = p.replace(" ", "-")
            if folder.lower().startswith(pref.lower() + "-"):
                make = MAKE_CANON[p]
                rest = folder[len(pref) + 1:]
                break
        if not make or not rest:
            continue
        model_key = re.sub(r"[^a-z0-9]", "", rest.lower())
        name = norm_index.get((make, model_key))
        if name is None:
            name = rest.replace("-", " ")
            add_model(make, name)
        gens = []
        gfile = os.path.join(full, "generations.yaml")
        if os.path.isfile(gfile):
            data = yaml.safe_load(open(gfile, encoding="utf-8")) or {}
            for g in data.get("generations") or []:
                if not isinstance(g, dict):
                    continue
                entry = OrderedDict()
                if g.get("name"):
                    entry["n"] = str(g["name"])
                if isinstance(g.get("start_year"), int):
                    entry["from"] = g["start_year"]
                if isinstance(g.get("end_year"), int):
                    entry["to"] = g["end_year"]
                if entry:
                    gens.append(entry)
        if gens:
            models[make][name] = gens

    # Common European models: where neither OBDb nor global-car-models has one, take it from a
    # Wikipedia vehicle article title (exact base name only, no company, place or concept titles).
    if wiki_dir:
        titles = {}
        for p in load_wiki(wiki_dir):
            if p.get("kind") != "vehicle" or is_non_engine_vehicle(p["title"]):
                continue
            make, rest = split_make_prefix(p["title"])
            if not make or not rest:
                continue
            base = re.sub(r"\(.*?\)", "", rest).strip()
            base = re.sub(r"\s+(I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)$", "", base).strip()
            titles.setdefault((make, norm_key(base)), base)
        for make, wanted in COMMON_MODELS.items():
            have = {norm_key(n) for n in models.get(make, {})}
            for name in wanted:
                if norm_key(name) in have:
                    continue
                if (make, norm_key(name)) in titles:
                    add_model(make, titles[(make, norm_key(name))])
                    WIKI_ADDED.append((make, titles[(make, norm_key(name))]))
                else:
                    GAPS.append((make, name))

    out = []
    for make in sorted(models.keys()):
        mods = []
        for name in sorted(models[make].keys(), key=lambda s: s.lower()):
            entry = OrderedDict([("n", name)])
            if models[make][name]:
                entry["gens"] = models[make][name]
            mods.append(entry)
        out.append(OrderedDict([("m", make), ("models", mods)]))
    return out


def dump(path, obj):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write("\n")


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--wiki", required=True, help="directory with wiki_extract/*.jsonl")
    ap.add_argument("--obdb", required=True, help="directory with OBDb repo folders")
    ap.add_argument("--models", required=True, help="global-car-models data/models.json")
    ap.add_argument("--out", required=True, help="bex-motors data directory")
    ap.add_argument("--debug", help="optional provenance JSONL path (not written to data/)")
    args = ap.parse_args(argv)

    debug = open(args.debug, "w", encoding="utf-8") if args.debug else None
    engines, stats = build_engines(args.wiki, args.out, debug)
    if debug:
        debug.close()
    engines.sort(key=lambda r: (r["code"], r["m"][0], r.get("kw") or 0, r.get("nm") or 0))
    dump(os.path.join(args.out, "engines.json"), engines)

    makes = build_makes(args.obdb, args.models, args.wiki)
    dump(os.path.join(args.out, "makes.json"), makes)
    print("common models added from Wikipedia titles:", WIKI_ADDED)
    print("common models with no source (gaps):", GAPS)
    print("engines", len(engines), "pages", stats["pages"])
    print("makes", len(makes), "models", sum(len(m["models"]) for m in makes))


if __name__ == "__main__":
    main()
