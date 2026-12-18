import crypto from 'node:crypto'
import express from 'express'

const app = express()
const port = process.env.PORT || 3001
const rooms = new Map()
// A room is closed when its host has sent no sound, or nothing at all, for this long.
const ROOM_IDLE_MS = Number(process.env.ROOM_IDLE_MS) || 1000 * 60 * 10
// No look-alike characters (0 and O, 1, I and L), so codes are easy to type.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

app.use(express.json())

function makeRoomId() {
  return Array.from({ length: 6 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('')
}

function makePeerId() {
  return crypto.randomBytes(12).toString('base64url')
}

function getRoom(roomId) {
  const id = roomId.toUpperCase()
  const room = rooms.get(id)
  if (room && Date.now() - room.lastSoundAt > ROOM_IDLE_MS) {
    rooms.delete(id)
    return undefined
  }
  return room
}

app.post('/api/rooms', (request, response) => {
  let roomId = makeRoomId()
  while (rooms.has(roomId)) roomId = makeRoomId()
  const peerId = makePeerId()
  rooms.set(roomId, { hostId: peerId, lastSoundAt: Date.now(), peers: new Map([[peerId, []]]) })
  response.json({ roomId, peerId })
})

app.post('/api/rooms/:roomId/join', (request, response) => {
  const room = getRoom(request.params.roomId)
  if (!room) return response.status(404).json({ error: 'Room not found. Check the code and try again.' })
  const peerId = makePeerId()
  room.peers.set(peerId, [])
  room.peers.get(room.hostId).push({ from: peerId, type: 'peer-joined' })
  return response.json({ roomId: request.params.roomId.toUpperCase(), peerId })
})

app.post('/api/rooms/:roomId/signal', (request, response) => {
  const room = getRoom(request.params.roomId)
  const { from, to, type, data } = request.body ?? {}
  if (!room || !room.peers.has(from) || !room.peers.has(to) || !['offer', 'answer', 'candidate'].includes(type)) {
    return response.status(400).json({ error: 'Invalid signaling request.' })
  }
  room.peers.get(to).push({ from, type, data })
  return response.sendStatus(204)
})

app.get('/api/rooms/:roomId/signals/:peerId', (request, response) => {
  const room = getRoom(request.params.roomId)
  const { peerId } = request.params
  if (!room || !room.peers.has(peerId)) return response.status(404).json({ error: 'Room is no longer available.' })
  if (peerId === room.hostId && request.query.sound === '1') room.lastSoundAt = Date.now()
  return response.json(room.peers.get(peerId).splice(0))
})

// The host leaving closes the room; a listener leaving is passed on to the host.
app.post('/api/rooms/:roomId/leave', (request, response) => {
  const room = getRoom(request.params.roomId)
  const peerId = request.body?.peerId
  if (room?.peers.has(peerId)) {
    if (peerId === room.hostId) {
      rooms.delete(request.params.roomId.toUpperCase())
    } else {
      room.peers.delete(peerId)
      room.peers.get(room.hostId).push({ from: peerId, type: 'peer-left' })
    }
  }
  response.sendStatus(204)
})

setInterval(() => {
  for (const roomId of rooms.keys()) getRoom(roomId)
}, Math.min(30_000, ROOM_IDLE_MS)).unref()

app.listen(port, '0.0.0.0', () => {
  console.log(`audiosync server listening on http://0.0.0.0:${port}`)
})
