import {
  PHASE,
  answerEndPatch,
  collectPatch,
  listOf,
  playPatch,
  resolvePatch,
  viewOf,
} from './onlineRoom.js'
import { decide } from './bots.js'
import { passPatch } from './onlineRoom.js'

/**
 * The follow-up work a room needs between player moves.
 *
 * A move does not always finish in one write. A challenge needs the cards
 * unsealed, then compared, then picked up, and each of those steps can only be
 * done by a particular device — the challenger, anybody, and the loser
 * respectively. Bots need somebody's browser to think for them, which is the
 * host's.
 *
 * Rather than scatter that across the store and hope the tests agree, every
 * device runs the same `nextStep` against every snapshot it receives and acts
 * only when the answer names it. Two devices reaching the same conclusion is
 * harmless: the writes are idempotent.
 */

/**
 * Errors that mean "somebody or something already did this".
 *
 * The follow-up work is deliberately idempotent — every device runs `nextStep`
 * against every snapshot — so losing one of these races is the design working,
 * not a fault. They must never reach the player as an error; the only thing
 * that changes is which device did the writing.
 */
const BENIGN = new Set([
  'not-revealing', // the reveal was already resolved
  'not-settling', // the pile was already picked up
  'not-collector', // somebody else is collecting now
  'already-called', // the challenge was already claimed
  'not-your-turn', // the table moved while we were thinking
  'out-of-sync', // a transaction lost its race
  'nothing-to-call',
  'PERMISSION_DENIED', // a read that another device's write just closed
])

export function isBenignRace(error) {
  return BENIGN.has(error?.code)
}

export function nextStep(room, me) {
  if (!room || room.status !== 'playing') return null
  const t = room.table ?? {}
  const players = room.players ?? {}

  if (t.phase === PHASE.REVEAL) {
    // The challenger compares the cards. A bot has no browser of its own and
    // a departed player has no browser at all, so the host covers for both —
    // otherwise a room wedges mid-reveal with nobody able to move it on.
    if (t.challenger === me) return 'resolve'
    if (room.hostId === me && standsIn(players[t.challenger])) return 'resolve'
    return null
  }

  if (t.phase === PHASE.SETTLE) {
    if (t.collector === me) return 'collect'
    // Only for a bot. An absent person's pile is still theirs, and the rules
    // refuse the host that read — the room waits for them to come back.
    if (room.hostId === me && players[t.collector]?.bot) return 'collect-for'
    return null
  }

  // An offer to end the game stops everything, and it is answered by the
  // other player rather than by whoever happens to be on turn.
  if (t.endVote) {
    const done = listOf(t.finished)
    const answerer = (room.order ?? []).find(
      (uid) => uid !== t.endVote.by && !done.includes(uid),
    )
    if (room.hostId === me && players[answerer]?.bot) return 'bot-vote'
    return null
  }

  const turn = (room.order ?? [])[t.seat ?? 0]
  if (room.hostId === me && players[turn]?.bot) return 'bot'
  return null
}

/**
 * Carry out whatever `nextStep` named. `io` is the transport; it supplies the
 * guarded reads and the writes, so this stays free of Firebase.
 */
export async function runStep(step, room, me, io) {
  const t = room.table ?? {}
  const now = Date.now()

  if (step === 'resolve') {
    const playNode = await io.read('play')
    if (!playNode) return
    io.update(resolvePatch(room, { playNode, at: now, key: io.key }))
    return
  }

  if (step === 'collect' || step === 'collect-for') {
    const who = step === 'collect' ? me : t.collector
    const pileNode = await io.read('pile')
    // When standing in for an absent player we patch their hand, not our own.
    const asRoom =
      step === 'collect'
        ? room
        : { ...room, hand: listOf(await io.read(handPathFor(room, who))) }
    io.update(collectPatch({ ...asRoom, table: { ...t, collector: who } }, {
      me: who,
      pileNode,
      at: now,
    }))
    return
  }

  if (step === 'bot' || step === 'bot-vote') {
    const done = listOf(t.finished)
    const uid =
      step === 'bot-vote'
        ? (room.order ?? []).find((u) => u !== t.endVote?.by && !done.includes(u))
        : (room.order ?? [])[t.seat ?? 0]
    if (!uid) return
    const profile = room.players?.[uid] ?? {}
    const hand = listOf(await io.read(`botHands/${uid}`))
    // The bot is handed exactly what a person gets: its own cards, and the
    // public table. It has no way to reach anybody else's hand from here.
    const view = viewOf({ ...room, hand }, uid)
    const move = decide(view, { difficulty: profile.difficulty ?? 'medium' })
    if (!move) return

    const botRoom = { ...room, hand }
    if (move.type === 'play') {
      io.update(playPatch(botRoom, { me: uid, cardIds: move.cardIds, rank: move.rank, at: now, key: io.key }))
    } else if (move.type === 'pass') {
      io.update(passPatch(botRoom, { me: uid, at: now, key: io.key }))
    } else if (move.type === 'challenge') {
      io.update({ 'table/phase': PHASE.REVEAL, 'table/challenger': uid })
    } else if (move.type === 'accept-end' || move.type === 'decline-end') {
      io.update(
        answerEndPatch(botRoom, {
          me: uid,
          accept: move.type === 'accept-end',
          at: now,
          key: io.key,
        }),
      )
    }
  }
}

/** Does this seat need the host to act on its behalf? */
function standsIn(player) {
  return Boolean(player?.bot) || player?.online === false
}

function handPathFor(room, uid) {
  return room?.players?.[uid]?.bot ? `botHands/${uid}` : `hands/${uid}`
}
