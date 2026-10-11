import crypto from 'node:crypto'
import express from 'express'

const app = express()
const port = process.env.PORT || 3001
const rooms = new Map()

app.use(express.json())

function makeId(length = 6) {
  return crypto.randomBytes(length).toString('base64url').slice(0, length).toUpperCase()
}

function getRoom(roomId) {
  return rooms.get(roomId.toUpperCase())
}

app.post('/api/rooms', (request, response) => {
  let roomId = makeId()
  while (rooms.has(roomId)) roomId = makeId()
  const peerId = makeId(10)
  rooms.set(roomId, { createdAt: Date.now(), peers: new Map([[peerId, []]]) })
  response.json({ roomId, peerId })
})

app.post('/api/rooms/:roomId/join', (request, response) => {
  const room = getRoom(request.params.roomId)
  if (!room) return response.status(404).json({ error: 'Room not found. Check the code and try again.' })
  const peerId = makeId(10)
  const hostId = room.peers.keys().next().value
  room.peers.set(peerId, [])
  room.peers.get(hostId).push({ from: peerId, type: 'peer-joined' })
  return response.json({ roomId: request.params.roomId.toUpperCase(), peerId })
})

app.post('/api/rooms/:roomId/signal', (request, response) => {
  const room = getRoom(request.params.roomId)
  const { from, to, type, data } = request.body
  if (!room || !room.peers.has(from) || !room.peers.has(to) || !type) {
    return response.status(400).json({ error: 'Invalid signaling request.' })
  }
  room.peers.get(to).push({ from, type, data })
  return response.sendStatus(204)
})

app.get('/api/rooms/:roomId/signals/:peerId', (request, response) => {
  const room = getRoom(request.params.roomId)
  if (!room || !room.peers.has(request.params.peerId)) return response.status(404).json({ error: 'Room is no longer available.' })
  const signals = room.peers.get(request.params.peerId).splice(0)
  return response.json(signals)
})

setInterval(() => {
  const now = Date.now()
  for (const [roomId, room] of rooms) {
    if (now - room.createdAt > 1000 * 60 * 60) rooms.delete(roomId)
  }
}, 1000 * 60 * 10).unref()

app.listen(port, '0.0.0.0', () => {
  console.log(`audiosync server listening on http://0.0.0.0:${port}`)
})
