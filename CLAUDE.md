# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Goal

Share live browser tab audio with other devices on the same network with **as little delay as possible**. This is the owner's main aim: weigh every change to the media path against the latency it adds.

## Commands

Use Docker: the owner prefers it to installing Node.js on the host.

```sh
docker compose up                              # both servers, http://localhost:5173
docker compose exec app sh -c "cd audioSync && npm run lint"
docker compose exec app sh -c "cd audioSync && npm run build"
docker compose restart                         # pick up backend/server.js changes
docker compose down
```

Without Docker: two independent npm packages with no root `package.json`. Run both, each in its own terminal.

```sh
# Signaling server, port 3001 (override with PORT)
cd backend
npm install
npm run dev        # node --watch; `npm start` runs without watching

# Frontend (note the nested folder of the same name as the repo)
cd audioSync
npm install
npm run dev        # Vite
npm run lint       # oxlint
npm run build      # output in audioSync/dist
npm run preview    # serve the build
```

There is no test framework or test script yet. The README in `audioSync/` is the untouched Vite template and says nothing about this app.

## Architecture

- `backend/server.js` is **signaling only**. Audio never passes through it: it flows host → listener over WebRTC. The host holds one `RTCPeerConnection` per listener (a star), so host upload and encoding work grow with the listener count.
- Signaling is HTTP polling, not WebSocket. Each peer has a mailbox array inside an in-memory room. `POST /api/rooms/:roomId/signal` appends to it; `GET .../signals/:peerId` drains it. The client chains polls `POLL_INTERVAL` (200 ms) apart so they never overlap. Rooms vanish on server restart and are deleted about an hour after creation, even if in use. Peers are never removed from a room.
- The handshake spans both sides: `join` makes the server put `peer-joined` in the mailbox of the host (the first peer in the room's `Map`); the host sends `offer`, the listener sends `answer`, and both send `candidate` messages. Candidates that arrive before the remote description are held in `pendingCandidatesRef`.
- The frontend is one component, `audioSync/src/App.jsx`, serving both roles (`mode` is `host` or `listener`). Connections and the captured stream live in refs. Styling is Tailwind v4 classes through the Vite plugin, with no Tailwind config file.
- The frontend calls relative `/api/...` URLs, which Vite proxies to `localhost:3001`. The backend does not serve the built frontend.

## Testing across devices

- Compose publishes port 5173 on all interfaces, so another device opens `http://<this computer's LAN IP>:5173`. The address Vite prints inside the container is not reachable. Without Docker, use `npm run dev -- --host`.
- The host must open the app on `localhost` (or over HTTPS): `getDisplayMedia` is unavailable on a plain-HTTP LAN address. Listeners can use the LAN address, but `navigator.clipboard` (the "Copy code" button) is unavailable there.
- The person sharing has to tick "Share tab audio" in the browser's picker.

## Latency

Separate the two delays:

- **Join time** (click to first sound): set by the polling interval and the handshake round trips. ICE is trickled, so do not wait for gathering to finish before sending an offer or answer.
- **Glass-to-ear delay** (what the listener hears behind the host): set by capture, Opus framing and the receiver's jitter buffer, not by the signaling server. Moving to WebSocket would not reduce it.

Already applied for the second, all in `App.jsx`:

- `preferShortPackets` adds `a=ptime:10` to the listener's answer before the host applies it (10 ms packets, about twice the packet rate).
- `minimizePlayoutDelay` asks the receiver for a zero jitter-buffer target; the browser still keeps what the network requires.
- Echo cancellation, noise suppression and auto gain are off on the captured audio.

Measure changes with `getStats()` (`jitterBufferDelay / jitterBufferEmittedCount`, candidate-pair `currentRoundTripTime`). Listeners each buffer independently; nothing synchronizes their playback with one another.

## Known sharp edges

- `getDisplayMedia` needs `video: true`, and the video track is stopped at once but stays in the stream; use `getAudioTracks()` for the media path.
- Nothing checks that an audio track was actually captured.
- `onconnectionstatechange` drops a connection from the map on `disconnected`, which WebRTC can recover from, and does not close it.
- A listener leaving is not signaled to the host.
