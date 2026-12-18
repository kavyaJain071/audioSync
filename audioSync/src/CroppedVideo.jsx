import { useCallback, useEffect, useRef, useState } from 'react'
import Icon from './Icon.jsx'

const MIN_SELECTION = 0.05
const HIDE_CONTROLS_AFTER = 3000
const BUTTON = 'flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-semibold text-white transition hover:bg-white/15'

const clamp = (value) => Math.min(Math.max(value, 0), 1)

// The dragged rectangle as fractions of the picture.
function toArea(start, end) {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) }
}

// Plays a stream and can show just one area of it. Cropping only changes what is
// displayed, so it adds no delay. The browser's own video controls would be
// cropped away, hence the buttons below the picture.
// With `needsSpeaker`, nothing is heard until `sinkId` names a chosen speaker.
function CroppedVideo({ needsSpeaker = false, showVideo = true, sinkId = '', stream }) {
  const frameRef = useRef(null)
  const videoRef = useRef(null)
  const [size, setSize] = useState({ width: 16, height: 9 })
  const [crop, setCrop] = useState(null)
  const [selecting, setSelecting] = useState(false)
  const [drag, setDrag] = useState(null)
  const [muted, setMuted] = useState(false)
  const [volume, setVolume] = useState(1)
  const [blocked, setBlocked] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [idle, setIdle] = useState(false)
  const [activeSink, setActiveSink] = useState('')
  const locked = needsSpeaker && (!sinkId || activeSink !== sinkId)
  const barRef = useRef(null)
  const idleTimerRef = useRef(null)

  // Show the controls, and start counting down to hiding them again.
  const wake = useCallback(() => {
    setIdle(false)
    window.clearTimeout(idleTimerRef.current)
    idleTimerRef.current = window.setTimeout(() => {
      // Stay while the pointer or the keyboard is using them.
      const bar = barRef.current
      if (bar && !bar.matches(':hover') && !bar.querySelector(':focus-visible')) setIdle(true)
    }, HIDE_CONTROLS_AFTER)
  }, [])

  // Runs before playback starts, so a locked player is never briefly audible.
  useEffect(() => {
    videoRef.current.muted = locked || muted
  }, [locked, muted])

  useEffect(() => {
    if (!sinkId) return undefined
    videoRef.current.setSinkId(sinkId).then(() => setActiveSink(sinkId)).catch(() => setActiveSink(''))
    // Forget it on change, so a reconnected speaker is confirmed again.
    return () => setActiveSink('')
  }, [sinkId])

  useEffect(() => {
    const video = videoRef.current
    video.srcObject = stream
    video.play().catch(() => setBlocked(true))
  }, [stream])

  useEffect(() => {
    videoRef.current.volume = volume
  }, [volume])

  useEffect(() => {
    const update = () => {
      setFullscreen(document.fullscreenElement === frameRef.current)
      wake()
    }
    document.addEventListener('fullscreenchange', update)
    return () => {
      document.removeEventListener('fullscreenchange', update)
      window.clearTimeout(idleTimerRef.current)
    }
  }, [wake])

  const updateSize = ({ target }) => {
    if (target.videoWidth) setSize({ width: target.videoWidth, height: target.videoHeight })
  }

  const pointAt = (event) => {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) }
  }

  const startDrag = (event) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = pointAt(event)
    setDrag({ start: point, end: point })
  }

  const moveDrag = (event) => {
    if (drag) setDrag({ start: drag.start, end: pointAt(event) })
  }

  const endDrag = (event) => {
    if (!drag) return
    const area = toArea(drag.start, pointAt(event))
    setDrag(null)
    if (area.width < MIN_SELECTION || area.height < MIN_SELECTION) return
    setCrop(area)
    setSelecting(false)
  }

  const toggleMute = () => {
    if (silent && volume === 0) setVolume(1)
    setMuted(!silent)
  }

  const changeVolume = (event) => {
    setVolume(Number(event.target.value))
    setMuted(false)
  }

  const toggleCrop = () => {
    setDrag(null)
    if (crop || selecting) {
      setCrop(null)
      setSelecting(false)
    } else {
      setSelecting(true)
    }
  }

  const area = crop ?? { x: 0, y: 0, width: 1, height: 1 }
  const aspect = (size.width * area.width) / (size.height * area.height)
  const selection = drag && toArea(drag.start, drag.end)
  const percent = (value) => `${value * 100}%`
  const hidden = fullscreen && idle && !selecting
  const silent = locked || muted || volume === 0
  const cropLabel = crop ? 'Show full video' : selecting ? 'Cancel crop' : 'Crop'

  return (
    <div className={`flex ${fullscreen ? `h-full items-center justify-center bg-black ${hidden ? 'cursor-none' : ''}` : 'flex-col gap-3'}`} onKeyDown={wake} onPointerDown={wake} onPointerMove={wake} ref={frameRef}>
      <div className={`relative mx-auto shrink-0 overflow-hidden bg-black ${fullscreen ? '' : 'rounded-lg'} ${showVideo ? '' : 'hidden'}`} style={{ aspectRatio: aspect, width: `min(100%, calc(${fullscreen ? '100vh' : '70vh'} * ${aspect}))` }}>
        <video
          autoPlay
          className="absolute"
          muted={locked || muted}
          onLoadedMetadata={updateSize}
          onPlay={() => setBlocked(false)}
          onResize={updateSize}
          playsInline
          ref={videoRef}
          style={{ width: percent(1 / area.width), height: percent(1 / area.height), left: percent(-area.x / area.width), top: percent(-area.y / area.height), maxWidth: 'none' }}
        />
        {selecting && (
          <div className="absolute inset-0 cursor-crosshair touch-none" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag}>
            <p className="pointer-events-none absolute inset-x-0 top-3 mx-auto w-fit rounded-full bg-slate-900/85 px-3 py-1.5 text-xs text-white">Drag over the part of the video you want to see.</p>
            {selection && <div className="absolute border-2 border-indigo-400 bg-indigo-400/20" style={{ left: percent(selection.x), top: percent(selection.y), width: percent(selection.width), height: percent(selection.height) }} />}
          </div>
        )}
      </div>
      {/* Floats over the picture in full screen; sits below it otherwise. */}
      <div className={`flex items-center gap-1 rounded-full bg-slate-900/85 p-1.5 shadow-lg backdrop-blur transition-opacity duration-300 ${fullscreen ? 'absolute bottom-6 left-1/2 -translate-x-1/2' : 'mx-auto'} ${hidden ? 'pointer-events-none opacity-0' : 'opacity-100'}`} ref={barRef}>
        {blocked && <button className={BUTTON} onClick={() => videoRef.current.play()} type="button"><Icon><path d="M7 5l12 7-12 7V5Z" /></Icon>Play</button>}
        <button aria-label={silent ? 'Unmute' : 'Mute'} className={BUTTON} disabled={locked} onClick={toggleMute} title={silent ? 'Unmute' : 'Mute'} type="button">
          <Icon><path d="M11 5 6 9H3v6h3l5 4V5Z" />{silent ? <path d="m16 9 6 6M22 9l-6 6" /> : <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />}</Icon>
        </button>
        <input aria-label="Volume" className="h-1 w-24 cursor-pointer accent-indigo-400" max="1" min="0" onChange={changeVolume} step="0.05" type="range" value={muted || locked ? 0 : volume} />
        {showVideo && (
          <>
            <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-white/20" />
            <button className={BUTTON} onClick={toggleCrop} type="button"><Icon><path d="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14" /></Icon>{cropLabel}</button>
            <button aria-label={fullscreen ? 'Exit full screen' : 'Full screen'} className={BUTTON} onClick={() => (fullscreen ? document.exitFullscreen() : frameRef.current.requestFullscreen())} title={fullscreen ? 'Exit full screen' : 'Full screen'} type="button">
              <Icon><path d={fullscreen ? 'M9 3v6H3M21 9h-6V3M15 21v-6h6M3 15h6v6' : 'M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6'} /></Icon>
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export default CroppedVideo
