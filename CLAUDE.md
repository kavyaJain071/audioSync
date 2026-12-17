# Engineering guidelines

For human contributors and AI coding agents working in this repository. It says how to work in the project; it is not a specification or a list of features to build. What to build is decided by the maintainer, task by task.

## Project overview and objectives

audiosync shares the live audio of a browser tab with other devices on the same local network. One computer (the host) shares; others (listeners) join with a six-character room code.

In priority order:

1. **Lowest possible delay** between the source and the listeners. Weigh every change to the media path against the latency it adds.
2. **Playback in step** across devices. Optional synced playback delays the host to match the listeners.
3. **Simple to use:** no accounts, no uploads, nothing to install on listening devices.

## Technology stack

| Area | Choice |
|---|---|
| Frontend | React 19, Vite 8, Tailwind CSS 4 (Vite plugin, no config file) |
| Media | WebRTC, `getDisplayMedia`, Web Audio (only to read speaker delay) |
| Signaling | Node.js 22, Express 5, HTTP polling, in-memory state |
| Lint | oxlint (`audioSync/.oxlintrc.json`) |
| Environment | Docker Compose (`compose.yaml`) |

Plain JavaScript; no TypeScript, database or state-management library.

## Architecture and directory structure

```
compose.yaml             both servers in one container
backend/server.js        signaling server
audioSync/src/
  App.jsx                UI and connection logic for host and listener
  sync.js                packet size, delay measurement, host delay target
  monitor.js             host's local player (loopback WebRTC connection)
  CroppedVideo.jsx       host's video view with cropping and controls
  Icon.jsx               shared SVG icon wrapper
```

The frontend folder has the same name as the repository root. The two npm packages are independent; there is no root `package.json`.

### Signaling

`backend/server.js` is signaling only; audio never passes through it. Each peer has a mailbox inside an in-memory room. `POST /api/rooms/:roomId/signal` appends to it and `GET /api/rooms/:roomId/signals/:peerId` drains it. The client chains polls `POLL_INTERVAL` apart so they never overlap. Rooms vanish on restart and are deleted about an hour after creation, even if in use.

Joining puts `peer-joined` in the host's mailbox (the host is the first peer in the room). The host sends `offer`, the listener sends `answer`, and both send `candidate`. Candidates that arrive early wait in `pendingCandidatesRef`.

The frontend calls relative `/api` URLs, which Vite proxies to port 3001. The backend does not serve the built frontend.

### Media

The host holds one `RTCPeerConnection` per listener, so its upload and encoding load grow with the listener count. Listeners receive audio only.

**Synced playback (optional, off by default, Chrome or Edge, tabs only).** The shared tab is silenced with `suppressLocalAudioPlayback`, and its audio and video go through a loopback connection in the host page. Listeners report their delay (jitter buffer, network, playout) over a `sync` data channel. The host sets `jitterBufferTarget` on its own loopback to match the median, corrects it by what its own buffer actually reaches, and adds a manual trim. Playout delay comes from Chromium's `media-playout` statistics, falling back to `AudioContext.outputLatency`. Listeners' settings are never raised by this. The crop is display-only scaling in CSS.

### Latency

- **Join time** depends on polling and handshake round trips. ICE is trickled: never wait for gathering to finish before sending an offer or answer.
- **Listening delay** depends on capture, Opus framing and the receiver's buffer, not on the signaling server. Moving to WebSocket would not reduce it.
- In place: 10 ms Opus packets (`preferShortPackets`), a zero jitter-buffer target on listeners (`minimizePlayoutDelay`), and no echo cancellation, noise suppression or auto gain.
- Browsers only estimate speaker delay, especially for Bluetooth, hence the manual trim.

### Known sharp edges

- `getDisplayMedia` requires `video: true`. Without synced playback the video track is stopped but stays in the stream, so use `getAudioTracks()` for listeners.
- Without synced playback, nothing checks that an audio track was captured.
- A connection is dropped from the map on `disconnected`, which WebRTC can recover from, and is not closed.
- A listener leaving is not signaled to the host.

## Coding conventions

Follow the code around your change.

- ES modules; two-space indentation; single quotes; no semicolons; trailing commas in multi-line literals.
- React function components and hooks. State drives rendering; refs hold connections, streams and timers. Clean up every listener, timer, track and connection.
- Tailwind utility classes in JSX.
- Keep browser media logic that does not need React in plain modules, as `sync.js` and `monitor.js` do.
- Comments explain why, not what.
- Error messages shown to users say what to do next.

## Development and testing commands

Use Docker; the maintainer does not install Node.js on the host.

```sh
docker compose up                              # http://localhost:5173
docker compose exec app sh -c "cd audioSync && npm run lint"
docker compose exec app sh -c "cd audioSync && npm run build"
docker compose restart                         # pick up backend changes
docker compose down
```

Without Docker, run `npm install && npm run dev` in `backend/` and in `audioSync/`.

There are no automated tests, so no single-test command. Lint and build, then check the behavior in a browser:

- The host must open `http://localhost:5173` (or use HTTPS); tab capture is unavailable on a plain-HTTP network address.
- Listeners open `http://<host LAN IP>:5173`. Without Docker, start Vite with `npm run dev -- --host`.
- Tick "Share tab audio" in the picker.
- Check synced playback both on and off.
- For delay and sync, use two real devices and a metronome, with wired or built-in speakers. For numbers, use `getStats()`: `jitterBufferDelay / jitterBufferEmittedCount` and `currentRoundTripTime`.

State what you could not verify. A test with a generated tone does not confirm real tab capture or audible sync.

## Security requirements

Current state: there is no authentication or rate limiting, anyone on the network who has a room code can listen, peer IDs are trusted as sent, and development runs over plain HTTP. **Do not expose the servers to the internet.**

For new changes:

- Treat everything from a request or a data channel as untrusted: validate type, range and size.
- Do not weaken room codes or peer IDs; generate them with `crypto`, not `Math.random`.
- Do not log signaling payloads; they contain network addresses.
- Do not send audio, video or usage data to any server. The only external services are the public STUN servers in `App.jsx`; adding another needs the maintainer's agreement.
- Never commit secrets, and never put tokens in a git remote URL.
- Ask before adding authentication, persistence or public hosting; each changes the security model.

## Rules for modifying existing code

- Understand the whole signaling or media path you are changing; host and listener share `App.jsx`.
- Make the smallest change that solves the task. Do not reformat or restructure unrelated code.
- Do not undo latency settings without a measurement showing it helps.
- Optional features must leave behavior unchanged when off.
- Run lint and build before calling a change finished.
- Update this file when architecture, commands or known issues change.
- Commit or push only when asked. Do not add AI co-author or "generated with" lines.
- Ask when a requirement is ambiguous or a change would be hard to reverse.

## Dependencies and scope

- Prefer browser and Node.js built-ins. A new package needs a stated reason that a few lines of code cannot meet, and the maintainer's agreement.
- Build what was asked. No speculative options, abstractions, layers or files.
- Do not add a framework, database, WebSocket layer, state library or TypeScript migration as a side effect of another task.
- Extract a module when it makes real logic easier to read or reuse, not to follow a pattern.
