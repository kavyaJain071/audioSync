import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'
import CroppedVideo from './CroppedVideo.jsx'
import { createMonitor } from './monitor.js'
import { createDelayMeter, hostTargetDelay, outputDelay, preferShortPackets } from './sync.js'

const POLL_INTERVAL = 200
const SYNC_INTERVAL = 1000
const REPORT_LIFETIME = 3000
const TRIM_KEY = 'audiosync.trim'
const RTC_CONFIGURATION = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
}

function Icon({ children, size = 18, strokeWidth = 1.8 }) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height={size}
      viewBox="0 0 24 24"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={strokeWidth}
    >
      {children}
    </svg>
  )
}

function SpeakerIcon() {
  return <Icon><path d="M11 5 6 9H3v6h3l5 4V5Z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /></Icon>
}

function LinkIcon() {
  return <Icon><path d="M10 13a5 5 0 0 0 7.07.07l2-2a5 5 0 0 0-7.07-7.07l-1.15 1.15" /><path d="M14 11a5 5 0 0 0-7.07-.07l-2 2A5 5 0 0 0 7 20l1.15-1.15" /></Icon>
}

// Ask the browser to buffer as little as the network allows before playing.
function minimizePlayoutDelay(receiver) {
  if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 0
  if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = 0
}

function App() {
  const [mode, setMode] = useState('host')
  const [roomCode, setRoomCode] = useState('')
  const [roomId, setRoomId] = useState('')
  const [peerId, setPeerId] = useState('')
  const [status, setStatus] = useState('idle')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [listenerCount, setListenerCount] = useState(0)
  const streamRef = useRef(null)
  const connectionsRef = useRef(new Map())
  const pendingCandidatesRef = useRef(new Map())
  const [syncedPlayback, setSyncedPlayback] = useState(false)
  const [monitorStream, setMonitorStream] = useState(null)
  const [warning, setWarning] = useState('')
  const [trim, setTrim] = useState(() => Number(window.localStorage.getItem(TRIM_KEY)) || 0)
  const [addedDelay, setAddedDelay] = useState(0)
  const monitorRef = useRef(null)
  const reportsRef = useRef(new Map())
  const audioContextRef = useRef(null)

  const sendSignal = useCallback(async (target, type, data) => {
    await fetch(`/api/rooms/${roomId}/signal`, {
      body: JSON.stringify({ from: peerId, to: target, type, data }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    })
  }, [peerId, roomId])

  const createConnection = useCallback((remotePeerId, isHost) => {
    const connection = new RTCPeerConnection(RTC_CONFIGURATION)
    connectionsRef.current.set(remotePeerId, connection)
    connection.onicecandidate = ({ candidate }) => {
      if (candidate) sendSignal(remotePeerId, 'candidate', candidate.toJSON())
    }
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'connected') setStatus('live')
      if (connection.connectionState === 'failed') {
        setError('Could not connect over this network. Check that both devices are on the same Wi-Fi.')
        setStatus('error')
      }
      connection.oniceconnectionstatechange = () => {
        if (connection.iceConnectionState === 'failed') {
          setError('The network is blocking the direct audio connection. Try regular Wi-Fi or allow Node.js through Windows Firewall.')
          setStatus('error')
        }
      }
      if (['failed', 'disconnected', 'closed'].includes(connection.connectionState)) {
        connectionsRef.current.delete(remotePeerId)
        reportsRef.current.delete(remotePeerId)
        setListenerCount(connectionsRef.current.size)
      }
    }
    // With synced playback on, listeners report their delay over this channel.
    if (isHost && monitorRef.current) {
      connection.createDataChannel('sync').onmessage = ({ data }) => {
        const delay = Number(data)
        if (Number.isFinite(delay)) reportsRef.current.set(remotePeerId, { delay, at: Date.now() })
      }
    }
    if (!isHost) {
      connection.ondatachannel = ({ channel }) => {
        const measure = createDelayMeter(connection)
        const timer = window.setInterval(async () => {
          if (connection.connectionState === 'closed') {
            window.clearInterval(timer)
            return
          }
          const delay = await measure()
          if (delay !== null && channel.readyState === 'open') channel.send(String(delay + outputDelay(audioContextRef.current)))
        }, SYNC_INTERVAL)
      }
      connection.ontrack = ({ receiver, streams }) => {
        minimizePlayoutDelay(receiver)
        const audio = document.querySelector('#remote-audio')
        if (audio && streams[0]) {
          audio.srcObject = streams[0]
          audio.play().catch(() => setError('Click the player to start audio.'))
        }
      }
    }
    return connection
  }, [sendSignal])

  const flushCandidates = useCallback(async (remotePeerId, connection) => {
    const candidates = pendingCandidatesRef.current.get(remotePeerId) || []
    pendingCandidatesRef.current.delete(remotePeerId)
    await Promise.all(candidates.map((candidate) => connection.addIceCandidate(candidate)))
  }, [])

  const handleSignal = useCallback(async (signal) => {
    if (signal.type === 'peer-joined' && mode === 'host') {
      const connection = createConnection(signal.from, true)
      streamRef.current.getAudioTracks().forEach((track) => connection.addTrack(track, streamRef.current))
      const offer = await connection.createOffer()
      await connection.setLocalDescription(offer)
      await sendSignal(signal.from, 'offer', connection.localDescription)
      setListenerCount(connectionsRef.current.size)
    }
    if (signal.type === 'offer' && mode === 'listener') {
      const connection = createConnection(signal.from, false)
      await connection.setRemoteDescription(signal.data)
      await flushCandidates(signal.from, connection)
      const answer = await connection.createAnswer()
      await connection.setLocalDescription(answer)
      await sendSignal(signal.from, 'answer', connection.localDescription)
    }
    if (signal.type === 'answer') {
      const connection = connectionsRef.current.get(signal.from)
      if (connection) {
        await connection.setRemoteDescription(preferShortPackets(signal.data))
        await flushCandidates(signal.from, connection)
      }
    }
    if (signal.type === 'candidate') {
      const connection = connectionsRef.current.get(signal.from)
      if (connection?.remoteDescription) {
        await connection.addIceCandidate(signal.data)
      } else {
        const candidates = pendingCandidatesRef.current.get(signal.from) || []
        candidates.push(signal.data)
        pendingCandidatesRef.current.set(signal.from, candidates)
      }
    }
  }, [createConnection, flushCandidates, mode, sendSignal])

  const pollSignals = useCallback(async () => {
    if (!roomId || !peerId) return
    try {
      const response = await fetch(`/api/rooms/${roomId}/signals/${peerId}`)
      if (!response.ok) throw new Error('Room is no longer available.')
      const signals = await response.json()
      for (const signal of signals) {
        await handleSignal(signal)
      }
    } catch (pollError) {
      setError(pollError.message)
      setStatus('error')
    }
  }, [handleSignal, peerId, roomId])

  // Chain the polls so a slow one never overlaps the next.
  useEffect(() => {
    if (!roomId || !peerId) return undefined
    let timer
    let cancelled = false
    const poll = async () => {
      await pollSignals()
      if (!cancelled) timer = window.setTimeout(poll, POLL_INTERVAL)
    }
    poll()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [peerId, pollSignals, roomId])

  // Delay the host's own player to match what the listeners report.
  useEffect(() => {
    if (!monitorStream) return undefined
    const apply = async () => {
      const monitor = monitorRef.current
      if (!monitor) return
      const delays = [...reportsRef.current.values()].filter((report) => Date.now() - report.at < REPORT_LIFETIME).map((report) => report.delay)
      const own = (await monitor.networkDelay()) + outputDelay(audioContextRef.current)
      if (monitorRef.current === monitor) setAddedDelay(monitor.setTargetDelay(hostTargetDelay(delays, own, trim)))
    }
    apply()
    const timer = window.setInterval(apply, SYNC_INTERVAL)
    return () => window.clearInterval(timer)
  }, [monitorStream, trim])

  const releaseMedia = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    monitorRef.current?.close()
    monitorRef.current = null
    connectionsRef.current.forEach((connection) => connection.close())
    connectionsRef.current.clear()
    pendingCandidatesRef.current.clear()
    reportsRef.current.clear()
  }, [])

  useEffect(() => releaseMedia, [releaseMedia])

  const changeTrim = (value) => {
    setTrim(value)
    window.localStorage.setItem(TRIM_KEY, String(value))
  }

  const startHosting = async () => {
    reset()
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        throw new Error('Tab audio capture is not supported in this browser.')
      }
      // Voice processing adds work to the capture path and degrades music.
      const audio = { autoGainControl: false, echoCancellation: false, noiseSuppression: false }
      // Synced playback silences the shared tab, which this page then plays itself.
      const stream = await navigator.mediaDevices.getDisplayMedia(syncedPlayback
        ? { audio: { ...audio, suppressLocalAudioPlayback: true }, video: true, selfBrowserSurface: 'exclude' }
        : { audio, video: true })
      streamRef.current = stream
      if (syncedPlayback) {
        const [videoTrack] = stream.getVideoTracks()
        const [audioTrack] = stream.getAudioTracks()
        if (videoTrack.getSettings().displaySurface !== 'browser' || !audioTrack) {
          throw new Error('Synced playback needs a browser tab with "Share tab audio" ticked.')
        }
        if (!audioTrack.getSettings().suppressLocalAudioPlayback) {
          setWarning('This browser did not silence the shared tab, so you will hear it twice. Use Chrome or Edge, or mute the tab.')
        }
        videoTrack.addEventListener('ended', reset)
        audioContextRef.current ??= new AudioContext()
        monitorRef.current = await createMonitor(stream)
        setMonitorStream(monitorRef.current.stream)
      } else {
        stream.getVideoTracks().forEach((track) => track.stop())
      }
      const response = await fetch('/api/rooms', {
        body: JSON.stringify({}),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      })
      if (!response.ok) throw new Error('Could not create a room.')
      const room = await response.json()
      setRoomId(room.roomId)
      setPeerId(room.peerId)
      setStatus('waiting')
    } catch (startError) {
      releaseMedia()
      setMonitorStream(null)
      setError(startError.message)
      setStatus('error')
    }
  }

  const joinRoom = async (event) => {
    event.preventDefault()
    setError('')
    const normalizedCode = roomCode.trim().toUpperCase()
    if (normalizedCode.length !== 6) {
      setError('Enter the six-character room code.')
      return
    }
    // Created on the click so the browser lets it run; used to read speaker delay.
    audioContextRef.current ??= new AudioContext()
    try {
      const response = await fetch(`/api/rooms/${normalizedCode}/join`, {
        body: JSON.stringify({}),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      })
      const room = await response.json()
      if (!response.ok) throw new Error(room.error || 'That room could not be found.')
      setRoomId(room.roomId)
      setPeerId(room.peerId)
      setStatus('connecting')
    } catch (joinError) {
      setError(joinError.message)
      setStatus('error')
    }
  }

  const copyCode = async () => {
    await navigator.clipboard.writeText(roomId)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  const reset = () => {
    releaseMedia()
    setMonitorStream(null)
    setRoomId('')
    setPeerId('')
    setListenerCount(0)
    setStatus('idle')
    setError('')
    setWarning('')
    setAddedDelay(0)
  }

  // Keep the player on screen if one listener's connection fails.
  const isActive = ['waiting', 'connecting', 'live'].includes(status) || Boolean(monitorStream)

  return (
    <main className="min-h-screen bg-[#f6f7f9] px-5 py-6 text-slate-950 sm:px-8 sm:py-10">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-5xl flex-col">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm shadow-indigo-200">
              <SpeakerIcon />
            </div>
            <span className="font-semibold tracking-tight">audiosync</span>
          </div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
            <span className={`h-2 w-2 rounded-full ${isActive ? 'bg-emerald-500' : 'bg-slate-300'}`} />
            {isActive ? 'Local network' : 'Ready to connect'}
          </div>
        </header>

        <section className="flex flex-1 flex-col items-center justify-center py-16 text-center">
          <div className="mb-7 inline-flex items-center gap-2 rounded-full border border-indigo-100 bg-white px-3 py-1.5 text-xs font-medium text-indigo-700 shadow-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
            Peer-to-peer audio
          </div>
          <h1 className="max-w-2xl text-4xl font-semibold tracking-[-0.04em] text-slate-950 sm:text-6xl">
            Sound, synced locally.
          </h1>
          <p className="mt-5 max-w-lg text-base leading-7 text-slate-500">
            Share the audio from any browser tab with people on the same Wi-Fi.
            No upload, no account, no noticeable delay.
          </p>

          <div className={`mt-12 w-full ${monitorStream ? 'max-w-3xl' : 'max-w-lg'} rounded-2xl border border-slate-200 bg-white p-2 shadow-[0_20px_60px_-30px_rgba(15,23,42,0.25)]`}>
            {!isActive ? (
              <>
                <div className="flex rounded-xl bg-slate-100 p-1">
                  <button className={`flex-1 rounded-lg px-4 py-2.5 text-sm font-medium transition ${mode === 'host' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-500'}`} onClick={() => setMode('host')} type="button">Share a tab</button>
                  <button className={`flex-1 rounded-lg px-4 py-2.5 text-sm font-medium transition ${mode === 'listener' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-500'}`} onClick={() => setMode('listener')} type="button">Join a room</button>
                </div>
                {mode === 'host' ? (
                  <div className="p-6">
                    <p className="text-sm leading-6 text-slate-500">Choose a browser tab and tick <strong className="font-semibold text-slate-700">Share tab audio</strong> when prompted.</p>
                    {!syncedPlayback && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-left text-xs leading-5 text-amber-700">Sharing your entire screen? Plug in wired headphones on this computer <strong className="font-semibold">before you start</strong>, so the room doesn&apos;t hear it playing ahead of the other devices.</p>}
                    <label className="mt-4 flex items-start gap-2 text-left text-sm leading-6 text-slate-600">
                      <input checked={syncedPlayback} className="mt-1 accent-indigo-600" onChange={(event) => setSyncedPlayback(event.target.checked)} type="checkbox" />
                      <span>Play on this computer through audiosync<span className="block text-xs text-slate-400">Keeps this computer in sync with listeners. Chrome or Edge, browser tabs only.</span></span>
                    </label>
                    <button className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-indigo-700 active:scale-[.99]" onClick={startHosting} type="button">
                      <SpeakerIcon /> Start sharing
                    </button>
                  </div>
                ) : (
                  <form className="p-6" onSubmit={joinRoom}>
                    <label className="block text-left text-xs font-semibold uppercase tracking-[0.12em] text-slate-400" htmlFor="room-code">Room code</label>
                    <input autoComplete="off" className="mt-2 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-center font-mono text-lg uppercase tracking-[0.35em] outline-none transition placeholder:tracking-normal placeholder:text-slate-300 focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50" id="room-code" maxLength={6} onChange={(event) => setRoomCode(event.target.value)} placeholder="ABC123" value={roomCode} />
                    <button className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-indigo-700 active:scale-[.99]" type="submit">
                      <LinkIcon /> Join room
                    </button>
                  </form>
                )}
              </>
            ) : (
              <div className="p-7">
                <div className="flex items-center justify-between text-left">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">{mode === 'host' ? 'Your room code' : 'Connected to room'}</p>
                    <p className="mt-2 font-mono text-4xl font-semibold tracking-[0.2em] text-slate-950">{roomId}</p>
                  </div>
                  <button className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50" onClick={copyCode} type="button">{copied ? 'Copied' : 'Copy code'}</button>
                </div>
                <div className="mt-7 flex items-center justify-between border-t border-slate-100 pt-5 text-sm">
                  <span className="flex items-center gap-2 text-slate-500"><span className={`h-2 w-2 rounded-full ${status === 'live' ? 'bg-emerald-500' : 'animate-pulse bg-amber-400'}`} />{status === 'live' ? 'Audio is live' : mode === 'host' ? 'Waiting for listeners' : 'Connecting to host'}</span>
                  {mode === 'host' && <span className="text-slate-400">{listenerCount} listener{listenerCount === 1 ? '' : 's'}</span>}
                </div>
                {monitorStream && (
                  <div className="mt-5">
                    <CroppedVideo stream={monitorStream} />
                    <label className="mt-4 block text-left text-xs text-slate-500">
                      Fine-tune my delay: {trim > 0 ? '+' : ''}{trim} ms (added now: {addedDelay} ms)
                      <input className="mt-1 w-full accent-indigo-600" max="500" min="-200" onChange={(event) => changeTrim(Number(event.target.value))} step="10" type="range" value={trim} />
                    </label>
                    <p className="mt-1 text-left text-xs text-slate-400">Play and pause in the shared tab, and keep that tab open.</p>
                    {warning && <p className="mt-2 text-left text-xs text-amber-600">{warning}</p>}
                  </div>
                )}
                {mode === 'listener' && <audio className="mt-5 w-full" controls id="remote-audio" />}
                <button className="mt-6 text-xs font-medium text-slate-400 underline decoration-slate-300 underline-offset-4 hover:text-slate-600" onClick={reset} type="button">Leave room</button>
              </div>
            )}
            {error && <p className="border-t border-red-100 bg-red-50 px-5 py-3 text-left text-xs leading-5 text-red-600">{error}</p>}
          </div>
        </section>

        <footer className="flex flex-col items-center justify-between gap-3 border-t border-slate-200 pt-5 text-xs text-slate-400 sm:flex-row">
          <span>Audio stays on your local network.</span>
          <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> WebRTC direct connection</span>
        </footer>
      </div>
    </main>
  )
}

export default App
