# Bex Motors

A workshop reference for one mechanic. It works offline, on a phone or a computer. No account, no server, no tracking.

## Run it

The app needs to be served over HTTP (not opened as a file), because it uses modules and an offline cache.
From this folder:

    python3 -m http.server 8000

Then open http://localhost:8000 in a browser. On a phone, use "Add to Home Screen" once it is open.

## Back it up

- Backup: More > Backup and restore > Download backup. This makes one JSON file with your cars, jobs, fuses, notes and every photo or PDF.
- Restore: More > Backup and restore > choose the file > Import file. Import adds to what is there and asks first. It deletes nothing.
- Keep a copy somewhere safe (a USB stick or a cloud drive you already use). Your records live only in this browser until you back them up.

## Offline

- The app and the small data files are kept after the first visit.
- A fault code is kept once you open it.
- More > Offline > "Download everything for offline use" keeps every data file.

## Files

- `index.html`, `style.css`, `app.js`, `store.js`, `circuits.js`: the app.
- `sw.js`, `manifest.webmanifest`, `icon.svg`: offline support and the home-screen icon.
- `data/`: reference data. Check it against the car and the workshop manual before acting on it.

Information here can be wrong or out of date. Suggestions are not a diagnosis.

## Hosting

Give it its own web address. Don't serve it from the EQ player's address: that app's service worker controls the whole address,
so it would delete this app's offline copy and could store this app's page as its own.
