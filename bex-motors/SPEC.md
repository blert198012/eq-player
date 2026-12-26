# Bex Motors: build spec

A personal, offline-first workshop reference for one mechanic, used on a phone in a garage and on a computer.
Plain HTML/CSS/JS (ES modules). No framework, build step, CDN, account, tracking or server.
Priority: speed and practicality. Two taps to an answer, big touch targets, readable in poor light.

## Data files (`data/`, minified UTF-8 JSON, plain text values only: no wikitext, HTML or markdown)
Omit unknown fields. Never invent or guess a value; a wrong wiring fact can damage a car.

- `codes.json`      [{c:"P0101", t:short title}]  generic code index, sorted by c; small, loaded for search
- `codes/XX.json`   {"P0101":{d:description, s:[symptoms], k:[[cause, "high"|"medium"|"low"]], shop?:true, diff?:difficulty}}
  one file per first two characters of the code (P0, P2, U0, B0...), loaded when a code is opened. `shop` = source says not a DIY job.
- `codes-make.json` [{c, m:"Ford", d}]  manufacturer-specific, sorted by c then m
- `code-steps.json` {"P0101":[ordered diagnostic steps]}
- `pids.json`       [{id:"010C", n:name, u:unit, f:formula, min, max}]
- `vin.json`        {wmi:{"WVW":{m:"Volkswagen", co:"Germany"}}, years:{"A":[1980,2010]}}
  WMI keys may be 2 or 3 characters: try 3, then 2. The year letter is unreliable on European cars: offer it, never assert it.
- `ref.json`        [{id, t:title, g:group, intro?, cols:[...], rows:[[...]], note?, src:url}]
  groups: "Terminals" | "Connectors" | "Fuses" | "Wire" | "VIN" | "Other"
- `makes.json`      [{m:"Audi", models:[{n:"A3", gens:[{n?, from?, to?}]}]}]
- `engines.json`    [{code, m:[makes], fuel?, cc?, kw?, nm?, years?, cars?, src | srcs:[...]}]
- `links.json`      [{m:make|null, mo:model|null, y:years|null, cat, t:title, u:url, n:note, reg}]
- `credits.json`    [{name, licence, licenceUrl, url, attribution, files:[...], changes}]

Wikipedia/OBDb-derived data is CC BY-SA 4.0: ref.json, engines.json and makes.json are licensed that way.
Make names are canonical: Audi, Volkswagen, Skoda, Seat, Cupra, Ford, Peugeot, Citroen, DS, Renault, Dacia, Toyota,
Vauxhall/Opel, BMW, Mini, Mercedes-Benz, Nissan, Honda, Hyundai, Kia, Fiat, Volvo, Mazda, others as commonly written.

## App
Files: `index.html`, `style.css`, `app.js` (shell, routing, search), `store.js` (IndexedDB), `circuits.js`, `sw.js`, `manifest.webmanifest`, `icon.svg`.
Hash routes, bottom nav: Search, My cars, Circuits, Reference, More.

1. **Search** (home): one box. Fault code, engine code, make/model, 17-character VIN, fuse/terminal words. Instant grouped results.
   Code page: description, symptoms, "Possible causes (suggestions, not a diagnosis)", steps, same code for other makes, "Save to car".
   Show at most 50 results per group with "show more". Lazy-load each data file on first need.
2. **My cars**: add by VIN (prefills make and year where decodable) or pickers. Fields: make, model, year, engine, reg, VIN, mileage, notes.
   Inside a car: matching links by category; tabs for Jobs (fault, code, what fixed it, date), Fuses (number, amps, what it feeds, source),
   Diagrams (attach photo, image or PDF; view full screen with pan and zoom; label each), Notes.
   Search also covers the user's own cars, jobs, fuses, notes and diagram labels, shown first.
3. **Circuits**: `circuits.js` exports `mountCircuits(el, id?)`. See below.
4. **Reference**: ref.json tables, live PID list, plus calculators (Ohm's law/power, voltage drop, fuse size).
5. **More**: links by make, engines, training, backup export/import (one JSON file including attachments), credits and licences.

Rules
- Everything from data or the user goes in via textContent or an escape helper. Links only http/https, `target=_blank rel="noopener noreferrer"`.
- External links are marked "opens website" and fuse links show "Check against the fuse box lid or handbook".
- Ask before deleting. Import must validate and must not wipe existing data unless the user confirms.
- Service worker: scope is this folder only, cache name prefixed `bex-`, delete only old `bex-` caches (the EQ player shares the origin).
  IndexedDB name `bex-motors`; localStorage keys prefixed `bex-`. All paths relative.
- Light and dark, following the system, with a manual switch. No text below 14px, targets at least 44px, WCAG AA contrast.
- Look: workshop tool, not a marketing page. Dense lists, one accent colour, no gradients, no emoji.

## Circuits
Original generic teaching circuits drawn in SVG from components, terminals and wires held as data (never images):
headlights with relay, horn, starter, charging, fuel pump relay, cooling fan, brake lights, indicators, heated rear window, central locking, CAN bus pair.
Tap a switch: live wires highlight, the load works. Inject a fault (blown fuse, bad earth, broken wire, stuck relay) and see the result.
Virtual multimeter: tap two terminals to read volts, computed by a real resistive nodal solver, not hard-coded values.
Every circuit is labelled "Generic circuit. Wire colours and pin numbers on a real car will differ."
