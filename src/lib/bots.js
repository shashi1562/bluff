import { RANKS } from './cards.js'

/**
 * Bot players.
 *
 * A bot is handed exactly what a human client is handed — the output of
 * `publicView` — and nothing else. It cannot reach the real state, so it
 * cannot see another player's hand or the face-down pile even by accident.
 * `decide` takes a view and returns an action; that narrow signature is the
 * guarantee, and a test holds it to it.
 *
 * What a bot may legitimately reason about is its own hand plus what has been
 * said out loud, which is what a person at the table does.
 */

export const DIFFICULTIES = ['easy', 'medium', 'hard']

export const BOT_NAMES = [
  'Meloni', 'Tango', 'Biscuit', 'Pickle', 'Mango', 'Waffle', 'Nugget', 'Pepper',
]

/** How long a bot appears to think, so its move does not land instantly. */
export const BOT_DELAY_MS = { easy: 1400, medium: 1100, hard: 900 }

function pick(list, rng) {
  return list[Math.floor(rng() * list.length)]
}

function countsByRank(hand) {
  const out = {}
  for (const card of hand) out[card.rank] = (out[card.rank] ?? 0) + 1
  return out
}

/**
 * How many of the declared rank could still honestly be out there, given what
 * I am holding. If the claim needs more copies than that, somebody is lying —
 * and since only the latest play is on the table, it is them.
 *
 * This uses my own hand only. It is the same sum a person makes.
 */
export function impossibleClaim(view) {
  if (!view?.lastPlay) return false
  const mine = view.hand.filter((c) => c.rank === view.lastPlay.rank).length
  return view.lastPlay.count + mine > view.claimLimit
}

/**
 * Claims made during this rank, counting only what has been said since the
 * rank opened. If those claims plus my own holding exceed the deck, somebody
 * in the round has lied, though not necessarily the player in front of me.
 */
export function roundPressure(view) {
  if (!view?.rank) return 0
  const since = []
  for (let i = view.history.length - 1; i >= 0; i--) {
    const h = view.history[i]
    if (h.type === 'rank-ended' || h.type === 'challenge') break
    if (h.type === 'play') since.push(h)
  }
  const claimed = since.reduce((n, h) => n + h.count, 0)
  const mine = view.hand.filter((c) => c.rank === view.rank).length
  return Math.max(0, claimed + mine - view.claimLimit)
}

/** The rank this hand is fattest in — the natural one to open with. */
function bestOpening(hand) {
  const counts = countsByRank(hand)
  const ranks = Object.keys(counts)
  if (!ranks.length) return null
  ranks.sort((a, b) => counts[b] - counts[a] || RANKS.indexOf(a) - RANKS.indexOf(b))
  return ranks[0]
}

/** The cards I would least mind losing if the pile comes back to me. */
function junkCards(hand, rank, n) {
  const counts = countsByRank(hand)
  return [...hand]
    .filter((c) => c.rank !== rank)
    // Shed ranks I hold only one of; they are the hardest to ever play honestly.
    .sort((a, b) => counts[a.rank] - counts[b.rank] || RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))
    .slice(0, n)
}

/**
 * Should this bot call the last play?
 *
 * A claim that cannot be true is always called, at every difficulty — that is
 * arithmetic, not skill. Everything above it is nerve.
 */
function wantsChallenge(view, difficulty, rng) {
  if (!view.legal.includes('challenge')) return false

  // Certain bluffs are free points. Even the easy bot takes them.
  if (impossibleClaim(view)) return difficulty === 'easy' ? rng() < 0.75 : true

  const claim = view.lastPlay.count
  const theirCards = view.counts[view.lastPlay.uid] ?? 0
  // Letting somebody walk out on an unchallenged last card is the one
  // mistake that cannot be recovered from.
  const aboutToWin = view.pendingWin === view.lastPlay.uid

  if (difficulty === 'easy') {
    if (aboutToWin) return rng() < 0.5
    return rng() < 0.08
  }

  if (difficulty === 'medium') {
    if (aboutToWin) return rng() < 0.85
    let p = 0.12
    if (claim >= 3) p += 0.25 // big claims are usually greedy
    if (theirCards <= 2) p += 0.2
    if (roundPressure(view) > 0) p += 0.2
    // A fat pile makes a wrong call expensive.
    if (view.pileCount > 10) p -= 0.1
    return rng() < p
  }

  // hard
  if (aboutToWin) return true
  let p = 0.08
  if (claim >= 3) p += 0.3
  if (claim >= 2) p += 0.1
  if (theirCards <= 3) p += 0.25
  p += Math.min(0.3, roundPressure(view) * 0.15)
  // Late in a rank the honest cards are gone, so claims get thinner.
  if (view.passStreak >= 2) p += 0.15
  if (view.pileCount > 12) p -= 0.15
  return rng() < Math.max(0, Math.min(0.95, p))
}

/**
 * Choose a move.
 *
 * Returns an action object ready for `applyAction`, always one the engine
 * will accept: the bot only ever picks from `view.legal` and only ever names
 * cards out of its own hand.
 */
export function decide(view, { difficulty = 'medium', rng = Math.random } = {}) {
  if (!view || !view.legal?.length) return null
  const diff = DIFFICULTIES.includes(difficulty) ? difficulty : 'medium'

  // Somebody has offered to stop with two players left. Agreeing settles the
  // places by who holds least, so take the deal when we are the one holding
  // least and play on when we are not.
  if (view.legal.includes('accept-end')) {
    const mine = view.hand.length
    const theirs = Math.min(
      ...view.order
        .filter((uid) => uid !== view.me && !view.finished.includes(uid))
        .map((uid) => view.counts[uid] ?? 0),
    )
    if (mine < theirs) return { type: 'accept-end' }
    if (mine === theirs) return { type: rng() < 0.5 ? 'accept-end' : 'decline-end' }
    // Behind, but an easy bot cannot always be bothered to grind it out.
    if (diff === 'easy' && rng() < 0.4) return { type: 'accept-end' }
    return { type: 'decline-end' }
  }

  if (wantsChallenge(view, diff, rng)) return { type: 'challenge' }

  // A final card is on the table and we have decided not to call it.
  if (view.pendingWin) return { type: 'pass' }

  // Opening a fresh rank: we must play, so play the rank we hold most of.
  if (!view.rank) {
    const rank = bestOpening(view.hand)
    if (!rank) return { type: 'pass' }
    const honest = view.hand.filter((c) => c.rank === rank)
    // Holding back one copy keeps a card to follow with later; the hard bot
    // does it only when the round is young.
    const keepBack = diff === 'hard' && honest.length >= 3 && view.hand.length > 6 ? 1 : 0
    const take = honest.slice(0, Math.max(1, Math.min(honest.length - keepBack, view.claimLimit)))
    return { type: 'play', rank, cardIds: take.map((c) => c.id) }
  }

  const honest = view.hand.filter((c) => c.rank === view.rank).slice(0, view.claimLimit)
  const canPass = view.legal.includes('pass')

  if (honest.length) {
    // Sitting on the rank and passing is a real move, but a bot that never
    // sheds cards never wins, so it mostly plays them.
    const hold = diff === 'hard' && view.pileCount > 14 && honest.length === 1 && rng() < 0.35
    if (!hold) return { type: 'play', rank: view.rank, cardIds: honest.map((c) => c.id) }
    if (canPass) return { type: 'pass' }
  }

  // Nothing honest. Bluff, or sit it out.
  const bluffChance = {
    easy: 0.25,
    // Getting caught costs the whole pile, so the better bots bluff into a
    // small one and keep quiet once it has grown.
    medium: view.pileCount <= 6 ? 0.45 : 0.2,
    hard: view.pileCount <= 4 ? 0.6 : view.pileCount <= 10 ? 0.3 : 0.1,
  }[diff]

  // A bot that cannot pass is opening or answering, and must put something down.
  const mustAct = !canPass
  if (mustAct || rng() < bluffChance) {
    const size = diff === 'hard' && view.hand.length > 8 && rng() < 0.4 ? 2 : 1
    const fake = junkCards(view.hand, view.rank, Math.min(size, view.claimLimit, view.hand.length))
    if (fake.length) return { type: 'play', rank: view.rank, cardIds: fake.map((c) => c.id) }
  }

  return canPass ? { type: 'pass' } : null
}

/** A stable name and difficulty for a bot seat. */
export function botProfile(index, difficulty = 'medium') {
  return {
    uid: `bot-${index + 1}`,
    name: BOT_NAMES[index % BOT_NAMES.length],
    bot: true,
    difficulty,
  }
}
