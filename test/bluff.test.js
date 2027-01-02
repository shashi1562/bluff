import { describe, expect, it } from 'vitest'
import {
  BluffError,
  activePlayers,
  answerEnd,
  applyAction,
  canChallenge,
  canProposeEnd,
  cardCounts,
  challenge,
  champion,
  claimLimit,
  createGame,
  lastPlayer,
  legalActions,
  pass,
  play,
  proposeEnd,
  publicView,
  standings,
} from '../src/lib/bluff.js'
import { buildDeck, countRank, deal, findStarter, maxCopies, shuffle } from '../src/lib/cards.js'

// A card whose identity we control, so a play can be made genuine or fake on
// purpose rather than by luck of the shuffle.
const c = (id, rank, suit = 'S') => ({ id, rank, suit })

function gameWith(over) {
  return {
    status: 'playing',
    decks: 1,
    order: ['A', 'B', 'C', 'D'],
    hands: { A: [], B: [], C: [], D: [] },
    pile: [],
    rank: null,
    seat: 0,
    lastPlay: null,
    passStreak: 0,
    lastSubmitter: null,
    pendingWin: null,
    reveal: null,
    finished: [],
    endVote: null,
    discarded: 0,
    history: [],
    ...over,
  }
}

const seeded = (n = 1) => {
  let s = n
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
}

// ---------------------------------------------------------------------------
// Deck, deal and starting player  (acceptance 1-4, 18)
// ---------------------------------------------------------------------------

describe('deck and deal', () => {
  it('builds 52 cards per deck with no jokers', () => {
    expect(buildDeck(1)).toHaveLength(52)
    expect(buildDeck(3)).toHaveLength(156)
    expect(buildDeck(2).some((x) => /joker/i.test(x.rank))).toBe(false)
  })

  it('gives every physical card a unique id across decks', () => {
    const d = buildDeck(3)
    expect(new Set(d.map((x) => x.id)).size).toBe(156)
    // ...while the same rank and suit still appears once per deck.
    expect(d.filter((x) => x.rank === 'A' && x.suit === 'S')).toHaveLength(3)
  })

  it('deals 52 cards to 3 players as 18/17/17', () => {
    const hands = deal(buildDeck(1), ['A', 'B', 'C'])
    expect([hands.A.length, hands.B.length, hands.C.length]).toEqual([18, 17, 17])
  })

  it('deals every card and never the same one twice', () => {
    const order = ['A', 'B', 'C', 'D', 'E']
    const hands = deal(shuffle(buildDeck(2), seeded(7)), order)
    const all = order.flatMap((u) => hands[u])
    expect(all).toHaveLength(104)
    expect(new Set(all.map((x) => x.id)).size).toBe(104)
  })

  it('seats the holder of the Ace of Spades first', () => {
    const g = createGame({ order: ['A', 'B', 'C', 'D'], decks: 1, rng: seeded(3) })
    const starter = g.order[g.seat]
    expect(g.hands[starter].some((x) => x.rank === 'A' && x.suit === 'S')).toBe(true)
  })

  it('with several decks picks the earliest seat holding one', () => {
    const hands = {
      A: [c('1AS', 'A')],
      B: [c('0AS', 'A')],
      C: [c('2AS', 'A')],
    }
    expect(findStarter(hands, ['A', 'B', 'C'])).toBe('A')
    expect(findStarter(hands, ['C', 'B', 'A'])).toBe('C')
  })

  it('refuses to start with fewer than three players', () => {
    expect(() => createGame({ order: ['A', 'B'] })).toThrow(BluffError)
    expect(() => createGame({ order: ['A', 'B'] })).toThrow(/at least 3/i)
  })

  it('caps a claim at four of a rank per deck', () => {
    expect(maxCopies(1)).toBe(4)
    expect(claimLimit(gameWith({ decks: 2 }))).toBe(8)
    expect(claimLimit(gameWith({ decks: 3 }))).toBe(12)
  })
})

// ---------------------------------------------------------------------------
// Playing and the declared rank  (acceptance 5, 6)
// ---------------------------------------------------------------------------

describe('playing cards', () => {
  it('the opening seat names any rank and it locks for the round', () => {
    let g = gameWith({ hands: { A: [c('a1', '3'), c('a2', '3')], B: [c('b1', '3')], C: [], D: [] } })
    g = play(g, { by: 'A', cardIds: ['a1', 'a2'], rank: '3' })
    expect(g.rank).toBe('3')
    expect(g.pile).toHaveLength(2)
    expect(g.hands.A).toHaveLength(0)
    expect(g.order[g.seat]).toBe('B')
  })

  it('a later seat cannot change the declared rank', () => {
    const g = gameWith({ rank: '3', seat: 1, hands: { B: [c('b1', '7')] } })
    expect(() => play(g, { by: 'B', cardIds: ['b1'], rank: '7' })).toThrow(/rank is 3/i)
  })

  it('takes a play that does not match the claim — that is the game', () => {
    let g = gameWith({ rank: '3', seat: 1, hands: { B: [c('b1', 'K', 'H')] } })
    g = play(g, { by: 'B', cardIds: ['b1'] })
    expect(g.lastPlay).toMatchObject({ uid: 'B', rank: '3', count: 1 })
    expect(g.pile[0].rank).toBe('K') // what was really put down
  })

  it('refuses cards the player does not hold', () => {
    const g = gameWith({ hands: { A: [c('a1', '3')] } })
    expect(() => play(g, { by: 'A', cardIds: ['ghost'], rank: '3' })).toThrow(/do not hold/i)
  })

  it('refuses a claim larger than the decks allow', () => {
    const hand = ['1', '2', '3', '4', '5'].map((n) => c(`a${n}`, '9'))
    const g = gameWith({ hands: { A: hand } })
    expect(() => play(g, { by: 'A', cardIds: hand.map((x) => x.id), rank: '9' })).toThrow(/only 4/i)
  })

  it('refuses an empty play and playing out of turn', () => {
    const g = gameWith({ hands: { A: [c('a1', '3')], B: [c('b1', '3')] } })
    expect(() => play(g, { by: 'A', cardIds: [], rank: '3' })).toThrow(/at least one card/i)
    expect(() => play(g, { by: 'B', cardIds: ['b1'], rank: '3' })).toThrow(/not your turn/i)
  })
})

// ---------------------------------------------------------------------------
// Challenge  (acceptance 5, 6, 7, 8)
// ---------------------------------------------------------------------------

describe('challenge', () => {
  // A claimed two 3s and put down a 3 and a 6.
  const bluffed = () =>
    gameWith({
      seat: 1,
      rank: '3',
      hands: { A: [c('a9', 'K')], B: [c('b1', '5')], C: [], D: [] },
      pile: [c('old', 'Q', 'D'), c('a1', '3'), c('a2', '6')],
      lastPlay: { uid: 'A', seat: 0, rank: '3', count: 2, cardIds: ['a1', 'a2'] },
      lastSubmitter: 'A',
    })

  it('catches a bluff: the liar takes the whole pile, the caller opens next', () => {
    const g = challenge(bluffed(), { by: 'B' })
    expect(g.reveal.bluffing).toBe(true)
    expect(g.reveal.cards.map((x) => x.rank)).toEqual(['3', '6'])
    expect(g.hands.A).toHaveLength(4) // own card + all three from the pile
    expect(g.pile).toHaveLength(0)
    expect(g.order[g.seat]).toBe('B')
    expect(g.rank).toBe(null)
    expect(g.passStreak).toBe(0)
  })

  it('reveals only the latest submission, never the buried cards', () => {
    const g = challenge(bluffed(), { by: 'B' })
    expect(g.reveal.cards).toHaveLength(2)
    expect(g.reveal.cards.some((x) => x.id === 'old')).toBe(false)
  })

  it('a wrong call costs the caller the pile and the accused opens next', () => {
    const honest = gameWith({
      seat: 1,
      rank: '3',
      hands: { A: [c('a9', 'K')], B: [c('b1', '5')], C: [], D: [] },
      pile: [c('old', 'Q', 'D'), c('a1', '3'), c('a2', '3', 'H')],
      lastPlay: { uid: 'A', seat: 0, rank: '3', count: 2, cardIds: ['a1', 'a2'] },
      lastSubmitter: 'A',
    })
    const g = challenge(honest, { by: 'B' })
    expect(g.reveal.bluffing).toBe(false)
    expect(g.hands.B).toHaveLength(4)
    expect(g.hands.A).toHaveLength(1)
    expect(g.order[g.seat]).toBe('A')
    expect(g.rank).toBe(null)
  })

  it('lets anyone at the table call it except the player who claimed', () => {
    const g = bluffed()
    expect(canChallenge(g, 'B')).toBe(true) // next player
    expect(canChallenge(g, 'C')).toBe(true) // and everyone else
    expect(canChallenge(g, 'D')).toBe(true)
    expect(canChallenge(g, 'A')).toBe(false) // A made the claim
    expect(() => challenge(g, { by: 'A' })).toThrow(/cannot challenge yourself/i)
  })

  it('offers the call without waiting for your turn', () => {
    const g = bluffed()
    expect(legalActions(g, 'D')).toEqual(['challenge'])
    const out = challenge(g, { by: 'D' })
    expect(out.reveal.challenger).toBe('D')
    expect(out.order[out.seat]).toBe('D') // D was right, so D opens
  })

  it('gives it to whoever gets there first and refuses the rest', () => {
    const g = bluffed()
    const first = challenge(g, { by: 'C' })
    expect(first.reveal.challenger).toBe('C')
    // The claim is gone, so the people who were a moment slower find nothing.
    expect(first.lastPlay).toBe(null)
    for (const late of ['B', 'D']) {
      expect(canChallenge(first, late)).toBe(false)
      expect(() => challenge(first, { by: late })).toThrow(/no fresh play/i)
    }
  })

  /**
   * Passing says you will not follow the claim, not that you believe it. If a
   * pass shut the window, only the player sitting immediately after the claim
   * would ever get to call one, and 'anyone may call' would mean nothing.
   */
  it('leaves the claim callable however many people pass on it', () => {
    let g = pass(bluffed(), { by: 'B' })
    expect(g.lastPlay.uid).toBe('A')
    expect(canChallenge(g, 'C')).toBe(true)
    expect(canChallenge(g, 'B')).toBe(true) // passing does not spend your call

    g = pass(g, { by: 'C' })
    expect(canChallenge(g, 'D')).toBe(true)
    expect(g.order[g.seat]).toBe('D') // D's turn has come round, and D can call
    expect(legalActions(g, 'D')).toContain('challenge')

    const out = challenge(g, { by: 'D' })
    expect(out.reveal.bluffing).toBe(true)
    expect(out.reveal.accused).toBe('A')
  })

  it('shuts the window on the next claim, which replaces it', () => {
    const withC = gameWith({
      seat: 1,
      rank: '3',
      hands: { A: [c('a9', 'K')], B: [c('b1', '5')], C: [c('c1', '3')], D: [] },
      pile: [c('a1', '3'), c('a2', '6')],
      lastPlay: { uid: 'A', seat: 0, rank: '3', count: 2, cardIds: ['a1', 'a2'] },
      lastSubmitter: 'A',
    })
    const played = play(pass(withC, { by: 'B' }), { by: 'C', cardIds: ['c1'], rank: '3' })
    // A's claim is gone — the only thing callable now is C's.
    expect(played.lastPlay.uid).toBe('C')
    expect(canChallenge(played, 'B')).toBe(true)
    expect(canChallenge(played, 'C')).toBe(false)
  })

  it('shuts the window when the rank ends and the pile is swept', () => {
    let g = bluffed()
    for (const uid of ['B', 'C', 'D', 'A']) g = pass(g, { by: uid })
    // Everyone passed in an unbroken run, so the cards left the game.
    expect(g.pile).toHaveLength(0)
    expect(g.lastPlay).toBe(null)
    expect(canChallenge(g, 'B')).toBe(false)
    expect(() => challenge(g, { by: 'B' })).toThrow(/no fresh play/i)
  })

  it('a resolved play cannot be challenged twice', () => {
    const once = challenge(bluffed(), { by: 'B' })
    expect(() => challenge(once, { by: 'B' })).toThrow(/no fresh play/i)
  })
})

// ---------------------------------------------------------------------------
// Consecutive passing  (acceptance 9-13, 16)
// ---------------------------------------------------------------------------

describe('consecutive passing', () => {
  const running = () =>
    gameWith({
      seat: 1,
      rank: '3',
      hands: {
        A: [c('a9', 'K')],
        B: [c('b1', '3')],
        C: [c('c1', '7')],
        D: [c('d1', '2'), c('d2', '8', 'H')],
      },
      pile: [c('p1', '3'), c('p2', '9')],
      lastPlay: { uid: 'A', seat: 0, rank: '3', count: 2, cardIds: ['p1', 'p2'] },
      lastSubmitter: 'A',
    })

  it('lets a player pass while holding the declared rank', () => {
    const g = pass(running(), { by: 'B' })
    expect(countRank(g.hands.B, '3')).toBe(1) // still holding one
    expect(g.passStreak).toBe(1)
    expect(g.rank).toBe('3')
  })

  it('three passes in a four-player game do not end the rank', () => {
    let g = running()
    g = pass(g, { by: 'B' })
    g = pass(g, { by: 'C' })
    g = pass(g, { by: 'D' })
    expect(g.passStreak).toBe(3)
    expect(g.rank).toBe('3')
    expect(g.order[g.seat]).toBe('A')
  })

  it('a fourth pass ends the rank and hands it to the last submitter', () => {
    let g = running()
    for (const u of ['B', 'C', 'D', 'A']) g = pass(g, { by: u })
    expect(g.passStreak).toBe(0)
    expect(g.rank).toBe(null)
    expect(g.order[g.seat]).toBe('A') // A submitted last, so A opens
  })

  it('sweeps the pile off the table when a rank dies of passes', () => {
    let g = running()
    const before = g.pile.length
    for (const u of ['B', 'C', 'D', 'A']) g = pass(g, { by: u })
    // Nobody wanted them and nobody was caught, so they leave the game.
    expect(g.pile).toHaveLength(0)
    expect(g.discarded).toBe(before)
    expect(g.hands.A).toHaveLength(1) // and nobody picked anything up
    expect(g.reveal).toBe(null)
    expect(g.history.at(-1)).toMatchObject({ type: 'rank-ended', swept: before })
  })

  it('a submission resets the counter', () => {
    let g = running()
    g = pass(g, { by: 'B' })
    g = pass(g, { by: 'C' })
    expect(g.passStreak).toBe(2)
    g = play(g, { by: 'D', cardIds: ['d1'] })
    expect(g.passStreak).toBe(0)
    expect(g.lastSubmitter).toBe('D')
    // ...and the run has to start over from nothing.
    g = pass(g, { by: 'A' })
    expect(g.passStreak).toBe(1)
  })

  it('the opening seat must play rather than pass', () => {
    const g = gameWith({ hands: { A: [c('a1', '3')] } })
    expect(() => pass(g, { by: 'A' })).toThrow(/opening the rank/i)
    expect(legalActions(g, 'A')).toEqual(['play'])
  })
})

// ---------------------------------------------------------------------------
// Winning  (acceptance 17)
// ---------------------------------------------------------------------------

describe('the final card', () => {
  const lastCard = () => {
    const g = gameWith({
      rank: '3',
      hands: { A: [c('a1', '3')], B: [c('b1', '9')], C: [c('c1', '4')], D: [c('d1', '5')] },
      pile: [c('p1', 'K')],
      lastSubmitter: 'D',
    })
    return play(g, { by: 'A', cardIds: ['a1'] })
  }

  it('does not hand out a place the moment the hand empties', () => {
    const g = lastCard()
    expect(champion(g)).toBe(null)
    expect(g.finished).toEqual([])
    expect(g.pendingWin).toBe('A')
    expect(g.status).toBe('playing')
  })

  it('offers the next player only a challenge or a pass', () => {
    expect(legalActions(lastCard(), 'B').sort()).toEqual(['challenge', 'pass'])
    expect(() => play(lastCard(), { by: 'B', cardIds: ['b1'] })).toThrow(/challenge it or pass/i)
  })

  it('an unchallenged final card takes first place, and the game goes on', () => {
    const g = pass(lastCard(), { by: 'B' })
    expect(g.finished).toEqual(['A'])
    expect(champion(g)).toBe('A')
    // Three players still hold cards, so there is a second place to play for.
    expect(g.status).toBe('playing')
    expect(activePlayers(g)).toEqual(['B', 'C', 'D'])
    expect(g.order[g.seat]).toBe('B')
  })

  it('a genuine final card still places when challenged, and the caller pays', () => {
    const g = challenge(lastCard(), { by: 'B' })
    expect(g.finished).toEqual(['A'])
    expect(g.status).toBe('playing')
    expect(g.hands.B).toHaveLength(3) // own card plus the two-card pile
    expect(g.hands.A).toHaveLength(0)
  })

  it('a bluffed final card is caught and the game carries on', () => {
    let g = gameWith({
      rank: '3',
      hands: { A: [c('a1', 'Q', 'H')], B: [c('b1', '9')], C: [c('c1', '4')], D: [c('d1', '5')] },
      pile: [c('p1', 'K')],
      lastSubmitter: 'D',
    })
    g = play(g, { by: 'A', cardIds: ['a1'] })
    expect(g.pendingWin).toBe('A')
    g = challenge(g, { by: 'B' })
    expect(champion(g)).toBe(null)
    expect(g.finished).toEqual([])
    expect(g.status).toBe('playing')
    expect(g.pendingWin).toBe(null)
    expect(g.hands.A).toHaveLength(2) // picked the pile back up
    expect(g.order[g.seat]).toBe('B')
  })

  it('ranks the table by place earned, then by who holds least', () => {
    const g = pass(lastCard(), { by: 'B' })
    const table = standings(g)
    expect(table[0]).toMatchObject({ uid: 'A', place: 1, winner: true, out: true })
    expect(table.map((p) => p.uid)).toEqual(['A', 'B', 'C', 'D'])
  })
})

// ---------------------------------------------------------------------------
// Places, spectating and ending early
// ---------------------------------------------------------------------------

describe('playing on for the lower places', () => {
  /** A, then B, have gone out; C and D are still in it. */
  const twoLeft = () =>
    gameWith({
      rank: '4',
      seat: 2,
      finished: ['A', 'B'],
      hands: { A: [], B: [], C: [c('c1', '4'), c('c2', '9')], D: [c('d1', '4')] },
      lastSubmitter: 'C',
    })

  it('skips players who have finished when the turn moves', () => {
    const g = gameWith({
      rank: '4',
      seat: 0,
      finished: ['B'],
      hands: { A: [c('a1', '4'), c('a2', '7')], B: [], C: [c('c1', '4')], D: [c('d1', '4')] },
      lastSubmitter: 'D',
    })
    const after = play(g, { by: 'A', cardIds: ['a1'] })
    expect(after.order[after.seat]).toBe('C') // B is out, so B is stepped over
  })

  it('gives a finished player nothing to do but watch', () => {
    const g = twoLeft()
    expect(legalActions(g, 'A')).toEqual([])
    expect(canChallenge(g, 'A')).toBe(false)
    expect(publicView(g, 'A').spectating).toBe(true)
    expect(publicView(g, 'C').spectating).toBe(false)
    expect(() => pass(g, { by: 'A' })).toThrow(/watching now/i)
  })

  it('counts a pass run against the players still in the game', () => {
    // Two left, so two passes in a row end the rank — not four.
    let g = twoLeft()
    g = { ...g, pile: [c('p1', '4')], lastPlay: null }
    g = pass(g, { by: 'C' })
    expect(g.rank).toBe('4')
    g = pass(g, { by: 'D' })
    expect(g.rank).toBe(null)
    expect(g.pile).toHaveLength(0)
    expect(g.discarded).toBe(1)
  })

  it('ends the game when only one player is left holding cards', () => {
    let g = twoLeft()
    g = { ...g, hands: { ...g.hands, C: [c('c1', '4')] } }
    g = play(g, { by: 'C', cardIds: ['c1'] })
    expect(g.pendingWin).toBe('C')
    g = pass(g, { by: 'D' })
    expect(g.status).toBe('finished')
    expect(g.finished).toEqual(['A', 'B', 'C'])
    expect(lastPlayer(g)).toBe('D')
    expect(standings(g).at(-1)).toMatchObject({ uid: 'D', place: 4 })
  })
})

describe('agreeing to stop early', () => {
  const twoLeft = () =>
    gameWith({
      rank: '4',
      seat: 2,
      finished: ['A', 'B'],
      hands: { A: [], B: [], C: [c('c1', '4')], D: [c('d1', '4'), c('d2', '9')] },
      lastSubmitter: 'C',
    })

  it('is offered only when exactly two are left', () => {
    expect(canProposeEnd(twoLeft(), 'C')).toBe(true)
    expect(canProposeEnd(twoLeft(), 'A')).toBe(false) // already out
    const three = gameWith({
      finished: ['A'],
      hands: { A: [], B: [c('b1', '2')], C: [c('c1', '3')], D: [c('d1', '4')] },
    })
    expect(canProposeEnd(three, 'B')).toBe(false)
  })

  it('stops everything until the other player answers', () => {
    const g = proposeEnd(twoLeft(), { by: 'C' })
    expect(g.endVote).toMatchObject({ by: 'C' })
    expect(legalActions(g, 'D')).toEqual(['accept-end', 'decline-end'])
    expect(legalActions(g, 'C')).toEqual([]) // you cannot answer your own
    expect(() => play(g, { by: 'C', cardIds: ['c1'] })).toThrow(/offer to end/i)
  })

  it('ends it on agreement, fewest cards taking the better place', () => {
    const g = answerEnd(proposeEnd(twoLeft(), { by: 'C' }), { by: 'D', accept: true })
    expect(g.status).toBe('finished')
    // C holds one, D holds two, so C takes third and D comes last.
    expect(g.finished).toEqual(['A', 'B', 'C'])
    expect(standings(g).map((p) => p.uid)).toEqual(['A', 'B', 'C', 'D'])
  })

  it('carries on when the other player says no', () => {
    const g = answerEnd(proposeEnd(twoLeft(), { by: 'C' }), { by: 'D', accept: false })
    expect(g.endVote).toBe(null)
    expect(g.status).toBe('playing')
    expect(legalActions(g, 'C')).toContain('play')
  })

  it('refuses an answer from somebody it was not put to', () => {
    const g = proposeEnd(twoLeft(), { by: 'C' })
    expect(() => answerEnd(g, { by: 'A', accept: true })).toThrow(/not yours/i)
    expect(() => answerEnd(g, { by: 'C', accept: true })).toThrow(/not yours/i)
  })
})

// ---------------------------------------------------------------------------
// Turn ownership and illegal moves  (acceptance 14, 15)
// ---------------------------------------------------------------------------

describe('turn ownership', () => {
  it('moves strictly round the table', () => {
    let g = gameWith({
      rank: '5',
      hands: {
        A: [c('a1', '5'), c('a2', '5', 'H')],
        B: [c('b1', '5'), c('b2', '5', 'H')],
        C: [c('c1', '5'), c('c2', '5', 'H')],
        D: [c('d1', '5'), c('d2', '5', 'H')],
      },
      lastSubmitter: 'D',
    })
    const seen = []
    for (const u of ['A', 'B', 'C', 'D']) {
      seen.push(g.order[g.seat])
      g = play(g, { by: u, cardIds: [`${u.toLowerCase()}1`] })
    }
    expect(seen).toEqual(['A', 'B', 'C', 'D'])
  })

  it('refuses every action once the game is finished', () => {
    const done = gameWith({ status: 'finished', winner: 'A' })
    expect(() => play(done, { by: 'A', cardIds: ['x'], rank: '3' })).toThrow(/not running/i)
    expect(() => pass(done, { by: 'A' })).toThrow(/not running/i)
    expect(() => challenge(done, { by: 'A' })).toThrow(/not running/i)
    expect(legalActions(done, 'A')).toEqual([])
  })

  it('rejects an unknown action', () => {
    expect(() => applyAction(gameWith({}), { type: 'fold', by: 'A' })).toThrow(/unknown action/i)
  })
})

// ---------------------------------------------------------------------------
// Hidden information  (acceptance 20)
// ---------------------------------------------------------------------------

describe('hidden information', () => {
  it('never hands one player another hand or the pile', () => {
    const g = createGame({ order: ['A', 'B', 'C', 'D'], decks: 1, rng: seeded(11) })
    const view = publicView(g, 'A')
    const json = JSON.stringify(view)

    expect(view.hand).toHaveLength(13)
    expect(view.counts).toEqual({ A: 13, B: 13, C: 13, D: 13 })
    expect(view.pileCount).toBe(0)
    expect(view).not.toHaveProperty('hands')
    expect(view).not.toHaveProperty('pile')

    // No card id belonging to anybody else appears anywhere in the payload.
    for (const uid of ['B', 'C', 'D']) {
      for (const card of g.hands[uid]) expect(json).not.toContain(`"${card.id}"`)
    }
  })

  it('shows the pile as a count, and only the revealed cards as cards', () => {
    const g = gameWith({
      seat: 1,
      rank: '3',
      hands: { A: [], B: [c('b1', '5')], C: [], D: [] },
      pile: [c('secret', 'Q', 'D'), c('a1', '3'), c('a2', '6')],
      lastPlay: { uid: 'A', seat: 0, rank: '3', count: 2, cardIds: ['a1', 'a2'] },
      lastSubmitter: 'A',
    })
    const before = publicView(g, 'B')
    expect(before.pileCount).toBe(3)
    expect(JSON.stringify(before)).not.toContain('secret')

    const after = publicView(challenge(g, { by: 'B' }), 'C')
    expect(after.reveal.cards.map((x) => x.id)).toEqual(['a1', 'a2'])
    // The buried card went into A's hand; C is told a count, not a card.
    expect(after.counts.A).toBe(3)
    expect(after.hand).toEqual([])
  })

  it('tells each player only their own legal moves', () => {
    const g = gameWith({
      seat: 1,
      rank: '3',
      hands: { A: [], B: [c('b1', '5')], C: [c('c1', '3')], D: [] },
      pile: [c('a1', '3')],
      lastPlay: { uid: 'A', seat: 0, rank: '3', count: 1, cardIds: ['a1'] },
      lastSubmitter: 'A',
    })
    expect(publicView(g, 'B').legal.sort()).toEqual(['challenge', 'pass', 'play'])
    // C is not on turn, so the only thing open to them is calling the bluff.
    expect(publicView(g, 'C').legal).toEqual(['challenge'])
    expect(publicView(g, 'A').legal).toEqual([]) // A made the claim
  })
})

// ---------------------------------------------------------------------------
// Full games  (acceptance 1-4)
// ---------------------------------------------------------------------------

describe('a whole game', () => {
  // Plays honestly when it can, otherwise passes; never challenges. That is
  // enough to drive the engine to a natural finish from a real deal.
  function honestRun(playerCount, decks, seed) {
    const order = Array.from({ length: playerCount }, (_, i) => String.fromCharCode(65 + i))
    let g = createGame({ order, decks, rng: seeded(seed) })
    const total = 52 * decks

    for (let step = 0; step < 4000 && g.status === 'playing'; step++) {
      const me = g.order[g.seat]
      const hand = g.hands[me]

      if (g.endVote) {
        g = answerEnd(g, { by: g.order.find((u) => u !== g.endVote.by), accept: false })
        continue
      }
      if (g.pendingWin) {
        g = pass(g, { by: me })
        continue
      }
      if (!g.rank) {
        // Open with whatever rank we hold most of.
        const best = hand.reduce((acc, card) => {
          acc[card.rank] = (acc[card.rank] ?? 0) + 1
          return acc
        }, {})
        const rank = Object.keys(best).sort((a, b) => best[b] - best[a])[0]
        const ids = hand.filter((x) => x.rank === rank).slice(0, claimLimit(g)).map((x) => x.id)
        g = play(g, { by: me, cardIds: ids, rank })
        continue
      }
      const honest = hand.filter((x) => x.rank === g.rank).slice(0, claimLimit(g))
      g = honest.length
        ? play(g, { by: me, cardIds: honest.map((x) => x.id) })
        : pass(g, { by: me })

      // Cards never multiply. They do leave, but only by being swept off a
      // dead rank, and that count is kept.
      const held = Object.values(g.hands).reduce((n, h) => n + h.length, 0)
      expect(held + g.pile.length + (g.discarded ?? 0)).toBe(total)
    }
    return g
  }

  it('four players, one deck, plays out every place', () => {
    const g = honestRun(4, 1, 5)
    expect(g.status).toBe('finished')
    // Three got out; the fourth is left holding the lot.
    expect(g.finished).toHaveLength(3)
    expect(activePlayers(g)).toHaveLength(1)
    expect(g.hands[champion(g)]).toHaveLength(0)
    expect(lastPlayer(g)).toBe(activePlayers(g)[0])
    expect(new Set(g.finished).size).toBe(3)
  })

  it('three players, one deck, plays out every place', () => {
    const g = honestRun(3, 1, 23)
    expect(g.status).toBe('finished')
    expect(g.finished).toHaveLength(2)
    expect(g.hands[champion(g)]).toHaveLength(0)
  })

  it('four players, two decks, plays out every place', () => {
    const g = honestRun(4, 2, 41)
    expect(g.status).toBe('finished')
    expect(cardCounts(g)[champion(g)]).toBe(0)
    expect(activePlayers(g)).toHaveLength(1)
  })

  it('conserves every card through bluffs, challenges and pick-ups', () => {
    let g = createGame({ order: ['A', 'B', 'C'], decks: 1, rng: seeded(99) })
    const ids = new Set(Object.values(g.hands).flat().map((x) => x.id))
    expect(ids.size).toBe(52)

    // A opens, B calls it, whoever is wrong picks the lot up.
    const me = g.order[g.seat]
    const card = g.hands[me][0]
    g = play(g, { by: me, cardIds: [card.id], rank: card.rank === 'K' ? 'Q' : 'K' })
    g = challenge(g, { by: g.order[g.seat] })

    const after = new Set([...Object.values(g.hands).flat(), ...g.pile].map((x) => x.id))
    expect(after).toEqual(ids)
    expect(g.discarded ?? 0).toBe(0) // nothing was swept in this one
  })
})
