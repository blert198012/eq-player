# EQ Player

A personal music player with an 8-band equalizer and a bass booster. Set your EQ once and it applies to every song. It comes as an iPhone app and as a website:

| | iPhone app (free, sideloaded) | Website on a host | Website as plain files |
|---|---|---|---|
| Install | 7 days at a time, see below | open the link, Share → Add to Home Screen | the same |
| SoundCloud | with your EQ | with your EQ | not available |
| YouTube | with your EQ | on a computer: with your EQ, once the free add-on is installed. On a phone: with your EQ when SoundCloud has the same song, otherwise in YouTube's own player without it | YouTube's own player, no EQ |
| Artist, album and playlist pages | from YouTube and SoundCloud | from YouTube and SoundCloud | from YouTube |
| Your playlists from Spotify and SoundCloud | import from a link | import from a link | not available |
| Your own music files | with your EQ | with your EQ | with your EQ |
| Songs in your library | saved on the phone, play offline | the ones that play with your EQ are saved, play offline | need a connection |
| Screen locked | keeps playing | made to keep playing, except in YouTube's own player | not reliable |

## iPhone app

Search once for YouTube and SoundCloud together, tap a song, and it plays with your EQ. Similar songs follow by themselves. A search also shows artists, albums and playlists: an artist's page has their top songs, albums and playlists, and a playlist's page has all its songs and saves them to your library in one tap. Tap the heart to save a song: Liked Songs and playlists are downloaded to the phone and play without a connection (Library → *Keep songs on this phone*).

### The easy way on an iPhone: no install, no Apple ID, no computer

Open https://eq-player.vercel.app in Safari, then Share → **Add to Home Screen**, with **Open as Web App** on. It opens like an app, without Safari's bar. Songs found on SoundCloud have your EQ and play on when the phone is locked. Songs that SoundCloud has in full but keeps locked play in SoundCloud's own player, without the EQ. When SoundCloud only has a 30-second preview, YouTube's own player is used, also without the EQ.

### Extra: the EQ on YouTube songs in Safari

This works only in Safari itself, so Safari's bar stays on the screen, and the phone has more to do. Once:

1. Install [Userscripts](https://apps.apple.com/app/id1463298887) from the App Store (free, open source).
2. iPhone Settings → Apps → Safari → Extensions → Userscripts: turn on **Allow Extension** and set **All Websites** to **Allow**.
3. In Safari open https://eq-player.vercel.app/eq-youtube.user.js, tap the icon at the left end of the address bar → **Userscripts** → **Install**.
4. In EQ Player: Settings → **EQ on YouTube songs** → **Check if it works**.

Safari's add-ons don't run in Home Screen web apps. Safari's bar can be hidden for a while: tap the icon at the left end of the address bar, then **Hide Toolbar** (it may be under **More**). How it works is written at the top of `eq-youtube.user.js`. It answers only this page. YouTube can change at any time; then songs go on in YouTube's own player.

### Installing the full app

The app below does the same without Safari, but it's more work: you need a free Apple ID. A spare one, without a card or devices on it, is the safer choice: every installer below asks for it, and none of them is made by Apple.

**On the iPhone alone (iOS 27 or later).** An iPhone can pair with itself since iOS 27. [siboot](https://github.com/FrizzleM/siboot) uses that from [a-Shell mini](https://apps.apple.com/app/id1543537943), a free terminal on the App Store. Follow its README, choose *any IPA from a link* and give it `https://github.com/blert198012/eq-player/releases/download/ios-latest/EQPlayer.ipa`. `siboot refresh` renews the app. This way hasn't been tried with EQ Player on a real iPhone yet.

**With a computer (Windows or Mac), once:**

1. On Windows, install [iTunes from Apple](https://www.apple.com/itunes/download/win64), not from the Microsoft Store.
2. Install [iloader](https://github.com/nab138/iloader/releases), plug in the iPhone and tap **Trust**.
3. Sign in to iloader with your Apple ID and install **SideStore**. If Apple's 6-digit code doesn't show up: on an iPhone signed in to that Apple ID, open Settings → your name → **Sign-In & Security** → **Get Verification Code** ([Apple's guide](https://support.apple.com/102606)), or choose *Didn't get a code?* for a text message.
4. On the iPhone, install **LocalDevVPN** (it has left the App Store; in the EU, AltStore PAL has it), and turn on Settings → Privacy & Security → **Developer Mode**.
5. In SideStore, add this source and install EQ Player from it:
   `https://github.com/blert198012/eq-player/releases/download/ios-latest/source.json`
   (or open [EQPlayer.ipa](https://github.com/blert198012/eq-player/releases/download/ios-latest/EQPlayer.ipa) with SideStore's **+** button)

Apps installed with a free Apple ID stop opening after 7 days. SideStore or siboot renews them on the phone.

### Updates

- **Page and song lookups:** at launch the app checks `main` for a newer `index.html` and `ios/EQPlayer/resolver.js` and uses them from the next launch. Raise `eqp-ver` in the file you change, or the app won't pick it up. `eqp-api` must match `Updater.apiVersion`; raise both when a page needs a newer app.
- **The app itself:** every push that touches `ios/` or `index.html` builds a new `.ipa` for the [ios-latest release](https://github.com/blert198012/eq-player/releases/tag/ios-latest). Update it in SideStore; the library and EQ stay.

### Voice only and beat only

On the website, the Equalizer screen can play just the voice of a song, or just the beat. A phone or computer whose browser can use the graphics chip (WebGPU, on an iPhone since iOS 26) does it with a network of [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui): Kim Vocal 2 by KimberleyJSN, or the smaller MDX-Net model 9662 where that's too much work. Thanks to Anjok07, KimberleyJSN and the UVR developers. All others, and an iPhone that's locked, use the smaller [Spleeter](https://github.com/deezer/spleeter) by Deezer, which lets a bit more of the beat through. Everything happens on the device. All three are under the MIT licence, see `voice-LICENSE.txt`.

### Limits

- SoundCloud releases with copy protection can't go through an EQ. The iPhone app plays the same song from YouTube instead; the website uses SoundCloud's own player.
- If YouTube refuses a song's audio, the app looks for the same song on SoundCloud and plays that with your EQ. Only the song itself counts, not remixes or sped-up copies, so many songs aren't there. Then it tries YouTube's own player, without the EQ, and says so. If that refuses too, the next song plays.
- The app isn't in the App Store and is meant for personal use.

## Website

Open the page in Safari, then Share → Add to Home Screen.

`index.html` works on its own from any web server. SoundCloud, playlist imports and the EQ on found songs need a host that also runs `api/find.js`, a small function that looks songs up. The sound itself goes from SoundCloud straight to the phone. The page notices by itself whether the function is there.

**Hosting it for free with [Vercel](https://vercel.com):** sign up with GitHub (Hobby plan), Add New → Project, import this repository and deploy. There's nothing to set. Every push to `main` updates the site.

- A song is fetched, put through your EQ and handed to the phone as one finished sound, so it can go on with the screen locked. While you move the EQ you hear the change live.
- Many hits from big labels are on SoundCloud in full, but copy-protected. Those play in SoundCloud's own embedded player, which the EQ can't reach. Others are only 30-second previews there; those play in YouTube's own player, also without the EQ. Either can stop when you leave the page.
- On a computer with Chrome or Edge, a small add-on (`eq-player-addon.zip`) puts the EQ, bass, treble and sound mode on songs in YouTube's own player. Settings → *EQ on YouTube songs* has the download and the steps. In Safari on an iPhone the same script (`eq-youtube.user.js`) is meant for the free **Userscripts** app; it has been tried on a real iPhone.

There are no accounts: the library lives in the browser. Settings → *Back up* saves playlists, artists and EQ as a file, and *Restore a backup* loads it on another device or in the app.

## How it's built

- `index.html`: the whole interface, for both the web and the app.
- `api/find.js`: the same song lookup for the website, on a host. `sw.js` and `manifest.webmanifest` make it open like an app.
- `eq-youtube.user.js` and `eq-player-addon.zip`: the EQ inside YouTube's own player, as a userscript and as a browser add-on.
- `ios/EQPlayer/`: the app. `Player.swift` plays songs through the EQ (AVAudioEngine), `Songs.swift` downloads and keeps them, `Store.swift` keeps settings and playlists, `resolver.js` looks up songs, artists and playlists on YouTube and SoundCloud.
- `ios/Tests`, `ios/UITests`: tests that run on an iPhone simulator for every push outside `main`.
- `web-test/`: uses the website in Safari and from the Home Screen on an iPhone simulator.
- `.github/workflows/`: `ios.yml` tests, builds and publishes the `.ipa`; `web.yml` runs `web-test`.

Font: [Figtree](https://github.com/erikdkennedy/figtree) (SIL Open Font License). Icons: [Lucide](https://lucide.dev) (ISC License).
