const el = (id) => document.getElementById(id)
const roomPattern = /^[0-9a-f]{32}$/
const makeToken = () => crypto.randomUUID().replaceAll('-', '')
const url = new URL(location.href)
const linkedRoom = url.searchParams.get('oda') ?? ''
const storedRoom = localStorage.getItem('havuz-room') ?? ''
const roomsKey = 'havuz-rooms'
// Link bir oda göstermiyorsa lobi (oda seçme ekranı) açılır.
const room = roomPattern.test(linkedRoom) ? linkedRoom : null
let roomClosed = false
let player = localStorage.getItem('havuz-player') ?? ''
if (!roomPattern.test(player)) player = makeToken()
localStorage.setItem('havuz-player', player)
rememberOpenedRoom()
let nickname = parseNickname(localStorage.getItem('havuz-nickname') ?? '')
if (!room && url.searchParams.has('oda')) {
  url.searchParams.delete('oda')
  history.replaceState(null, '', url)
}
document.body.classList.toggle('in-lobby', !room)

let state = { games: [], result: null }
let connected = false
let loaded = false
let pending = false
let syncing = false
let openingRoom = false
// Her sekmenin kendi kimliği: sekme kapanınca sadece o sekme odadan düşer.
const tab = makeToken()
let mutationVersion = 0
let spilling = false
let shownResult = null
let toastTimer
let openVotersFor = null
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
const mode = () => document.querySelector('input[name="mode"]:checked').value

function readRooms() {
  try {
    const rooms = JSON.parse(localStorage.getItem(roomsKey) ?? '[]')
    return Array.isArray(rooms) ? rooms.filter((entry) =>
      typeof entry?.id === 'string' && roomPattern.test(entry.id) && typeof entry.preview === 'string') : []
  } catch {
    return []
  }
}

function rememberOpenedRoom() {
  if (!room || roomClosed) return
  const rooms = readRooms()
  if (roomPattern.test(storedRoom) && !rooms.some((entry) => entry.id === storedRoom)) {
    rooms.push({ id: storedRoom, preview: '' })
  }
  const current = rooms.find((entry) => entry.id === room) ?? { id: room, preview: '' }
  localStorage.setItem(roomsKey, JSON.stringify([current, ...rooms.filter((entry) => entry.id !== room)]))
  localStorage.setItem('havuz-room', room)
}

function rememberRoomDetails(games, owned, name) {
  const rooms = readRooms()
  const current = rooms.find((entry) => entry.id === room)
  const preview = games.slice(0, 2).map((game) => game.title).join(' · ')
  if (!current || (current.preview === preview && current.owned === owned && current.name === name)) return
  current.preview = preview
  current.owned = owned
  current.name = name
  localStorage.setItem(roomsKey, JSON.stringify(rooms))
}

function forgetRoom(id) {
  const rooms = readRooms().filter((entry) => entry.id !== id)
  localStorage.setItem(roomsKey, JSON.stringify(rooms))
  if (localStorage.getItem('havuz-room') === id) {
    if (rooms.length) localStorage.setItem('havuz-room', rooms[0].id)
    else localStorage.removeItem('havuz-room')
  }
}

function roomUrl(id) {
  const target = new URL(url)
  target.searchParams.set('oda', id)
  return target
}

// ---- Lobi: oda seçme ekranı ----
let lobbySummary = null
let lobbyTimer

function lobbyRow(entry, info) {
  const row = document.createElement('li')
  const link = document.createElement('a')
  link.className = 'lobby-room'
  link.href = roomUrl(entry.id).href
  const main = document.createElement('span')
  main.className = 'lobby-room-main'
  const title = document.createElement('strong')
  const games = info?.preview?.length ? info.preview.join(' · ') : entry.preview
  title.textContent = info?.name || entry.name || games || 'Oda ' + entry.id.slice(0, 6)
  const detail = document.createElement('small')
  const owner = info?.owned ? 'Senin odan' : info?.owner ? 'Açan: ' + info.owner : ''
  const count = info ? (info.games ? info.games + ' oyun' + (games ? ': ' + games : '') : 'Henüz oyun yok') : ''
  detail.textContent = [owner, count].filter(Boolean).join(' · ')
  main.append(title, detail)
  const people = document.createElement('span')
  people.className = 'lobby-people' + (info?.online ? ' live' : '')
  people.textContent = !info ? '…' : info.online ? info.online + ' kişi' : 'Boş'
  link.append(main, people)
  row.append(link)
  const owned = info ? info.owned : entry.owned
  const button = document.createElement('button')
  button.type = 'button'
  button.className = owned ? 'remove-room delete-room' : 'remove-room'
  button.textContent = owned ? 'Sil' : 'Kaldır'
  button.setAttribute('aria-label', (owned ? 'Odayı sil: ' : 'Listeden kaldır: ') + title.textContent)
  button.addEventListener('click', () => {
    if (owned) confirmDeleteRoom(entry.id)
    else {
      forgetRoom(entry.id)
      renderLobby()
    }
  })
  row.append(button)
  return row
}

function paintLobby() {
  el('lobby-name').textContent = nickname
  const rooms = readRooms()
  const byId = new Map((lobbySummary ?? []).map((info) => [info.id, info]))
  const list = el('lobby-rooms')
  list.replaceChildren(...rooms.map((entry) => lobbyRow(entry, byId.get(entry.id))))
  el('lobby-count').textContent = rooms.length ? rooms.length + ' ODA' : ''
  if (!rooms.length) {
    const empty = document.createElement('li')
    empty.className = 'lobby-empty'
    empty.textContent = 'Henüz bir odan yok. Yeni oda aç ya da arkadaşının linkiyle katıl.'
    list.append(empty)
  }
}

async function renderLobby() {
  if (room) return
  clearTimeout(lobbyTimer)
  if (nickname) {
    el('lobby').hidden = false
    paintLobby()
  }
  // Bu istek aynı zamanda "lobideyim" sinyali; ad yazmamış kişi de sayılır.
  const ids = nickname ? readRooms().map((entry) => entry.id) : []
  {
    try {
      const { data } = await request({ action: 'summary', rooms: ids, tab, name: nickname || undefined }, null)
      if (data && nickname) {
        lobbySummary = data.rooms
        // Sunucuda artık olmayan (silinmiş ya da sıfırlanmış) odaları listeden çıkar.
        const alive = new Set(data.rooms.map((info) => info.id))
        for (const id of ids) if (!alive.has(id)) forgetRoom(id)
        paintLobby()
      }
    } catch {}
  }
  lobbyTimer = setTimeout(() => {
    if (!document.hidden) renderLobby()
  }, 4000)
}

function paintPool() {
  const ctx = el('pool-art').getContext('2d')
  const block = (x, y, width, height, color) => {
    ctx.fillStyle = color
    ctx.fillRect(x, y, width, height)
  }
  block(0, 0, 320, 150, '#bcf4ff')
  for (let y = 0; y < 150; y += 8) {
    for (let x = 0; x < 320; x += 8) {
      block(x, y, 8, 8, (x + y) % 16 ? '#dff8ff' : '#b3eaff')
    }
  }
  block(13, 12, 296, 130, '#618cd9')
  block(9, 8, 299, 131, '#f8feff')
  block(13, 12, 291, 123, '#57d6f4')
  block(16, 15, 285, 117, '#163779')
  block(19, 20, 279, 109, '#1677e4')
  block(19, 27, 279, 100, '#2169de')
  block(19, 52, 279, 75, '#185ed3')
  block(19, 90, 279, 37, '#195aca')
  block(19, 124, 279, 5, '#2baaf1')
  block(19, 20, 279, 2, '#73e5fc')
  block(19, 127, 279, 2, '#5fe4fc')
  let seed = 42
  const next = (max) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % max
  }
  for (let i = 0; i < 190; i += 1) {
    const x = 21 + next(264)
    const y = 24 + next(98)
    const w = 2 + next(11)
    block(x, y, w, 1, ['#2b7be7', '#398eeb', '#4babf1', '#2d6fd9', '#3288ec'][next(5)])
    if (i % 9 === 0) {
      block(x + 2, y - 1, 4, 1, '#84e5fc')
      block(x + 3, y + 1, 3, 1, '#2e84ed')
    }
  }
  for (const [x, y] of [[45, 40], [94, 99], [126, 38], [211, 107], [242, 48], [268, 85], [60, 112], [282, 29]]) {
    block(x - 4, y, 9, 1, '#a5f3ff')
    block(x, y - 3, 1, 7, '#a5f3ff')
    block(x - 9, y + 3, 4, 1, '#64d6ff')
  }
  for (const x of [31, 45]) {
    block(x, 5, 4, 35, '#234b91')
    block(x - 1, 4, 3, 34, '#fcfeff')
    block(x + 1, 9, 1, 27, '#8bdcf2')
    block(x + 1, 4, 4, 2, '#fcfeff')
  }
  for (const y of [15, 23, 31]) {
    block(32, y, 13, 3, '#244b96')
    block(32, y - 1, 13, 2, '#e8fdff')
  }
}

function paintDuck(canvas) {
  const ctx = canvas.getContext('2d')
  const colors = {
    '#': '#15275b',
    h: '#fff4a2',
    y: '#ffd54d',
    g: '#f1a61b',
    o: '#ff893c',
    r: '#df531d',
    w: '#fffefa',
  }
  const rows = [
    '........................',
    '......#####.............',
    '.....#hhyyy#............',
    '....#hhhyyyy#...........',
    '....#hw#yyyy#...........',
    '...##y##yyyy#...........',
    '.##ooyyyyyyy#...........',
    '#oooryyyyyy#............',
    '.###r#yyyyy##........##.',
    '.....#yyyyyyy####...#y#.',
    '.....#yyyyyyyyyyy###yy#.',
    '....#yyyhhhhggyyyyyyyy#.',
    '....#yyhyyyyyygyyyyyg#..',
    '....#yyyyyyyyyggyyyg#...',
    '.....#yyggggggyyyyg#....',
    '......#ggggggggggg#.....',
    '.......###########......',
  ]
  for (const [y, row] of rows.entries()) {
    for (const [x, pixel] of Array.from(row).entries()) {
      if (pixel === '.') continue
      ctx.fillStyle = colors[pixel]
      ctx.fillRect(x, y, 1, 1)
    }
  }
}

function syncControls() {
  const disabled = !nickname || pending || !connected || spilling
  const votes = state.games.reduce((sum, game) => sum + game.votes, 0)
  el('add').disabled = disabled
  for (const button of el('games').querySelectorAll('.vote, .remove-game')) button.disabled = disabled
  const people = state.online?.room ?? 0
  const authors = state.authors ?? 0
  const blocked = !state.owned || people < 2 || authors < 2
  el('draw').disabled = disabled || !state.games.length || blocked || (mode() === 'popular' && !votes)
  el('confirm-draw').disabled = el('draw').disabled
  el('draw-hint').textContent = !connected ? 'Oda bağlantısı bekleniyor.'
    : spilling ? 'Havuz taşıyor…'
    : !state.owned ? 'Havuzu sadece odayı açan kişi taşırabilir.'
    : people < 2 ? 'Taşırmak için odada en az 2 kişi olmalı.'
    : !state.games.length ? 'Taşırmak için en az bir oyun ekle.'
    : authors < 2 ? 'En az 2 farklı kişinin oyun eklemesi lazım.'
    : mode() === 'random' ? 'Her oyunun çekilme ihtimali aynı.'
    : votes ? 'Eşitlikte en çok oy alanlar arasından çekilir.' : 'Bu yöntem için en az bir oy lazım.'
}

function showResult(result, animate) {
  if (!result || shownResult === result.id) return
  shownResult = result.id
  if (animate && el('draw-dialog').open) el('draw-dialog').close('cancel')
  const reveal = () => {
    el('result-mode').textContent = result.mode === 'random' ? 'Rastgele çekildi' : 'En çok istenen'
    el('result-title').textContent = result.title
    el('result-detail').textContent = result.mode === 'random' ? 'İyi oyunlar!'
      : result.votes + ' oy' + (result.tied ? ' · Eşitlik çekilişi' : '')
    el('result').hidden = false
    el('scene').classList.remove('spilling')
    spilling = false
    syncControls()
  }
  if (!animate || reduceMotion.matches) {
    reveal()
    return
  }
  spilling = true
  el('result').hidden = true
  el('scene').classList.add('spilling')
  syncControls()
  window.setTimeout(reveal, 1100)
}

function renderVoterList(game) {
  el('voters-game').textContent = game.title + ' · ' + game.votes + ' oy'
  const list = el('voters-list')
  const scrollTop = list.scrollTop
  const names = game.voters ?? []
  const anonymous = game.votes - names.length
  const entries = [...names]
  if (anonymous > 0) entries.push(anonymous + ' isimsiz oy')
  if (!entries.length) entries.push('Henüz oy yok.')
  list.replaceChildren(...entries.map((name) => {
    const item = document.createElement('li')
    item.textContent = name
    return item
  }))
  list.scrollTop = scrollTop
}

function makeVoterPreview(game) {
  const names = (game.voters ?? []).slice(0, 2)
  const remaining = game.votes - names.length
  const preview = document.createElement('button')
  preview.type = 'button'
  preview.className = 'voter-preview'
  preview.dataset.votersFor = game.id
  preview.setAttribute('aria-haspopup', 'dialog')
  preview.setAttribute('aria-label', game.title + ' için oy verenler (' + game.votes + ')')
  for (const name of names) {
    const chip = document.createElement('span')
    chip.className = 'voter-chip'
    chip.textContent = name
    preview.append(chip)
  }
  if (remaining > 0) {
    const more = document.createElement('span')
    more.className = 'voter-more'
    more.textContent = names.length ? '+' + remaining : remaining + ' isimsiz oy'
    preview.append(more)
  }
  preview.addEventListener('click', () => {
    openVotersFor = game.id
    el('voters-list').scrollTop = 0
    renderVoterList(game)
    el('voters-dialog').showModal()
  })
  return preview
}

function render(next) {
  const previous = state
  const animate = loaded
  state = next
  loaded = true
  if (state.nickname && nickname !== state.nickname) {
    nickname = state.nickname
    localStorage.setItem('havuz-nickname', nickname)
    renderNickname()
  }
  rememberRoomDetails(state.games, state.owned, state.name)
  renderRoomName()
  if (JSON.stringify(previous.games) !== JSON.stringify(state.games)) {
    const focused = document.activeElement?.dataset
    const games = state.games
    el('pool-count').textContent = games.length + ' OYUN'
    el('vote-count').textContent = games.reduce((sum, game) => sum + game.votes, 0) + ' OY'
    el('pool-overlay').hidden = Boolean(games.length)
    el('empty').hidden = Boolean(games.length)
    el('games').replaceChildren()
    el('floaters').replaceChildren()
    for (const [index, game] of games.entries()) {
      const row = document.createElement('li')
      row.className = 'game-row'
      const info = document.createElement('div')
      info.className = 'game-info'
      const head = document.createElement('div')
      head.className = 'game-head'
      const title = document.createElement('span')
      title.className = 'game-title'
      title.textContent = game.title
      title.title = game.title
      const author = document.createElement('span')
      author.className = 'game-author'
      author.textContent = game.author || 'İsimsiz'
      author.title = 'Öneren: ' + (game.author || 'İsimsiz')
      head.append(title, author)
      info.append(head)
      if (game.votes) info.append(makeVoterPreview(game))
      const vote = document.createElement('button')
      vote.type = 'button'
      vote.className = 'vote'
      vote.dataset.gameId = game.id
      vote.setAttribute('aria-pressed', String(Boolean(game.voted)))
      vote.setAttribute('aria-label', game.title + ' oy: ' + game.votes)
      const icon = document.createElement('span')
      icon.setAttribute('aria-hidden', 'true')
      icon.textContent = game.voted ? '♥' : '♡'
      vote.append(icon, String(game.votes))
      vote.addEventListener('click', () => {
        mutate({ action: 'vote', game: game.id, enabled: !game.voted, name: nickname })
      })
      const actions = document.createElement('div')
      actions.className = 'game-actions'
      if (game.mine) {
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'remove-game'
        remove.textContent = '×'
        remove.title = 'Oyunu sil'
        remove.setAttribute('aria-label', game.title + ' oyununu sil')
        remove.addEventListener('click', () => {
          if (confirm('"' + game.title + '" havuzdan silinsin mi?')) mutate({ action: 'remove', game: game.id })
        })
        actions.append(remove)
      }
      actions.append(vote)
      row.append(info, actions)
      el('games').append(row)
      if (index < 10) {
        const floater = document.createElement('span')
        floater.textContent = game.title
        el('floaters').append(floater)
      }
    }
    if (focused?.gameId || focused?.votersFor) {
      const buttons = el('games').querySelectorAll('button')
      Array.from(buttons).find((button) => focused.gameId
        ? button.dataset.gameId === focused.gameId
        : button.dataset.votersFor === focused.votersFor)?.focus({ preventScroll: true })
    }
    const openGame = games.find((game) => game.id === openVotersFor)
    if (openGame && el('voters-dialog').open) renderVoterList(openGame)
  }
  showResult(state.result, animate)
  renderConnection()
  syncControls()
}

function renderRoomName() {
  if (!state.name) return
  el('room-name').textContent = state.name
  el('room-name-row').hidden = false
  el('rename').hidden = !state.owned
  document.title = state.name + ' — havuz'
}

const renameDialog = el('rename-dialog')
el('rename').addEventListener('click', () => {
  el('rename-input').value = state.name ?? ''
  el('rename-feedback').hidden = true
  renameDialog.showModal()
  el('rename-input').select()
})
el('rename-cancel').addEventListener('click', () => renameDialog.close())
el('rename-input').addEventListener('input', () => { el('rename-feedback').hidden = true })
el('rename-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  el('rename-save').disabled = true
  try {
    const { data, message } = await request({ action: 'rename', title: el('rename-input').value })
    if (!data) {
      el('rename-feedback').textContent = message
      el('rename-feedback').hidden = false
      return
    }
    render(data)
    renameDialog.close()
    toast('Oda adı değiştirildi.')
  } catch {
    el('rename-feedback').textContent = 'Kaydedilemedi. Tekrar dene.'
    el('rename-feedback').hidden = false
  } finally {
    el('rename-save').disabled = false
  }
})

function renderConnection() {
  const online = state.online
  el('connection').textContent = roomClosed ? 'Oda silindi' : !connected ? 'Bağlantı bekleniyor'
    : online ? 'Havuzda ' + online.room + ' kişi var' : 'Ortak oda açık'
  el('room-status').title = online?.names?.length ? 'Şu an odada: ' + online.names.join(', ') : 'Şu an odada olanlar'
  el('connection-dot').className = connected ? 'online' : 'offline'
}

function setConnection(online) {
  connected = online
  renderConnection()
  syncControls()
}

async function request(body, roomId = room) {
  const headers = { 'X-Havuz-Player': player }
  const controller = new AbortController()
  const options = { headers, cache: 'no-store', signal: controller.signal }
  if (body) {
    headers['Content-Type'] = 'application/json'
    options.method = 'POST'
    options.body = JSON.stringify(body)
  }
  const timer = window.setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(roomId ? '/api/rooms/' + roomId : '/api/rooms', options)
    const data = await response.json()
    if (response.status === 410) return { closed: true }
    if (!response.ok && response.status < 500) return { message: data.error }
    if (!response.ok) throw new Error(data.error)
    return { data }
  } finally {
    window.clearTimeout(timer)
  }
}

async function refresh() {
  if (!nickname || !room || roomClosed || syncing || pending || spilling || openingRoom) return
  syncing = true
  const version = mutationVersion
  try {
    const { data, closed } = await request({ action: 'presence', tab, name: state.nickname ? undefined : nickname })
    if (pending || roomClosed || spilling || version !== mutationVersion) return
    if (closed) {
      showClosedRoom()
      return
    }
    if (!data) {
      setConnection(false)
      return
    }
    setConnection(true)
    render(data)
  } catch {
    if (!pending && version === mutationVersion) setConnection(false)
  } finally {
    syncing = false
  }
}

function toast(message) {
  el('toast').textContent = message
  el('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { el('toast').hidden = true }, 3200)
}

async function mutate(body) {
  if (!nickname || pending || !connected || spilling) return false
  pending = true
  mutationVersion += 1
  syncControls()
  try {
    const { data, message, closed } = await request(body)
    if (closed) {
      showClosedRoom()
      return false
    }
    if (!data) {
      if (body.action === 'add') {
        el('form-feedback').textContent = message
        el('form-feedback').hidden = false
      } else {
        toast(message)
      }
      return false
    }
    render(data)
    return true
  } catch {
    setConnection(false)
    toast('Havuza bağlanamadık. Birazdan tekrar dene.')
    return false
  } finally {
    pending = false
    syncControls()
  }
}

function parseNickname(value) {
  const name = value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
  return name.length <= 24 && !/[\p{Cc}\p{Cf}]/u.test(name) ? name : ''
}

const nicknameDialog = el('nickname-dialog')
const nicknameInput = el('nickname')
function renderNickname() {
  el('profile-name').textContent = nickname
  el('profile-initial').textContent = Array.from(nickname)[0]?.toLocaleUpperCase('tr') ?? ''
  el('profile-badge').title = nickname
  el('profile-badge').hidden = !nickname
}

nicknameDialog.addEventListener('cancel', (event) => {
  if (!nickname) event.preventDefault()
})
nicknameDialog.addEventListener('close', () => {
  if (!nickname) nicknameDialog.showModal()
})
nicknameInput.addEventListener('input', () => {
  nicknameInput.setCustomValidity('')
  el('nickname-feedback').hidden = true
})
el('nickname-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  if (el('nickname-save').disabled) return
  const name = parseNickname(nicknameInput.value)
  if (!name) {
    nicknameInput.setCustomValidity('1–24 karakterlik bir takma ad yaz.')
    nicknameInput.reportValidity()
    return
  }
  el('nickname-save').disabled = true
  try {
    const { data, message } = await request({ action: 'profile', name }, null)
    if (!data) throw new Error(message)
    nickname = data.nickname
    localStorage.setItem('havuz-nickname', nickname)
    renderNickname()
    nicknameDialog.close()
    if (room) {
      focusGameForm()
      refresh()
    } else renderLobby()
  } catch (problem) {
    el('nickname-feedback').textContent = problem.message || 'Havuza bağlanamadık. Tekrar dene.'
    el('nickname-feedback').hidden = false
  } finally {
    el('nickname-save').disabled = false
  }
})

el('add-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  const input = el('game')
  const submitted = input.value
  el('form-feedback').hidden = true
  if (await mutate({ action: 'add', title: submitted, name: nickname })) {
    if (input.value === submitted) input.value = ''
    input.focus()
  }
})
el('game').addEventListener('input', () => { el('form-feedback').hidden = true })
function focusGameForm() {
  el('add-form').scrollIntoView({ block: 'nearest' })
  el('game').focus({ preventScroll: true })
}

el('pool-overlay').addEventListener('click', focusGameForm)
el('add-shortcut').addEventListener('click', focusGameForm)
const drawDialog = el('draw-dialog')
let previousResult = null
el('draw').addEventListener('click', () => {
  previousResult = state.result?.id ?? null
  drawDialog.returnValue = ''
  drawDialog.showModal()
})
drawDialog.addEventListener('close', () => {
  if (drawDialog.returnValue === 'draw') mutate({ action: 'draw', mode: mode(), previousResult })
})
document.querySelector('.methods').addEventListener('change', syncControls)
el('invite').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(url.href)
    toast('Oda bağlantısı kopyalandı.')
  } catch {
    el('share-link').value = url.href
    el('share-dialog').showModal()
    el('share-link').select()
  }
})
el('new-room').addEventListener('click', () => createRoom())
el('new-form').addEventListener('submit', (event) => {
  event.preventDefault()
  createRoom(el('new-name').value)
})
el('join-form').addEventListener('submit', (event) => {
  event.preventDefault()
  const code = el('join-code').value.toLowerCase().match(/[0-9a-f]{32}/)?.[0]
  if (!code) {
    el('join-feedback').textContent = 'Bu bir oda linki ya da kodu gibi görünmüyor.'
    el('join-feedback').hidden = false
    return
  }
  location.assign(roomUrl(code))
})
el('join-code').addEventListener('input', () => { el('join-feedback').hidden = true })

async function createRoom(title = '') {
  if (!nickname || openingRoom) return
  openingRoom = true
  el('new-room').disabled = true
  el('lobby-new').disabled = true
  try {
    const { data, message } = await request({ action: 'create', name: nickname, title: title.trim() || undefined }, null)
    if (!data) throw new Error(message)
    location.assign(roomUrl(data.room))
  } catch {
    toast('Yeni oda açılamadı. Birazdan tekrar dene.')
    openingRoom = false
    el('new-room').disabled = false
    el('lobby-new').disabled = false
  }
}

function showClosedRoom() {
  roomClosed = true
  forgetRoom(room)
  if (drawDialog.open) drawDialog.close('cancel')
  if (el('voters-dialog').open) el('voters-dialog').close()
  el('room-content').hidden = true
  el('closed-room').hidden = false
  el('add-shortcut').hidden = true
  el('invite').disabled = true
  setConnection(false)
}

el('voters-dialog').addEventListener('close', () => {
  const gameId = openVotersFor
  openVotersFor = null
  const buttons = Array.from(el('games').querySelectorAll('button'))
  const target = buttons.find((button) => button.dataset.votersFor === gameId)
    ?? buttons.find((button) => button.dataset.gameId === gameId)
  target?.focus({ preventScroll: true })
})

const deleteRoomDialog = el('delete-room-dialog')
let roomToDelete
function confirmDeleteRoom(id) {
  roomToDelete = id
  deleteRoomDialog.returnValue = ''
  deleteRoomDialog.showModal()
}
deleteRoomDialog.addEventListener('close', async () => {
  const id = roomToDelete
  if (deleteRoomDialog.returnValue === 'delete') {
    try {
      const { data, closed, message } = await request({ action: 'delete' }, id)
      if (!closed && !data?.deleted) throw new Error(message)
      if (id === room) showClosedRoom()
      else forgetRoom(id)
      toast('Oda silindi.')
    } catch (problem) {
      toast(problem.message || 'Oda silinemedi. Tekrar dene.')
    }
  }
  if (!room) renderLobby()
})

paintPool()
document.querySelectorAll('.pixel-duck').forEach(paintDuck)
renderNickname()
el('invite').disabled = !room
if (!nickname) nicknameDialog.showModal()
if (room) refresh()
else renderLobby()
window.setInterval(() => {
  if (!document.hidden) refresh()
}, 2200)
window.addEventListener('focus', refresh)
// Sekme kapanınca / arka plana atılınca sunucuya hemen "çıktım" de.
function sendLeave() {
  if (roomClosed) return
  const body = new Blob([JSON.stringify({ action: 'leave', tab, player })], { type: 'application/json' })
  navigator.sendBeacon(room ? '/api/rooms/' + room : '/api/rooms', body)
}
window.addEventListener('pagehide', sendLeave)
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    rememberOpenedRoom()
    refresh()
  }
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) sendLeave()
  else if (room) refresh()
  else renderLobby()
})
