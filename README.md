# SoundStack 🎵

A 3D cover-stack music player for Odisus's own Suno songs. Mobile-first PWA: plain HTML/CSS/JS, no build step, works offline.

**Open:** https://danielo3222.github.io/soundstack/ (in Safari: Share → Add to Home Screen)

## What it does
- Your songs sit as glossy 3D CD cases in a diagonal stack, each showing its real Suno cover. Swipe the stack down-left for the next song, up-right to go back, or tap the front case to play/pause.
- **Pick for me** spins through the stack like a slot machine (with soft clicks and a buzz on Android), slows down, and lands on a song with a ✦ Tonight's pick badge.
- The whole background glows in the colors of the song in front and crossfades when it changes. The stack gently drifts when idle.
- Waveform scrubber: tap or drag anywhere on it to jump in the song.
- Play/pause, next/previous, shuffle, repeat (all / one / off), ♥ favorites with a "Favorites only" filter, search.
- Keeps playing with the screen locked; lock-screen and headphone controls show the title and cover art.
- Works offline once opened (songs are saved the first time they play).

## v1.1: offline sync, remove songs, publishing
- **Offline sync pill** under SOUNDSTACK: tap it to save every song + cover into the `suno-audio-v1` cache ("Offline Ready (9/9)", or "Sync Offline (2 new)" when songs are missing). Shows progress while saving.
- Offline playback uses two layers: saved songs play from a Blob URL (`URL.createObjectURL`), and `sw.js` answers `<audio>` Range requests from the cache with proper `206 Partial Content` responses.
- **Remove:** trash icon on each song in ☰ Library or in ☰ Library → ⚙ Manage & offline. An Undo toast appears. Removed ids are kept in `localStorage` `deletedTrackIds`, and the song's MP3 + cover are deleted from the offline cache.
- **Restore:** ☰ Library → ⚙ Manage & offline → Removed songs. That sheet also shows storage used and has Clear offline copies.
- The song list comes from `tracks.json` (network first, cached copy when offline; `songs.js` is the fallback).
- Publish songs with `/workspace/shared-music/publish_song.py` (see `/workspace/shared-music/README.md`).
- Test offline/remove: `python tests/test_offline.py` (serves its own copy on port 8833).

## Adding songs
**On the phone (no help needed):** download the song from Suno as MP3 (⋯ → Download → MP3), open SoundStack, tap **＋** (top right) and pick the file. The title, artist and cover art are read from the MP3, the glow color comes from the cover, and the song stays on that phone (IndexedDB) even offline. Remove one in ☰ Library with the ×.

**Bundled for everyone:** put the MP3 in `songs/`, a square cover in `covers/` (optional), and add a line to `songs.js`. Only `file` and `title` are required; a missing cover/color is read from the MP3's embedded art. Or rebuild the whole list from a folder of Suno downloads:
```
python3 tools_build_songs.py /workspace/shared-music keep-the-beat abundance light-goes-dark ...
```
(each `<slug>/` folder holds `<slug>-with-cover.mp3` or `<slug>.mp3` and an optional `cover.jpeg`). Bump `VERSION` in `sw.js` after changes.

## Tech
`app.js` (stack, player, ID3v2 reader for title/artist/APIC cover, IndexedDB, Media Session), `style.css`, `songs.js` (song list with precomputed waveform peaks), `sw.js` (network-first shell, songs cached at runtime with Range support).

Test: serve the folder with Range support, then `python tests/test.py http://127.0.0.1:8822/` (Playwright + headless Chrome at 390×844).

## v1.2: vibe playlists, sleep timer, crossfade
- **Vibe pills** under the title: All, ♥ Favorites, Driving, Heavy, Chill, Dark, plus any custom vibes. The selected pill filters the stack, Next/Prev, Shuffle and Pick for me. An empty playlist shows a message instead of falling back to All.
- Default vibes live in `tracks.json` (`vibes` per track). Tags changed on the phone are saved in `localStorage` (`ss-vibes-v1`) and win over `tracks.json`. Custom vibes are saved in `ss-custom-vibes`.
- Tag songs in ☰ Library → ⚙ Manage & offline: each song has vibe toggles, and **＋ New vibe** adds a playlist.
- **Sleep timer** (moon button): Off, 15, 30, 45, 60 min, End of song. A countdown badge shows while it runs. In the last ~5 s the volume fades out where the browser allows it (iPhone volume is hardware-only, so there it just pauses), then playback pauses and the volume is reset.
- **Crossfade** (Manage & offline): Off / 2s / 3s (default) / 5s. It uses two `<audio>` decks and only runs while the app is in the foreground and the browser allows volume changes. In the background, or on iPhone where volume can't be changed by the page, the next song is preloaded about 10 s before the end and starts on the other deck as soon as the current one ends. Playback stays on native `<audio>` with no Web Audio processing.
- Audio quality: `publish_song.py` copies MP3/WAV/FLAC/M4A/OGG bit-for-bit and never re-encodes. Manage & offline shows "Original full-quality audio · No compression" with the current song's size and approximate bitrate.
- Test: `python tests/test_v12.py`
