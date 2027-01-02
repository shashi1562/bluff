import { describe, expect, it } from 'vitest'
import { DeniedError, canRead, createMockServer, createMockTransport } from '../src/lib/mockTransport.js'
import { isBenignRace, nextStep, runStep } from '../src/lib/onlineDriver.js'
import {
  PHASE,
  answerEndPatch,
  challengePatch,
  listOf,
  passPatch,
  playPatch,
  proposeEndPatch,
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

  it('offers the call to everyone but the player who claimed', () => {
    const { t, accused, challenger } = afterFalseClaim()
    for (const uid of t.humans.filter((u) => u !== accused)) {
      expect(viewOf(t.at(uid), uid).legal).toContain('challenge')
    }
    expect(viewOf(t.at(accused), accused).legal).not.toContain('challenge')
    expect(() => challengePatch(t.at(accused), { me: accused })).toThrow(/yourself/i)
    expect(accused).not.toBe(challenger)
  })

  it('gives the call to whoever claims it first', async () => {
    const { t, accused } = afterFalseClaim()
    const racers = t.humans.filter((u) => u !== accused)
    // Everybody reaches for it at once; the transport settles it.
    const results = racers.map((uid) => t.io[uid].claimChallenge(uid))
    expect(results.filter(Boolean)).toHaveLength(1)

    const winner = racers[results.indexOf(true)]
    expect(t.at('A').table.challenger).toBe(winner)
    await t.settle()
    expect(t.at('A').reveal.challenger).toBe(winner)
  })

  /**
   * A pass says you will not follow the claim, not that you believe it — so
   * the claim stays on the table and the cards behind it stay sealed where
   * they are, ready for a call that comes several passes later.
   */
  it('leaves the claim callable, and sealed, after somebody passes on it', async () => {
    const { t, accused, challenger } = afterFalseClaim()
    t.io[challenger].update(
      passPatch(t.at(challenger), { me: challenger, at: 2, key: t.io[challenger].key }),
    )
    const after = t.at('A').order[t.at('A').table.seat]
    expect(after).not.toBe(challenger)

    // Still callable by the player whose turn it now is...
    expect(viewOf(t.at(after), after).legal).toContain('challenge')
    // ...and by the one who already passed on it.
    expect(viewOf(t.at(challenger), challenger).legal).toContain('challenge')
    // The cards behind it are still nobody's to read while the claim stands.
    expect(() => t.io[after].read('play')).toThrow()

    t.io[after].update(challengePatch(t.at(after), { me: after }))
    await t.settle()
    expect(t.at('A').reveal.accused).toBe(accused)
    expect(t.at('A').reveal.bluffing).toBe(true)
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

describe('two devices doing the same work', () => {
  function afterCall() {
    const t = table({ seed: 9 })
    t.io.A.deal({ decks: 1 })
    const accused = t.at('A').order[t.at('A').table.seat]
    const hand = listOf(t.io[accused].read(`hands/${accused}`))
    t.io[accused].update(
      playPatch(t.at(accused), {
        me: accused,
        cardIds: [hand[0].id],
        rank: 'K',
        at: 1,
        key: t.io[accused].key,
      }),
    )
    const challenger = t.at('A').order[t.at('A').table.seat]
    t.io[challenger].update(challengePatch(t.at(challenger), { me: challenger }))
    return { t, challenger }
  }

  /**
   * The bug this guards against: a room sends a snapshot per child path it
   * touches, so one challenge produced several callbacks. Each decided
   * "resolve" and scheduled it; by the time the later ones ran, the work was
   * done and the room had moved on — and the patch built against the *new*
   * room threw, putting "Nothing is being challenged" on the player's screen
   * for a challenge that had resolved perfectly.
   */
  it('calls a stale resolve benign rather than an error', async () => {
    const { t, challenger } = afterCall()
    await runStep('resolve', t.at('A'), challenger, t.io[challenger])
    expect(t.at('A').reveal).toBeTruthy()

    // A step decided a moment ago, run against the room as it is now.
    let caught = null
    try {
      await runStep('resolve', t.at('A'), challenger, t.io[challenger])
    } catch (e) {
      caught = e
    }
    expect(caught?.code).toBe('not-revealing')
    expect(isBenignRace(caught)).toBe(true)
  })

  it('calls a stale pile pick-up benign rather than an error', async () => {
    const { t, challenger } = afterCall()
    await runStep('resolve', t.at('A'), challenger, t.io[challenger])

    const collector = t.at('A').table.collector
    await runStep('collect', t.at(collector), collector, t.io[collector])
    expect(t.at('A').table.pileCount).toBe(0)

    let caught = null
    try {
      await runStep('collect', t.at(collector), collector, t.io[collector])
    } catch (e) {
      caught = e
    }
    // Either the patch refuses it or the rules refuse the read, depending on
    // which landed first. Both are contention, and neither is the player's
    // problem.
    expect(['not-settling', 'PERMISSION_DENIED']).toContain(caught?.code)
    expect(isBenignRace(caught)).toBe(true)
  })

  it('stops asking for a step once the work is done', async () => {
    const { t, challenger } = afterCall()
    expect(nextStep(t.at(challenger), challenger)).toBe('resolve')
    await t.settle()
    // Everything that was owed has been done, so nobody is named any more.
    for (const uid of t.humans) expect(nextStep(t.at(uid), uid)).toBe(null)
  })

  it('does not dress a real fault up as contention', () => {
    expect(isBenignRace({ code: 'not-yours' })).toBe(false)
    expect(isBenignRace({ code: 'bad-rank' })).toBe(false)
    expect(isBenignRace(new Error('boom'))).toBe(false)
    expect(isBenignRace(null)).toBe(false)
  })
})

describe('passing online', () => {
  it('ends the rank after a full circuit and sweeps the pile away', () => {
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
    // Nobody wanted them and nobody was caught, so they leave the game.
    expect(r.table.pileCount).toBe(0)
    expect(r.table.discarded).toBe(pile)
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
    // Everyone but the last player got out, in the order they managed it.
    expect(listOf(r.table.finished)).toHaveLength(r.order.length - 1)
    expect(r.players[listOf(r.table.finished)[0]].cards).toBe(0)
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
      expect(held + r.table.pileCount + (r.table.discarded ?? 0)).toBe(52)
      // And the counts are not a story the table tells: the cards are there.
      const real =
        listOf(room.hands?.A).length +
        r.order.filter((u) => u !== 'A').reduce((n, u) => n + listOf(room.botHands?.[u]).length, 0)
      expect(real + listOf(room.pile).length + (r.table.discarded ?? 0)).toBe(52)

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

describe('places and ending early, online', () => {
  /** Drive a table to two players left, by hand. */
  function twoLeft() {
    const t = table({ seed: 6 })
    t.io.A.deal({ decks: 1 })
    // Park A and B in the stands with empty hands.
    t.io.A.update({
      'table/finished': ['A', 'B'],
      'table/seat': 2,
      'table/rank': '4',
      'table/lastSubmitter': 'C',
      'players/A/cards': 0,
      'players/B/cards': 0,
      'players/C/cards': 3,
      'players/D/cards': 5,
      'hands/A': null,
      'hands/B': null,
    })
    return t
  }

  it('gives a finished player nothing to do but watch', () => {
    const t = twoLeft()
    expect(viewOf(t.at('A'), 'A').spectating).toBe(true)
    expect(viewOf(t.at('A'), 'A').legal).toEqual([])
    expect(viewOf(t.at('C'), 'C').spectating).toBe(false)
    expect(() => passPatch(t.at('A'), { me: 'A', at: 1, key: t.io.A.key })).toThrow()
  })

  it('steps over finished players when the turn moves', () => {
    const t = twoLeft()
    const hand = listOf(t.io.C.read('hands/C'))
    t.io.C.update(
      playPatch(t.at('C'), { me: 'C', cardIds: [hand[0].id], at: 2, key: t.io.C.key }),
    )
    // A and B are out, so it goes straight to D.
    expect(t.at('C').order[t.at('C').table.seat]).toBe('D')
  })

  it('counts a pass run against the players still in', () => {
    const t = twoLeft()
    t.io.C.update(passPatch(t.at('C'), { me: 'C', at: 3, key: t.io.C.key }))
    expect(t.at('C').table.rank).toBe('4')
    t.io.D.update(passPatch(t.at('D'), { me: 'D', at: 4, key: t.io.D.key }))
    // Two active players, so two passes end the rank.
    expect(t.at('D').table.rank).toBe(null)
  })

  it('needs both players to agree before it stops', () => {
    const t = twoLeft()
    t.io.C.update(proposeEndPatch(t.at('C'), { me: 'C', at: 5, key: t.io.C.key }))
    expect(t.at('D').table.endVote).toMatchObject({ by: 'C' })
    expect(viewOf(t.at('D'), 'D').legal).toEqual(['accept-end', 'decline-end'])
    expect(viewOf(t.at('C'), 'C').legal).toEqual([])

    // Declining puts everyone back where they were.
    t.io.D.update(answerEndPatch(t.at('D'), { me: 'D', accept: false, at: 6, key: t.io.D.key }))
    expect(t.at('C').table.endVote).toBe(null)
    expect(t.at('C').status).toBe('playing')
  })

  it('ends on agreement, fewest cards taking the better place', () => {
    const t = twoLeft()
    t.io.C.update(proposeEndPatch(t.at('C'), { me: 'C', at: 5, key: t.io.C.key }))
    t.io.D.update(answerEndPatch(t.at('D'), { me: 'D', accept: true, at: 7, key: t.io.D.key }))

    const r = t.at('A')
    expect(r.status).toBe('done')
    // C held 3, D held 5, so C takes third and D comes last.
    expect(listOf(r.table.finished)).toEqual(['A', 'B', 'C'])
    expect(viewOf(r, 'A').lastPlayer).toBe('D')
  })

  it('refuses an answer from somebody it was not put to', () => {
    const t = twoLeft()
    t.io.C.update(proposeEndPatch(t.at('C'), { me: 'C', at: 5, key: t.io.C.key }))
    for (const uid of ['A', 'C']) {
      expect(() =>
        answerEndPatch(t.at(uid), { me: uid, accept: true, at: 8, key: t.io[uid].key }),
      ).toThrow(/not yours/i)
    }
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
