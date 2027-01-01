/**
 * Checks that a browser-style client can actually run a Bluff room, and —
 * much more importantly — that it cannot read what it must not.
 *
 *   node scripts/check-db.mjs
 *
 * Run it after every rules deploy. A Bluff room is only honest if two things
 * hold at rest, in the database, whatever the client code does:
 *
 *   1. You can read your own hand, and nobody else's.
 *   2. You can read the face-down pile only while you are the player named to
 *      collect it — at which point every one of those cards is about to be
 *      yours anyway, so there is nothing left to leak.
 *
 * A read that *succeeds* where it should fail is the failure this script
 * exists to catch; it is invisible from inside the game.
 */
import { initializeApp } from 'firebase/app'
import { getAuth, signInAnonymously } from 'firebase/auth'
import { getDatabase, ref as dbRef, set, get, remove } from 'firebase/database'
import { firebaseConfig, ROOMS } from '../src/lib/firebaseConfig.js'

const app = initializeApp(firebaseConfig)
const auth = getAuth(app)
const db = getDatabase(app)

const code = Array.from(
  { length: 6 },
  () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)],
).join('')

let failed = false
const ok = (m) => console.log(`\u2713 ${m}`)
const bad = (m, e) => {
  failed = true
  console.error(`\u2717 ${m}${e ? `: ${e.code || e.message}` : ''}`)
}

let uid
try {
  const cred = await signInAnonymously(auth)
  uid = cred.user.uid
  ok(`anonymous sign-in  uid=${uid}`)
} catch (e) {
  bad('anonymous sign-in', e)
  console.error('  Enable it: Firebase console -> Authentication -> Sign-in method -> Anonymous')
  process.exit(1)
}

const room = `${ROOMS}/${code}`
const at = (p) => dbRef(db, `${room}/${p}`)
const OTHER = 'some-other-player'

/** A read that is supposed to be refused. Succeeding is the bug. */
async function mustNotRead(path, why) {
  try {
    await get(at(path))
    bad(`READ ${path} was allowed — ${why}`)
  } catch {
    ok(`read ${path} refused (${why})`)
  }
}

async function mustRead(path, why) {
  try {
    await get(at(path))
    ok(`read ${path} allowed (${why})`)
  } catch (e) {
    bad(`read ${path} refused but should be allowed — ${why}`, e)
  }
}

try {
  await set(at('meta'), { status: 'playing', hostId: uid, decks: 1, createdAt: Date.now() })
  await set(at(`players/${uid}`), { name: 'check', joinedAt: Date.now(), online: true })
  await set(at(`players/${OTHER}`), { name: 'other', joinedAt: Date.now(), online: true })
  await set(at('table'), {
    seat: 0,
    rank: '3',
    pileCount: 2,
    passStreak: 0,
    lastSubmitter: uid,
    collector: null,
  })
  await set(at(`hands/${uid}`), [{ id: '0AS', rank: 'A', suit: 'S' }])
  await set(at(`hands/${OTHER}`), [{ id: '0KH', rank: 'K', suit: 'H' }])
  await set(at('pile'), [{ id: '0QD', rank: 'Q', suit: 'D' }])
  await set(at('reveal'), null)
  await set(at('chat'), { m1: { uid, name: 'check', text: 'hello', at: Date.now() } })
  ok(`write ${room}/{meta,players,table,hands,pile,chat}`)
} catch (e) {
  bad(`write ${room}`, e)
  console.error('\n  The bluffRooms rules are probably not published yet. From this repo:')
  console.error('    npm run rules:publish\n')
  process.exit(1)
}

// --- the public half -------------------------------------------------------
await mustRead('meta', 'everyone sees the room state')
await mustRead('players', 'card counts and names are public')
await mustRead('table', 'the declared rank and pass counter are public')
await mustRead('chat', 'chat is public to the room')
await mustRead('reveal', 'a challenge reveal is public by definition')

// --- the private half ------------------------------------------------------
await mustRead(`hands/${uid}`, 'your own hand')
await mustNotRead(`hands/${OTHER}`, "another player's hand")
await mustNotRead('hands', 'the whole hands node would expose every hand')
await mustNotRead('pile', 'the pile, while nobody is collecting it')

// The cards behind a claim are sealed until somebody calls the bluff. This is
// the rule the whole game rests on: if a challenger could read them before
// deciding, there would be nothing to decide.
try {
  await set(at('play'), { uid: OTHER, rank: '3', count: 2, cards: [{ id: '0AS', rank: 'A', suit: 'S' }] })
  await set(at('table/phase'), 'play')
  await mustNotRead('play', 'the claim is sealed while the phase is play')
  await set(at('table/phase'), 'reveal')
  await mustRead('play', 'a challenge has been called, so it is public')
  await set(at('table/phase'), 'settle')
  await mustRead('play', 'still public while the pile is settling')
  await set(at('table/phase'), 'play')
} catch (e) {
  bad('sealing the claim behind table/phase', e)
}

// Bot hands belong to whoever is hosting, who has to play them. Nobody else.
try {
  await set(at('botHands'), { 'bot-1': [{ id: '0KH', rank: 'K', suit: 'H' }] })
  await mustRead('botHands', 'you are the host, and you play the bots')
  await set(at('meta/hostId'), OTHER)
  await mustNotRead('botHands', 'somebody else is hosting')
  await set(at('meta/hostId'), uid)
} catch (e) {
  bad('bot hands follow the host', e)
}

// The host may pick a pile up on a bot's behalf, because a bot has no browser
// and no privacy — but never on behalf of an absent person.
try {
  await set(at(`players/${OTHER}`), { name: 'other', joinedAt: Date.now(), online: false })
  await set(at('table/collector'), OTHER)
  await mustNotRead('pile', 'the collector is a person who is simply away')
  await set(at(`players/bot-1`), { name: 'bot', joinedAt: Date.now(), online: true, bot: true })
  await set(at('table/collector'), 'bot-1')
  await mustRead('pile', 'the collector is a bot and you are its host')
  await set(at('table/collector'), null)
} catch (e) {
  bad('collecting on behalf of a bot', e)
}

// The one moment the pile may be read: you are the player picking it up.
try {
  await set(at('table/collector'), uid)
  await mustRead('pile', 'you are the named collector')
  await set(at('table/collector'), OTHER)
  await mustNotRead('pile', 'somebody else is collecting')
} catch (e) {
  bad('switching the named collector', e)
}

// Reading the room as a whole must never work: read rules cascade downward,
// so a room-level read would hand over every hand in it.
await mustNotRead('', 'the room node as a whole')

try {
  await remove(dbRef(db, room))
  ok('cleaned up the test room')
} catch (e) {
  bad('cleanup', e)
}

console.log(failed ? '\nFAILED — the rules are not safe to play on.' : '\nAll checks passed.')
process.exit(failed ? 1 : 0)
