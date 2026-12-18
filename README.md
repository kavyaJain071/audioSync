# audiosync

Share the live audio of your computer with phones and other devices on the same Wi-Fi, playing **together, with a gap between devices close to 0 ms** once synced. Audio travels directly between devices; nothing is uploaded, and no account or app is needed.

## Features

- **Share a browser tab, a window or the whole screen** (where the browser provides its sound).
- **Join with a six-character room code** from any modern browser.
- **Synced playback (optional)** for a tab or the entire screen: the sharing computer plays through audiosync, delayed to match the listeners.
- **Per-speaker delay:** each listener can add delay, for speakers placed at different distances.
- **Video view** for the sharing computer, with cropping, volume, mute and full screen.
- **Automatic clean-up:** rooms close after 10 minutes without sound, and listeners are told when the host stops.

## Quick start

You need [Docker](https://docs.docker.com/get-docker/).

```sh
docker compose up
```

1. On the computer that shares, open `http://localhost:5173` in Chrome or Edge.
2. Click **Start sharing**, pick a tab, and tick **Share tab audio**.
3. On each other device, open `http://<that computer's IP address>:5173` (`ipconfig` on Windows, `ip addr` on Linux, `ifconfig` on macOS).
4. Choose **Join a room** and enter the code.

Stop it with `docker compose down`.

The sharing computer must use `localhost` (or HTTPS), because browsers do not allow screen capture on a plain-HTTP network address.

### Without Docker

With Node.js 22, run these in two terminals:

```sh
cd backend && npm install && npm run dev
```

```sh
cd audioSync && npm install && npm run dev -- --host
```

## Sharing options

| What you share | Sound that is captured | Synced playback |
|---|---|---|
| Browser tab | That tab only | Yes |
| Window | System sound, where the browser offers it | Yes, with video and a second audio device |
| Entire screen | Everything playing on the default output (Windows) | Yes, sound only, with a second audio device |

Tick **Play on this computer through audiosync** before starting to use synced playback. The page measures how late the listeners hear the sound and delays itself to match. If a gap remains, move **Fine-tune my delay**: to the right if the other devices are late, to the left if they are early. The value is saved in your browser.

- **Crop:** click it and drag over the part of the video you want to see. This only changes what is displayed.
- **Full screen:** the controls fade out after three seconds and return when you move the mouse.

### A browser tab

The shared tab goes silent, and you watch and listen on the audiosync page instead. Play and pause in the original tab, and keep it open.

### A window or the entire screen (Windows)

Your apps keep playing into headphones that nobody needs to wear, and audiosync plays a delayed copy on your speakers.

1. Connect headphones and make them the **default output** (Settings → System → Sound). Bluetooth is fine, since nobody listens to them. Do not mute them.
2. In Volume mixer, leave every app, including the browser, on **Default**.
3. In audiosync, tick synced playback, choose **A window** or **Entire screen**, click **Start sharing**, pick it and tick the share audio box.
4. Click **Show my speakers** and pick the speakers the room should hear: a different output from your headphones, such as the laptop speakers. The browser asks for the microphone only to show speaker names; nothing is recorded. The page stays silent until you choose.

You need two separate outputs. If Windows shows only one after you plug headphones into the laptop's jack, use USB or Bluetooth headphones.

A shared **window** is shown inside audiosync, in step with the sound; keep it open and not minimised. The **entire screen** is not shown, because the picture would capture itself.

**Mac:** not tested. Recent Chrome versions may capture system audio on macOS 14.2 or later; if so, the same steps with a second output may work.

### Speakers at different distances

Sound takes about 3 ms to travel one metre. On the device whose speaker is **nearest** to you, raise **Delay this speaker** until it matches the farther one (about 15 ms for 5 m). This control needs a browser that supports it, such as Chrome or Edge.

## How it works

```
                        signaling only (HTTP polling)
          host  <------------->  Node.js server  <------------->  listener

          host  ============ audio over WebRTC (direct) ========>  listener
```

1. The host captures audio with `getDisplayMedia`.
2. The server passes connection details (offer, answer, network candidates) between devices. Audio never passes through it.
3. Each listener gets its own WebRTC connection from the host, so the host's upload and CPU use grow with the number of listeners.
4. With synced playback, the tab's audio and video also go through a second WebRTC connection inside the host page, which can be delayed. Listeners report their delay over a data channel.

## Latency

**Between devices: close to 0 ms after syncing.** The listeners play together, and synced playback delays the sharing computer to match them. In a test where one listener was made to look 150 ms late, the host matched it to within 5 ms. Browsers only estimate speaker delay, so Bluetooth speakers may need the fine-tune slider.

**From the source to your ears** there is always some delay. These are typical figures, not measurements of a particular setup:

| Stage | Rough delay |
|---|---|
| Capture | about 10 ms |
| Opus encoding (10 ms packets) | about 15 ms |
| Wi-Fi | a few ms, more with a weak signal |
| Listener's buffer | 15 to 40 ms or more |
| Listener's speaker | 10 to 40 ms wired, often 100 ms or more on Bluetooth |

**Join time** (from tapping Join to hearing sound) depends on the handshake. The app sends network candidates as soon as they are found and checks for messages every 200 ms.

### What the app does to keep it low

- 10 ms Opus packets instead of the usual 20 ms.
- Asks listeners' browsers to buffer as little as the network allows.
- Turns off echo cancellation, noise suppression and automatic gain.
- Does not wait for all network addresses before connecting.

The server is not in the audio path, so changing it (for example to WebSocket) would not reduce the listening delay.

### How synced playback matches the delay

Every second, each listener reports its buffer delay, half the network round trip and its speaker delay (leaving out any delay added with **Delay this speaker**). The host takes the middle value, sets its own buffer to match, and corrects for what its browser actually achieves.

Speaker delay comes from Chromium's playout statistics where available, otherwise from the browser's estimate. Some devices, notably iPhones and Bluetooth speakers, report less than the true delay; use the fine-tune slider for those.

## Project structure

```
compose.yaml             development setup (both servers in one container)
backend/server.js        signaling server (Express)
audioSync/               frontend (React, Vite, Tailwind CSS)
  src/App.jsx            interface and connections
  src/sync.js            delay measurement and correction
  src/monitor.js         the host's delayed local player
  src/sound.js           detects sound, so idle rooms can close
  src/SpeakerPicker.jsx  speaker choice for entire-screen sync
  src/CroppedVideo.jsx   video view, cropping and controls
```

## Development

```sh
docker compose exec app sh -c "cd audioSync && npm run lint"
docker compose exec app sh -c "cd audioSync && npm run build"
docker compose restart      # after changing the server
```

There are no automated tests. Check changes with two real devices, with synced playback both on and off. A metronome makes delay easy to hear.

## Troubleshooting

| Problem | What to try |
|---|---|
| The page does not load on another device | Use `http://`, the same Wi-Fi, and turn off mobile data and VPNs. Allow port 5173 in your firewall, including any antivirus firewall. Some routers block devices from reaching each other ("client isolation"). |
| Stuck on "Connecting to host" | A firewall or router is blocking the direct connection between the devices. |
| No sound | Tick **Share tab audio** when sharing, and press play on the listener's player. |
| Sharing computer is heard twice, or echoes | For a tab, use Chrome or Edge. For the entire screen, choose speakers that are not the default output. |
| Listeners hear nothing from the entire screen | Keep the browser on Default in Volume mixer, tick **Share system audio**, and do not mute the headphones. |
| Crackling or dropouts | Move closer to the router; the small buffer is sensitive to weak Wi-Fi. |

## Limitations

- Rooms are kept in memory. They close when the host leaves, after 10 minutes without sound, or when the server restarts.
- Only the sharing computer sees video; listeners receive audio.
- Protected video may be captured as a black picture.
- Public STUN servers (Google and Cloudflare) are contacted to find network addresses. Audio is not sent to them.
