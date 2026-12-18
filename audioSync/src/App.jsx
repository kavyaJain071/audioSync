import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'
import CroppedVideo from './CroppedVideo.jsx'
import Icon from './Icon.jsx'
import { createMonitor } from './monitor.js'
import { createSoundDetector } from './sound.js'
import SpeakerPicker from './SpeakerPicker.jsx'
import { createHostController, createListenerDelay, preferShortPackets } from './sync.js'

const POLL_INTERVAL = 200
// What synced playback can share, and what the browser calls each one.
const SOURCES = {
  tab: { label: 'A browser tab', surface: 'browser', pick: 'Choose a browser tab in the picker.' },
  window: { label: 'A window', surface: 'window', pick: 'Choose a window in the picker.' },
  screen: { label: 'Entire screen', surface: 'monitor', pick: 'Choose "Entire screen" in the picker.' },
}
const SYNC_INTERVAL = 1000
const REPORT_LIFETIME = 3000
const TRIM_KEY = 'audiosync.trim'
const SPEAKER_DELAY_KEY = 'audiosync.speakerDelay'
const MAX_SPEAKER_DELAY = 500
const MAX_REPORTED_DELAY = 5000
const LOST_SERVER = 'Lost contact with the server. Retrying…'
const PLAY_HINT = 'Press play on the player to start audio.'
const CAN_DELAY = typeof RTCRtpReceiver !== 'undefined' && 'jitterBufferTarget' in RTCRtpReceiver.prototype
const RTC_CONFIGURATION = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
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
  const controllerRef = useRef(null)
  const reportsRef = useRef(new Map())
  const audioContextRef = useRef(null)
  const [starting, setStarting] = useState(false)
  const [joining, setJoining] = useState(false)
  const [source, setSource] = useState('tab')
  const [sharing, setSharing] = useState({ speakers: false, video: true })
  const [sinkId, setSinkId] = useState('')
  const [speakerDelay, setSpeakerDelay] = useState(() => Math.min(Math.max(Number(window.localStorage.getItem(SPEAKER_DELAY_KEY)) || 0, 0), MAX_SPEAKER_DELAY))
  const speakerDelayRef = useRef(speakerDelay)
  const sessionRef = useRef(null)
  const soundRef = useRef(null)

  const releaseMedia = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    soundRef.current = null
    monitorRef.current?.close()
    monitorRef.current = null
    connectionsRef.current.forEach((connection) => connection.close())
    connectionsRef.current.clear()
    pendingCandidatesRef.current.clear()
    reportsRef.current.clear()
  }, [])

  // Tells the server this device has left. A beacon still goes out while closing.
  const leaveRoom = useCallback(() => {
    const session = sessionRef.current
    sessionRef.current = null
    if (!session) return
    const body = new Blob([JSON.stringify({ peerId: session.peerId })], { type: 'application/json' })
    navigator.sendBeacon(`/api/rooms/${session.roomId}/leave`, body)
  }, [])

  const endSession = useCallback((message = '') => {
    leaveRoom()
    releaseMedia()
    setMonitorStream(null)
    setSinkId('')
    setRoomId('')
    setPeerId('')
    setListenerCount(0)
    setStatus(message ? 'error' : 'idle')
    setError(message)
    setWarning('')
    setAddedDelay(0)
  }, [leaveRoom, releaseMedia])

  useEffect(() => {
    const close = () => endSession()
    window.addEventListener('pagehide', close)
    return () => {
      window.removeEventListener('pagehide', close)
      leaveRoom()
      releaseMedia()
    }
  }, [endSession, leaveRoom, releaseMedia])

  const updateListeners = useCallback(() => {
    const connected = [...connectionsRef.current.values()].filter((connection) => connection.connectionState === 'connected').length
    setListenerCount(connected)
    setStatus(connected ? 'live' : 'waiting')
  }, [])

  const dropListener = useCallback((remotePeerId) => {
    connectionsRef.current.get(remotePeerId)?.close()
    connectionsRef.current.delete(remotePeerId)
    pendingCandidatesRef.current.delete(remotePeerId)
    reportsRef.current.delete(remotePeerId)
    updateListeners()
  }, [updateListeners])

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
    // A "disconnected" connection often recovers, so only "failed" is final.
    connection.onconnectionstatechange = () => {
      const state = connection.connectionState
      if (isHost) {
        if (state === 'failed') {
          dropListener(remotePeerId)
          setError('One listener could not connect. Ask them to join again on the same Wi-Fi.')
        } else {
          updateListeners()
        }
      } else if (state === 'connected') {
        setStatus('live')
      } else if (state === 'disconnected') {
        setStatus('connecting')
      } else if (state === 'failed') {
        endSession('Could not connect over this network. Check that both devices are on the same Wi-Fi and that no firewall blocks them.')
      }
    }
    // With synced playback on, listeners report their delay over this channel.
    if (isHost && monitorRef.current) {
      connection.createDataChannel('sync').onmessage = ({ data }) => {
        const delay = Number(data)
        if (delay >= 0 && delay <= MAX_REPORTED_DELAY) reportsRef.current.set(remotePeerId, { delay, at: Date.now() })
      }
    }
    if (!isHost) {
      let report = null
      connection.ondatachannel = ({ channel }) => {
        report = channel
      }
      connection.ontrack = ({ receiver, streams }) => {
        minimizePlayoutDelay(receiver)
        const update = createListenerDelay(connection, audioContextRef.current)
        const timer = window.setInterval(async () => {
          if (connection.connectionState === 'closed') {
            window.clearInterval(timer)
            return
          }
          const delay = await update(speakerDelayRef.current)
          if (delay !== null && report?.readyState === 'open') report.send(String(delay))
        }, SYNC_INTERVAL)
        const audio = document.querySelector('#remote-audio')
        if (audio && streams[0]) {
          audio.srcObject = streams[0]
          audio.play().catch(() => setError(PLAY_HINT))
        }
      }
    }
    return connection
  }, [dropListener, endSession, sendSignal, updateListeners])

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
      setError('')
    }
    if (signal.type === 'peer-left' && mode === 'host') dropListener(signal.from)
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
  }, [createConnection, dropListener, flushCandidates, mode, sendSignal])

  const pollSignals = useCallback(async () => {
    if (!roomId || !peerId) return
    let signals
    try {
      const sound = soundRef.current?.() ? '?sound=1' : ''
      const response = await fetch(`/api/rooms/${roomId}/signals/${peerId}${sound}`)
      if (sessionRef.current?.peerId !== peerId) return
      if (response.status === 404) {
        sessionRef.current = null
        endSession(mode === 'host'
          ? 'The room closed (10 minutes without sound, or the server restarted). Start sharing again.'
          : 'The host stopped sharing, or the room closed after 10 minutes without sound.')
        return
      }
      if (!response.ok) throw new Error()
      signals = await response.json()
      setError((current) => (current === LOST_SERVER ? '' : current))
    } catch {
      // A short network drop should not end the session; the next poll retries.
      if (sessionRef.current?.peerId === peerId) setError(LOST_SERVER)
      return
    }
    for (const signal of signals) {
      try {
        await handleSignal(signal)
      } catch {
        setError('A connection step failed. If there is no sound, leave the room and join again.')
      }
    }
  }, [endSession, handleSignal, mode, peerId, roomId])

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
      const own = await monitor.measureDelay()
      if (monitorRef.current === monitor) setAddedDelay(monitor.setTargetDelay(controllerRef.current(delays, own, trim)))
    }
    apply()
    const timer = window.setInterval(apply, SYNC_INTERVAL)
    return () => window.clearInterval(timer)
  }, [monitorStream, trim])

  const changeTrim = (value) => {
    setTrim(value)
    window.localStorage.setItem(TRIM_KEY, String(value))
  }

  const changeSpeakerDelay = (value) => {
    setSpeakerDelay(value)
    speakerDelayRef.current = value
    window.localStorage.setItem(SPEAKER_DELAY_KEY, String(value))
  }

  const startHosting = async () => {
    endSession()
    setStarting(true)
    // Created and resumed on the click: a suspended context would hear only silence.
    audioContextRef.current ??= new AudioContext()
    audioContextRef.current.resume()
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        throw new Error('Screen capture is not available. Open this page as http://localhost:5173 in Chrome or Edge.')
      }
      const kind = syncedPlayback ? source : null
      // Voice processing adds work to the capture path and degrades music.
      const audio = { autoGainControl: false, echoCancellation: false, noiseSuppression: false }
      let options = { audio, video: true }
      if (kind === 'tab') {
        // The shared tab is silenced, and this page plays it instead.
        options = { audio: { ...audio, suppressLocalAudioPlayback: true }, video: true, selfBrowserSurface: 'exclude' }
      } else if (kind) {
        // Windows and screens cannot be silenced; this page plays on other speakers.
        options = {
          audio: { ...audio, restrictOwnAudio: true },
          video: { displaySurface: SOURCES[kind].surface },
          systemAudio: 'include',
          windowAudio: 'system',
        }
      }
      const stream = await navigator.mediaDevices.getDisplayMedia(options)
      streamRef.current = stream
      const [videoTrack] = stream.getVideoTracks()
      const [audioTrack] = stream.getAudioTracks()
      if (!audioTrack) {
        throw new Error(kind === 'window'
          ? 'No sound came with that window. Tick the share audio box, or share your entire screen instead.'
          : 'No sound was shared. Start again and tick the share audio box in the picker.')
      }
      if (kind && videoTrack.getSettings().displaySurface !== SOURCES[kind].surface) throw new Error(SOURCES[kind].pick)
      // "Stop sharing" in the browser's own bar ends the room.
      audioTrack.addEventListener('ended', () => endSession())
      soundRef.current = createSoundDetector(audioTrack, audioContextRef.current)
      // A whole screen would include this page, repeating the picture endlessly.
      const showVideo = kind === 'tab' || kind === 'window'
      if (!showVideo) videoTrack.stop()
      if (syncedPlayback) {
        if (kind === 'tab' && !audioTrack.getSettings().suppressLocalAudioPlayback) {
          setWarning('This browser did not silence the shared tab, so you will hear it twice. Use Chrome or Edge, or mute the tab.')
        }
        setSharing({ speakers: kind !== 'tab', video: showVideo })
        controllerRef.current = createHostController()
        const monitor = await createMonitor(new MediaStream(showVideo ? [audioTrack, videoTrack] : [audioTrack]), audioContextRef.current)
        if (streamRef.current !== stream) {
          monitor.close()
          return
        }
        monitorRef.current = monitor
        setMonitorStream(monitorRef.current.stream)
      }
      const response = await fetch('/api/rooms', {
        body: JSON.stringify({}),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      })
      if (!response.ok) throw new Error('Could not create a room. Check that the server is running.')
      const room = await response.json()
      sessionRef.current = room
      if (streamRef.current !== stream) {
        leaveRoom()
        return
      }
      setRoomId(room.roomId)
      setPeerId(room.peerId)
      setStatus('waiting')
    } catch (startError) {
      endSession(startError.name === 'NotAllowedError' ? 'Sharing was cancelled.' : startError.message)
    } finally {
      setStarting(false)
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
    setJoining(true)
    try {
      const response = await fetch(`/api/rooms/${normalizedCode}/join`, {
        body: JSON.stringify({}),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      })
      const room = await response.json().catch(() => ({}))
      if (!response.ok || !room.peerId) throw new Error(room.error || 'Could not reach the server. Check that it is running, then try again.')
      sessionRef.current = room
      setRoomId(room.roomId)
      setPeerId(room.peerId)
      setStatus('connecting')
    } catch (joinError) {
      setError(joinError.message)
      setStatus('error')
    } finally {
      setJoining(false)
    }
  }

  const copyCode = async () => {
    await navigator.clipboard.writeText(roomId)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  const isActive = ['waiting', 'connecting', 'live'].includes(status)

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
            Share the sound of a tab or your whole screen with people on the same Wi-Fi.
            No upload, no account, and very little delay.
          </p>

          <div className={`mt-12 w-full ${monitorStream ? 'max-w-3xl' : 'max-w-lg'} rounded-2xl border border-slate-200 bg-white p-2 shadow-[0_20px_60px_-30px_rgba(15,23,42,0.25)]`}>
            {!isActive ? (
              <>
                <div className="flex rounded-xl bg-slate-100 p-1">
                  <button className={`flex-1 rounded-lg px-4 py-2.5 text-sm font-medium transition ${mode === 'host' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-500'}`} onClick={() => setMode('host')} type="button">Share sound</button>
                  <button className={`flex-1 rounded-lg px-4 py-2.5 text-sm font-medium transition ${mode === 'listener' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-500'}`} onClick={() => setMode('listener')} type="button">Join a room</button>
                </div>
                {mode === 'host' ? (
                  <div className="p-6">
                    <p className="text-sm leading-6 text-slate-500">Choose a tab or your screen, and tick the <strong className="font-semibold text-slate-700">share audio</strong> box when prompted.</p>
                    {!syncedPlayback && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-left text-xs leading-5 text-amber-700">Sharing your entire screen? This computer plays slightly ahead of the other devices. To close that gap, tick the box below and choose Entire screen.</p>}
                    <label className="mt-4 flex items-start gap-2 text-left text-sm leading-6 text-slate-600">
                      <input checked={syncedPlayback} className="mt-1 accent-indigo-600" onChange={(event) => setSyncedPlayback(event.target.checked)} type="checkbox" />
                      <span>Play on this computer through audiosync<span className="block text-xs text-slate-400">Keeps this computer in sync with listeners. Chrome or Edge.</span></span>
                    </label>
                    {syncedPlayback && (
                      <div className="mt-3 text-left text-sm text-slate-600">
                        <div className="flex gap-4">
                          {Object.entries(SOURCES).map(([value, { label }]) => (
                            <label className="flex items-center gap-2" key={value}>
                              <input checked={source === value} className="accent-indigo-600" name="source" onChange={() => setSource(value)} type="radio" />
                              {label}
                            </label>
                          ))}
                        </div>
                        {source !== 'tab' && (
                          <div className="mt-3 rounded-lg bg-indigo-50 px-3 py-3 text-xs leading-5 text-indigo-900">
                            <p className="font-semibold">Set up your sound first</p>
                            <ol className="mt-1 list-decimal space-y-1 pl-4">
                              <li>Connect headphones and make them the Windows default output (Settings → System → Sound). You do not need to wear them, so Bluetooth is fine. Do not mute them.</li>
                              <li>In Volume mixer, leave every app on <strong>Default</strong>, including this browser.</li>
                              <li>Click Start sharing, pick the {source === 'window' ? <strong>window</strong> : <strong>Entire screen</strong>} and tick <strong>share audio</strong>.</li>
                              <li>Then, on this page, press <strong>Show my speakers</strong> and pick the ones the room should hear.</li>
                            </ol>
                            <p className="mt-2">{source === 'window' ? 'Keep that window open and not minimised.' : 'The screen is not shown here, because the picture would repeat itself.'}</p>
                          </div>
                        )}
                      </div>
                    )}
                    <button className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-indigo-700 active:scale-[.99] disabled:opacity-60" disabled={starting} onClick={startHosting} type="button">
                      <SpeakerIcon /> {starting ? 'Starting…' : 'Start sharing'}
                    </button>
                  </div>
                ) : (
                  <form className="p-6" onSubmit={joinRoom}>
                    <label className="block text-left text-xs font-semibold uppercase tracking-[0.12em] text-slate-400" htmlFor="room-code">Room code</label>
                    <input autoComplete="off" className="mt-2 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-center font-mono text-lg uppercase tracking-[0.35em] outline-none transition placeholder:tracking-normal placeholder:text-slate-300 focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50" id="room-code" maxLength={6} onChange={(event) => setRoomCode(event.target.value.replace(/[^a-z0-9]/gi, ''))} placeholder="ABC234" value={roomCode} />
                    <button className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-indigo-700 active:scale-[.99] disabled:opacity-60" disabled={joining} type="submit">
                      <LinkIcon /> {joining ? 'Joining…' : 'Join room'}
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
                  {navigator.clipboard && <button className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50" onClick={copyCode} type="button">{copied ? 'Copied' : 'Copy code'}</button>}
                </div>
                <div className="mt-7 flex items-center justify-between border-t border-slate-100 pt-5 text-sm">
                  <span className="flex items-center gap-2 text-slate-500"><span className={`h-2 w-2 rounded-full ${status === 'live' ? 'bg-emerald-500' : 'animate-pulse bg-amber-400'}`} />{status === 'live' ? 'Audio is live' : mode === 'host' ? 'Waiting for listeners' : 'Connecting to host'}</span>
                  {mode === 'host' && <span className="text-slate-400">{listenerCount} listener{listenerCount === 1 ? '' : 's'}</span>}
                </div>
                {monitorStream && (
                  <div className="mt-5">
                    <CroppedVideo needsSpeaker={sharing.speakers} showVideo={sharing.video} sinkId={sinkId} stream={monitorStream} />
                    {sharing.speakers && <SpeakerPicker onChange={setSinkId} value={sinkId} />}
                    <label className="mt-4 block text-left text-xs text-slate-500">
                      Fine-tune my delay: {trim > 0 ? '+' : ''}{trim} ms (added now: {addedDelay} ms)
                      <input className="mt-1 w-full accent-indigo-600" max="500" min="-200" onChange={(event) => changeTrim(Number(event.target.value))} step="5" type="range" value={trim} />
                    </label>
                    <p className="mt-1 text-left text-xs text-slate-400">{sharing.speakers ? 'Play and pause in your apps as usual.' : 'Play and pause in the shared tab, and keep that tab open.'}</p>
                    {warning && <p className="mt-2 text-left text-xs text-amber-600">{warning}</p>}
                  </div>
                )}
                {mode === 'listener' && <audio className="mt-5 w-full" controls id="remote-audio" onPlay={() => setError((current) => (current === PLAY_HINT ? '' : current))} />}
                {mode === 'listener' && (CAN_DELAY ? (
                  <label className="mt-4 block text-left text-xs text-slate-500">
                    Delay this speaker: {speakerDelay} ms (about 3 ms for each metre)
                    <input className="mt-1 w-full accent-indigo-600" max={MAX_SPEAKER_DELAY} min="0" onChange={(event) => changeSpeakerDelay(Number(event.target.value))} step="5" type="range" value={speakerDelay} />
                    <span className="text-slate-400">Raise it on the speaker nearest to you until it matches the farther one.</span>
                  </label>
                ) : <p className="mt-4 text-left text-xs text-slate-400">This browser cannot add delay to a speaker.</p>)}
                <button className="mt-6 text-xs font-medium text-slate-400 underline decoration-slate-300 underline-offset-4 hover:text-slate-600" onClick={() => endSession()} type="button">Leave room</button>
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
