<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RANKS, RANK_NAME, SUIT_NAME } from '../lib/cards.js'
import PlayingCard from '../components/PlayingCard.vue'
import PlayerAvatar from '../components/PlayerAvatar.vue'
import PopButton from '../components/PopButton.vue'
import Icon from '../components/Icon.vue'

/**
 * One table, two games behind it. `source` is whichever store is driving —
 * the local one with its bots, or the online room — and both expose the same
 * handful of names, so this file never learns which it is talking to.
 */
const props = defineProps({ source: { type: Object, required: true } })
const bluff = computed(() => props.source)
const v = computed(() => props.source.view)

const who = (uid) =>
  uid === props.source.me ? 'You' : (props.source.seats[uid]?.name ?? 'Someone')

const ordinal = (n) => ['', '1st', '2nd', '3rd'][n] ?? `${n}th`
const myPlace = computed(() => {
  const at = (v.value?.finished ?? []).indexOf(props.source.me)
  return at < 0 ? null : at + 1
})

/**
 * Seats around the rim: the others sit along the top edge of the table, you
 * sit at the bottom behind your own cards. The arc is shallow, to follow the
 * flat top of the stadium rather than bulging away from it.
 */
const ring = computed(() => {
  const list = bluff.value.opponents
  const n = list.length
  return list.map((o, i) => {
    const deg = 160 - ((i + 1) * 140) / (n + 1)
    const rad = (deg * Math.PI) / 180
    return {
      ...o,
      style: {
        left: `${50 + 41 * Math.cos(rad)}%`,
        top: `${16 - 9 * Math.sin(rad)}%`,
      },
    }
  })
})

/**
 * The pile, as a heap. Cards are not squared up on the table: each one lands
 * where it was tossed, turned its own way, half across the one before it. The
 * places are a fixed list rather than random, so a card that is already down
 * never moves when the next one lands — only the new card appears.
 *
 * The numbers are chosen against the arithmetic. A 74x104 card turned 24deg
 * has a bounding box of about 110x125, so the widest and lowest places reach
 * 117px and 96px from the middle, and the 236x196 box below holds every one
 * of them — which in turn sits inside the felt down to a 300px screen.
 */
const HEAP = [
  { x: -62, y: 6, r: -24 },
  { x: -16, y: -32, r: -7 },
  { x: 28, y: -30, r: 11 },
  { x: 58, y: 14, r: 23 },
  { x: -34, y: 36, r: -14 },
  { x: 4, y: 42, r: 3 },
  { x: 44, y: 32, r: 17 },
]

const heap = computed(() => {
  const total = v.value?.pileCount ?? 0
  const n = Math.min(total, HEAP.length)
  return HEAP.slice(0, n).map((spot, i) => ({
    key: i,
    style: {
      transform: `translate(-50%, -50%) translate(${spot.x}px, ${spot.y}px) rotate(${spot.r}deg)`,
      zIndex: i,
    },
  }))
})

const claimWord = computed(() => {
  const r = bluff.value.activeRank
  return r ? (RANK_NAME[r] ?? r) : ''
})

/**
 * Everything that happens gets said out loud, in the same voice as
 * "Tango is thinking" — so a player who looked away for a moment can read
 * what they missed instead of inferring it from the card counts.
 */
function narrate(e) {
  if (!e) return ''
  const name = who(e.uid)
  const rank = RANK_NAME[e.rank] ?? e.rank
  switch (e.type) {
    case 'play':
      return `${name} played ${e.count} card${e.count === 1 ? '' : 's'} as ${rank}s`
    case 'pass':
      return `${name} passed ${e.uid === bluff.value.me ? 'your' : 'their'} turn`
    case 'challenge':
      return e.bluffing
        ? `${name} called ${who(e.accused)} — caught bluffing! ${e.picked} cards`
        : `${name} called ${who(e.accused)} — honest, ${e.picked} cards`
    case 'rank-ended':
      return `Everyone passed — ${e.swept} card${e.swept === 1 ? '' : 's'} cleared`
    case 'out':
      return `${name} went out — ${ordinal(e.place)} place`
    case 'end-proposed':
      return `${name} wants to end this game`
    case 'end-declined':
      return `${name} wants to keep playing`
    case 'end-agreed':
      return `${name} agreed to end it`
    case 'game-over':
      return 'Game over'
    default:
      return ''
  }
}

/** The running commentary: newest first, with the latest one picked out. */
const feed = computed(() => {
  const out = []
  const h = v.value?.history ?? []
  for (let i = h.length - 1; i >= 0 && out.length < 3; i--) {
    const text = narrate(h[i])
    if (!text) continue
    const e = h[i]
    out.push({
      key: `${i}-${e.type}`,
      text,
      tail:
        out.length === 0 && e.type === 'play'
          ? (v.value.counts[e.uid] ?? 0) === 0
            ? 'and is out of cards'
            : `left with ${v.value.counts[e.uid]} card${v.value.counts[e.uid] === 1 ? '' : 's'}`
          : '',
      mine: e.uid === bluff.value.me,
      called: e.type === 'challenge',
      latest: out.length === 0,
    })
  }
  return out
})

const headline = computed(() => {
  const view = v.value
  if (!view) return ''
  if (view.endVote) {
    return view.endVote.by === bluff.value.me
      ? 'Waiting — you offered to end it here.'
      : `${who(view.endVote.by)} wants to end the game here.`
  }
  if (bluff.value.revealing) return view.reveal.bluffing ? 'Caught bluffing!' : 'That was honest.'
  if (view.spectating) return `You went out ${ordinal(myPlace.value)}. Watching the rest.`
  if (view.pendingWin) {
    return view.pendingWin === bluff.value.me
      ? 'Your last card is down — can anyone call it?'
      : `${who(view.pendingWin)} is out of cards. Call it, or it is over.`
  }
  if (!bluff.value.myTurn) return `Waiting for ${who(view.turnUid)}…`
  if (!view.rank) return 'Your turn — open with any rank.'
  return `Your turn — playing ${claimWord.value}s.`
})

const canPass = computed(
  () => bluff.value.myTurn && !bluff.value.revealing && v.value?.legal.includes('pass'),
)
// Anyone may call a bluff, turn or no turn, so this is not gated on myTurn.
const canCall = computed(
  () => !bluff.value.revealing && Boolean(v.value?.legal.includes('challenge')),
)
const opening = computed(() => bluff.value.myTurn && !v.value?.rank && !v.value?.pendingWin)

/* -------------------------------------------------------------------------
 * Fitting the whole game on one screen
 *
 * Nothing here scrolls. The table is drawn at one fixed design size and then
 * scaled to whatever room is left over, the way a board is laid out once and
 * the camera moved; that keeps the heap, the seats and the felt in exactly
 * the proportions they were drawn in, at every screen size, instead of each
 * piece reflowing on its own and colliding with the next.
 * ---------------------------------------------------------------------- */
const TABLE_W = 416
const TABLE_H = 304

const stage = ref(null)
const handBox = ref(null)
const stageSize = ref({ w: TABLE_W, h: TABLE_H })
const handW = ref(344)

let watcher = null
onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return
  watcher = new ResizeObserver((entries) => {
    for (const e of entries) {
      const r = e.contentRect
      // A box of no width is a box not laid out yet; keep the last good read
      // rather than laying the hand out against nothing.
      if (r.width <= 0) continue
      if (e.target === handBox.value) handW.value = r.width
      else if (r.height > 0) stageSize.value = { w: r.width, h: r.height }
    }
  })
  if (stage.value) watcher.observe(stage.value)
  if (handBox.value) watcher.observe(handBox.value)
})
onBeforeUnmount(() => watcher?.disconnect())

/** Never bigger than drawn, and never so small the faces stop reading. */
const fit = computed(() =>
  Math.max(
    0.4,
    Math.min(1, stageSize.value.w / TABLE_W, stageSize.value.h / TABLE_H),
  ),
)

/* -------------------------------------------------------------------------
 * Your hand
 *
 * The hand never scrolls sideways, because a card you cannot see is a card
 * you will not play. It is laid in as many rows as it takes to keep every
 * card on screen, and the cards shrink a size at a time as the hand grows,
 * so a hand of six is held big and a hand of forty is held small — but both
 * are held whole.
 * ---------------------------------------------------------------------- */
const CARD_W = { lg: 74, md: 54, sm: 34 }
const CARD_H = { lg: 104, md: 76, sm: 48 }
const ROW_GAP = 6

/**
 * Big cards while the hand is small; a row more, and a size down, each time
 * the hand outgrows what it is holding. The three shapes are all the same
 * height to within two pixels — 104, 2x76+6, 3x48+12 — so the tray is one
 * fixed height and the table above it never shifts when the shape changes.
 */
const shape = computed(() => {
  const n = bluff.value.hand.length
  if (n <= 9) return { size: 'lg', rows: 1 }
  if (n <= 38) return { size: 'md', rows: 2 }
  return { size: 'sm', rows: 3 }
})

/**
 * A selected card is lifted clear, which means it covers the cards after it —
 * so picking one opens a gap behind it and the row re-spaces to stay inside
 * the same width. The row is measured, not assumed: whatever width the tray
 * turns out to have, the cards are laid to fill it and no more.
 */
const hand = computed(() => {
  const cards = bluff.value.hand
  const n = cards.length
  const { size, rows: rowCount } = shape.value
  const w = CARD_W[size]
  if (!n) return { rows: [], size, cardW: w, cardH: CARD_H[size] }

  const per = Math.ceil(n / rowCount)
  // A single row is fanned, and a fanned card leans past its own edge, so
  // that row is laid out a little narrower than the tray it sits in.
  const avail = Math.max(w + 20, handW.value - (rowCount === 1 ? 20 : 0))
  const rows = []

  for (let r = 0; r < rowCount; r += 1) {
    const slice = cards.slice(r * per, (r + 1) * per)
    if (!slice.length) continue
    const picked = slice.filter((c) => bluff.value.selected.includes(c.id)).length

    // The gap a lifted card needs behind it to stop hiding its neighbour,
    // trimmed if a row is holding so many picks that it would not fit.
    const minStep = 9
    const spare = avail - w - (slice.length - 1) * minStep
    const gap = Math.max(0, Math.min(Math.round(w * 0.5), picked ? Math.floor(spare / picked) : 0))

    const span = avail - w - picked * gap
    const step =
      slice.length > 1
        ? Math.max(minStep, Math.min(Math.round(w * 0.64), span / (slice.length - 1)))
        : 0

    const lefts = []
    let x = 0
    for (const card of slice) {
      lefts.push(x)
      x += step + (bluff.value.selected.includes(card.id) ? gap : 0)
    }
    const width = lefts[lefts.length - 1] + w

    rows.push({
      key: r,
      width,
      cards: slice.map((card, i) => {
        const on = bluff.value.selected.includes(card.id)
        // One row only: a shallow arc, the way a small hand is really held.
        const t = rowCount === 1 && slice.length > 1 ? i / (slice.length - 1) - 0.5 : 0
        return {
          card,
          on,
          // Each card owns the strip from its own edge to the next card's, so
          // the strips tile the row exactly: a lifted card cannot swallow the
          // tap meant for the card beside it, and no dead gap sits between.
          strip: {
            left: `${lefts[i]}px`,
            width: `${i === slice.length - 1 ? w : lefts[i + 1] - lefts[i]}px`,
            zIndex: on ? 60 + i : i,
          },
          // Rotated about its own bottom edge, the way a hand is really
          // held: the cards at the ends lean out and ride up, and no card
          // ever drops below the baseline the row is standing on.
          lean: {
            transform: `translateY(${on ? -14 : 0}px) rotate(${t * Math.min(12, 90 / slice.length)}deg)`,
          },
        }
      }),
    })
  }

  return { rows, size, cardW: w, cardH: CARD_H[size] }
})

/**
 * The tray is one height whatever the hand holds, so nothing jumps: the
 * tallest shape, plus the room a picked card needs to lift clear.
 */
const TRAY_H = Math.max(CARD_H.lg, CARD_H.md * 2 + ROW_GAP, CARD_H.sm * 3 + ROW_GAP * 2) + 18

/** The rank a one-tap pick would take, and how many of it you are holding. */
const quick = computed(() => {
  const r = bluff.value.activeRank
  if (!r || !bluff.value.myTurn || bluff.value.revealing) return null
  const mine = bluff.value.hand.filter((c) => c.rank === r)
  if (!mine.length) return null
  const on = mine.filter((c) => bluff.value.selected.includes(c.id)).length
  return { rank: r, name: RANK_NAME[r] ?? r, count: mine.length, on }
})

</script>

<template>
  <div v-if="v" class="relative flex min-h-0 flex-1 flex-col">
    <slot name="chat" />

    <!-- The table, drawn once and scaled into whatever room is left ------- -->
    <div ref="stage" class="relative min-h-0 flex-1">
      <div
        class="absolute left-1/2 top-1/2 transition-transform duration-300 ease-out"
        :style="{
          width: `${TABLE_W}px`,
          height: `${TABLE_H}px`,
          transform: `translate(-50%, -50%) scale(${fit})`,
        }"
      >
      <!-- felt: a stadium, with an inner ring the way a real one is marked -->
      <div
        class="absolute inset-x-0 bottom-0 top-[9%] rounded-[999px] border border-white/15 bg-[linear-gradient(170deg,rgba(94,64,184,0.85),rgba(70,44,150,0.95))] shadow-[inset_0_10px_30px_rgba(0,0,0,0.3),0_18px_40px_-18px_rgba(0,0,0,0.6)]"
        aria-hidden="true"
      />
      <div
        class="pointer-events-none absolute inset-x-[5%] bottom-[5%] top-[14%] rounded-[999px] border border-white/10"
        aria-hidden="true"
      />

      <!-- what is on the table -->
      <div class="absolute inset-x-0 top-[50%] flex -translate-y-1/2 flex-col items-center">
        <div class="relative h-[196px] w-[236px]">
          <TransitionGroup
            enter-active-class="transition duration-300 ease-out"
            enter-from-class="opacity-0 -translate-y-6 scale-105"
          >
            <PlayingCard
              v-for="card in heap"
              :key="card.key"
              :face="false"
              size="lg"
              class="absolute left-1/2 top-1/2"
              :style="card.style"
            />
          </TransitionGroup>
          <span
            v-if="!v.pileCount"
            class="absolute left-1/2 top-1/2 grid h-[104px] w-[74px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-[10px] border-2 border-dashed border-white/20 text-[0.65rem] font-bold text-white/35"
            >empty</span
          >

          <!--
            The count and the claim lie across the heap rather than under it,
            the way a marker and a called rank would sit on a real table. Both
            are above every card, so the heap can grow without moving them.
          -->
          <span
            v-if="v.pileCount"
            class="absolute left-1/2 top-[40%] z-20 grid h-10 min-w-[2.5rem] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-[#191041] px-1.5 font-display text-base font-bold text-white shadow-[0_6px_16px_rgba(0,0,0,0.45)] ring-1 ring-white/10"
            :title="`${v.pileCount} cards face-down on the table`"
            >{{ v.pileCount }}</span
          >

          <span
            v-if="v.rank"
            class="absolute left-1/2 top-[68%] z-20 inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-[#9a7310] bg-[linear-gradient(180deg,#FFD770,#E7A81B)] px-5 py-2 font-display text-lg font-bold text-[#4A2F04] shadow-[0_6px_18px_rgba(255,201,60,0.4),0_0_26px_rgba(255,201,60,0.3)]"
          >
            <Icon name="cards" :size="19" /> Rank {{ claimWord }}
          </span>
          <span
            v-else
            class="absolute left-1/2 top-[68%] z-20 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full bg-ink-deep/70 px-5 py-2 font-display text-base font-bold text-white/70 shadow-[0_6px_16px_rgba(0,0,0,0.4)]"
            >No rank yet</span
          >
        </div>
      </div>

      <!-- everyone else, seated on the rim -->
      <div
        v-for="o in ring"
        :key="o.uid"
        class="absolute z-10 flex w-[5rem] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1"
        :style="o.style"
      >
        <span class="relative">
          <PlayerAvatar
            :seed="o.uid"
            :size="52"
            :ring="o.online === false ? 'away' : o.onTurn ? 'turn' : 'online'"
          />
          <span
            class="absolute -bottom-1 -right-1 grid h-6 min-w-[1.5rem] place-items-center rounded-full border-2 px-1 font-display text-xs font-bold text-white"
            :class="
              o.onTurn
                ? 'border-sunny-deep bg-[#6b4a06]'
                : o.online === false
                  ? 'border-white/20 bg-ink-deep'
                  : 'border-grass-deep bg-[#11532a]'
            "
            :title="`${o.cards} cards in hand`"
            >{{ o.cards }}</span
          >
        </span>
        <span
          class="max-w-full truncate font-display text-sm font-bold"
          :class="o.online === false ? 'text-white/40' : 'text-white'"
          >{{ o.name }}</span
        >
        <span
          v-if="o.online === false"
          class="rounded-full bg-white/20 px-1.5 text-[0.6rem] font-bold text-white/70"
          >away</span
        >
        <span
          v-else-if="o.pendingWin"
          class="rounded-full bg-coral px-1.5 text-[0.6rem] font-bold text-white"
          >OUT?</span
        >
      </div>

      <!-- Challenge reveal, over the middle of the table -->
      <Transition
        enter-active-class="transition duration-200"
        enter-from-class="opacity-0 scale-90"
        leave-active-class="transition duration-200"
        leave-to-class="opacity-0"
      >
        <div
          v-if="bluff.revealing"
          class="absolute left-1/2 top-[46%] z-30 w-[19rem] -translate-x-1/2 -translate-y-1/2 rounded-4xl p-4 text-center shadow-float"
          :class="v.reveal.bluffing ? 'bg-coral' : 'bg-grass'"
          role="status"
        >
          <p class="font-display text-lg font-bold text-white">
            {{ v.reveal.bluffing ? 'Bluff!' : 'Honest.' }}
          </p>
          <p class="text-xs font-bold text-white/85">
            {{ who(v.reveal.challenger) }} called {{ who(v.reveal.accused) }} — claimed
            {{ v.reveal.cards.length }} × {{ RANK_NAME[v.reveal.rank] ?? v.reveal.rank }}
          </p>
          <div class="mt-2 flex flex-wrap justify-center gap-1.5">
            <PlayingCard
              v-for="card in v.reveal.cards"
              :key="card.id"
              :card="card"
              size="md"
              class="animate-pop-in"
            />
          </div>
          <p class="mt-2 font-display text-sm font-bold text-white">
            {{ who(v.reveal.collector) }} take{{ v.reveal.collector === bluff.me ? '' : 's' }}
            {{ v.reveal.pileSize }} cards
          </p>
        </div>
      </Transition>
      </div>
    </div>

    <!-- What is going on, in as few lines as will carry it ---------------- -->
    <div class="mt-2 shrink-0 rounded-3xl border border-white/10 bg-white/[0.07] px-3.5 py-2.5">
      <div class="flex items-center justify-between gap-2">
        <span class="font-display text-[0.65rem] font-bold uppercase tracking-[0.12em] text-white/50">
          On the table
        </span>
        <span
          class="rounded-full bg-white/10 px-2.5 py-0.5 font-display text-[0.65rem] font-bold uppercase tracking-wide text-white/80"
        >
          {{ v.pileCount }} card<span v-if="v.pileCount !== 1">s</span>
        </span>
      </div>

      <!--
        The claim that is still open to a call, said plainly. Passes no longer
        shut the window, so the newest thing that happened is often somebody
        passing — and then the history alone would not tell you who it is you
        would be calling, or on what.
      -->
      <p
        v-if="v.lastPlay"
        class="mt-1 flex items-center gap-1.5 truncate font-display text-[0.95rem] font-bold"
        :class="v.lastPlay.uid === bluff.me ? 'text-sunny' : 'text-white'"
      >
        <span
          class="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-coral"
          aria-hidden="true"
        />
        <span class="truncate">
          {{ who(v.lastPlay.uid) }} claim{{ v.lastPlay.uid === bluff.me ? '' : 's' }}
          {{ v.lastPlay.count }} × {{ RANK_NAME[v.lastPlay.rank] ?? v.lastPlay.rank }}
        </span>
        <span v-if="canCall" class="shrink-0 text-xs font-bold text-coral">open to call</span>
      </p>

      <ul v-if="feed.length" class="mt-1 space-y-0.5">
        <li
          v-for="line in opening && !v.endVote ? feed.slice(0, 1) : feed.slice(0, v.lastPlay ? 2 : 3)"
          :key="line.key"
          class="truncate font-display font-bold leading-snug"
          :class="[
            line.latest ? 'text-[0.95rem]' : 'text-xs',
            line.called
              ? 'text-coral'
              : line.latest && line.mine
                ? 'text-sunny'
                : line.latest
                  ? 'text-white'
                  : 'text-white/55',
          ]"
        >
          {{ line.text
          }}<span v-if="line.tail" class="font-body font-semibold text-white/50">
            · {{ line.tail }}</span
          >
        </li>
      </ul>
      <p v-else class="mt-1 font-display text-sm font-bold text-white/40">Nothing claimed yet.</p>

      <p v-if="v.passStreak" class="mt-1 truncate text-[0.7rem] font-semibold text-white/45">
        {{ v.passStreak }} of {{ v.activeCount }} passed in a row — at {{ v.activeCount }} the table
        is cleared.
      </p>
    </div>

    <!-- An offer to stop, when two are left -------------------------------- -->
    <div
      v-if="v.endVote && !v.spectating"
      class="mt-2 shrink-0 rounded-3xl bg-sunny px-3 py-2.5 text-center"
    >
      <p class="font-display text-sm font-bold text-ink">
        {{
          v.endVote.by === bluff.me
            ? 'Waiting for them to answer…'
            : `${who(v.endVote.by)} wants to end the game here.`
        }}
      </p>
      <p class="mt-0.5 text-[0.7rem] font-semibold text-ink-soft">
        Agreeing settles the places by who is holding fewer cards.
      </p>
      <div v-if="v.legal.includes('accept-end')" class="mt-2 flex gap-2">
        <PopButton tone="grass" size="sm" class="flex-1" @click="bluff.answerEnd(true)">
          <Icon name="check" :size="17" /> Accept
        </PopButton>
        <PopButton tone="white" size="sm" class="flex-1" @click="bluff.answerEnd(false)">
          Keep playing
        </PopButton>
      </div>
    </div>

    <!-- Once you are out there is no hand and nothing to press ------------- -->
    <div v-if="v.spectating" class="mt-auto pb-4 text-center safe-b">
      <div class="rounded-4xl bg-black/20 px-4 py-5">
        <Icon name="trophy" :size="34" class="mx-auto text-sunny" />
        <p class="mt-1 font-display text-lg font-bold text-white">
          You finished {{ ordinal(myPlace) }}
        </p>
        <p class="mt-0.5 text-sm font-semibold text-white/60">
          {{ v.activeCount }} still playing for the next place.
        </p>
      </div>
    </div>

    <!-- Your hand, in its own tray ----------------------------------------- -->
    <div
      v-else
      class="-mx-4 mt-2 shrink-0 rounded-t-[2rem] border-t border-white/10 bg-white/[0.08] px-4 pb-1.5 pt-2"
    >
      <!-- Name your rank, when you are the one opening ---------------------- -->
      <div v-if="opening && !v.endVote" class="mb-1.5">
        <div class="grid grid-cols-7 gap-1">
          <button
            v-for="r in RANKS"
            :key="r"
            type="button"
            class="h-8 rounded-lg font-display text-sm font-bold transition active:scale-90"
            :class="
              bluff.claimRank === r
                ? 'bg-sunny text-ink shadow-float'
                : 'bg-white/12 text-white/80'
            "
            :aria-pressed="bluff.claimRank === r"
            :aria-label="`Claim ${RANK_NAME[r] ?? r}s`"
            @click="bluff.setClaim(r)"
          >
            {{ r }}
          </button>
        </div>
        <p class="mt-1 text-center text-[0.65rem] font-bold uppercase tracking-wide text-white/40">
          Name the rank you are claiming
        </p>
      </div>

      <!-- Hand header: what you are holding, and the one-tap pick ----------- -->
      <div class="mb-0.5 flex items-center justify-between gap-2 px-0.5">
        <span
          class="flex shrink-0 items-center gap-1.5 font-display text-[0.7rem] font-bold uppercase tracking-[0.12em] text-white/55"
        >
          <Icon name="cards" :size="14" /> Hand · {{ bluff.hand.length }}
        </span>

        <div class="flex min-w-0 items-center gap-1.5">
          <button
            v-if="quick"
            type="button"
            class="flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 font-display text-[0.7rem] font-bold transition active:scale-95"
            :class="
              quick.on ? 'bg-sunny text-ink shadow-float' : 'bg-white/15 text-white'
            "
            @click="bluff.pickRank(quick.rank)"
          >
            <Icon name="cards" :size="13" />
            {{ quick.on ? `${quick.on} of ${quick.count}` : `All ${quick.name}s` }}
            <span v-if="!quick.on" class="text-white/55">· {{ quick.count }}</span>
          </button>
          <button
            v-if="bluff.selected.length"
            type="button"
            class="shrink-0 rounded-full bg-white/10 px-2.5 py-1 font-display text-[0.7rem] font-bold text-white/70 transition active:scale-95"
            @click="bluff.clearPick()"
          >
            Clear
          </button>
        </div>
      </div>

      <!--
        The hand. Fixed height whatever it holds, so the table above never
        jumps a pixel as cards leave your hand or land back in it.
      -->
      <div
        ref="handBox"
        class="relative flex flex-col justify-end gap-[6px]"
        :style="{ height: `${TRAY_H}px` }"
        role="group"
        aria-label="Your hand"
      >
        <div
          v-for="row in hand.rows"
          :key="row.key"
          class="relative mx-auto"
          :style="{ height: `${hand.cardH}px`, width: `${row.width}px` }"
        >
          <button
            v-for="(slot, i) in row.cards"
            :key="slot.card.id"
            type="button"
            class="absolute bottom-0 top-0 transition-[left,width] duration-200 ease-out"
            :style="slot.strip"
            :aria-pressed="slot.on"
            :aria-label="`${RANK_NAME[slot.card.rank] ?? slot.card.rank} of ${SUIT_NAME[slot.card.suit]}`"
            @click="bluff.toggleCard(slot.card.id)"
          >
            <!-- The card overflows its strip and takes no taps of its own, so
                 only the sliver you can actually see is a target. -->
            <span
              class="pointer-events-none absolute bottom-0 left-0 block origin-bottom transition-transform duration-200 ease-out"
              :style="slot.lean"
            >
              <PlayingCard
                :card="slot.card"
                :size="hand.size"
                :selected="slot.on"
                :dim="!bluff.myTurn || bluff.revealing"
              />
            </span>
            <span
              v-if="slot.on"
              class="pointer-events-none absolute -top-1 left-1/2 z-10 h-1.5 w-1.5 -translate-x-1/2 rounded-full bg-sunny shadow-[0_0_8px_rgba(255,201,60,0.9)]"
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      <!-- Actions ----------------------------------------------------------- -->
      <div v-if="!v.endVote" class="pb-1 safe-b">
        <div v-if="canCall || bluff.myTurn" class="flex gap-2">
          <PopButton v-if="canCall" tone="coral" size="md" class="flex-1" @click="bluff.callBluff()">
            <Icon name="eye" :size="19" /> Bluff!
          </PopButton>
          <PopButton
            v-if="bluff.myTurn && !v.pendingWin"
            tone="grass"
            size="md"
            class="flex-1"
            :disabled="!bluff.canPlay"
            @click="bluff.playSelected()"
          >
            <Icon name="cards" :size="19" />
            {{ bluff.selected.length ? `Play ${bluff.selected.length}` : 'Play' }}
          </PopButton>
          <PopButton
            v-if="bluff.myTurn"
            tone="lilac"
            size="md"
            :class="canCall ? '' : 'flex-1'"
            :disabled="!canPass"
            @click="bluff.passTurn()"
          >
            Pass
          </PopButton>
        </div>

        <!-- Otherwise, say plainly who everyone is waiting on. -->
        <div
          v-else
          class="mx-auto flex w-fit items-center gap-2.5 rounded-full bg-white/10 px-5 py-2.5"
          role="status"
        >
          <span
            class="h-4 w-4 animate-spin rounded-full border-2 border-white/25 border-t-grass"
            aria-hidden="true"
          />
          <span class="font-display text-sm font-bold text-white/85">{{ headline }}</span>
          <span class="h-2 w-2 rounded-full bg-grass" aria-hidden="true" />
        </div>

        <!--
          One line of guidance, always the same height, so pressing a card
          never shifts the buttons out from under your thumb.
        -->
        <p class="mt-1.5 flex h-4 items-center justify-center text-center">
          <span
            v-if="bluff.myTurn && bluff.selected.length && !bluff.activeRank"
            class="font-display text-xs font-bold text-sunny"
            >Pick the rank you are claiming.</span
          >
          <span
            v-else-if="bluff.canEnd"
            class="cursor-pointer font-display text-xs font-bold text-white/50 underline underline-offset-4"
            role="button"
            tabindex="0"
            @click="bluff.proposeEnd()"
            @keydown.enter="bluff.proposeEnd()"
            >Just the two of you — offer to end it here</span
          >
          <span
            v-else-if="bluff.myTurn && !canPass && !v.pendingWin"
            class="text-xs font-semibold text-white/50"
            >You opened the rank, so you have to play something.</span
          >
          <span v-else class="truncate font-display text-xs font-bold text-white/75">{{
            headline
          }}</span>
        </p>
      </div>
    </div>

    <Transition
      enter-active-class="transition duration-200"
      enter-from-class="opacity-0 translate-y-2"
      leave-active-class="transition duration-200"
      leave-to-class="opacity-0"
    >
      <p
        v-if="bluff.error"
        class="fixed inset-x-4 bottom-28 z-50 mx-auto max-w-[26rem] rounded-2xl bg-coral px-4 py-3 text-center font-display text-sm font-bold text-white shadow-float"
        role="status"
      >
        {{ bluff.error }}
      </p>
    </Transition>
  </div>
</template>
