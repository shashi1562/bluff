import { describe, expect, it } from 'vitest'
import { DeniedError, canRead, createMockServer, createMockTransport } from '../src/lib/mockTransport.js'
import { nextStep, runStep } from '../src/lib/onlineDriver.js'
import {
  PHASE,
  challengePatch,
  listOf,
  passPatch,
  playPatch,
  viewOf,
} from '../src/lib/onlineRoom.js'
import { decide } from '../src/lib/bots.js'

const seeded = (n = 1) => {
  let s = n
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
}

/**
 * A table of clients on one shared mock server, each with its own mirror —
 * the closest thing to four phones in a room that a test can have.
 */
function table({ humans = ['A', 'B', 'C', 'D'], bots = [], decks = 1, seed = 5 } = {}) {
  const server = createMockServer()
  const rng = seeded(seed)
  const io = {}
  const mirrors = {}

  humans.forEach((uid, i) => {
    io[uid] = createMockTransport(server, uid, { rng })
    io[uid].subscribe((m) => {
      mirrors[uid] = m
    })
    if (i === 0) io[uid].create(`P-${uid}`, { decks })
    else io[uid].join(io[humans[0]].code, `P-${uid}`)
  })

  bots.forEach((b, i) => io[humans[0]].addBot(`bot-${i + 1}`, `Bot${i + 1}`, b))

  const host = humans[0]
  const at = (uid) => mirrors[uid]

  async function settle(limit = 200) {
    // Every device looks at every snapshot and acts only when it is named.
    for (let i = 0; i < limit; i++) {
      let moved = false
      for (const uid of humans) {
        const step = nextStep(at(uid), uid)
        if (step) {
          await runStep(step, at(uid), uid, io[uid])
          moved = true
        }
      }
      if (!moved) return
    }
    throw new Error('the room never settled')
  }

  return { server, io, mirrors, host, at, settle, humans, decks }
}

describe('the room', () => {
  it('opens, fills and deals', () => {
    const t = table()
    expect(t.at('A').hostId).toBe('A')
    expect(Object.keys(t.at('D').players)).toHaveLength(4)
    expect(t.at('B').status).toBe('lobby')

    t.io.A.deal({ decks: 1 })
    expect(t.at('A').status).toBe('playing')
    for (const uid of t.humans) expect(t.at(uid).players[uid].cards).toBe(13)
  })

  it('seats the Ace of Spades first', () => {
    const t = table({ seed: 21 })
    t.io.A.deal({ decks: 1 })
    const opener = t.at('A').order[t.at('A').table.seat]
    const hand = t.io[opener].read(`hands/${opener}`)
    expect(listOf(hand).some((c) => c.rank === 'A' && c.suit === 'S')).toBe(true)
  })

  it('deals unevenly but fairly with three players', () => {
    const t = table({ humans: ['A', 'B', 'C'] })
    t.io.A.deal({ decks: 1 })
    const counts = t.at('A').order.map((u) => t.at('A').players[u].cards)
    expect(counts.reduce((a, b) => a + b)).toBe(52)
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1)
  })
})

describe('what a client may read', () => {
  it('gives a player their own hand and refuses everyone else’s', () => {
    const t = table()
    t.io.A.deal({ decks: 1 })

    expect(listOf(t.io.A.read('hands/A'))).toHaveLength(13)
    expect(() => t.io.A.read('hands/B')).toThrow(DeniedError)
    expect(() => t.io.B.read('hands/A')).toThrow(DeniedError)
    // Nor by reaching for the parent: read rules cascade down, not up.
    expect(() => t.io.A.read('hands')).toThrow(DeniedError)
    expect(() => t.io.A.read('')).toThrow(DeniedError)
  })

  it('never puts another hand in the snapshot a device receives', () => {
    const t = table()
    t.io.A.deal({ decks: 1 })
    const mine = t.at('A')
    const json = JSON.stringify(mine)

    expect(mine.hand).toHaveLength(13)
    for (const uid of ['B', 'C', 'D']) {
      for (const card of listOf(t.io[uid].read(`hands/${uid}`))) {
        expect(json).not.toContain(`"${card.id}"`)
      }
    }
  })

  it('seals the cards behind a claim until somebody calls it', () => {
    const t = table()
    t.io.A.deal({ decks: 1 })
    const opener = t.at('A').order[t.at('A').table.seat]
    const hand = listOf(t.io[opener].read(`hands/${opener}`))

    t.io[opener].update(
      playPatch(t.at(opener), {
        me: opener,
        cardIds: [hand[0].id],
        rank: 'K',
        at: 1,
        key: t.io[opener].key,
      }),
    )

    // Nobody — not even the player who put them down — can read them back.
    for (const uid of t.humans) expect(() => t.io[uid].read('play')).toThrow(DeniedError)

    const next = t.at('A').order[t.at('A').table.seat]
    t.io[next].update(challengePatch(t.at(next), { me: next }))
    // Declaring the challenge is what unseals them, for everybody at once.
    for (const uid of t.humans) expect(t.io[uid].read('play')).toBeTruthy()
  })

  it('lets only the named collector read the pile', () => {
    const t = table()
    t.io.A.deal({ decks: 1 })
    expect(() => t.io.A.read('pile')).toThrow(DeniedError)

    t.io.A.update({ 'table/collector': 'C' })
    expect(() => t.io.A.read('pile')).toThrow(DeniedError)
    expect(() => t.io.C.read('pile')).not.toThrow()
    expect(t.at('A').table.collector).toBe('C')
  })

  it('keeps bot hands from everyone but the host who has to play them', () => {
    const t = table({ humans: ['A', 'B'], bots: ['easy', 'easy'] })
    t.io.A.deal({ decks: 1 })
    expect(() => t.io.A.read('botHands')).not.toThrow() // A is host
    expect(() => t.io.B.read('botHands')).toThrow(DeniedError)
  })

  it('agrees with the published rules file', async () => {
    const { readFileSync } = await import('fs')
    const rules = JSON.parse(readFileSync('database.rules.json', 'utf8'))
    const node = rules.rules.bluffRooms.$code
    // The mock is only worth testing against if it mirrors the real thing.
    expect(node.hands.$uid['.read']).toContain('auth.uid == $uid')
    expect(node.pile['.read']).toContain("table/collector")
    expect(node.play['.read']).toContain("table/phase")
    expect(node.botHands['.read']).toContain('meta/hostId')
    for (const pub of ['meta', 'players', 'table', 'history', 'chat', 'reveal']) {
      expect(node[pub]['.read']).toBe('auth != null')
      expect(canRead({}, pub, 'anyone')).toBe(true)
    }
  })
})

describe('a challenge, end to end', () => {
  /** Drive to a position where `accused` has just claimed `rank` falsely. */
  function afterFalseClaim() {
    const t = table({ seed: 9 })
    t.io.A.deal({ decks: 1 })
    const accused = t.at('A').order[t.at('A').table.seat]
    const hand = listOf(t.io[accused].read(`hands/${accused}`))
    // Claim a rank we demonstrably do not hold in that card.
    const card = hand.find((c) => c.rank !== 'K') ?? hand[0]
    t.io[accused].update(
      playPatch(t.at(accused), {
        me: accused,
        cardIds: [card.id],
        rank: 'K',
        at: 1,
        key: t.io[accused].key,
      }),
    )
    const challenger = t.at('A').order[t.at('A').table.seat]
    return { t, accused, challenger, card }
  }

  it('catches a liar: they take the pile and the caller opens next', async () => {
    const { t, accused, challenger } = afterFalseClaim()
    const before = t.at(accused).players[accused].cards

    t.io[challenger].update(challengePatch(t.at(challenger), { me: challenger }))
    await t.settle()

    const r = t.at('A')
    expect(r.reveal.bluffing).toBe(true)
    expect(r.reveal.collector).toBe(accused)
    expect(r.players[accused].cards).toBe(before + 1) // the one-card pile
    expect(r.table.pileCount).toBe(0)
    expect(r.table.rank).toBe(null)
    expect(r.order[r.table.seat]).toBe(challenger)
    expect(r.table.phase).toBe(PHASE.PLAY)
  })

  it('punishes a wrong call: the caller takes the pile', async () => {
    const t = table({ seed: 33 })
    t.io.A.deal({ decks: 1 })
    const accused = t.at('A').order[t.at('A').table.seat]
    const hand = listOf(t.io[accused].read(`hands/${accused}`))
    const honest = hand[0]
    t.io[accused].update(
      playPatch(t.at(accused), {
        me: accused,
        cardIds: [honest.id],
        rank: honest.rank, // the truth
        at: 1,
        key: t.io[accused].key,
      }),
    )
    const challenger = t.at('A').order[t.at('A').table.seat]
    const before = t.at(challenger).players[challenger].cards

    t.io[challenger].update(challengePatch(t.at(challenger), { me: challenger }))
    await t.settle()

    const r = t.at('A')
    expect(r.reveal.bluffing).toBe(false)
    expect(r.players[challenger].cards).toBe(before + 1)
    expect(r.order[r.table.seat]).toBe(accused) // the accused opens next
  })

  it('only offers the call to the immediate next player', () => {
    const { t, accused, challenger } = afterFalseClaim()
    const others = t.humans.filter((u) => u !== challenger)
    expect(viewOf(t.at(challenger), challenger).legal).toContain('challenge')
    for (const uid of others) {
      expect(viewOf(t.at(uid), uid).legal).not.toContain('challenge')
      expect(() => challengePatch(t.at(uid), { me: uid })).toThrow()
    }
    expect(accused).not.toBe(challenger)
  })

  it('shuts the window as soon as the next player does something else', () => {
    const { t, challenger } = afterFalseClaim()
    t.io[challenger].update(
      passPatch(t.at(challenger), { me: challenger, at: 2, key: t.io[challenger].key }),
    )
    const after = t.at('A').order[t.at('A').table.seat]
    expect(viewOf(t.at(after), after).legal).not.toContain('challenge')
    expect(() => challengePatch(t.at(after), { me: after })).toThrow(/no fresh play/i)
  })

  it('finishes even when the challenger’s phone disappears', async () => {
    const { t, challenger } = afterFalseClaim()
    t.io[challenger].update(challengePatch(t.at(challenger), { me: challenger }))
    t.io.A.setOffline(challenger, false)
    // The host covers for them rather than leaving the table stuck mid-reveal.
    await t.settle()
    expect(t.at('A').table.phase).toBe(PHASE.PLAY)
    expect(t.at('A').reveal).toBeTruthy()
  })
})

describe('passing online', () => {
  it('ends the rank only after a full circuit, and leaves the pile alone', () => {
    const t = table({ seed: 4 })
    t.io.A.deal({ decks: 1 })
    const opener = t.at('A').order[t.at('A').table.seat]
    const hand = listOf(t.io[opener].read(`hands/${opener}`))
    t.io[opener].update(
      playPatch(t.at(opener), {
        me: opener,
        cardIds: [hand[0].id],
        rank: hand[0].rank,
        at: 1,
        key: t.io[opener].key,
      }),
    )
    const pile = t.at('A').table.pileCount
    expect(pile).toBe(1)

    for (let i = 0; i < 3; i++) {
      const who = t.at('A').order[t.at('A').table.seat]
      t.io[who].update(passPatch(t.at(who), { me: who, at: 2 + i, key: t.io[who].key }))
      expect(t.at('A').table.rank).not.toBe(null) // not yet
    }
    const last = t.at('A').order[t.at('A').table.seat]
    expect(last).toBe(opener)
    t.io[last].update(passPatch(t.at(last), { me: last, at: 9, key: t.io[last].key }))

    const r = t.at('A')
    expect(r.table.rank).toBe(null)
    expect(r.table.passStreak).toBe(0)
    expect(r.table.pileCount).toBe(pile) // nobody picked it up
    expect(r.order[r.table.seat]).toBe(opener) // last submitter opens
  })
})

describe('a full online game', () => {
  it('plays 1 human + 3 bots through to a winner without leaking a card', async () => {
    const t = table({ humans: ['A'], bots: ['medium', 'hard', 'easy'], seed: 12 })
    t.io.A.deal({ decks: 1 })

    for (let step = 0; step < 3000 && t.at('A').status === 'playing'; step++) {
      await t.settle()
      const r = t.at('A')
      if (r.status !== 'playing') break
      const turn = r.order[r.table.seat]
      if (turn !== 'A') continue

      const view = viewOf(r, 'A')
      if (!view.legal.length) continue
      const move = decide(view, { difficulty: 'medium' })
      if (!move) break
      if (move.type === 'play') {
        t.io.A.update(
          playPatch(r, { me: 'A', cardIds: move.cardIds, rank: move.rank, at: step, key: t.io.A.key }),
        )
      } else if (move.type === 'pass') {
        t.io.A.update(passPatch(r, { me: 'A', at: step, key: t.io.A.key }))
      } else {
        t.io.A.update(challengePatch(r, { me: 'A' }))
      }

      // The human's snapshot must never contain a bot's cards.
      const json = JSON.stringify(t.at('A'))
      for (const bot of r.order.filter((u) => u !== 'A')) {
        for (const card of listOf(t.io.A.read(`botHands/${bot}`))) {
          if (t.at('A').table.phase === 'play') expect(json).not.toContain(`"${card.id}"`)
        }
      }
    }

    const r = t.at('A')
    expect(r.status).toBe('done')
    expect(r.table.winner).toBeTruthy()
    expect(r.players[r.table.winner].cards).toBe(0)
  })

  it('keeps all 52 cards accounted for throughout', async () => {
    const t = table({ humans: ['A'], bots: ['hard', 'hard', 'medium'], seed: 77 })
    t.io.A.deal({ decks: 1 })
    const room = t.server.rooms[t.io.A.code]

    for (let step = 0; step < 2000 && t.at('A').status === 'playing'; step++) {
      await t.settle()
      const r = t.at('A')
      if (r.status !== 'playing') break

      const held = r.order.reduce((n, u) => n + r.players[u].cards, 0)
      expect(held + r.table.pileCount).toBe(52)
      // And the counts are not a story the table tells: the cards are there.
      const real =
        listOf(room.hands?.A).length +
        r.order.filter((u) => u !== 'A').reduce((n, u) => n + listOf(room.botHands?.[u]).length, 0)
      expect(real + listOf(room.pile).length).toBe(52)

      const turn = r.order[r.table.seat]
      if (turn !== 'A') continue
      const move = decide(viewOf(r, 'A'), { difficulty: 'hard' })
      if (!move) break
      if (move.type === 'play') {
        t.io.A.update(playPatch(r, { me: 'A', cardIds: move.cardIds, rank: move.rank, at: step, key: t.io.A.key }))
      } else if (move.type === 'pass') {
        t.io.A.update(passPatch(r, { me: 'A', at: step, key: t.io.A.key }))
      } else {
        t.io.A.update(challengePatch(r, { me: 'A' }))
      }
    }
    expect(t.at('A').status).toBe('done')
  })
})

describe('chat', () => {
  it('carries lines to every device in the room', () => {
    const t = table()
    t.io.B.sendChat('  anyone actually holding kings?  ', 'P-B')
    expect(t.at('A').chat).toHaveLength(1)
    expect(t.at('D').chat[0]).toMatchObject({ uid: 'B', text: 'anyone actually holding kings?' })
  })

  it('drops an empty line and caps a long one', () => {
    const t = table()
    t.io.A.sendChat('   ', 'P-A')
    expect(t.at('A').chat).toHaveLength(0)
    t.io.A.sendChat('x'.repeat(400), 'P-A')
    expect(t.at('A').chat[0].text).toHaveLength(200)
  })
})

describe('people coming and going', () => {
  it('hands the room on when the host leaves', () => {
    const t = table()
    t.io.A.leave()
    expect(t.at('B').hostId).toBe('B')
    expect(t.at('B').players.A.online).toBe(false)
  })

  it('lets a player rejoin a game in progress and find their hand', () => {
    const t = table()
    t.io.A.deal({ decks: 1 })
    const before = listOf(t.io.C.read('hands/C')).map((c) => c.id)

    t.io.C.destroy()
    const back = createMockTransport(t.server, 'C')
    back.join(t.io.A.code, 'P-C')
    expect(listOf(back.read('hands/C')).map((c) => c.id)).toEqual(before)
  })

  it('refuses a newcomer once the game has started', () => {
    const t = table()
    t.io.A.deal({ decks: 1 })
    const late = createMockTransport(t.server, 'Z')
    expect(() => late.join(t.io.A.code, 'Late')).toThrow(/already started/i)
  })
})
