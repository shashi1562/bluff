import { createGame } from './bluff.js'
import { makeRoomCode, seatOrder, successorHost } from './room.js'
import { PHASE, blankTable, chatMessage, dealPatch, listOf } from './onlineRoom.js'

/**
 * An in-memory stand-in for the Realtime Database.
 *
 * It is not a convenience shim: it enforces the same read rules as
 * `database.rules.json`, so a test can prove that a client which tries to
 * read another player's hand is refused, exactly as it would be live. The
 * demo mode (`?demo=1`) runs on it too, which is why it has to behave.
 *
 * Writes are deliberately open, as they are in the real rules — a room is a
 * group of friends, and the interesting guarantees are all about reading.
 */

export class DeniedError extends Error {
  constructor(path) {
    super(`permission denied reading ${path}`)
    this.code = 'PERMISSION_DENIED'
    this.path = path
  }
}

export function createMockServer() {
  // Every client watching a room is notified of every write to it, the way a
  // real subscription behaves. Without this the mock would quietly let each
  // device play against a private copy of the game.
  const watchers = new Map()
  return {
    rooms: {},
    index: {},
    watch(code, fn) {
      if (!watchers.has(code)) watchers.set(code, new Set())
      watchers.get(code).add(fn)
      return () => watchers.get(code)?.delete(fn)
    },
    notify(code) {
      for (const fn of watchers.get(code) ?? []) fn()
    },
  }
}

function get(obj, path) {
  if (!path) return obj
  return path.split('/').reduce((acc, k) => (acc == null ? acc : acc[k]), obj)
}

function put(obj, path, value) {
  const keys = path.split('/')
  const last = keys.pop()
  let node = obj
  for (const k of keys) {
    if (typeof node[k] !== 'object' || node[k] === null) node[k] = {}
    node = node[k]
  }
  if (value === null || value === undefined) delete node[last]
  else node[last] = value
}

/**
 * The read rules, in JavaScript. Kept deliberately parallel to the JSON so a
 * change to one is an obvious prompt to change the other.
 */
export function canRead(room, path, uid) {
  if (!uid) return false
  const head = path.split('/')[0]
  // The room node as a whole is never readable: rules cascade downward, so
  // that single read would hand over every hand in it.
  if (!head) return false
  if (['meta', 'players', 'table', 'history', 'chat', 'reveal'].includes(head)) return true
  if (head === 'hands') {
    const who = path.split('/')[1]
    return Boolean(who) && who === uid
  }
  if (head === 'botHands') return room?.meta?.hostId === uid
  if (head === 'play') return (room?.table?.phase ?? PHASE.PLAY) !== PHASE.PLAY
  if (head === 'pile') {
    const collector = room?.table?.collector
    if (collector === uid) return true
    // A bot has no privacy to protect and no browser to read with, so the
    // host — who already holds the bot hands — picks the pile up for it.
    return room?.meta?.hostId === uid && Boolean(room?.players?.[collector]?.bot)
  }
  return false
}

export function createMockTransport(server, uid, { rng = Math.random } = {}) {
  let code = ''
  const listeners = new Set()
  let live = true
  let unwatch = null

  const room = () => server.rooms[code]

  /** Everything this client is allowed to see, assembled into one mirror. */
  function mirror() {
    const r = room()
    if (!r) return null
    const players = r.players ?? {}
    const order = seatOrder(players)
    const hand = canRead(r, `hands/${uid}`, uid) ? listOf(get(r, `hands/${uid}`)) : []
    return {
      code,
      me: uid,
      status: r.meta?.status ?? 'lobby',
      hostId: r.meta?.hostId ?? null,
      decks: r.meta?.decks ?? 1,
      players,
      order,
      table: { ...blankTable(), ...(r.table ?? {}) },
      hand,
      reveal: r.reveal ?? null,
      history: listOf(r.history),
      chat: listOf(r.chat),
    }
  }

  /** Push our own snapshot to our own subscribers. */
  const emit = () => {
    if (!live) return
    const snap = mirror()
    for (const cb of listeners) cb(snap)
  }

  /** Announce a write to every device in the room, ourselves included. */
  const broadcast = () => {
    if (code) server.notify(code)
  }

  function follow(roomCode) {
    if (unwatch) unwatch()
    unwatch = server.watch(roomCode, emit)
  }

  let seq = 0
  const key = (salt = '') => `k${String(++seq).padStart(6, '0')}${salt}`

  return {
    get me() {
      return uid
    },
    get code() {
      return code
    },
    key,

    subscribe(cb) {
      listeners.add(cb)
      cb(mirror())
      return () => listeners.delete(cb)
    },

    /** A guarded read, so tests exercise the rules rather than route round them. */
    read(path) {
      const r = room()
      if (!canRead(r, path, uid)) throw new DeniedError(path)
      return get(r, path) ?? null
    },

    create(name, { decks = 1 } = {}) {
      code = makeRoomCode(rng)
      server.rooms[code] = {
        meta: { status: 'lobby', hostId: uid, decks, createdAt: Date.now() },
        players: { [uid]: { name: String(name || 'Player').slice(0, 14), joinedAt: Date.now(), online: true, cards: 0 } },
        table: blankTable(),
      }
      server.index[code] = { at: Date.now() }
      follow(code)
      broadcast()
      return code
    },

    join(roomCode, name) {
      const r = server.rooms[roomCode]
      if (!r) throw new Error(`No room with the code ${roomCode}.`)
      const already = Boolean(r.players?.[uid])
      if (r.meta.status !== 'lobby' && !already) throw new Error('That game has already started.')
      if (!already && Object.keys(r.players ?? {}).length >= 8) throw new Error('That room is full.')
      code = roomCode
      put(r, `players/${uid}`, {
        name: already ? r.players[uid].name : String(name || 'Player').slice(0, 14),
        joinedAt: r.players?.[uid]?.joinedAt ?? Date.now(),
        online: true,
        cards: r.players?.[uid]?.cards ?? 0,
      })
      follow(code)
      broadcast()
      return code
    },

    addBot(botUid, name, difficulty) {
      put(room(), `players/${botUid}`, {
        name,
        joinedAt: Date.now(),
        online: true,
        cards: 0,
        bot: true,
        difficulty,
      })
      broadcast()
    },

    removePlayer(who) {
      const r = room()
      put(r, `players/${who}`, null)
      put(r, `hands/${who}`, null)
      put(r, `botHands/${who}`, null)
      broadcast()
    },

    /** Host: shuffle, deal and open the first turn. */
    deal({ decks }) {
      const r = room()
      const order = seatOrder(r.players)
      const bots = {}
      for (const u of order) if (r.players[u]?.bot) bots[u] = true
      const state = createGame({ order, decks, rng })
      this.update(dealPatch(state, { bots }))
      return state
    },

    /** One multi-path write, the way a real update lands: all or nothing. */
    update(patch) {
      const r = room()
      if (!r) throw new Error('no room')
      for (const [path, value] of Object.entries(patch)) put(r, path, value)
      broadcast()
    },

    /**
     * Claim the challenge. Returns false if somebody beat us to it, which is
     * the whole point: everyone can see the claim, so several people may
     * reach for it at the same moment and only one may have it.
     */
    claimChallenge(who) {
      const r = room()
      const t = r?.table
      if (!t || t.phase !== PHASE.PLAY || !t.lastPlay || t.lastPlay.uid === who) return false
      put(r, 'table/phase', PHASE.REVEAL)
      put(r, 'table/challenger', who)
      broadcast()
      return true
    },

    sendChat(text, name) {
      const msg = chatMessage({ uid, name, text, at: Date.now() })
      if (msg) this.update({ [`chat/${key('c')}`]: msg })
    },

    setSettings(next) {
      const r = room()
      this.update({ 'meta/decks': next.decks ?? r.meta.decks })
    },

    leave() {
      const r = room()
      if (!r) return
      if (r.meta.hostId === uid) {
        const heir = successorHost(r.players, seatOrder(r.players), uid)
        if (heir) put(r, 'meta/hostId', heir)
      }
      put(r, `players/${uid}/online`, false)
      broadcast()
    },

    setOffline(who, value) {
      put(room(), `players/${who}/online`, value)
      broadcast()
    },

    destroy() {
      live = false
      if (unwatch) unwatch()
      unwatch = null
      listeners.clear()
    },
  }
}
