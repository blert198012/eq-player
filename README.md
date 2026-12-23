# EQ Player

A personal music player with an 8-band equalizer and a bass booster. Set your EQ once and it applies to every song. There are two ways to use it:

| | iPhone app (free, sideloaded) | Web page (Safari) |
|---|---|---|
| YouTube | with your EQ | plays in YouTube's own player, no EQ |
| SoundCloud | with your EQ | not available (SoundCloud blocks other websites) |
| Artist, album and playlist pages | from YouTube and SoundCloud | from YouTube |
| Your playlists from Spotify and SoundCloud | import from a link | not available |
| Your own music files | with your EQ | with your EQ |
| Songs in your library | saved on the phone, play offline | need a connection |
| Screen locked | keeps playing | not reliable |

## iPhone app

Search once for YouTube and SoundCloud together, tap a song, and it plays with your EQ. Similar songs follow by themselves. A search also shows artists, albums and playlists: an artist's page has their top songs, albums and playlists, and a playlist's page has all its songs and saves them to your library in one tap. Tap the heart to save a song: Liked Songs and playlists are downloaded to the phone and play without a connection (Library → *Keep songs on this phone*).

### Installing

You need a computer (Windows or Mac) once, and a free Apple ID.

1. On Windows, install [iTunes from Apple](https://www.apple.com/itunes/download/win64), not from the Microsoft Store.
2. Install [iloader](https://github.com/nab138/iloader/releases), plug in the iPhone and tap **Trust**.
3. Sign in to iloader with your Apple ID and install **SideStore**.
4. On the iPhone, install **LocalDevVPN** (it has left the App Store; in the EU, AltStore PAL has it), and turn on Settings → Privacy & Security → **Developer Mode**.
5. In SideStore, add this source and install EQ Player from it:
   `https://github.com/blert198012/eq-player/releases/download/ios-latest/source.json`
   (or open [EQPlayer.ipa](https://github.com/blert198012/eq-player/releases/download/ios-latest/EQPlayer.ipa) with SideStore's **+** button)

Apps installed with a free Apple ID stop opening after 7 days. SideStore renews them on the phone.

### Updates

- **Page and song lookups:** at launch the app checks `main` for a newer `index.html` and `ios/EQPlayer/resolver.js` and uses them from the next launch. Raise `eqp-ver` in the file you change, or the app won't pick it up. `eqp-api` must match `Updater.apiVersion`; raise both when a page needs a newer app.
- **The app itself:** every push that touches `ios/` or `index.html` builds a new `.ipa` for the [ios-latest release](https://github.com/blert198012/eq-player/releases/tag/ios-latest). Update it in SideStore; the library and EQ stay.

### Limits

- SoundCloud releases with copy protection are hidden, because no app can put them through an EQ.
- If YouTube refuses a song's audio, the app looks for the same song on SoundCloud and plays that with your EQ. Only the song itself counts, not remixes or sped-up copies, so many songs aren't there. Then it tries YouTube's own player, without the EQ, and says so. If that refuses too, the next song plays.
- The app isn't in the App Store and is meant for personal use.

## Web page

Open the page in Safari, then Share → Add to Home Screen. To use the EQ on YouTube songs there, see Settings → *YouTube songs with the EQ in Safari*, or install the free **Userscripts** app with `eq-youtube.user.js` from this repo.

The library lives in the browser. Settings → *Copy library* and *Restore a library* move playlists and EQ to another device or into the app.

## How it's built

- `index.html`: the whole interface, for both the web and the app.
- `ios/EQPlayer/`: the app. `Player.swift` plays songs through the EQ (AVAudioEngine), `Songs.swift` downloads and keeps them, `Store.swift` keeps settings and playlists, `resolver.js` looks up songs, artists and playlists on YouTube and SoundCloud.
- `ios/Tests`, `ios/UITests`: tests that run on an iPhone simulator for every push outside `main`.
- `.github/workflows/ios.yml`: tests, builds and publishes the `.ipa`.

Font: [Figtree](https://github.com/erikdkennedy/figtree) (SIL Open Font License). Icons: [Lucide](https://lucide.dev) (ISC License).
