import { computed, reactive, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { createMockServer, createMockTransport } from '../lib/mockTransport.js'
import { isBenignRace, nextStep, runStep } from '../lib/onlineDriver.js'
import {
  PHASE,
  answerEndPatch,
  challengePatch,
  passPatch,
  playPatch,
  proposeEndPatch,
  viewOf,
} from '../lib/onlineRoom.js'
import { MAX_PLAYERS, MIN_PLAYERS, isValidRoomCode, normaliseRoomCode } from '../lib/room.js'
import { BOT_DELAY_MS, BOT_NAMES, DIFFICULTIES } from '../lib/bots.js'
import { RANKS, sortHand } from '../lib/cards.js'
import { setMuted, sfx } from '../lib/feedback.js'

const PREFS = 'bluff:online:v1'
const LAST_ROOM = 'bluff:room:v1'
export const REVEAL_MS = 2600

export const useRoomStore = defineStore('room', () => {
  // home -> lobby -> table -> over
  const phase = ref('home')
  const muted = ref(false)
  const demo = ref(false)

  const name = ref('')
  const codeInput = ref('')
  const decks = ref(1)
  const difficulty = ref('medium')

  const room = shallowRef(null) // the mirror, as the transport assembles it
  const error = ref('')
  const notice = ref('')
  const busy = ref(false)
  const selected = ref([])
  const claimRank = ref(null)
  const revealUntil = ref(0)
  const chatOpen = ref(false)
  const unread = ref(0)

  let io = null
  let unsub = null
  let revealTimer = null
  let stepTimer = null
  let stepping = false
  let stepFailures = 0
  let seenReveal = 0
  let seenChat = 0

  // --- derived -------------------------------------------------------------

  const me = computed(() => io?.me ?? null)
  const code = computed(() => room.value?.code ?? '')
  const players = computed(() => room.value?.players ?? {})
  const order = computed(() => room.value?.order ?? [])
  const hostId = computed(() => room.value?.hostId ?? null)
  const isHost = computed(() => Boolean(me.value) && hostId.value === me.value)
  const chat = computed(() => room.value?.chat ?? [])

  const view = computed(() => (room.value && me.value ? viewOf(room.value, me.value) : null))
  const hand = computed(() => (view.value ? sortHand(view.value.hand) : []))
  const limit = computed(() => view.value?.claimLimit ?? 4)
  const myTurn = computed(() => Boolean(view.value) && view.value.turnUid === me.value)
  const revealing = computed(() => Boolean(room.value?.reveal) && revealUntil.value > 0)
  const spectating = computed(() => Boolean(view.value?.spectating))
  const endVote = computed(() => view.value?.endVote ?? null)
  const canEnd = computed(
    () =>
      view.value?.status === 'playing' &&
      !view.value.endVote &&
      !view.value.spectating &&
      view.value.activeCount === 2,
  )

  /** Names and bot flags, keyed by uid — what the table UI reads. */
  const seats = computed(() => {
    const out = {}
    for (const [uid, p] of Object.entries(players.value)) {
      out[uid] = { name: p.name, bot: Boolean(p.bot), online: p.online !== false }
    }
    return out
  })

  const opponents = computed(() => {
    const v = view.value
    if (!v) return []
    return v.order
      .filter((uid) => uid !== me.value)
      .map((uid) => ({
        uid,
        name: players.value[uid]?.name ?? uid,
        bot: Boolean(players.value[uid]?.bot),
        online: players.value[uid]?.online !== false,
        cards: v.counts[uid] ?? 0,
        onTurn: v.turnUid === uid,
        lastSubmitter: v.lastSubmitter === uid,
        pendingWin: v.pendingWin === uid,
      }))
  })

  const activeRank = computed(() => view.value?.rank ?? claimRank.value)
  const canPlay = computed(
    () =>
      myTurn.value &&
      !revealing.value &&
      !busy.value &&
      Boolean(view.value?.legal.includes('play')) &&
      selected.value.length > 0 &&
      Boolean(activeRank.value) &&
      selected.value.length <= (view.value?.claimLimit ?? 4),
  )

  const canStart = computed(
    () => isHost.value && order.value.length >= MIN_PLAYERS && phase.value === 'lobby',
  )
  const totalCards = computed(() => decks.value * 52)

  /** Places in the order they were earned, then whoever holds least. */
  const table = computed(() => {
    const v = view.value
    if (!v) return []
    const done = v.finished ?? []
    const rest = v.order
      .filter((uid) => !done.includes(uid))
      .map((uid) => ({ uid, seat: v.order.indexOf(uid), cards: v.counts[uid] ?? 0 }))
      .sort((a, b) => a.cards - b.cards || a.seat - b.seat)
    return [
      ...done.map((uid) => ({ uid, seat: v.order.indexOf(uid), cards: v.counts[uid] ?? 0, out: true })),
      ...rest.map((p) => ({ ...p, out: false })),
    ].map((p, i) => ({ ...p, place: i + 1, winner: i === 0 }))
  })

  // --- setup ---------------------------------------------------------------

  function init() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS) ?? '{}')
      if (typeof saved.name === 'string') name.value = saved.name.slice(0, 14)
      if ([1, 2, 3].includes(saved.decks)) decks.value = saved.decks
      if (DIFFICULTIES.includes(saved.difficulty)) difficulty.value = saved.difficulty
      muted.value = Boolean(saved.muted)
    } catch {
      // A corrupt prefs blob is not worth a broken game.
    }
    setMuted(muted.value)
    if (new URLSearchParams(location.search).get('demo') === '1') demo.value = true
  }

  function save() {
    try {
      localStorage.setItem(
        PREFS,
        JSON.stringify({
          name: name.value,
          decks: decks.value,
          difficulty: difficulty.value,
          muted: muted.value,
        }),
      )
    } catch {
      /* private browsing */
    }
  }

  function setMute(value) {
    muted.value = value
    setMuted(value)
    save()
  }

  function say(message) {
    error.value = message
    if (message) sfx.no()
    setTimeout(() => {
      if (error.value === message) error.value = ''
    }, 3000)
  }

  // --- connecting ----------------------------------------------------------

  /**
   * Firebase is loaded only when somebody actually opens or joins a room —
   * it is most of the bundle, and the local game against bots never needs it.
   */
  async function transport() {
    if (demo.value) return createMockTransport(createMockServer(), 'you')
    const { createFirebaseTransport } = await import('../lib/firebaseTransport.js')
    return createFirebaseTransport()
  }

  function listen() {
    unsub = io.subscribe((snap) => {
      room.value = snap
      if (!snap) return

      // Move the screen along with the room.
      if (snap.status === 'playing' && phase.value !== 'table') phase.value = 'table'
      if (snap.status === 'done' && phase.value !== 'over') {
        phase.value = 'over'
        sfx.solved()
      }
      if (snap.status === 'lobby' && ['table', 'over'].includes(phase.value)) phase.value = 'lobby'

      // A fresh reveal gets its moment on screen.
      const at = snap.reveal?.at ?? 0
      if (at && at !== seenReveal) {
        seenReveal = at
        revealUntil.value = Date.now() + REVEAL_MS
        sfx.reveal()
        clearTimeout(revealTimer)
        revealTimer = setTimeout(() => {
          revealUntil.value = 0
        }, REVEAL_MS)
      }

      // Unread chat, when the panel is shut.
      if (snap.chat.length > seenChat) {
        if (!chatOpen.value) unread.value += snap.chat.length - seenChat
        seenChat = snap.chat.length
      }

      pump()
    })
  }

  /**
   * Do whatever this device owes the room: resolve a challenge it called,
   * pick up a pile it lost, or think for a bot it is hosting. Every device
   * runs this against every snapshot and acts only when named, so the work
   * never falls through a gap.
   */
  function pump() {
    // One step at a time. A step is asynchronous, and a room sends a snapshot
    // per child path it touches, so without this a single challenge would
    // schedule the same resolve several times over — and every loser of that
    // race would show the player an error for work that did get done.
    if (!room.value || !me.value || stepping) return
    if (!nextStep(room.value, me.value)) return

    clearTimeout(stepTimer)
    const first = nextStep(room.value, me.value)
    // A bot pauses first, so its move does not land the instant yours does.
    const wait = first === 'bot' || first === 'bot-vote' ? (BOT_DELAY_MS[difficultyOf()] ?? 1100) : 0

    stepTimer = setTimeout(async () => {
      // Decide again against the room as it stands: a second is a long time,
      // and what we owed it when this was scheduled may already be done.
      const now = room.value
      const todo = now && me.value && !stepping ? nextStep(now, me.value) : null
      if (!todo) return

      stepping = true
      try {
        await runStep(todo, now, me.value, io)
        stepFailures = 0
      } catch (e) {
        if (isBenignRace(e)) {
          stepFailures = 0
        } else if (++stepFailures >= 4) {
          // Something is genuinely wrong rather than merely contended; stop
          // hammering the database and say so once.
          say(e.message)
          return
        }
      } finally {
        stepping = false
      }
      // Whatever landed while we were busy may need us again.
      pump()
    }, wait)
  }

  function difficultyOf() {
    const t = room.value?.table
    const uid = room.value?.order?.[t?.seat ?? 0]
    return room.value?.players?.[uid]?.difficulty ?? 'medium'
  }

  /** The table is dealt again into the same room, for another game. */
  async function playAgain() {
    if (!isHost.value) return
    selected.value = []
    seenReveal = 0
    await start()
  }

  async function create() {
    if (!name.value.trim()) return say('Type your name first.')
    busy.value = true
    try {
      io = await transport()
      await io.create(name.value.trim(), { decks: decks.value })
      listen()
      try {
        localStorage.setItem(LAST_ROOM, io.code)
      } catch {
        /* ignore */
      }
      phase.value = 'lobby'
      save()
      if (demo.value) {
        // A demo table fills itself, so there is something to play against.
        for (let i = 0; i < 3; i++) {
          await io.addBot(`bot-${i + 1}`, BOT_NAMES[i], difficulty.value)
        }
      }
    } catch (e) {
      say(e.message)
    } finally {
      busy.value = false
    }
  }

  async function join() {
    const wanted = normaliseRoomCode(codeInput.value)
    if (!isValidRoomCode(wanted)) return say('A room code is six letters and numbers.')
    if (!name.value.trim()) return say('Type your name first.')
    busy.value = true
    try {
      io = await transport()
      await io.join(wanted, name.value.trim())
      listen()
      phase.value = 'lobby'
      save()
    } catch (e) {
      say(e.message)
      io = null
    } finally {
      busy.value = false
    }
  }

  async function addBot() {
    if (!isHost.value) return
    if (order.value.length >= MAX_PLAYERS) return say('The table is full.')
    const taken = new Set(Object.keys(players.value))
    let i = 1
    while (taken.has(`bot-${i}`)) i++
    await io.addBot(`bot-${i}`, BOT_NAMES[(i - 1) % BOT_NAMES.length], difficulty.value)
  }

  async function removePlayer(uid) {
    if (!isHost.value || uid === me.value) return
    await io.removePlayer(uid)
  }

  async function setDecks(n) {
    decks.value = n
    save()
    if (isHost.value && io) await io.setSettings({ decks: n })
  }

  async function start() {
    if (!canStart.value) return
    busy.value = true
    try {
      await io.deal({ decks: decks.value })
      sfx.reveal()
    } catch (e) {
      say(e.message)
    } finally {
      busy.value = false
    }
  }

  async function leave() {
    stepping = false
    stepFailures = 0
    clearTimeout(revealTimer)
    clearTimeout(stepTimer)
    try {
      await io?.leave()
    } catch {
      /* already gone */
    }
    unsub?.()
    io?.destroy()
    io = null
    unsub = null
    room.value = null
    phase.value = 'home'
    selected.value = []
    seenReveal = 0
    seenChat = 0
    unread.value = 0
  }

  function teardown() {
    stepping = false
    clearTimeout(revealTimer)
    clearTimeout(stepTimer)
    unsub?.()
    io?.destroy()
  }

  // --- moves ---------------------------------------------------------------

  function toggleCard(id) {
    if (!myTurn.value || revealing.value) return
    const at = selected.value.indexOf(id)
    if (at >= 0) selected.value.splice(at, 1)
    else {
      if (selected.value.length >= limit.value) return
      selected.value.push(id)
    }
    sfx.tap()
  }

  /**
   * One tap takes the whole rank — the move you make most often in this game,
   * and the one that is most tedious to assemble a card at a time. Tapping it
   * again puts them all back, so the same chip picks and unpicks.
   *
   * It never takes more than the claim limit, and it never disturbs a card of
   * another rank you had already chosen: those are dropped only to make room,
   * newest first, because the limit leaves no other way to honour the tap.
   */
  function pickRank(rank) {
    if (!myTurn.value || revealing.value) return
    const mine = hand.value.filter((c) => c.rank === rank).map((c) => c.id)
    if (!mine.length) return
    const already = mine.filter((id) => selected.value.includes(id))

    if (already.length && already.length === Math.min(mine.length, limit.value)) {
      selected.value = selected.value.filter((id) => !mine.includes(id))
    } else {
      const keep = selected.value.filter((id) => !mine.includes(id))
      const spare = Math.max(0, limit.value - Math.min(mine.length, limit.value))
      selected.value = [...keep.slice(0, spare), ...mine.slice(0, limit.value)]
    }
    sfx.tap()
  }

  /** Put everything back down, for when the pick was wrong from the start. */
  function clearPick() {
    if (!selected.value.length) return
    selected.value = []
    sfx.tap()
  }

  function setClaim(rank) {
    if (!RANKS.includes(rank)) return
    claimRank.value = rank
    sfx.tap()
  }

  async function send(patchFn, { sound } = {}) {
    if (!room.value || busy.value || revealing.value) return
    busy.value = true
    try {
      const seat = room.value.table.seat
      const patch = patchFn()
      await io.update(patch, { expectSeat: patch.table ? seat : null })
      selected.value = []
      claimRank.value = null
      sound?.()
    } catch (e) {
      say(e.message)
    } finally {
      busy.value = false
    }
  }

  const playSelected = () =>
    send(
      () =>
        playPatch(room.value, {
          me: me.value,
          cardIds: [...selected.value],
          rank: activeRank.value,
          at: Date.now(),
          key: io.key,
        }),
      { sound: sfx.yes },
    )

  const passTurn = () =>
    send(() => passPatch(room.value, { me: me.value, at: Date.now(), key: io.key }), {
      sound: sfx.maybe,
    })

  /**
   * Call the last claim a bluff. Anyone but the claimant may, turn or no
   * turn, so the transport settles the race rather than this function.
   */
  async function callBluff() {
    if (!room.value || busy.value || revealing.value) return
    busy.value = true
    try {
      // Throws if there is nothing to call, or if we are the claimant.
      challengePatch(room.value, { me: me.value })
      const won = await io.claimChallenge(me.value)
      if (!won) return say('Somebody called it first.')
      sfx.tick()
    } catch (e) {
      say(e.message)
    } finally {
      busy.value = false
    }
  }

  const proposeEnd = () =>
    send(() => proposeEndPatch(room.value, { me: me.value, at: Date.now(), key: io.key }))

  const answerEnd = (accept) =>
    send(() =>
      answerEndPatch(room.value, { me: me.value, accept, at: Date.now(), key: io.key }),
    )

  async function sendChat(text) {
    if (!io) return
    await io.sendChat(text, players.value[me.value]?.name)
  }

  function openChat(open) {
    chatOpen.value = open
    if (open) unread.value = 0
  }

  return {
    phase,
    muted,
    demo,
    name,
    codeInput,
    decks,
    difficulty,
    room,
    error,
    notice,
    busy,
    selected,
    claimRank,
    activeRank,
    chatOpen,
    unread,
    me,
    code,
    players,
    order,
    hostId,
    isHost,
    chat,
    view,
    hand,
    limit,
    myTurn,
    revealing,
    spectating,
    endVote,
    canEnd,
    seats,
    opponents,
    canPlay,
    canStart,
    totalCards,
    table,
    init,
    save,
    setMute,
    create,
    join,
    addBot,
    removePlayer,
    setDecks,
    start,
    playAgain,
    leave,
    teardown,
    toggleCard,
    setClaim,
    pickRank,
    clearPick,
    playSelected,
    passTurn,
    callBluff,
    proposeEnd,
    answerEnd,
    sendChat,
    openChat,
    MIN_PLAYERS,
    MAX_PLAYERS,
    PHASE,
  }
})
