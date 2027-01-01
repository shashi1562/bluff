import { buildDeck, deal, findStarter, isRank, maxCopies, shuffle } from './cards.js'

/**
 * The Bluff rules engine.
 *
 * Every function here is pure: it takes a game snapshot and returns the next
 * one, never mutating the input. That is what lets the Firebase adapter run a
 * move inside a transaction, so two players tapping at the same instant can
 * never both spend the same turn — and it lets the whole rulebook be tested
 * without a browser, a room or a network.
 *
 * Nothing in here decides what a player is allowed to *see*. That is
 * `publicView` at the bottom, plus the database rules.
 */

export class BluffError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
    this.name = 'BluffError'
  }
}

/** The state machine from the spec. `status` is one of these. */
export const STATUS = {
  DEALING: 'dealing',
  PLAYING: 'playing',
  CHALLENGE: 'challenge', // a reveal is on screen; resolved in the same action
  FINISHED: 'finished',
}

export const MIN_PLAYERS = 3
export const MAX_PLAYERS = 8

// ---------------------------------------------------------------------------
// Opening the game
// ---------------------------------------------------------------------------

/**
 * Shuffle the chosen decks, deal them out and seat the Ace of Spades first.
 *
 * `rng` is injected so tests can pin a deal; live play passes Math.random on
 * the host, inside the transaction that writes the room.
 */
export function createGame({ order = [], decks = 1, rng = Math.random } = {}) {
  if (order.length < MIN_PLAYERS) {
    throw new BluffError('too-few', `Bluff needs at least ${MIN_PLAYERS} players.`)
  }
  if (order.length > MAX_PLAYERS) {
    throw new BluffError('too-many', `Bluff takes at most ${MAX_PLAYERS} players.`)
  }

  const hands = deal(shuffle(buildDeck(decks), rng), order)
  const starter = findStarter(hands, order)

  return {
    status: STATUS.PLAYING,
    decks,
    order: [...order],
    hands,
    pile: [],
    // null means the seat on turn is opening a fresh rank and may name any.
    rank: null,
    seat: order.indexOf(starter),
    // The only play that can be challenged. Cleared by any other action, so
    // an older submission can never be challenged after the fact.
    lastPlay: null,
    passStreak: 0,
    lastSubmitter: null,
    // Set when somebody plays their last card; they win unless the next
    // player challenges and catches them out.
    pendingWin: null,
    reveal: null,
    winner: null,
    startedBy: starter,
    history: [],
  }
}

// ---------------------------------------------------------------------------
// Reading the state
// ---------------------------------------------------------------------------

export function activeUid(state) {
  return state?.order?.[state?.seat] ?? null
}

export function seatOf(state, uid) {
  return state?.order?.indexOf(uid) ?? -1
}

export function nextSeat(state, from = state?.seat ?? 0) {
  const n = state?.order?.length ?? 0
  return n ? (from + 1) % n : 0
}

export function handOf(state, uid) {
  return state?.hands?.[uid] ?? []
}

export function cardCount(state, uid) {
  return handOf(state, uid).length
}

/** Card counts for every seat — public information, safe for every client. */
export function cardCounts(state) {
  const out = {}
  for (const uid of state?.order ?? []) out[uid] = cardCount(state, uid)
  return out
}

/**
 * Can this player challenge right now?
 *
 * Only the immediate next player, only against the latest submission, and
 * only before they take any other action. `lastPlay` being cleared by every
 * other action is what enforces the last of those.
 */
export function canChallenge(state, uid) {
  if (!state || state.status !== STATUS.PLAYING) return false
  if (!state.lastPlay) return false
  if (activeUid(state) !== uid) return false
  return state.lastPlay.uid !== uid
}

/**
 * What this player may do right now. The UI reads this rather than
 * re-deriving the rules, so the buttons and the engine can never disagree.
 */
export function legalActions(state, uid) {
  if (!state || state.status !== STATUS.PLAYING || activeUid(state) !== uid) return []
  const out = []
  // A final card on the table freezes everything but the challenge window:
  // the next player may only call it or let it stand.
  if (state.pendingWin) {
    if (canChallenge(state, uid)) out.push('challenge')
    out.push('pass')
    return out
  }
  out.push('play')
  if (canChallenge(state, uid)) out.push('challenge')
  // Opening a rank is a play, not something you can duck out of; passing
  // only exists once a rank is running.
  if (state.rank) out.push('pass')
  return out
}

/** The most anyone may claim: four of a rank per deck in play. */
export function claimLimit(state) {
  return maxCopies(state?.decks ?? 1)
}

// ---------------------------------------------------------------------------
// Playing cards
// ---------------------------------------------------------------------------

/**
 * Put one or more cards face-down and name a rank.
 *
 * The cards genuinely leave the hand and genuinely go into the pile — what
 * was claimed is recorded separately from what was played, and only the
 * engine holds both. That gap is the whole game.
 */
export function play(state, { by, cardIds = [], rank, at = 0 }) {
  requirePlaying(state)
  requireTurn(state, by)
  if (state.pendingWin) {
    throw new BluffError('final-card', 'Answer the last play first — challenge it or pass.')
  }

  const ids = [...new Set(cardIds)]
  if (!ids.length) throw new BluffError('no-cards', 'Pick at least one card to play.')
  if (ids.length !== cardIds.length) throw new BluffError('dup-cards', 'The same card twice.')

  const declared = state.rank ?? rank
  if (!isRank(declared)) throw new BluffError('bad-rank', 'Name a rank from Ace to King.')
  // A rank already running cannot be changed mid-round, whatever the client
  // sends. Only the seat opening a fresh rank gets to choose.
  if (state.rank && rank && rank !== state.rank) {
    throw new BluffError('rank-locked', `The rank is ${state.rank} until everyone passes.`)
  }

  const limit = claimLimit(state)
  if (ids.length > limit) {
    throw new BluffError('over-limit', `There are only ${limit} ${declared}s in the game.`)
  }

  const hand = handOf(state, by)
  const owned = new Map(hand.map((c) => [c.id, c]))
  const played = []
  for (const id of ids) {
    const card = owned.get(id)
    if (!card) throw new BluffError('not-yours', 'You do not hold that card.')
    played.push(card)
  }

  const hands = { ...state.hands, [by]: hand.filter((c) => !ids.includes(c.id)) }
  const emptied = hands[by].length === 0

  const entry = {
    type: 'play',
    uid: by,
    seat: state.seat,
    rank: declared,
    count: played.length,
    opened: !state.rank,
    at,
  }

  return {
    ...state,
    hands,
    pile: [...state.pile, ...played],
    rank: declared,
    lastPlay: { uid: by, seat: state.seat, rank: declared, count: played.length, cardIds: ids },
    // Any submission at all breaks a run of passes.
    passStreak: 0,
    lastSubmitter: by,
    pendingWin: emptied ? by : null,
    reveal: null,
    seat: nextSeat(state),
    history: [...state.history, entry],
  }
}

// ---------------------------------------------------------------------------
// Passing
// ---------------------------------------------------------------------------

/**
 * Take no cards out of your hand and hand the turn on.
 *
 * A pass is never a claim about what you hold: a player may pass sitting on
 * four of the declared rank, and often should.
 */
export function pass(state, { by, at = 0 }) {
  requirePlaying(state)
  requireTurn(state, by)

  // Letting a final card stand is how somebody wins.
  if (state.pendingWin) {
    return finish(state, state.pendingWin, { type: 'win-unchallenged', uid: state.pendingWin, at })
  }

  if (!state.rank) {
    throw new BluffError('must-open', 'You are opening the rank — play at least one card.')
  }

  const passStreak = state.passStreak + 1
  const entry = { type: 'pass', uid: by, seat: state.seat, rank: state.rank, at }

  // A rank ends only when every seat has passed in an unbroken run. The pile
  // is not revealed and not collected — it simply stays on the table.
  if (passStreak >= state.order.length) {
    const starter = state.lastSubmitter ?? by
    return {
      ...state,
      rank: null,
      passStreak: 0,
      lastPlay: null,
      reveal: null,
      seat: Math.max(0, seatOf(state, starter)),
      history: [...state.history, entry, { type: 'rank-ended', rank: state.rank, starter, at }],
    }
  }

  return {
    ...state,
    passStreak,
    // The window on the previous submission closes the moment anyone else acts.
    lastPlay: null,
    reveal: null,
    seat: nextSeat(state),
    history: [...state.history, entry],
  }
}

// ---------------------------------------------------------------------------
// Challenging
// ---------------------------------------------------------------------------

/**
 * Call the last play a bluff.
 *
 * Only the latest submission is turned over. Everything buried under it in
 * the pile stays face-down, however the challenge goes — the loser picks the
 * whole pile up without anyone else learning what was in it.
 */
export function challenge(state, { by, at = 0 }) {
  requirePlaying(state)
  requireTurn(state, by)
  if (!state.lastPlay) {
    throw new BluffError('nothing-to-call', 'There is no fresh play to challenge.')
  }
  if (state.lastPlay.uid === by) throw new BluffError('not-your-own', 'You cannot challenge yourself.')

  const { uid: accused, rank, cardIds } = state.lastPlay
  const shown = state.pile.filter((c) => cardIds.includes(c.id))
  const bluffing = shown.some((c) => c.rank !== rank)

  // Whoever got it wrong takes the entire pile, not just the cards turned over.
  const loser = bluffing ? accused : by
  const hands = { ...state.hands, [loser]: [...handOf(state, loser), ...state.pile] }

  const reveal = {
    accused,
    challenger: by,
    rank,
    cards: shown,
    bluffing,
    collector: loser,
    pileSize: state.pile.length,
    at,
  }
  const entry = {
    type: 'challenge',
    uid: by,
    accused,
    rank,
    count: shown.length,
    bluffing,
    collector: loser,
    picked: state.pile.length,
    at,
  }

  // A truthful final card wins the game even though the challenger has just
  // been handed the pile for doubting it.
  if (!bluffing && state.pendingWin === accused) {
    return finish({ ...state, hands, pile: [], reveal }, accused, entry)
  }

  return {
    ...state,
    hands,
    pile: [],
    rank: null,
    // Whoever was right opens the next rank.
    seat: Math.max(0, seatOf(state, bluffing ? by : accused)),
    lastPlay: null,
    passStreak: 0,
    pendingWin: null,
    reveal,
    history: [...state.history, entry],
  }
}

// ---------------------------------------------------------------------------
// Ending
// ---------------------------------------------------------------------------

function finish(state, winner, entry) {
  return {
    ...state,
    status: STATUS.FINISHED,
    winner,
    rank: null,
    lastPlay: null,
    pendingWin: null,
    passStreak: 0,
    history: [...state.history, entry, { type: 'win', uid: winner, at: entry.at ?? 0 }],
  }
}

/** Final table: the winner, then everyone else by how little they were left holding. */
export function standings(state) {
  return (state?.order ?? [])
    .map((uid, seat) => ({ uid, seat, cards: cardCount(state, uid), winner: uid === state.winner }))
    .sort((a, b) => Number(b.winner) - Number(a.winner) || a.cards - b.cards || a.seat - b.seat)
    .map((p, i) => ({ ...p, place: i + 1 }))
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

function requirePlaying(state) {
  if (!state || state.status !== STATUS.PLAYING) {
    throw new BluffError('not-playing', 'The game is not running.')
  }
}

function requireTurn(state, by) {
  const active = activeUid(state)
  if (!active) throw new BluffError('no-turn', 'Nobody is on turn.')
  if (by !== active) throw new BluffError('not-your-turn', 'It is not your turn.')
}

/** One entry point, so the transport has a single thing to validate and replay. */
export function applyAction(state, action) {
  switch (action?.type) {
    case 'play':
      return play(state, action)
    case 'pass':
      return pass(state, action)
    case 'challenge':
      return challenge(state, action)
    default:
      throw new BluffError('bad-action', 'Unknown action.')
  }
}

// ---------------------------------------------------------------------------
// What a client is allowed to see
// ---------------------------------------------------------------------------

/**
 * The snapshot one player may hold.
 *
 * Their own hand in full; for everyone else nothing but a count. The pile is
 * a number too — never its cards — except for the handful turned over by a
 * challenge, which is public by definition.
 *
 * The database rules enforce the same thing at rest. This is the second lock,
 * for the bots and the local game, which have no rules between them and the
 * state.
 */
export function publicView(state, uid) {
  if (!state) return null
  return {
    status: state.status,
    decks: state.decks,
    order: state.order,
    seat: state.seat,
    turnUid: activeUid(state),
    rank: state.rank,
    counts: cardCounts(state),
    hand: handOf(state, uid),
    pileCount: state.pile.length,
    lastPlay: state.lastPlay
      ? { uid: state.lastPlay.uid, rank: state.lastPlay.rank, count: state.lastPlay.count }
      : null,
    passStreak: state.passStreak,
    lastSubmitter: state.lastSubmitter,
    pendingWin: state.pendingWin,
    reveal: state.reveal,
    winner: state.winner,
    claimLimit: claimLimit(state),
    legal: legalActions(state, uid),
    history: state.history,
  }
}
