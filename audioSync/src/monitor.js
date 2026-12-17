// The host's own player: the captured tab is sent through a WebRTC connection
// inside this page, so it is encoded and buffered like a listener's copy and can
// be delayed with the same control.
import { networkDelay, preferShortPackets } from './sync.js'

const VIDEO_BITRATE = 8_000_000

export async function createMonitor(capture) {
  const sender = new RTCPeerConnection()
  const receiver = new RTCPeerConnection()
  const close = () => {
    sender.close()
    receiver.close()
  }

  // Candidates can appear before the other side is ready for them.
  let ready = false
  const queued = []
  const forward = (target) => ({ candidate }) => {
    if (!candidate) return
    if (ready) target.addIceCandidate(candidate).catch(() => {})
    else queued.push([target, candidate])
  }
  sender.onicecandidate = forward(receiver)
  receiver.onicecandidate = forward(sender)

  let playback = null
  receiver.ontrack = ({ streams }) => {
    playback = streams[0]
  }

  try {
    capture.getTracks().forEach((track) => sender.addTrack(track, capture))
    await sender.setLocalDescription(await sender.createOffer())
    await receiver.setRemoteDescription(sender.localDescription)
    await receiver.setLocalDescription(await receiver.createAnswer())
    await sender.setRemoteDescription(preferShortPackets(receiver.localDescription))
    ready = true
    await Promise.all(queued.map(([target, candidate]) => target.addIceCandidate(candidate)))

    const video = sender.getSenders().find((item) => item.track?.kind === 'video')
    if (video) {
      const parameters = video.getParameters()
      parameters.degradationPreference = 'maintain-resolution'
      parameters.encodings.forEach((encoding) => { encoding.maxBitrate = VIDEO_BITRATE })
      await video.setParameters(parameters)
    }
  } catch (monitorError) {
    close()
    throw monitorError
  }

  let target = null
  return {
    stream: playback,
    close,
    networkDelay: () => networkDelay(receiver),
    // Audio and video get the same target so they stay lip-synced.
    setTargetDelay(milliseconds) {
      // Ignore tiny changes; each one makes the browser stretch the audio.
      if (target !== null && Math.abs(milliseconds - target) < 10) return target
      target = milliseconds
      receiver.getReceivers().forEach((item) => {
        if ('jitterBufferTarget' in item) item.jitterBufferTarget = target
      })
      return target
    },
  }
}
