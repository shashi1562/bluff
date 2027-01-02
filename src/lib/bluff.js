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
 *
 * The game does not stop at the first empty hand. Whoever empties first takes
 * first place and sits out; everybody still holding cards plays on for second,
 * and so on, until one player is left holding everything. That last player is
 * the only loser, which is the point.
 */

export class BluffError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
    this.name = 'BluffError'
  }
}

export const STATUS = {
  DEALING: 'dealing',
  PLAYING: 'playing',
  FINISHED: 'finished',
}

export const MIN_PLAYERS = 3
export const MAX_PLAYERS = 8

// ---------------------------------------------------------------------------
// Opening the game
// ---------------------------------------------------------------------------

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
    rank: null,
    seat: order.indexOf(starter),
    lastPlay: null,
    passStreak: 0,
    lastSubmitter: null,
    pendingWin: null,
    reveal: null,
    // Players who have emptied their hands, in the order they did it. First
    // in the list is first place.
    finished: [],
    // When two are left, either may offer to call it a draw-ish finish; the
    // other has to agree.
    endVote: null,
    discarded: 0,
    startedBy: starter,
    history: [],
  }
}

// ---------------------------------------------------------------------------
// Reading the state
// ---------------------------------------------------------------------------

export const isOut = (state, uid) => (state?.finished ?? []).includes(uid)

/** Everyone still holding cards and still taking turns. */
export function activePlayers(state) {
  return (state?.order ?? []).filter((uid) => !isOut(state, uid))
}

export function activeUid(state) {
  return state?.order?.[state?.seat] ?? null
}

export function seatOf(state, uid) {
  return state?.order?.indexOf(uid) ?? -1
}

/** The next seat that is still in the game. Players who are out are skipped. */
export function nextSeat(state, from = state?.seat ?? 0) {
  const order = state?.order ?? []
  const n = order.length
  if (!n) return 0
  for (let step = 1; step <= n; step++) {
    const seat = (from + step) % n
    if (!isOut(state, order[seat])) return seat
  }
  return from
}

export function handOf(state, uid) {
  return state?.hands?.[uid] ?? []
}

export function cardCount(state, uid) {
  return handOf(state, uid).length
}

export function cardCounts(state) {
  const out = {}
  for (const uid of state?.order ?? []) out[uid] = cardCount(state, uid)
  return out
}

/**
 * Can this player challenge right now?
 *
 * Anyone still in the game may call a claim — you do not have to wait for your
 * turn — except the player who made it. The claim stands until something
 * settles it: the next claim played on top of it, a call, or the rank ending
 * and the pile being swept. Passes do not count, so every player gets a turn
 * in which they could still call the claim in front of them. What you cannot
 * do is call a claim that one of those has already cleared away.
 *
 * Two people reaching for it at once is settled by whoever gets there first;
 * `challenge` refuses the second.
 */
export function canChallenge(state, uid) {
  if (!state || state.status !== STATUS.PLAYING) return false
  if (!state.lastPlay) return false
  if (!(state.order ?? []).includes(uid)) return false
  if (isOut(state, uid)) return false // finished players only watch
  return state.lastPlay.uid !== uid
}

/** Is an end-of-game vote open, and is this player the one who must answer? */
export function mustAnswerEndVote(state, uid) {
  const vote = state?.endVote
  return Boolean(vote) && vote.by !== uid && !isOut(state, uid)
}

/** Only with exactly two left does ending early make sense. */
export function canProposeEnd(state, uid) {
  if (!state || state.status !== STATUS.PLAYING) return false
  if (state.endVote) return false
  if (isOut(state, uid)) return false
  return activePlayers(state).length === 2
}

export function legalActions(state, uid) {
  if (!state || state.status !== STATUS.PLAYING) return []
  if (isOut(state, uid)) return [] // first place earns a seat in the stands

  // Everything stops for a vote on ending the game.
  if (state.endVote) return mustAnswerEndVote(state, uid) ? ['accept-end', 'decline-end'] : []

  const out = []
  if (canChallenge(state, uid)) out.push('challenge')
  if (activeUid(state) !== uid) return out

  if (state.pendingWin) {
    out.push('pass')
    return out
  }
  out.push('play')
  if (state.rank) out.push('pass')
  return out
}

export function claimLimit(state) {
  return maxCopies(state?.decks ?? 1)
}

// ---------------------------------------------------------------------------
// Going out, and the end of the game
// ---------------------------------------------------------------------------

/**
 * A player has emptied their hand for good. They take the next place and sit
 * out; the rest play on. When only one is left holding cards the game is over
 * and that player comes last.
 */
function goOut(state, uid, at = 0) {
  const finished = [...state.finished, uid]
  const next = { ...state, finished, pendingWin: null }
  const left = (state.order ?? []).filter((u) => !finished.includes(u))
  const place = finished.length

  const history = [...state.history, { type: 'out', uid, place, at }]

  if (left.length <= 1) {
    return {
      ...next,
      status: STATUS.FINISHED,
      rank: null,
      lastPlay: null,
      passStreak: 0,
      endVote: null,
      history: [...history, { type: 'game-over', last: left[0] ?? null, at }],
    }
  }

  // The turn moves past whoever just left the table.
  return { ...next, seat: nextSeat(next, seatOf(state, uid)), history }
}

/** Offer to stop here. Only when two are left, and only the other can accept. */
export function proposeEnd(state, { by, at = 0 }) {
  requirePlaying(state)
  if (!canProposeEnd(state, by)) {
    throw new BluffError('cannot-propose', 'Ending early needs exactly two players left.')
  }
  return {
    ...state,
    endVote: { by, at },
    history: [...state.history, { type: 'end-proposed', uid: by, at }],
  }
}

/**
 * The other player answers. Agreeing ends it there and the places are settled
 * by who is holding least; refusing puts everyone back where they were.
 */
export function answerEnd(state, { by, accept, at = 0 }) {
  requirePlaying(state)
  if (!state.endVote) throw new BluffError('no-vote', 'Nobody has offered to end the game.')
  if (!mustAnswerEndVote(state, by)) {
    throw new BluffError('not-yours', 'That is not yours to answer.')
  }
  if (!accept) {
    return {
      ...state,
      endVote: null,
      history: [...state.history, { type: 'end-declined', uid: by, at }],
    }
  }

  // Whoever is holding fewer cards takes the better place.
  const left = activePlayers(state).sort(
    (a, b) => cardCount(state, a) - cardCount(state, b) || seatOf(state, a) - seatOf(state, b),
  )
  return {
    ...state,
    status: STATUS.FINISHED,
    endVote: null,
    finished: [...state.finished, left[0]],
    rank: null,
    lastPlay: null,
    passStreak: 0,
    history: [
      ...state.history,
      { type: 'end-agreed', uid: by, at },
      { type: 'game-over', last: left[1] ?? null, agreed: true, at },
    ],
  }
}

// ---------------------------------------------------------------------------
// Playing cards
// ---------------------------------------------------------------------------

export function play(state, { by, cardIds = [], rank, at = 0 }) {
  requirePlaying(state)
  requireTurn(state, by)
  if (state.endVote) throw new BluffError('vote-open', 'Answer the offer to end the game first.')
  if (state.pendingWin) {
    throw new BluffError('final-card', 'Answer the last play first — challenge it or pass.')
  }

  const ids = [...new Set(cardIds)]
  if (!ids.length) throw new BluffError('no-cards', 'Pick at least one card to play.')
  if (ids.length !== cardIds.length) throw new BluffError('dup-cards', 'The same card twice.')

  const declared = state.rank ?? rank
  if (!isRank(declared)) throw new BluffError('bad-rank', 'Name a rank from Ace to King.')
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
    passStreak: 0,
    lastSubmitter: by,
    // An empty hand is not a place yet: it has to survive the challenge window.
    pendingWin: emptied ? by : null,
    reveal: null,
    seat: nextSeat(state),
    history: [...state.history, entry],
  }
}

// ---------------------------------------------------------------------------
// Passing
// ---------------------------------------------------------------------------

export function pass(state, { by, at = 0 }) {
  requirePlaying(state)
  requireTurn(state, by)
  if (state.endVote) throw new BluffError('vote-open', 'Answer the offer to end the game first.')

  // Letting a final card stand is how somebody takes their place.
  if (state.pendingWin) {
    const out = goOut(
      { ...state, rank: null, lastPlay: null, passStreak: 0, reveal: null },
      state.pendingWin,
      at,
    )
    return out
  }

  if (!state.rank) {
    throw new BluffError('must-open', 'You are opening the rank — play at least one card.')
  }

  const passStreak = state.passStreak + 1
  const entry = { type: 'pass', uid: by, seat: state.seat, rank: state.rank, at }
  const active = activePlayers(state).length

  // A rank ends when everybody still in the game has passed in an unbroken
  // run. Nobody wanted the pile and nobody was caught, so it is swept off:
  // those cards leave the game face-down, which is what stops a long game
  // growing for ever.
  if (passStreak >= active) {
    const starterUid = state.lastSubmitter && !isOut(state, state.lastSubmitter)
      ? state.lastSubmitter
      : by
    const swept = state.pile.length
    return {
      ...state,
      pile: [],
      discarded: (state.discarded ?? 0) + swept,
      rank: null,
      passStreak: 0,
      lastPlay: null,
      reveal: null,
      seat: Math.max(0, seatOf(state, starterUid)),
      history: [
        ...state.history,
        entry,
        { type: 'rank-ended', rank: state.rank, starter: starterUid, swept, at },
      ],
    }
  }

  // The claim stays on the table, and stays callable. Passing says only that
  // you will not follow it, not that you believe it: a player who has not had
  // a turn yet still gets their chance to call, which is the whole point of
  // letting anyone call at all. It is the next claim, or a call, or the rank
  // ending, that shuts the window — never a pass.
  return {
    ...state,
    passStreak,
    reveal: null,
    seat: nextSeat(state),
    history: [...state.history, entry],
  }
}

// ---------------------------------------------------------------------------
// Challenging
// ---------------------------------------------------------------------------

export function challenge(state, { by, at = 0 }) {
  requirePlaying(state)
  if (!(state.order ?? []).includes(by)) throw new BluffError('not-playing', 'You are not in this game.')
  if (isOut(state, by)) throw new BluffError('already-out', 'You have finished — you are watching now.')
  if (state.endVote) throw new BluffError('vote-open', 'Answer the offer to end the game first.')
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

  const settled = {
    ...state,
    hands,
    pile: [],
    rank: null,
    lastPlay: null,
    passStreak: 0,
    pendingWin: null,
    reveal,
    history: [...state.history, entry],
  }

  // An honest last card takes its place even though the challenger has just
  // been handed the pile for doubting it.
  if (!bluffing && state.pendingWin === accused) {
    return goOut(settled, accused, at)
  }

  // Whoever was right opens the next rank.
  const opener = bluffing ? by : accused
  return { ...settled, seat: Math.max(0, seatOf(state, opener)) }
}

// ---------------------------------------------------------------------------
// Standings
// ---------------------------------------------------------------------------

/**
 * Places in the order they were earned, then everyone still holding cards
 * ranked by how little they have left.
 */
export function standings(state) {
  const finished = state?.finished ?? []
  const rest = (state?.order ?? [])
    .filter((uid) => !finished.includes(uid))
    .map((uid) => ({ uid, seat: seatOf(state, uid), cards: cardCount(state, uid) }))
    .sort((a, b) => a.cards - b.cards || a.seat - b.seat)

  return [
    ...finished.map((uid) => ({
      uid,
      seat: seatOf(state, uid),
      cards: cardCount(state, uid),
      out: true,
    })),
    ...rest.map((p) => ({ ...p, out: false })),
  ].map((p, i) => ({ ...p, place: i + 1, winner: i === 0 }))
}

/** The player left holding everything, once the game is over. */
export function lastPlayer(state) {
  if (state?.status !== STATUS.FINISHED) return null
  const left = activePlayers(state)
  return left.length === 1 ? left[0] : null
}

/** First place, which is what the win screen shouts about. */
export function champion(state) {
  return (state?.finished ?? [])[0] ?? null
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
  if (isOut(state, by)) throw new BluffError('already-out', 'You have finished — you are watching now.')
  if (by !== active) throw new BluffError('not-your-turn', 'It is not your turn.')
}

export function applyAction(state, action) {
  switch (action?.type) {
    case 'play':
      return play(state, action)
    case 'pass':
      return pass(state, action)
    case 'challenge':
      return challenge(state, action)
    case 'propose-end':
      return proposeEnd(state, action)
    case 'accept-end':
      return answerEnd(state, { ...action, accept: true })
    case 'decline-end':
      return answerEnd(state, { ...action, accept: false })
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
 */
export function publicView(state, uid) {
  if (!state) return null
  return {
    me: uid,
    status: state.status,
    decks: state.decks,
    order: state.order,
    seat: state.seat,
    turnUid: activeUid(state),
    rank: state.rank,
    counts: cardCounts(state),
    hand: handOf(state, uid),
    pileCount: state.pile.length,
    discarded: state.discarded ?? 0,
    lastPlay: state.lastPlay
      ? { uid: state.lastPlay.uid, rank: state.lastPlay.rank, count: state.lastPlay.count }
      : null,
    passStreak: state.passStreak,
    activeCount: activePlayers(state).length,
    lastSubmitter: state.lastSubmitter,
    pendingWin: state.pendingWin,
    reveal: state.reveal,
    finished: state.finished ?? [],
    endVote: state.endVote ?? null,
    spectating: isOut(state, uid),
    winner: champion(state),
    lastPlayer: lastPlayer(state),
    claimLimit: claimLimit(state),
    legal: legalActions(state, uid),
    history: state.history,
  }
}
