import { useEffect, useRef, useState } from 'react'

const MIN_SELECTION = 0.05
const BUTTON = 'rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50'

const clamp = (value) => Math.min(Math.max(value, 0), 1)

// The dragged rectangle as fractions of the picture.
function toArea(start, end) {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) }
}

// Plays a stream and can show just one area of it. Cropping only changes what is
// displayed, so it adds no delay. The browser's own video controls would be
// cropped away, hence the buttons below the picture.
function CroppedVideo({ stream }) {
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

  useEffect(() => {
    const video = videoRef.current
    video.srcObject = stream
    video.play().catch(() => setBlocked(true))
  }, [stream])

  useEffect(() => {
    videoRef.current.volume = volume
  }, [volume])

  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === frameRef.current)
    document.addEventListener('fullscreenchange', update)
    return () => document.removeEventListener('fullscreenchange', update)
  }, [])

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

  return (
    <div className={`flex flex-col gap-3 ${fullscreen ? 'h-full justify-center bg-slate-950 p-2' : ''}`} ref={frameRef}>
      <div className="relative mx-auto overflow-hidden rounded-lg bg-black" style={{ aspectRatio: aspect, width: `min(100%, calc(${fullscreen ? '100vh - 5rem' : '70vh'} * ${aspect}))` }}>
        <video
          autoPlay
          className="absolute"
          muted={muted}
          onLoadedMetadata={updateSize}
          onPlay={() => setBlocked(false)}
          onResize={updateSize}
          playsInline
          ref={videoRef}
          style={{ width: percent(1 / area.width), height: percent(1 / area.height), left: percent(-area.x / area.width), top: percent(-area.y / area.height), maxWidth: 'none' }}
        />
        {selecting && (
          <div className="absolute inset-0 cursor-crosshair touch-none" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag}>
            {selection && <div className="absolute border-2 border-indigo-400 bg-indigo-400/20" style={{ left: percent(selection.x), top: percent(selection.y), width: percent(selection.width), height: percent(selection.height) }} />}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {blocked && <button className={BUTTON} onClick={() => videoRef.current.play()} type="button">Play</button>}
        <button className={BUTTON} onClick={toggleCrop} type="button">{crop ? 'Show full video' : selecting ? 'Cancel crop' : 'Crop'}</button>
        <button className={BUTTON} onClick={() => setMuted(!muted)} type="button">{muted ? 'Unmute' : 'Mute'}</button>
        <input aria-label="Volume" className="w-24 accent-indigo-600" max="1" min="0" onChange={(event) => setVolume(Number(event.target.value))} step="0.05" type="range" value={volume} />
        <button className={BUTTON} onClick={() => (fullscreen ? document.exitFullscreen() : frameRef.current.requestFullscreen())} type="button">{fullscreen ? 'Exit full screen' : 'Full screen'}</button>
      </div>
      {selecting && <p className={`text-xs ${fullscreen ? 'text-slate-300' : 'text-slate-500'}`}>Drag over the part of the video you want to see.</p>}
    </div>
  )
}

export default CroppedVideo
