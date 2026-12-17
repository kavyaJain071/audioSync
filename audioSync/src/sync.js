// Delay helpers: packet size, and keeping the host's player in step with the listeners.

const MAX_AUTO_DELAY = 1000
const MAX_TARGET_DELAY = 4000 // the largest jitterBufferTarget browsers accept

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

// One-way network delay of a connection, in ms.
export async function networkDelay(connection) {
  return (roundTripTime(await connection.getStats()) / 2) * 1000
}

// Returns a function giving the network plus jitter-buffer delay of received
// audio, in ms, averaged since the previous call. Null until there is data.
export function createDelayMeter(connection) {
  let previous = null
  return async () => {
    const stats = await connection.getStats()
    let audio = null
    stats.forEach((report) => {
      if (report.type === 'inbound-rtp' && report.kind === 'audio') audio = report
    })
    const last = previous
    previous = audio
    if (!audio || !last) return null
    const samples = audio.jitterBufferEmittedCount - last.jitterBufferEmittedCount
    if (samples <= 0) return null
    const buffered = (audio.jitterBufferDelay - last.jitterBufferDelay) / samples
    return (buffered + roundTripTime(stats) / 2) * 1000
  }
}

// The speaker delay the browser reports. Zero where it is not supported.
export function outputDelay(audioContext) {
  return (audioContext?.outputLatency || 0) * 1000
}

// The jitter-buffer target that makes the host play when the listeners do.
export function hostTargetDelay(listenerDelays, ownDelay, trim) {
  let auto = 0
  if (listenerDelays.length) {
    const sorted = [...listenerDelays].sort((a, b) => a - b)
    const middle = Math.floor(sorted.length / 2)
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
    auto = Math.min(Math.max(median - ownDelay, 0), MAX_AUTO_DELAY)
  }
  return Math.round(Math.min(Math.max(auto + trim, 0), MAX_TARGET_DELAY))
}
