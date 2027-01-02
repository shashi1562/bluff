import { BluffError, canChallenge, legalActions } from './bluff.js'
import { maxCopies, isRank } from './cards.js'

/**
 * The online projection of the rulebook.
 *
 * A player's browser cannot run `bluff.js` outright, because the engine wants
 * every hand and the pile, and the database rules make sure no client ever
 * holds either. So each move is expressed here as a *patch*: the handful of
 * paths that move changes, computed from the only things a client legitimately
 * has — the public table and its own hand.
 *
 * Every function is pure and returns a flat `{ path: value }` object ready for
 * one multi-path update, which is what keeps a move atomic. Firebase is not
 * imported here; the transport supplies the push keys and does the writing.
 *
 * ## Why a challenge takes three steps
 *
 * The cards behind a claim live at `play`, which the rules keep unreadable
 * while `table/phase` is `play`. If a challenger could read them first there
 * would be no game. So:
 *
 *   1. `challengePatch` — the challenger says so out loud, flipping the phase.
 *      Only now does `play` become readable, to everyone at once.
 *   2. `resolvePatch` — the revealed cards are compared with the claim. The
 *      outcome is a pure function of public data, so every device agrees.
 *   3. `collectPatch` — the loser, and only the loser, can read `pile`, and
 *      folds it into their hand. Reading cards that are about to be yours
 *      anyway leaks nothing.
 */

export const PHASE = { PLAY: 'play', REVEAL: 'reveal', SETTLE: 'settle' }

export function blankTable() {
  return {
    seat: 0,
    rank: null,
    passStreak: 0,
    lastSubmitter: null,
    pendingWin: null,
    pileCount: 0,
    discarded: 0,
    phase: PHASE.PLAY,
    challenger: null,
    collector: null,
    lastPlay: null,
    // Players who have emptied their hands, in the order they managed it.
    // First in the list is first place.
    finished: [],
    // With two left, either may offer to stop; the other has to agree.
    endVote: null,
  }
}

/** Realtime Database has no arrays of objects worth trusting; this normalises. */
export function listOf(node) {
  if (!node) return []
  if (Array.isArray(node)) return node.filter(Boolean)
  return Object.entries(node)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, v]) => v)
    .filter(Boolean)
}

/**
 * Dress the room mirror up as an engine state, so the real `legalActions` and
 * `canChallenge` decide what is allowed here too. The hands and pile are
 * deliberately absent: nothing those two functions need lives in them, and
 * leaving them empty makes it impossible for this path to depend on secrets.
 */
export function asEngineState(room) {
  const t = room?.table ?? blankTable()
  return {
    status: room?.status === 'playing' ? 'playing' : room?.status === 'done' ? 'finished' : 'dealing',
    decks: room?.decks ?? 1,
    order: room?.order ?? [],
    seat: t.seat ?? 0,
    rank: t.rank ?? null,
    lastPlay: t.lastPlay ?? null,
    passStreak: t.passStreak ?? 0,
    lastSubmitter: t.lastSubmitter ?? null,
    pendingWin: t.pendingWin ?? null,
    finished: listOf(t.finished),
    endVote: t.endVote ?? null,
    hands: {},
    pile: [],
    history: room?.history ?? [],
  }
}

/** What this device may render and offer. Mirrors `publicView` in bluff.js. */
export function viewOf(room, me) {
  const t = room?.table ?? blankTable()
  const order = room?.order ?? []
  const counts = {}
  for (const uid of order) counts[uid] = room?.players?.[uid]?.cards ?? 0
  const finished = listOf(t.finished)

  return {
    me,
    status: room?.status ?? 'lobby',
    decks: room?.decks ?? 1,
    order,
    seat: t.seat ?? 0,
    turnUid: order[t.seat ?? 0] ?? null,
    rank: t.rank ?? null,
    counts,
    hand: room?.hand ?? [],
    pileCount: t.pileCount ?? 0,
    discarded: t.discarded ?? 0,
    lastPlay: t.lastPlay ?? null,
    passStreak: t.passStreak ?? 0,
    activeCount: order.filter((uid) => !finished.includes(uid)).length,
    lastSubmitter: t.lastSubmitter ?? null,
    pendingWin: t.pendingWin ?? null,
    reveal: room?.reveal ?? null,
    finished,
    endVote: t.endVote ?? null,
    spectating: finished.includes(me),
    winner: finished[0] ?? null,
    lastPlayer:
      room?.status === 'done' ? (order.find((uid) => !finished.includes(uid)) ?? null) : null,
    claimLimit: maxCopies(room?.decks ?? 1),
    legal: t.phase === PHASE.PLAY ? legalActions(asEngineState(room), me) : [],
    phase: t.phase ?? PHASE.PLAY,
    history: room?.history ?? [],
  }
}

const seatOf = (room, uid) => Math.max(0, (room.order ?? []).indexOf(uid))
const outOf = (room) => listOf(room?.table?.finished)
const activeOf = (room) => (room?.order ?? []).filter((uid) => !outOf(room).includes(uid))

/** The next seat still in the game. Players who have finished are skipped. */
function nextSeat(room, from = room?.table?.seat ?? 0) {
  const order = room?.order ?? []
  const done = outOf(room)
  const n = order.length
  if (!n) return 0
  for (let step = 1; step <= n; step++) {
    const seat = (from + step) % n
    if (!done.includes(order[seat])) return seat
  }
  return from
}

/**
 * A player has emptied their hand for good: they take the next place and sit
 * out, and the rest play on. When only one is left holding cards the game is
 * over and that player comes last.
 */
function goOutPatch(room, uid, { at = 0, key, table }) {
  const t = table ?? room.table
  const finished = [...listOf(t.finished), uid]
  const left = (room.order ?? []).filter((u) => !finished.includes(u))
  const over = left.length <= 1

  const patch = {
    table: {
      ...t,
      finished,
      pendingWin: null,
      lastPlay: null,
      passStreak: 0,
      rank: over ? null : t.rank,
      endVote: null,
      // Step past the player who has just left the table.
      seat: over ? t.seat : nextSeat({ ...room, table: { ...t, finished } }, seatOf(room, uid)),
    },
    play: null,
    [`history/${key('h')}`]: { type: 'out', uid, place: finished.length, at },
  }
  if (over) {
    patch['meta/status'] = 'done'
    patch[`history/${key('h2')}`] = { type: 'game-over', last: left[0] ?? null, at: at + 1 }
  }
  return patch
}

/** Offer to stop here. Only with exactly two left, and only the other agrees. */
export function proposeEndPatch(room, { me, at = 0, key }) {
  if (room?.status !== 'playing') throw new BluffError('not-playing', 'The game is not running.')
  const t = room.table
  if (t.endVote) throw new BluffError('vote-open', 'There is already an offer on the table.')
  if (outOf(room).includes(me)) throw new BluffError('already-out', 'You have finished.')
  if (activeOf(room).length !== 2) {
    throw new BluffError('cannot-propose', 'Ending early needs exactly two players left.')
  }
  return {
    'table/endVote': { by: me, at },
    [`history/${key('h')}`]: { type: 'end-proposed', uid: me, at },
  }
}

/** The other player answers. Agreeing settles the places by who holds least. */
export function answerEndPatch(room, { me, accept, at = 0, key }) {
  const t = room.table
  if (!t.endVote) throw new BluffError('no-vote', 'Nobody has offered to end the game.')
  if (t.endVote.by === me || outOf(room).includes(me)) {
    throw new BluffError('not-yours', 'That is not yours to answer.')
  }
  if (!accept) {
    return {
      'table/endVote': null,
      [`history/${key('h')}`]: { type: 'end-declined', uid: me, at },
    }
  }

  const counts = room.players ?? {}
  const left = activeOf(room).sort(
    (a, b) => (counts[a]?.cards ?? 0) - (counts[b]?.cards ?? 0) || seatOf(room, a) - seatOf(room, b),
  )
  return {
    'meta/status': 'done',
    table: {
      ...t,
      endVote: null,
      finished: [...listOf(t.finished), left[0]],
      rank: null,
      lastPlay: null,
      passStreak: 0,
    },
    play: null,
    [`history/${key('h')}`]: { type: 'end-agreed', uid: me, at },
    [`history/${key('h2')}`]: { type: 'game-over', last: left[1] ?? null, agreed: true, at: at + 1 },
  }
}

function requireTurn(room, me) {
  const order = room.order ?? []
  if (order[room.table?.seat ?? -1] !== me) {
    throw new BluffError('not-your-turn', 'It is not your turn.')
  }
  if ((room.table?.phase ?? PHASE.PLAY) !== PHASE.PLAY) {
    throw new BluffError('mid-reveal', 'Wait for the reveal to finish.')
  }
  if (room.status !== 'playing') throw new BluffError('not-playing', 'The game is not running.')
}

// ---------------------------------------------------------------------------
// Dealing
// ---------------------------------------------------------------------------

/**
 * Turn a freshly created engine state into the room's opening write.
 *
 * This is the one moment a single device holds every hand: whoever deals has
 * to write them. The rules stop anyone — the dealer included — reading another
 * hand back afterwards, but a modified host client could keep what it dealt.
 * Closing that needs a server; it is noted in the README rather than hidden.
 */
export function dealPatch(state, { bots = {} } = {}) {
  const patch = {
    'meta/status': 'playing',
    'meta/decks': state.decks,
    pile: null,
    play: null,
    reveal: null,
    history: null,
    table: {
      ...blankTable(),
      seat: state.seat,
      lastSubmitter: null,
    },
  }
  for (const uid of state.order) {
    const hand = state.hands[uid] ?? []
    // A bot's hand goes where the host can reach it; a person's does not.
    patch[bots[uid] ? `botHands/${uid}` : `hands/${uid}`] = hand
    patch[`players/${uid}/cards`] = hand.length
  }
  return patch
}

// ---------------------------------------------------------------------------
// Playing
// ---------------------------------------------------------------------------

/**
 * Put cards down. Only the player's own hand is touched, which is why this can
 * be computed on a device that cannot see anybody else's.
 */
export function playPatch(room, { me, cardIds = [], rank, at = 0, key }) {
  requireTurn(room, me)
  const t = room.table
  if (t.pendingWin) {
    throw new BluffError('final-card', 'Answer the last play first — challenge it or pass.')
  }

  const ids = [...new Set(cardIds)]
  if (!ids.length) throw new BluffError('no-cards', 'Pick at least one card to play.')

  const declared = t.rank ?? rank
  if (!isRank(declared)) throw new BluffError('bad-rank', 'Name a rank from Ace to King.')
  if (t.rank && rank && rank !== t.rank) {
    throw new BluffError('rank-locked', `The rank is ${t.rank} until everyone passes.`)
  }

  const limit = maxCopies(room.decks ?? 1)
  if (ids.length > limit) {
    throw new BluffError('over-limit', `There are only ${limit} ${declared}s in the game.`)
  }

  const hand = room.hand ?? []
  const owned = new Map(hand.map((c) => [c.id, c]))
  const played = []
  for (const id of ids) {
    const card = owned.get(id)
    if (!card) throw new BluffError('not-yours', 'You do not hold that card.')
    played.push(card)
  }

  const left = hand.filter((c) => !ids.includes(c.id))
  const emptied = left.length === 0

  const patch = {
    [handPath(room, me)]: left,
    [`players/${me}/cards`]: left.length,
    // The claim and the cards behind it, sealed until somebody calls it.
    play: { uid: me, rank: declared, count: played.length, cards: played, at },
    table: {
      ...t,
      rank: declared,
      lastPlay: { uid: me, rank: declared, count: played.length },
      passStreak: 0,
      lastSubmitter: me,
      pendingWin: emptied ? me : null,
      pileCount: (t.pileCount ?? 0) + played.length,
      seat: nextSeat(room),
      phase: PHASE.PLAY,
      challenger: null,
      collector: null,
    },
    reveal: null,
  }
  // The pile is append-only and never read back except by its collector, so
  // each card gets its own key rather than rewriting a list we cannot see.
  played.forEach((card, i) => {
    patch[`pile/${key(i)}`] = card
  })
  patch[`history/${key('h')}`] = {
    type: 'play',
    uid: me,
    rank: declared,
    count: played.length,
    opened: !t.rank,
    at,
  }
  return patch
}

// ---------------------------------------------------------------------------
// Passing
// ---------------------------------------------------------------------------

export function passPatch(room, { me, at = 0, key }) {
  requireTurn(room, me)
  const t = room.table

  // Letting a final card stand is how somebody takes their place.
  if (t.pendingWin) {
    return goOutPatch(room, t.pendingWin, {
      at,
      key,
      table: { ...t, rank: null, phase: PHASE.PLAY },
    })
  }

  if (!t.rank) throw new BluffError('must-open', 'You are opening the rank — play at least one card.')

  const streak = (t.passStreak ?? 0) + 1
  const entry = { type: 'pass', uid: me, rank: t.rank, at }
  const active = activeOf(room).length

  // A rank ends on an unbroken run right round the table. Nobody wanted the
  // pile and nobody was caught, so it is swept off: those cards leave the
  // game face-down and the next rank starts on a clean table.
  if (streak >= active) {
    const swept = t.pileCount ?? 0
    const starter =
      t.lastSubmitter && !outOf(room).includes(t.lastSubmitter) ? t.lastSubmitter : me
    return {
      table: {
        ...t,
        rank: null,
        passStreak: 0,
        lastPlay: null,
        pileCount: 0,
        discarded: (t.discarded ?? 0) + swept,
        seat: seatOf(room, starter),
        phase: PHASE.PLAY,
      },
      pile: null,
      play: null,
      reveal: null,
      [`history/${key('h')}`]: entry,
      [`history/${key('h2')}`]: { type: 'rank-ended', rank: t.rank, starter, swept, at: at + 1 },
    }
  }

  // The claim stays on the table, and stays callable: passing says only that
  // you will not follow it, not that you believe it. `play` — the cards
  // behind the claim — is left sealed where it is, because a call that comes
  // three passes later still has to be able to turn them over.
  return {
    table: { ...t, passStreak: streak, seat: nextSeat(room), phase: PHASE.PLAY },
    reveal: null,
    [`history/${key('h')}`]: entry,
  }
}

// ---------------------------------------------------------------------------
// Challenging, in three steps
// ---------------------------------------------------------------------------

/**
 * Step one: say it out loud. This is what unseals `play` for everybody.
 *
 * Any player but the claimant may do this, on their turn or not. Two people
 * reaching for it at the same moment is settled by the transport, which sets
 * the phase with a compare-and-set and tells the slower one they were beaten.
 */
export function challengePatch(room, { me }) {
  if (room?.status !== 'playing') throw new BluffError('not-playing', 'The game is not running.')
  if ((room.table?.phase ?? PHASE.PLAY) !== PHASE.PLAY) {
    throw new BluffError('already-called', 'Somebody has already called it.')
  }
  if (room.table?.lastPlay?.uid === me) {
    throw new BluffError('not-your-own', 'You cannot challenge yourself.')
  }
  if (!canChallenge(asEngineState(room), me)) {
    throw new BluffError('nothing-to-call', 'There is no fresh play to challenge.')
  }
  return { 'table/phase': PHASE.REVEAL, 'table/challenger': me }
}

/**
 * Step two: compare the revealed cards with the claim.
 *
 * Every device can run this and reach the same answer, because by now the
 * cards are public. Whoever gets there first writes it; the rest are idempotent.
 */
export function resolvePatch(room, { playNode, at = 0, key }) {
  const t = room.table
  if (t.phase !== PHASE.REVEAL) throw new BluffError('not-revealing', 'Nothing is being challenged.')
  const challenger = t.challenger
  const cards = listOf(playNode?.cards)
  if (!playNode || !challenger) throw new BluffError('no-claim', 'The claim has gone.')

  const bluffing = cards.some((c) => c.rank !== playNode.rank)
  const collector = bluffing ? playNode.uid : challenger

  return {
    reveal: {
      accused: playNode.uid,
      challenger,
      rank: playNode.rank,
      cards,
      bluffing,
      collector,
      pileSize: t.pileCount ?? 0,
      at,
    },
    'table/collector': collector,
    'table/phase': PHASE.SETTLE,
    [`history/${key('h')}`]: {
      type: 'challenge',
      uid: challenger,
      accused: playNode.uid,
      rank: playNode.rank,
      count: cards.length,
      bluffing,
      collector,
      picked: t.pileCount ?? 0,
      at,
    },
  }
}

/**
 * Step three: the loser folds the pile into their hand.
 *
 * Only they can read it, and every card in it is about to be theirs, so this
 * is the one place the pile is legitimately visible to a person.
 */
export function collectPatch(room, { me, pileNode, at = 0 }) {
  const t = room.table
  if (t.phase !== PHASE.SETTLE) throw new BluffError('not-settling', 'Nothing to pick up.')
  if (t.collector !== me) throw new BluffError('not-collector', 'Those are not your cards to take.')

  const picked = listOf(pileNode)
  const hand = [...(room.hand ?? []), ...picked]
  const reveal = room.reveal ?? {}
  const accused = reveal.accused
  const bluffing = Boolean(reveal.bluffing)

  // An honest last card takes its place even though the challenger has just
  // been handed the pile for doubting it.
  const places = !bluffing && t.pendingWin && t.pendingWin === accused

  const settled = {
    ...t,
    rank: null,
    passStreak: 0,
    lastPlay: null,
    pendingWin: null,
    pileCount: 0,
    collector: null,
    challenger: null,
    phase: PHASE.PLAY,
    // Whoever was right opens the next rank.
    seat: seatOf(room, bluffing ? reveal.challenger : accused),
  }

  const patch = {
    [handPath(room, me)]: hand,
    [`players/${me}/cards`]: hand.length,
    pile: null,
    play: null,
    table: settled,
  }

  if (places) {
    // The pick-up and the place land in one write, so no device ever sees a
    // half-settled table.
    const out = goOutPatch(room, accused, { at, key: keyFor(at), table: settled })
    return { ...patch, ...out, [handPath(room, me)]: hand, [`players/${me}/cards`]: hand.length }
  }
  return patch
}

/** collectPatch has no key generator of its own; these only need to be unique. */
function keyFor(at) {
  let n = 0
  return (salt = '') => `c${at}-${n++}${salt}`
}

/** Bots keep their cards where the host can reach them; people do not. */
function handPath(room, uid) {
  return room?.players?.[uid]?.bot ? `botHands/${uid}` : `hands/${uid}`
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

/** A chat line, trimmed and capped. Null when there is nothing to say. */
export function chatMessage({ uid, name, text, at = 0 }) {
  const body = String(text ?? '').trim()
  if (!body) return null
  return { uid, name: String(name ?? '').slice(0, 14), text: body.slice(0, 200), at }
}
