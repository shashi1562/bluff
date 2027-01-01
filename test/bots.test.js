import { describe, expect, it } from 'vitest'
import { DIFFICULTIES, decide, impossibleClaim } from '../src/lib/bots.js'
import { activePlayers, applyAction, champion, createGame, publicView } from '../src/lib/bluff.js'

const seeded = (n = 1) => {
  let s = n
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
}

/**
 * Play a whole game with every seat driven by a bot. The bots only ever see
 * `publicView`, which is the same thing a browser gets.
 */
function botGame({ players = 4, decks = 1, seed = 1, difficulty = 'medium' } = {}) {
  const order = Array.from({ length: players }, (_, i) => String.fromCharCode(65 + i))
  const rng = seeded(seed)
  let g = createGame({ order, decks, rng })
  const total = 52 * decks
  let steps = 0

  while (g.status === 'playing' && steps < 6000) {
    const me = g.order[g.seat]
    const view = publicView(g, me)
    const action = decide(view, { difficulty, rng })
    expect(action, `bot ${me} had no move`).toBeTruthy()
    expect(view.legal).toContain(action.type)

    // Whatever it names must be a card it actually holds.
    if (action.type === 'play') {
      const mine = new Set(view.hand.map((x) => x.id))
      for (const id of action.cardIds) expect(mine.has(id)).toBe(true)
    }

    g = applyAction(g, { ...action, by: me })

    const held = Object.values(g.hands).reduce((n, h) => n + h.length, 0)
    expect(held + g.pile.length + (g.discarded ?? 0)).toBe(total)
    steps++
  }
  return { game: g, steps }
}

describe('bots play a legal game', () => {
  for (const difficulty of DIFFICULTIES) {
    it(`${difficulty} bots finish a four-player, one-deck game`, () => {
      const { game } = botGame({ players: 4, decks: 1, seed: 17, difficulty })
      expect(game.status).toBe('finished')
      // Everyone but the last player got out, in order.
      expect(game.finished).toHaveLength(3)
      expect(activePlayers(game)).toHaveLength(1)
      expect(game.hands[champion(game)]).toHaveLength(0)
    })
  }

  it('finishes three-player and two-deck games', () => {
    expect(botGame({ players: 3, seed: 5 }).game.status).toBe('finished')
    expect(botGame({ players: 4, decks: 2, seed: 9 }).game.status).toBe('finished')
    expect(botGame({ players: 6, decks: 2, seed: 31 }).game.status).toBe('finished')
  })

  it('never makes an illegal move across many different deals', () => {
    // The assertions live inside botGame; this is the volume that makes them
    // mean something.
    for (let seed = 1; seed <= 40; seed++) {
      const difficulty = DIFFICULTIES[seed % 3]
      const { game } = botGame({ players: 3 + (seed % 4), seed, difficulty })
      expect(game.status).toBe('finished')
    }
  })

  it('a mixed table of difficulties still reaches a winner', () => {
    const order = ['A', 'B', 'C', 'D']
    const skill = { A: 'easy', B: 'medium', C: 'hard', D: 'easy' }
    const rng = seeded(77)
    let g = createGame({ order, decks: 1, rng })
    for (let i = 0; i < 4000 && g.status === 'playing'; i++) {
      const me = g.order[g.seat]
      const action = decide(publicView(g, me), { difficulty: skill[me], rng })
      g = applyAction(g, { ...action, by: me })
    }
    expect(g.status).toBe('finished')
  })
})

describe('bots cannot cheat', () => {
  it('decides from the public view alone', () => {
    const g = createGame({ order: ['A', 'B', 'C'], decks: 1, rng: seeded(3) })
    const view = publicView(g, g.order[g.seat])

    // The view carries no other hand and no pile, so there is nothing to peek
    // at: if `decide` needed hidden state it could not return a move at all.
    expect(view).not.toHaveProperty('hands')
    expect(view).not.toHaveProperty('pile')
    expect(decide(view, { rng: seeded(1) })).toBeTruthy()
  })

  it('is unchanged by what the other players are holding', () => {
    const g = createGame({ order: ['A', 'B', 'C'], decks: 1, rng: seeded(12) })
    const me = g.order[g.seat]
    const mine = decide(publicView(g, me), { difficulty: 'hard', rng: seeded(4) })

    // Swap two other players' hands around entirely. The bot's own hand and
    // every public number is untouched, so its move must not move either.
    const swapped = { ...g, hands: { ...g.hands } }
    const others = g.order.filter((u) => u !== me)
    ;[swapped.hands[others[0]], swapped.hands[others[1]]] = [
      g.hands[others[1]],
      g.hands[others[0]],
    ]
    const after = decide(publicView(swapped, me), { difficulty: 'hard', rng: seeded(4) })
    expect(after).toEqual(mine)
  })
})

describe('reading a claim', () => {
  const view = (over) => ({
    rank: '7',
    hand: [],
    counts: {},
    claimLimit: 4,
    pileCount: 2,
    passStreak: 0,
    pendingWin: null,
    history: [],
    legal: ['play', 'challenge', 'pass'],
    ...over,
  })

  it('spots a claim that cannot be true', () => {
    // Four 7s exist; I hold three, so a claim of two is impossible.
    const v = view({
      hand: [
        { id: 'x1', rank: '7' },
        { id: 'x2', rank: '7' },
        { id: 'x3', rank: '7' },
      ],
      lastPlay: { uid: 'B', rank: '7', count: 2 },
    })
    expect(impossibleClaim(v)).toBe(true)
    // Every difficulty calls an impossible claim; the easy one nearly always.
    for (const difficulty of ['medium', 'hard']) {
      expect(decide(v, { difficulty, rng: () => 0.99 }).type).toBe('challenge')
    }
  })

  it('leaves a possible claim alone when it is feeling cautious', () => {
    const v = view({
      hand: [{ id: 'x1', rank: '7' }],
      lastPlay: { uid: 'B', rank: '7', count: 1 },
      counts: { B: 9 },
      pileCount: 16,
    })
    expect(impossibleClaim(v)).toBe(false)
    expect(decide(v, { difficulty: 'hard', rng: () => 0.99 }).type).not.toBe('challenge')
  })

  it('always calls a last card it cannot verify, at hard', () => {
    const v = view({
      hand: [{ id: 'x1', rank: '2' }],
      lastPlay: { uid: 'B', rank: '7', count: 1 },
      pendingWin: 'B',
      counts: { B: 0 },
      legal: ['challenge', 'pass'],
    })
    expect(decide(v, { difficulty: 'hard', rng: () => 0.99 }).type).toBe('challenge')
  })

  it('plays honest cards when it holds the rank', () => {
    const v = view({
      hand: [
        { id: 'x1', rank: '7' },
        { id: 'x2', rank: 'K' },
      ],
      lastPlay: null,
      legal: ['play', 'pass'],
    })
    const move = decide(v, { difficulty: 'medium', rng: () => 0.5 })
    expect(move).toMatchObject({ type: 'play', rank: '7' })
    expect(move.cardIds).toEqual(['x1'])
  })

  it('must put something down when passing is not allowed', () => {
    const v = view({
      rank: null,
      hand: [{ id: 'x1', rank: 'Q' }],
      lastPlay: null,
      legal: ['play'],
    })
    expect(decide(v, { rng: () => 0.5 })).toMatchObject({ type: 'play', cardIds: ['x1'] })
  })
})
