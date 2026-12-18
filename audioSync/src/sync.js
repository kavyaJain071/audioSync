// Delay helpers: packet size, and keeping the host's player in step with the listeners.

const MAX_AUTO_DELAY = 1000
const MAX_TARGET_DELAY = 4000 // the largest jitterBufferTarget browsers accept
const MAX_CORRECTION = 200
const SMALL_CHANGE = 10 // ms; smaller differences are measurement noise
const SETTLE_SAMPLES = 3 // the buffer moves gradually after a change

const clamp = (value, low, high) => Math.min(Math.max(value, low), high)

// Ask the sender for 10 ms Opus packets instead of the default 20 ms.
export function preferShortPackets({ type, sdp }) {
  return { type, sdp: sdp.replace(/a=rtpmap:\d+ opus\/48000\/2\r\n/, '$&a=ptime:10\r\n') }
}

function roundTripTime(stats) {
  let seconds = 0
  stats.forEach((report) => {
    if (report.type === 'candidate-pair' && report.nominated) seconds = report.currentRoundTripTime ?? seconds
  })
  return seconds
}

// The speaker delay the audio context reports. Zero where it is not supported.
function contextDelay(audioContext) {
  return (audioContext?.outputLatency || 0) * 1000
}

// Returns a function measuring how late received audio is heard, in ms, averaged
// since the previous call: `buffered` in the jitter buffer, `path` in the network
// and the audio device, `total` both. Null until there is data.
export function createDelayMeter(connection, audioContext) {
  let previous = {}
  return async () => {
    const stats = await connection.getStats()
    let audio = null
    let playout = null
    stats.forEach((report) => {
      if (report.type === 'inbound-rtp' && report.kind === 'audio') audio = report
      if (report.type === 'media-playout') playout = report
    })
    const last = previous
    previous = { audio, playout }
    if (!audio || !last.audio) return null
    const samples = audio.jitterBufferEmittedCount - last.audio.jitterBufferEmittedCount
    if (samples <= 0) return null
    const buffered = ((audio.jitterBufferDelay - last.audio.jitterBufferDelay) / samples) * 1000
    // Chromium measures the real playout delay; elsewhere use the estimate.
    const played = playout && last.playout ? playout.totalSamplesCount - last.playout.totalSamplesCount : 0
    const device = played > 0
      ? ((playout.totalPlayoutDelay - last.playout.totalPlayoutDelay) / played) * 1000
      : contextDelay(audioContext)
    const path = (roundTripTime(stats) / 2) * 1000 + device
    return { buffered, path, total: buffered + path }
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

// Chooses the host's jitter-buffer target so it plays when the listeners do, and
// keeps correcting it by what the browser actually does with each target.
export function createHostController() {
  let auto = 0
  let correction = 0
  let target = 0
  let lastTrim = null
  let settled = 0
  return (listenerDelays, own, trim) => {
    let wanted = auto
    if (!listenerDelays.length) {
      wanted = 0
      correction = 0
    } else if (own) {
      const shortfall = target - own.buffered
      if (target > 0 && settled >= SETTLE_SAMPLES && Math.abs(shortfall) >= SMALL_CHANGE) {
        correction = clamp(correction + shortfall * 0.3, -MAX_CORRECTION, MAX_CORRECTION)
      }
      wanted = clamp(median(listenerDelays) - own.path + correction, 0, MAX_AUTO_DELAY)
    }
    settled += 1
    // A slider step is always applied; the measurement has to move further.
    if (Math.abs(wanted - auto) >= SMALL_CHANGE || trim !== lastTrim) {
      auto = wanted
      lastTrim = trim
      settled = 0
    }
    target = Math.round(clamp(auto + trim, 0, MAX_TARGET_DELAY))
    return target
  }
}

// Adds a listener's chosen delay on top of what the network needs, for speakers
// at different distances. The returned report leaves that extra out, so the host
// does not follow it. Call once per sample.
export function createListenerDelay(connection, audioContext) {
  const measure = createDelayMeter(connection, audioContext)
  let natural = null // buffer in ms with nothing added
  let applied = 0
  let settled = 0
  let report = null
  return async (extra) => {
    const delay = await measure()
    settled += 1
    if (delay && applied === 0 && settled >= SETTLE_SAMPLES) natural = delay.buffered
    const wanted = natural === null ? 0 : extra
    if (wanted !== applied) {
      applied = wanted
      settled = 0
      connection.getReceivers().forEach((receiver) => {
        if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = wanted ? Math.round(natural + wanted) : 0
      })
    }
    // While the buffer is still moving, repeat the last steady value.
    if (delay && (report === null || settled >= SETTLE_SAMPLES)) report = applied ? natural + delay.path : delay.total
    return report
  }
}
