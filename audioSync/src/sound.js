// Tells whether the captured track has had any sound, so idle rooms can be closed.
const SILENCE = 0.001

export function createSoundDetector(track, audioContext) {
  const analyser = audioContext.createAnalyser()
  audioContext.createMediaStreamSource(new MediaStream([track])).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  return () => {
    analyser.getFloatTimeDomainData(samples)
    return samples.some((sample) => Math.abs(sample) > SILENCE)
  }
}
