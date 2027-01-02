import { computed, reactive, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  MAX_PLAYERS,
  MIN_PLAYERS,
  STATUS,
  activeUid,
  activePlayers,
  applyAction,
  canProposeEnd,
  createGame,
  publicView,
  standings,
} from '../lib/bluff.js'
import { BOT_DELAY_MS, DIFFICULTIES, botProfile, decide } from '../lib/bots.js'
import { RANKS, sortHand } from '../lib/cards.js'
import { setMuted, sfx } from '../lib/feedback.js'

const PREFS = 'bluff:prefs:v1'

/** How long a challenge reveal stays on screen before play carries on. */
export const REVEAL_MS = 2600

export const useBluffStore = defineStore('bluff', () => {
  // home -> table -> over
  const phase = ref('home')
  const muted = ref(false)

  const settings = reactive({
    name: '',
    decks: 1,
    bots: 3,
    difficulty: 'medium',
  })

  // The authoritative game. Never handed to a view whole: views read `view`,
  // which is the same filtered snapshot a remote client would receive.
  const state = ref(null)
  const me = ref('you')
  const seats = reactive({}) // uid -> { name, bot, difficulty }

  const selected = ref([])
  const claimRank = ref(null)
  const revealUntil = ref(0)
  const busy = ref(false)
  const error = ref('')
  let timer = null

  // --- derived -------------------------------------------------------------

  const view = computed(() => (state.value ? publicView(state.value, me.value) : null))
  const hand = computed(() => (view.value ? sortHand(view.value.hand) : []))
  const limit = computed(() => view.value?.claimLimit ?? 4)
  const myTurn = computed(() => view.value?.turnUid === me.value)
  const revealing = computed(() => Boolean(view.value?.reveal) && revealUntil.value > 0)
  const spectating = computed(() => Boolean(view.value?.spectating))
  const endVote = computed(() => view.value?.endVote ?? null)
  const canEnd = computed(() => Boolean(state.value) && canProposeEnd(state.value, me.value))
  const opponents = computed(() =>
    (view.value?.order ?? []).filter((uid) => uid !== me.value).map(profileOf),
  )
  const table = computed(() => standings(state.value ?? { order: [], finished: [] }))

  /** The rank being played, or the one the player is choosing to open with. */
  const activeRank = computed(() => view.value?.rank ?? claimRank.value)

  const canPlay = computed(
    () =>
      myTurn.value &&
      !revealing.value &&
      view.value?.legal.includes('play') &&
      selected.value.length > 0 &&
      Boolean(activeRank.value) &&
      selected.value.length <= (view.value?.claimLimit ?? 4),
  )

  function profileOf(uid) {
    const v = view.value
    return {
      uid,
      name: seats[uid]?.name ?? uid,
      bot: Boolean(seats[uid]?.bot),
      cards: v?.counts?.[uid] ?? 0,
      onTurn: v?.turnUid === uid,
      lastSubmitter: v?.lastSubmitter === uid,
      pendingWin: v?.pendingWin === uid,
    }
  }

  // --- setup ---------------------------------------------------------------

  function init() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS) ?? '{}')
      if (typeof saved.name === 'string') settings.name = saved.name.slice(0, 14)
      if ([1, 2, 3].includes(saved.decks)) settings.decks = saved.decks
      if (Number.isInteger(saved.bots)) settings.bots = clampBots(saved.bots)
      if (DIFFICULTIES.includes(saved.difficulty)) settings.difficulty = saved.difficulty
      muted.value = Boolean(saved.muted)
    } catch {
      // A corrupt or absent prefs blob is not worth a broken game.
    }
    setMuted(muted.value)
  }

  function save() {
    try {
      localStorage.setItem(
        PREFS,
        JSON.stringify({
          name: settings.name,
          decks: settings.decks,
          bots: settings.bots,
          difficulty: settings.difficulty,
          muted: muted.value,
        }),
      )
    } catch {
      // Private browsing. Settings simply will not persist.
    }
  }

  function clampBots(n) {
    // One human plus bots, and Bluff needs three at the table.
    return Math.max(MIN_PLAYERS - 1, Math.min(MAX_PLAYERS - 1, n))
  }

  function setMute(value) {
    muted.value = value
    setMuted(value)
    save()
  }

  const totalCards = computed(() => settings.decks * 52)
  const playerCount = computed(() => 1 + clampBots(settings.bots))

  // --- running the game ----------------------------------------------------

  function start() {
    const myName = settings.name.trim().slice(0, 14) || 'You'
    settings.name = myName
    save()

    const botCount = clampBots(settings.bots)
    me.value = 'you'
    for (const key of Object.keys(seats)) delete seats[key]
    seats[me.value] = { name: myName, bot: false }

    const order = [me.value]
    for (let i = 0; i < botCount; i++) {
      const p = botProfile(i, settings.difficulty)
      seats[p.uid] = { name: p.name, bot: true, difficulty: p.difficulty }
      order.push(p.uid)
    }

    state.value = createGame({ order, decks: settings.decks })
    selected.value = []
    claimRank.value = null
    error.value = ''
    revealUntil.value = 0
    phase.value = 'table'
    sfx.reveal()
    nudge()
  }

  function quit() {
    stop()
    state.value = null
    phase.value = 'home'
  }

  function stop() {
    if (timer) clearTimeout(timer)
    timer = null
    busy.value = false
  }

  // --- the player's moves --------------------------------------------------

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

  function act(action) {
    // `busy` is not a guard here: if a bot is mid-think it is not our turn,
    // and the engine says so in words the player can read.
    if (!state.value || revealing.value) return
    error.value = ''
    try {
      const before = state.value
      state.value = applyAction(before, { ...action, by: me.value, at: Date.now() })
      announce(before, state.value)
      selected.value = []
      claimRank.value = null
      nudge()
    } catch (e) {
      error.value = e.message
      sfx.no()
      setTimeout(() => {
        error.value = ''
      }, 2600)
    }
  }

  const playSelected = () =>
    act({ type: 'play', cardIds: [...selected.value], rank: activeRank.value })
  const passTurn = () => act({ type: 'pass' })
  const callBluff = () => act({ type: 'challenge' })
  const proposeEnd = () => act({ type: 'propose-end' })
  const answerEnd = (accept) => act({ type: accept ? 'accept-end' : 'decline-end' })

  // --- sound and the reveal pause -----------------------------------------

  function announce(before, after) {
    if (after.reveal && after.reveal !== before.reveal) {
      revealUntil.value = Date.now() + REVEAL_MS
      sfx.reveal()
      return
    }
    if (after.status === STATUS.FINISHED) {
      sfx.solved()
      return
    }
    const last = after.history[after.history.length - 1]
    if (last?.type === 'play') sfx.yes()
    else if (last?.type === 'pass') sfx.maybe()
  }

  /**
   * Hand the turn round until it is the player's again.
   *
   * Bots are driven here rather than by a loop inside the engine, so their
   * moves arrive spaced out the way a person's would, and a challenge reveal
   * gets its moment on screen before the next one lands.
   */
  function nudge() {
    stop()
    const s = state.value
    if (!s) return

    if (s.status === STATUS.FINISHED) {
      timer = setTimeout(() => {
        phase.value = 'over'
      }, s.reveal ? REVEAL_MS : 900)
      return
    }

    const waitForReveal = Math.max(0, revealUntil.value - Date.now())
    if (waitForReveal > 0) {
      timer = setTimeout(() => {
        revealUntil.value = 0
        nudge()
      }, waitForReveal)
      return
    }

    // An offer to end the game stops everything, and it is answered by the
    // other player rather than by whoever is on turn.
    const voter = s.endVote
      ? (activePlayers(s).find((u) => u !== s.endVote.by) ?? null)
      : null
    const turn = voter ?? s.order[s.seat]
    if (!seats[turn]?.bot) {
      busy.value = false
      return
    }

    busy.value = true
    const difficulty = seats[turn].difficulty ?? 'medium'
    timer = setTimeout(() => {
      const current = state.value
      if (!current || current.status !== STATUS.PLAYING) return
      // Anyone may call a bluff without waiting for their turn, so the table
      // can move under a bot while it is thinking. If it has, think again
      // rather than playing into a position that no longer exists.
      if (activeUid(current) !== turn) return nudge()
      const botView = publicView(current, turn)
      const move = decide(botView, { difficulty })
      try {
        if (!move) {
          // Should not happen: `decide` always finds something legal. If it
          // ever does, passing keeps the table moving rather than wedging it.
          state.value = applyAction(current, { type: 'pass', by: turn, at: Date.now() })
        } else {
          state.value = applyAction(current, { ...move, by: turn, at: Date.now() })
        }
        announce(current, state.value)
      } catch {
        // The table moved under the bot — somebody called a bluff off-turn
        // while it was thinking. Look again rather than surfacing it.
      }
      nudge()
    }, BOT_DELAY_MS[difficulty] ?? 1100)
  }

  return {
    phase,
    muted,
    settings,
    state,
    me,
    seats,
    view,
    hand,
    limit,
    selected,
    claimRank,
    activeRank,
    myTurn,
    revealing,
    spectating,
    endVote,
    canEnd,
    opponents,
    table,
    busy,
    error,
    canPlay,
    totalCards,
    playerCount,
    init,
    save,
    setMute,
    clampBots,
    start,
    quit,
    stop,
    toggleCard,
    setClaim,
    pickRank,
    clearPick,
    playSelected,
    passTurn,
    callBluff,
    proposeEnd,
    answerEnd,
    profileOf,
  }
})
