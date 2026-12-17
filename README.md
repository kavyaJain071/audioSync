# audiosync

Share the live audio of your computer with phones and other devices on the same Wi-Fi, with as little delay as possible. Audio travels directly between devices; nothing is uploaded, and no account or app is needed.

## Features

- **Share a browser tab** (or, without synced playback, a window or the whole screen where the browser provides audio for it).
- **Join with a six-character room code** from any modern browser.
- **Synced playback (optional):** the computer that shares plays the tab through audiosync, delayed to match the listeners.
- **Video view** for the sharing computer, with cropping, volume, mute and full screen.
- **Delay fine-tuning** in 5 ms steps, on top of automatic correction.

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
| Window | Usually none | No |
| Entire screen | Everything the computer plays (Chrome/Edge on Windows) | No |

### Synced playback

Tick **Play on this computer through audiosync** before starting. The shared tab goes silent, and you watch and listen on the audiosync page instead. Play and pause in the original tab, and keep it open.

The page measures how late the listeners hear the sound and delays itself to match. If a gap remains, move **Fine-tune my delay**: to the right if the other devices are late, to the left if they are early. The value is saved in your browser.

- **Crop:** click it and drag over the part of the video you want to see. This only changes what is displayed.
- **Full screen:** the controls fade out after three seconds and return when you move the mouse.

### Sharing the entire screen

Other programs cannot be silenced from a web page, so the sharing computer plays slightly ahead. Plug in wired headphones **before** you start, so the room does not hear the gap.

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

There are two different delays.

**Join time** (from tapping Join to hearing sound) depends on the handshake. The app sends network candidates as soon as they are found and checks for messages every 200 ms.

**Listening delay** (how far a listener is behind the source) builds up like this. These are typical figures, not measurements of a particular setup:

| Stage | Rough delay |
|---|---|
| Capture | about 10 ms |
| Opus encoding (10 ms packets) | about 15 ms |
| Wi-Fi | a few ms, more with a weak signal |
| Listener's buffer | 15 to 40 ms or more |
| Listener's speaker | 10 to 40 ms wired, often 100 ms or more on Bluetooth |

### What the app does to keep it low

- 10 ms Opus packets instead of the usual 20 ms.
- Asks listeners' browsers to buffer as little as the network allows.
- Turns off echo cancellation, noise suppression and automatic gain.
- Does not wait for all network addresses before connecting.

The server is not in the audio path, so changing it (for example to WebSocket) would not reduce the listening delay.

### How synced playback matches the delay

Every second, each listener reports its buffer delay, half the network round trip and its speaker delay. The host takes the middle value, sets its own buffer to match, and corrects for what its browser actually achieves.

Speaker delay comes from Chromium's playout statistics where available, otherwise from the browser's estimate. Some devices, notably iPhones and Bluetooth speakers, report less than the true delay; use the fine-tune slider for those.

## Project structure

```
compose.yaml             development setup (both servers in one container)
backend/server.js        signaling server (Express)
audioSync/               frontend (React, Vite, Tailwind CSS)
  src/App.jsx            interface and connections
  src/sync.js            delay measurement and correction
  src/monitor.js         the host's delayed local player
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
| Sharing computer is heard twice | Synced playback needs Chrome or Edge and a browser tab. |
| Crackling or dropouts | Move closer to the router; the small buffer is sensitive to weak Wi-Fi. |

## Limitations and security

- Made for a trusted local network. There is **no authentication or rate limiting**, and anyone on the network with a room code can listen. Do not expose it to the internet.
- Rooms are kept in memory and removed about an hour after they are created, or when the server restarts.
- Only the sharing computer sees video; listeners receive audio.
- Protected video may be captured as a black picture.
- Public STUN servers (Google and Cloudflare) are contacted to find network addresses. Audio is not sent to them.
