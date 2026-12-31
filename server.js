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
// Gizli istatistik sayfası: anahtarın kendisi değil, sadece SHA-256 özeti burada durur.
const STATS_KEY_HASH = process.env.STATS_KEY_HASH ?? 'de9e8d19fcec37dd5b34b0e574f6feda4756306f61520b234d5aff00cd26d8ea'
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

// ---- Uyanık tutma ----
// Render'ın ücretsiz planı 15 dakika istek gelmezse sunucuyu uyutur ve odalar silinir.
// Son gerçek kullanımdan sonra KEEP_AWAKE_HOURS saat boyunca sunucu kendi adresine
// 10 dakikada bir istek atar, böylece uyumaz ve odalar kalır.
const KEEP_AWAKE_MS = Number(process.env.KEEP_AWAKE_HOURS ?? 6) * 60 * 60 * 1000
const PUBLIC_URL = process.env.RENDER_EXTERNAL_URL ?? ''
let lastActivity = Date.now()
function markActivity() {
  lastActivity = Date.now()
}
if (PUBLIC_URL) {
  setInterval(() => {
    if (Date.now() - lastActivity > KEEP_AWAKE_MS) return
    fetch(PUBLIC_URL + '/uyanik', { cache: 'no-store' }).catch(() => {})
  }, Number(process.env.PING_INTERVAL_MS ?? 10 * 60 * 1000)).unref()
}

// ---- Anlık varlık: oda -> sekme -> { player, seen } (diske yazılmaz) ----
const presence = new Map()

function touch(roomId, player, tab) {
  if (!tab) return
  if (!presence.has(roomId)) presence.set(roomId, new Map())
  presence.get(roomId).set(tab, { player, seen: Date.now() })
}

// Lobideki kişiler için ayrı bir anahtar (oda kimlikleri 32 haneli olduğu için çakışmaz).
const LOBBY = 'lobi'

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

// Türkçe iyelik eki: "ali" -> "ali'nin", "mebabatu" -> "mebabatu'nun", "osz" -> "osz'un"
function possessive(name) {
  const vowels = 'aıoueiöüAIOUEİÖÜ'
  const letters = Array.from(name)
  const last = [...letters].reverse().find((c) => vowels.includes(c))?.toLocaleLowerCase('tr') ?? 'e'
  const vowel = { a: 'ı', ı: 'ı', e: 'i', i: 'i', o: 'u', u: 'u', ö: 'ü', ü: 'ü' }[last] ?? 'i'
  const endsWithVowel = vowels.includes(letters.at(-1))
  return name + "'" + (endsWithVowel ? 'n' : '') + vowel + 'n'
}

function roomName(room) {
  if (room.name) return room.name
  const owner = nicknameOf(room.owner)
  return owner ? possessive(owner) + ' odası' : 'İsimsiz oda'
}

function cleanRoomName(value) {
  const name = cleanTitle(value)
  return name.length <= 40 ? name : ''
}

function ensureRoom(id, player) {
  if (!db.rooms[id]) {
    db.rooms[id] = { owner: player, games: [], result: null, deleted: false, created: Date.now() }
    save()
  }
  return db.rooms[id]
}

// Havuza oyun ekleyen farklı kişi sayısı.
function authorCount(room) {
  return new Set(room.games.map((game) => game.authorPlayer ?? 'ad:' + game.author)).size
}

function roomState(id, room, player) {
  const online = onlinePlayers(id)
  return {
    nickname: nicknameOf(player) || undefined,
    owned: room.owner === player,
    name: roomName(room),
    online: { room: online.length, names: online.map(nicknameOf).filter(Boolean) },
    result: room.result,
    authors: authorCount(room),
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
      if (room.owner !== player) return [403, { error: 'Çekilişi sadece odayı açan kişi başlatabilir.' }]
      if (onlinePlayers(id).length < 2) return [400, { error: 'Çekiliş için odada en az 2 kişi olmalı.' }]
      if (authorCount(room) < 2) return [400, { error: 'Havuzda en az 2 farklı kişinin oyunu olmalı.' }]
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
    case 'rename': {
      if (room.owner !== player) return [403, { error: 'Odanın adını sadece açan kişi değiştirebilir.' }]
      const newName = cleanRoomName(body.title)
      if (!newName) return [400, { error: 'Oda adı 1–40 karakter olmalı.' }]
      room.name = newName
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

  // Lobi özeti dışındaki her istek gerçek kullanım sayılır.
  if (body.action !== 'summary') markActivity()

  if (!roomId) {
    if (body.action === 'profile') {
      const nickname = setNickname(player, body.name)
      if (!nickname) return send(res, 400, { error: '1–24 karakterlik bir takma ad yaz.' })
      return send(res, 200, { nickname })
    }
    if (body.action === 'leave') {
      leave(LOBBY, body.tab)
      return send(res, 200, { ok: true })
    }
    if (body.action === 'summary') {
      // Lobideki (oda seçme ekranındaki) kişiyi de say.
      if (body.name) setNickname(player, body.name)
      if (typeof body.tab === 'string') touch(LOBBY, player, body.tab.slice(0, 64))
      // Lobi için oda özetleri. Bakmak kimseyi odaya sokmaz ve oda oluşturmaz.
      const ids = Array.isArray(body.rooms) ? body.rooms.filter((id) => idPattern.test(id)).slice(0, 50) : []
      const rooms = ids.flatMap((id) => {
        const room = db.rooms[id]
        if (!room || room.deleted) return []
        return [{
          id,
          owner: nicknameOf(room.owner),
          owned: room.owner === player,
          name: roomName(room),
          online: onlinePlayers(id).length,
          games: room.games.length,
          preview: room.games.slice(0, 3).map((game) => game.title),
        }]
      })
      return send(res, 200, { rooms })
    }
    if (body.action === 'create') {
      setNickname(player, body.name)
      const id = makeId()
      const room = ensureRoom(id, player)
      const name = cleanRoomName(body.title)
      if (name) {
        room.name = name
        save()
      }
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

// ---- Gizli istatistik sayfası: /istatistik?anahtar=... ----
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

function keyMatches(given) {
  if (!STATS_KEY_HASH || typeof given !== 'string') return false
  const a = crypto.createHash('sha256').update(given).digest()
  const b = Buffer.from(STATS_KEY_HASH, 'hex')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function minutesAgo(time) {
  const minutes = Math.round((Date.now() - time) / 60000)
  return minutes < 1 ? 'az önce' : minutes < 60 ? minutes + ' dk önce' : Math.round(minutes / 60) + ' sa önce'
}

function serveStats(req, res) {
  const params = new URL(req.url, 'http://x').searchParams
  if (!keyMatches(params.get('anahtar'))) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    return res.end('Bulunamadı')
  }
  const rooms = Object.entries(db.rooms)
    .filter(([, room]) => !room.deleted)
    .map(([id, room]) => {
      const online = onlinePlayers(id)
      return { id, room, online, names: online.map(nicknameOf).filter(Boolean) }
    })
    .filter((entry) => entry.online.length || entry.room.games.length)
    .sort((a, b) => b.online.length - a.online.length || b.room.created - a.room.created)
  const roomPeople = new Set(rooms.flatMap((entry) => entry.online))
  // Aynı anda hem odada hem lobide olan kişi odada sayılır.
  const lobbyPeople = onlinePlayers(LOBBY).filter((player) => !roomPeople.has(player))
  const everyone = new Set([...roomPeople, ...lobbyPeople])
  const lobbyNames = lobbyPeople.map((player) => nicknameOf(player) || 'İsimsiz (ad yazıyor)')
  const lobbyRow = `
      <tr class="lobby-row">
        <td><b>Lobi</b><small>Oda seçiyor / ad yazıyor</small></td>
        <td class="n">${lobbyPeople.length}</td>
        <td>${lobbyNames.length ? lobbyNames.map(escapeHtml).join(', ') : '<span class="muted">—</span>'}</td>
        <td class="n"><span class="muted">—</span></td>
      </tr>`
  const rows = rooms.map(({ id, room, online, names }) => `
      <tr>
        <td><a href="/?oda=${id}">${escapeHtml(roomName(room))}</a><small>${escapeHtml(nicknameOf(room.owner) || 'İsimsiz')} açtı · ${minutesAgo(room.created)}</small></td>
        <td class="n">${online.length}</td>
        <td>${names.length ? names.map(escapeHtml).join(', ') : '<span class="muted">—</span>'}</td>
        <td class="n">${room.games.length}</td>
      </tr>`).join('')
  const html = `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta http-equiv="refresh" content="5"><title>Havuz · İstatistik</title>
<style>
body{margin:0;padding:24px 16px;background:#f4f6ff;color:#151933;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{max-width:760px;margin:auto}h1{margin:0 0 4px;font-size:1.6rem;letter-spacing:-.03em}p{margin:0 0 18px;color:#575e7d;font-size:.9rem}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:18px}
.card{background:#fff;border:1px solid #dce2f3;border-radius:14px;padding:14px 16px}.card b{display:block;font-size:2rem;color:#3049ee}.card span{color:#575e7d;font-size:.85rem}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #dce2f3;border-radius:14px;overflow:hidden;font-size:.9rem}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid #edf0f8;vertical-align:top}th{font:700 .72rem ui-monospace,monospace;letter-spacing:.06em;color:#515c80;background:#f7f9ff}
td small{display:block;color:#575e7d;font-size:.75rem;margin-top:2px}.n{text-align:right;width:60px}.muted{color:#a0a9bb}a{color:#3049ee;font-weight:700}
.empty{text-align:center;color:#575e7d;padding:24px}.lobby-row td{background:#f7f9ff}
</style></head><body><main>
<h1>Havuz · İstatistik</h1><p>Sadece sen görüyorsun. Sayfa 5 saniyede bir yenilenir; burada olman kimseye sayılmaz.</p>
<div class="cards"><div class="card"><b>${everyone.size}</b><span>şu an sitede</span></div><div class="card"><b>${lobbyPeople.length}</b><span>lobide</span></div><div class="card"><b>${rooms.filter((e) => e.online.length).length}</b><span>dolu oda</span></div></div>
<table><thead><tr><th>ODA</th><th class="n">KİŞİ</th><th>KİMLER</th><th class="n">OYUN</th></tr></thead><tbody>
${lobbyRow}
${rows || '<tr><td colspan="4" class="empty">Şu an açık oda yok.</td></tr>'}
</tbody></table></main></body></html>`
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' })
  res.end(html)
}

function serveStatic(req, res) {
  let file
  try {
    file = decodeURIComponent(req.url.split('?')[0])
  } catch {
    return send(res, 400, { error: 'Geçersiz adres.' })
  }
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
  if (req.url.split('?')[0] === '/uyanik') {
    res.writeHead(204, { 'Cache-Control': 'no-store' })
    return res.end()
  }
  if (req.url.split('?')[0] === '/istatistik') return serveStats(req, res)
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
