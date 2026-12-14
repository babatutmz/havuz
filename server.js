// Havuz sunucusu: statik dosyaları sunar ve /api/rooms uç noktasını sağlar.
// Bağımlılık yok, sadece Node.js. Çalıştır: node server.js
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC = path.join(ROOT, 'public')
const DATA_FILE = process.env.DATA_FILE ?? path.join(ROOT, 'data.json')
const PORT = Number(process.env.PORT ?? 3000)
// Bir sekme bu kadar süre ses vermezse odadan çıkmış sayılır.
const PRESENCE_TIMEOUT = 12_000

const idPattern = /^[0-9a-f]{32}$/
const makeId = () => crypto.randomUUID().replaceAll('-', '')

// ---- Kalıcı veri (odalar, oyunlar, oylar, takma adlar) ----
let db = { players: {}, rooms: {} }
try {
  db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))
} catch {}
let saveTimer
function save() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    fs.writeFile(DATA_FILE, JSON.stringify(db), () => {})
  }, 300)
}

// ---- Anlık varlık: oda -> sekme -> { player, seen } (diske yazılmaz) ----
const presence = new Map()

function touch(roomId, player, tab) {
  if (!tab) return
  if (!presence.has(roomId)) presence.set(roomId, new Map())
  presence.get(roomId).set(tab, { player, seen: Date.now() })
}

function leave(roomId, tab) {
  presence.get(roomId)?.delete(tab)
}

function onlinePlayers(roomId) {
  const tabs = presence.get(roomId)
  if (!tabs) return []
  const now = Date.now()
  const players = new Set()
  for (const [tab, entry] of tabs) {
    if (now - entry.seen > PRESENCE_TIMEOUT) tabs.delete(tab)
    else players.add(entry.player)
  }
  return [...players]
}

// ---- Yardımcılar ----
function cleanName(value) {
  if (typeof value !== 'string') return ''
  const name = value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
  return name.length >= 1 && name.length <= 24 && !/[\p{Cc}\p{Cf}]/u.test(name) ? name : ''
}

function cleanTitle(value) {
  if (typeof value !== 'string') return ''
  const title = value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
  return title.length >= 1 && title.length <= 64 && !/[\p{Cc}\p{Cf}]/u.test(title) ? title : ''
}

function nicknameOf(player) {
  return db.players[player]?.nickname ?? ''
}

function setNickname(player, name) {
  if (nicknameOf(player)) return nicknameOf(player)
  const clean = cleanName(name)
  if (!clean) return ''
  db.players[player] = { nickname: clean }
  save()
  return clean
}

function ensureRoom(id, player) {
  if (!db.rooms[id]) {
    db.rooms[id] = { owner: player, games: [], result: null, deleted: false, created: Date.now() }
    save()
  }
  return db.rooms[id]
}

function roomState(id, room, player) {
  const online = onlinePlayers(id)
  return {
    nickname: nicknameOf(player) || undefined,
    owned: room.owner === player,
    online: { room: online.length, names: online.map(nicknameOf).filter(Boolean) },
    result: room.result,
    games: room.games.map((game) => {
      const voters = Object.entries(game.voters)
      return {
        id: game.id,
        title: game.title,
        author: game.author,
        votes: voters.length,
        voters: voters.map(([, name]) => name).filter(Boolean),
        voted: Boolean(game.voters[player]),
        mine: game.authorPlayer === player,
      }
    }),
  }
}

function pick(list) {
  return list[crypto.randomInt(list.length)]
}

// ---- İşlemler ----
function handleAction(id, room, player, body) {
  const name = nicknameOf(player) || setNickname(player, body.name)
  switch (body.action) {
    case 'presence':
      touch(id, player, body.tab)
      return [200, roomState(id, room, player)]
    case 'leave':
      leave(id, body.tab)
      return [200, { ok: true }]
    case 'add': {
      const title = cleanTitle(body.title)
      if (!title) return [400, { error: 'Oyun adı 1–64 karakter olmalı.' }]
      const exists = room.games.some((game) => game.title.toLocaleLowerCase('tr') === title.toLocaleLowerCase('tr'))
      if (exists) return [400, { error: 'Bu oyun zaten havuzda.' }]
      if (room.games.length >= 100) return [400, { error: 'Havuz dolu.' }]
      room.games.push({ id: makeId(), title, author: name, authorPlayer: player, voters: {} })
      save()
      return [200, roomState(id, room, player)]
    }
    case 'vote': {
      const game = room.games.find((entry) => entry.id === body.game)
      if (!game) return [400, { error: 'Bu oyun artık havuzda değil.' }]
      if (body.enabled) game.voters[player] = name
      else delete game.voters[player]
      save()
      return [200, roomState(id, room, player)]
    }
    case 'remove': {
      const index = room.games.findIndex((entry) => entry.id === body.game)
      if (index === -1) return [400, { error: 'Bu oyun artık havuzda değil.' }]
      if (room.games[index].authorPlayer !== player) return [403, { error: 'Bu oyunu sadece ekleyen kişi silebilir.' }]
      room.games.splice(index, 1)
      save()
      return [200, roomState(id, room, player)]
    }
    case 'draw': {
      // Başka biri az önce çektiyse yeniden çekme, onun sonucunu göster.
      if ((room.result?.id ?? null) !== (body.previousResult ?? null)) return [200, roomState(id, room, player)]
      if (!room.games.length) return [400, { error: 'Havuzda oyun yok.' }]
      const count = (game) => Object.keys(game.voters).length
      let winner, tied = false
      if (body.mode === 'popular') {
        const top = Math.max(...room.games.map(count))
        if (!top) return [400, { error: 'Bu yöntem için en az bir oy lazım.' }]
        const leaders = room.games.filter((game) => count(game) === top)
        tied = leaders.length > 1
        winner = pick(leaders)
      } else {
        winner = pick(room.games)
      }
      room.result = {
        id: makeId(),
        title: winner.title,
        mode: body.mode === 'popular' ? 'popular' : 'random',
        votes: count(winner),
        tied,
      }
      save()
      return [200, roomState(id, room, player)]
    }
    case 'delete':
      if (room.owner !== player) return [403, { error: 'Odayı sadece açan kişi silebilir.' }]
      room.deleted = true
      room.games = []
      presence.delete(id)
      save()
      return [200, { deleted: true }]
    default:
      return [400, { error: 'Bilinmeyen işlem.' }]
  }
}

function handleApi(req, res, body) {
  const match = req.url.split('?')[0].match(/^\/api\/rooms(?:\/([^/]+))?$/)
  if (!match) return send(res, 404, { error: 'Bulunamadı.' })
  const roomId = match[1]
  // sendBeacon başlık gönderemediği için oyuncu kimliği gövdede de gelebilir.
  const player = req.headers['x-havuz-player'] ?? body.player
  if (!idPattern.test(player ?? '')) return send(res, 400, { error: 'Geçersiz oyuncu.' })

  if (!roomId) {
    if (body.action === 'profile') {
      const nickname = setNickname(player, body.name)
      if (!nickname) return send(res, 400, { error: '1–24 karakterlik bir takma ad yaz.' })
      return send(res, 200, { nickname })
    }
    if (body.action === 'create') {
      setNickname(player, body.name)
      const id = makeId()
      ensureRoom(id, player)
      return send(res, 200, { room: id })
    }
    return send(res, 400, { error: 'Bilinmeyen işlem.' })
  }

  if (!idPattern.test(roomId)) return send(res, 404, { error: 'Oda bulunamadı.' })
  const room = ensureRoom(roomId, player)
  if (room.deleted) return send(res, 410, { error: 'Oda silindi.' })
  if (req.method === 'GET') return send(res, 200, roomState(roomId, room, player))
  const [status, data] = handleAction(roomId, room, player, body)
  send(res, status, data)
}

// ---- HTTP ----
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

function serveStatic(req, res) {
  let file = decodeURIComponent(req.url.split('?')[0])
  if (file === '/') file = '/index.html'
  const full = path.join(PUBLIC, path.normalize(file))
  if (!full.startsWith(PUBLIC)) return send(res, 404, { error: 'Bulunamadı.' })
  fs.readFile(full, (error, content) => {
    if (error) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      return res.end('Bulunamadı')
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(full)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' })
    res.end(content)
  })
}

http.createServer((req, res) => {
  if (!req.url.startsWith('/api/')) return serveStatic(req, res)
  let raw = ''
  req.on('data', (chunk) => {
    raw += chunk
    if (raw.length > 10_000) req.destroy()
  })
  req.on('end', () => {
    let body = {}
    try {
      if (raw) body = JSON.parse(raw)
    } catch {
      return send(res, 400, { error: 'Geçersiz istek.' })
    }
    if (typeof body !== 'object' || body === null) body = {}
    try {
      handleApi(req, res, body)
    } catch (error) {
      console.error(error)
      send(res, 500, { error: 'Sunucu hatası.' })
    }
  })
}).listen(PORT, () => console.log('Havuz çalışıyor: http://localhost:' + PORT))
