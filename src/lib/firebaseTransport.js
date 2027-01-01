/**
 * The real transport: Firebase Realtime Database, one device per player.
 *
 * It exposes the same surface as `mockTransport`, so the store cannot tell
 * which one it is talking to and the demo mode exercises the same code paths
 * as a live room.
 *
 * Two things shape the design, both consequences of there being no server:
 *
 * 1. There is no read permission on the room node itself. Read is granted per
 *    child, because Realtime Database read rules cascade downward and a read
 *    on the room would hand over every hand inside it. So this subscribes to
 *    each child separately and reassembles a flat mirror locally.
 *
 * 2. Because of that, a transaction cannot run on the room. Turn handover runs
 *    as a transaction on `table` alone — the one node two players can
 *    genuinely race for — and everything else is written as a single
 *    multi-path update straight after, so a move lands whole or not at all.
 */
import { getApps, initializeApp } from 'firebase/app'
import { getAuth, onAuthStateChanged, signInAnonymously } from 'firebase/auth'
import {
  get,
  getDatabase,
  onDisconnect,
  onValue,
  push,
  ref as dbRef,
  remove,
  runTransaction,
  set,
  update,
} from 'firebase/database'
import { INDEX, ROOMS, ROOM_TTL_MS, firebaseConfig } from './firebaseConfig.js'
import { staleCodes } from './sweep.js'
import { makeRoomCode, seatOrder, successorHost } from './room.js'
import { blankTable, chatMessage, dealPatch, listOf } from './onlineRoom.js'
import { createGame } from './bluff.js'
import { BluffError } from './bluff.js'

let app = null
let authReady = null

function boot() {
  if (!app) app = getApps()[0] ?? initializeApp(firebaseConfig)
  const auth = getAuth(app)
  if (!authReady) {
    authReady = new Promise((resolve, reject) => {
      const stop = onAuthStateChanged(auth, (user) => {
        if (user) {
          stop()
          resolve(user.uid)
        }
      })
      signInAnonymously(auth).catch(() => {
        stop()
        reject(
          new BluffError(
            'no-auth',
            'Could not sign in. Anonymous sign-in may be off for this Firebase project.',
          ),
        )
      })
    })
  }
  return { db: getDatabase(app), authReady }
}

/** Push-keyed in the database; the rules and the UI both want an ordered list. */
function ordered(obj) {
  if (!obj) return []
  return Object.entries(obj)
    .sort(([ka, a], [kb, b]) => (a?.at ?? 0) - (b?.at ?? 0) || (ka < kb ? -1 : 1))
    .map(([, v]) => v)
}

export function createFirebaseTransport() {
  const { db, authReady: ready } = boot()

  let me = null
  let code = ''
  let unsubs = []
  let handUnsub = null
  let botUnsub = null
  const listeners = new Set()

  let mirror = {
    code: '',
    me: null,
    status: 'lobby',
    hostId: null,
    decks: 1,
    players: {},
    order: [],
    table: blankTable(),
    hand: [],
    reveal: null,
    history: [],
    chat: [],
  }

  const at = (p) => dbRef(db, `${ROOMS}/${code}${p ? `/${p}` : ''}`)

  const emit = () => {
    mirror.order = seatOrder(mirror.players)
    mirror.me = me
    mirror.code = code
    const snap = { ...mirror }
    listeners.forEach((cb) => cb(snap))
  }

  /**
   * Our own hand, and — only while we are host — the bot hands we have to
   * play. Both are re-subscribed when the room changes, because the host can
   * change mid-game and a denied read is the rules working, not a fault.
   */
  function watchPrivate() {
    if (!handUnsub && me) {
      handUnsub = onValue(
        at(`hands/${me}`),
        (s) => {
          mirror.hand = listOf(s.val())
          emit()
        },
        () => {
          // Denied until the deal has happened. Not an error.
        },
      )
    }
    const amHost = mirror.hostId === me
    if (amHost && !botUnsub) {
      botUnsub = onValue(
        at('botHands'),
        (s) => {
          mirror.botHands = s.val() ?? {}
          emit()
        },
        () => {},
      )
    }
    if (!amHost && botUnsub) {
      botUnsub()
      botUnsub = null
      mirror.botHands = {}
    }
  }

  function attach() {
    const child = (path, apply) =>
      onValue(at(path), (s) => {
        apply(s.val())
        watchPrivate()
        emit()
      })

    unsubs = [
      child('meta', (v) => {
        mirror.status = v?.status ?? 'lobby'
        mirror.hostId = v?.hostId ?? null
        mirror.decks = v?.decks ?? 1
      }),
      child('players', (v) => {
        mirror.players = v ?? {}
      }),
      child('table', (v) => {
        mirror.table = { ...blankTable(), ...(v ?? {}) }
      }),
      child('reveal', (v) => {
        mirror.reveal = v ?? null
      }),
      child('history', (v) => {
        mirror.history = ordered(v)
      }),
      child('chat', (v) => {
        mirror.chat = ordered(v)
      }),
    ]
  }

  return {
    get me() {
      return me
    },
    get code() {
      return code
    },

    /** A unique id for a pile card or a history line. */
    key(salt = '') {
      return `${push(dbRef(db, `${ROOMS}/_k`)).key}${salt}`
    },

    subscribe(cb) {
      listeners.add(cb)
      cb({ ...mirror })
      return () => listeners.delete(cb)
    },

    async read(path) {
      const snap = await get(at(path))
      return snap.val()
    },

    async create(name, { decks = 1 } = {}) {
      me = await ready
      // Claim the code with a transaction rather than check-then-write: two
      // phones opening a room at the same instant could otherwise both see a
      // free code and both take it.
      for (let tries = 0; tries < 5; tries++) {
        const candidate = makeRoomCode()
        const claim = await runTransaction(dbRef(db, `${ROOMS}/${candidate}/meta`), (cur) =>
          cur
            ? undefined // somebody is already in there; back off and reroll
            : { status: 'lobby', hostId: me, decks, createdAt: Date.now() },
        )
        if (!claim.committed) continue

        code = candidate
        await update(at(''), {
          table: blankTable(),
          [`players/${me}`]: {
            name: String(name || 'Player').slice(0, 14),
            joinedAt: Date.now(),
            online: true,
            cards: 0,
          },
        })
        onDisconnect(at(`players/${me}/online`)).set(false)
        attach()

        // Index entry and sweep are best-effort and deliberately not awaited:
        // cleanup must never slow down or fail opening a room.
        set(dbRef(db, `${INDEX}/${code}`), { at: Date.now() }).catch(() => {})
        sweepAbandoned(code).catch(() => {})
        return code
      }
      throw new BluffError('no-code', 'Could not open a room. Try again.')
    },

    async join(roomCode, name) {
      me = await ready
      code = roomCode
      const meta = await get(at('meta'))
      if (!meta.exists()) throw new BluffError('no-room', `No room with the code ${roomCode}.`)

      const players = (await get(at('players'))).val() ?? {}
      const already = Boolean(players[me])

      // Somebody already in the room is reconnecting, not joining: a refreshed
      // phone must be able to get back to the game it is in.
      if (meta.val().status !== 'lobby' && !already) {
        throw new BluffError('in-progress', 'That game has already started.')
      }
      if (!already && Object.keys(players).length >= 8) {
        throw new BluffError('full', 'That room is full.')
      }

      await set(at(`players/${me}`), {
        name: already ? players[me].name : String(name || 'Player').slice(0, 14),
        joinedAt: players[me]?.joinedAt ?? Date.now(),
        online: true,
        cards: players[me]?.cards ?? 0,
      })
      onDisconnect(at(`players/${me}/online`)).set(false)
      attach()
      return code
    },

    async addBot(botUid, name, difficulty) {
      await set(at(`players/${botUid}`), {
        name,
        joinedAt: Date.now(),
        online: true,
        cards: 0,
        bot: true,
        difficulty,
      })
    },

    async removePlayer(who) {
      await update(at(''), {
        [`players/${who}`]: null,
        [`hands/${who}`]: null,
        [`botHands/${who}`]: null,
      })
    },

    /** Host: shuffle, deal and open the first turn. */
    async deal({ decks }) {
      const order = seatOrder(mirror.players)
      const bots = {}
      for (const uid of order) if (mirror.players[uid]?.bot) bots[uid] = true
      const state = createGame({ order, decks, rng: Math.random })
      set(dbRef(db, `${INDEX}/${code}`), { at: Date.now() }).catch(() => {})
      await update(at(''), dealPatch(state, { bots }))
      return state
    },

    /**
     * One multi-path write. When `expectSeat` is given the turn is claimed
     * first with a transaction, so two phones tapping at the same instant
     * cannot both spend it; the loser is told to catch up rather than
     * overwriting a move it never saw.
     */
    async update(patch, { expectSeat = null } = {}) {
      if (expectSeat !== null && patch.table) {
        const claimed = await runTransaction(at('table'), (cur) => {
          const now = cur ?? blankTable()
          if ((now.seat ?? 0) !== expectSeat) return undefined
          if ((now.phase ?? 'play') !== 'play') return undefined
          return patch.table
        })
        if (!claimed.committed) {
          throw new BluffError('out-of-sync', 'That turn has already been played. Catching up…')
        }
        const { table, ...rest } = patch
        if (Object.keys(rest).length) await update(at(''), rest)
        return
      }
      await update(at(''), patch)
    },

    /**
     * Claim the challenge with a compare-and-set on `table`.
     *
     * Everyone at the table can see a claim and anyone may call it, so two
     * phones tapping together is ordinary rather than exotic. The transaction
     * aborts for the slower one — it finds the phase already moved — and the
     * store tells them they were beaten instead of resolving the same claim
     * twice.
     */
    async claimChallenge(who) {
      const res = await runTransaction(at('table'), (cur) => {
        if (!cur || (cur.phase ?? 'play') !== 'play') return undefined
        if (!cur.lastPlay || cur.lastPlay.uid === who) return undefined
        return { ...cur, phase: 'reveal', challenger: who }
      })
      return res.committed
    },

    async sendChat(text, name) {
      const msg = chatMessage({ uid: me, name: name ?? mirror.players?.[me]?.name, text, at: Date.now() })
      if (msg) await set(at(`chat/${this.key('c')}`), msg)
    },

    async setSettings(next) {
      await update(at('meta'), { decks: next.decks ?? mirror.decks })
    },

    async leave() {
      if (!me || !code) return
      try {
        // Hand the room on before going, so nobody is left in a lobby that
        // can never be dealt.
        if (mirror.hostId === me) {
          const heir = successorHost(mirror.players, seatOrder(mirror.players), me)
          if (heir) await set(at('meta/hostId'), heir)
        }
        await set(at(`players/${me}/online`), false)
      } catch {
        /* already gone */
      }
    },

    /**
     * Take over from a host who vanished without saying goodbye. The
     * transaction stops two devices claiming it at once: the second sees the
     * host id already changed and backs off.
     */
    async claimHost(fromUid) {
      const res = await runTransaction(at('meta/hostId'), (cur) => (cur === fromUid ? me : undefined))
      return res.committed
    },

    destroy() {
      unsubs.forEach((off) => off())
      if (handUnsub) handUnsub()
      if (botUnsub) botUnsub()
      unsubs = []
      handUnsub = null
      botUnsub = null
      listeners.clear()
    },
  }
}

/**
 * Remove rooms nobody has touched in a long time, plus their index entries.
 *
 * Runs opportunistically whenever somebody opens a room, which means the
 * database tidies itself in proportion to how much it is used, with no
 * scheduled job and no paid plan. Every step may fail quietly: a failed sweep
 * must never be visible to somebody trying to play.
 */
export async function sweepAbandoned(keepCode = null, { now = Date.now() } = {}) {
  const { db, authReady: ready } = boot()
  await ready
  const snap = await get(dbRef(db, INDEX))
  const codes = staleCodes(snap.val(), {
    now,
    ttlMs: ROOM_TTL_MS,
    keep: keepCode ? [keepCode] : [],
  })
  const removed = []
  for (const code of codes) {
    try {
      await remove(dbRef(db, `${ROOMS}/${code}`))
      await remove(dbRef(db, `${INDEX}/${code}`))
      removed.push(code)
    } catch {
      // Most likely the rules have not been republished yet. Stop rather than
      // hammer the database with writes that will all be refused.
      break
    }
  }
  return removed
}
