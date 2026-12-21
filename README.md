# EQ Player

A personal music player with an 8-band equalizer and bass booster.

- **YouTube** tab: search any upload (via public Piped servers), plays in YouTube's embedded player (the EQ cannot reach that player).
- **Audius** tab: full-length songs, through the EQ.
- **Apple** tab: 30-second previews of any artist, through the EQ.

Open the GitHub Pages link in Safari, then Share > Add to Home Screen.

## EQ for YouTube songs

Install the free **Userscripts** app, allow it on all websites in Safari settings, then install `eq-youtube.user.js` from this repo. Use the app in a Safari tab (extensions do not run in Home Screen apps). The script applies the app's EQ inside YouTube's embedded player when the video is streamed in a way the browser allows audio processing; otherwise it leaves the audio untouched.

## Songs on this phone

Library → On this phone → Import songs adds audio files from the Files app. They are stored inside the app (IndexedDB), play offline and always go through the EQ. The ⋯ menu on a YouTube result copies a `yt-dlp` command for the a-Shell app to save that song to the phone for personal listening.

## iPhone app (sideloaded, free)

`ios/` is a native iPhone version of this app. Search YouTube or SoundCloud, tap a song, and it plays with your saved EQ, including with the screen locked. The EQ, bass and treble knobs, presets, playlists and tabs are this same `index.html`; the app adds a native player (AVAudioEngine with the same 8 bands, shelves and headroom) and does the YouTube/SoundCloud lookups itself (`ios/EQPlayer/resolver.js`), so there are no browser limits.

- **Get the app:** every push to `ios/` or `index.html` builds an unsigned `.ipa` on GitHub Actions and puts it on the [ios-latest release](https://github.com/blert198012/eq-player/releases/tag/ios-latest). Install it with SideStore (or AltStore/Sideloadly) using a free Apple ID; free installs expire after 7 days, and SideStore renews them on the phone.
- **Updates without reinstalling:** at launch the app checks `main` for a newer `index.html` and `ios/EQPlayer/resolver.js` and uses them from the next launch. They're only picked up when their `eqp-ver` number is higher than the app's copy (and `eqp-api` is still 1), so raise `eqp-ver` in the file you change.
- **Limits:** SoundCloud label releases that are DRM-protected are hidden (no app can send them through an EQ). If YouTube refuses a song's audio, the app plays it in YouTube's own player without the EQ.
