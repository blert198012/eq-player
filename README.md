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
