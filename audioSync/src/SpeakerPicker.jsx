import { useCallback, useEffect, useState } from 'react'

// Outputs other than the system default. Playing on the default would be captured
// again and echo, so it is never offered.
async function listSpeakers() {
  const outputs = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'audiooutput')
  const fallback = outputs.find((device) => device.deviceId === 'default')
  return outputs.filter((device) => !['default', 'communications'].includes(device.deviceId)
    && device.label && !fallback?.label.endsWith(device.label))
}

function SpeakerPicker({ onChange, value }) {
  const [speakers, setSpeakers] = useState([])
  const [message, setMessage] = useState('')

  const refresh = useCallback(async () => {
    const found = await listSpeakers()
    setSpeakers(found)
    return found
  }, [])

  // Names are already readable if microphone access was allowed before.
  useEffect(() => {
    listSpeakers().then(setSpeakers).catch(() => {})
  }, [])

  // Drop the choice if that device is unplugged or becomes the default.
  useEffect(() => {
    const update = async () => {
      const found = await refresh()
      if (value && !found.some((device) => device.deviceId === value)) onChange('')
    }
    navigator.mediaDevices.addEventListener('devicechange', update)
    return () => navigator.mediaDevices.removeEventListener('devicechange', update)
  }, [onChange, refresh, value])

  // Browsers only name the speakers once microphone access has been allowed.
  const findSpeakers = async () => {
    setMessage('')
    try {
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: true })
      microphone.getTracks().forEach((track) => track.stop())
      if (!(await refresh()).length) setMessage('No second speaker found. Make your headphones the default output, then try again.')
    } catch {
      setMessage('Allow microphone access to list your speakers. Nothing is recorded.')
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-slate-200 p-3 text-left text-xs text-slate-600">
      <p className="font-semibold text-slate-700">Where should the room hear it?</p>
      <p className="mt-1 mb-2">Your apps keep playing into your headphones (the default output). Pick a <strong>different</strong> output here, such as your laptop speakers, and audiosync plays the sound there, in step with the other devices.</p>
      {speakers.length ? (
        <select aria-label="Speakers" className="w-full rounded-lg border border-slate-200 bg-white px-2 py-2" onChange={(event) => onChange(event.target.value)} value={value}>
          <option value="">Choose speakers (silent until you do)</option>
          {speakers.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
        </select>
      ) : (
        <>
          <button className="rounded-lg bg-indigo-600 px-3 py-2 font-semibold text-white hover:bg-indigo-700" onClick={findSpeakers} type="button">Show my speakers</button>
          <p className="mt-2 text-slate-400">Your browser asks for the microphone, only so it can show speaker names. Nothing is recorded.</p>
        </>
      )}
      {message && <p className="mt-2 text-amber-600">{message}</p>}
    </div>
  )
}

export default SpeakerPicker
