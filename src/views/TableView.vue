<script setup>
import { computed } from 'vue'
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
  for (let i = h.length - 1; i >= 0 && out.length < 4; i--) {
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

/** The width of one card at size `lg`, which the fan geometry is built on. */
const CARD_W = 74

/**
 * The hand sits as one fanned arc rather than a row that scrolls away. The
 * overlap tightens as the hand grows, so it always stays in the same place.
 *
 * A selected card is lifted clear of the fan, which means it needs a whole
 * card's width to itself — otherwise it covers the two or three cards after
 * it and you cannot see, or reach, the one you wanted next. So picking a card
 * opens a gap after it and the rest of the hand slides along.
 */
const fan = computed(() => {
  const hand = bluff.value.hand
  const n = hand.length
  if (!n) return { lefts: [], width: CARD_W, step: 0 }

  const step = Math.max(15, Math.min(34, Math.floor(260 / Math.max(1, n - 1))))
  const extra = Math.max(0, CARD_W - step)

  const lefts = []
  let x = 0
  for (const card of hand) {
    lefts.push(x)
    x += step + (bluff.value.selected.includes(card.id) ? extra : 0)
  }
  return { lefts, step, width: lefts[n - 1] + CARD_W }
})

/**
 * Each card gets its own strip to be tapped on, running from its own left
 * edge to the next card's. The strips tile the hand exactly: none overlaps
 * its neighbour, so a lifted card cannot swallow the taps meant for the card
 * beside it, and none leaves a dead gap between them either.
 */
const strip = (i) => {
  const { lefts } = fan.value
  const n = bluff.value.hand.length
  return {
    left: `${lefts[i]}px`,
    width: `${i === n - 1 ? CARD_W : lefts[i + 1] - lefts[i]}px`,
    zIndex: bluff.value.selected.includes(bluff.value.hand[i].id) ? 60 + i : i,
  }
}

/** A shallow arc, so the hand curves the way a held fan of cards does. */
const curve = (i, n) => {
  if (n < 2) return { deg: 0, lift: 0 }
  const t = i / (n - 1) - 0.5
  return { deg: t * Math.min(26, 150 / n), lift: Math.abs(t) ** 2 * 18 }
}
</script>

<template>
  <div v-if="v" class="relative flex flex-1 flex-col">
    <slot name="chat" />

    <!-- The table ---------------------------------------------------------- -->
    <div class="relative mx-auto mt-1 h-[19rem] w-full max-w-[26rem]">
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

    <p class="mt-3 text-center font-display text-lg font-bold text-white">
      {{ v.pileCount }} card<span v-if="v.pileCount !== 1">s</span> on table
    </p>

    <!--
      Everything between the felt and your hand. Wrapped so it can carry its
      own bottom margin: the hand tray below is pushed down with `mt-auto`,
      which collapses to nothing once the screen is full, and the two panels
      would then sit flush against each other.
    -->
    <div class="mb-4">
      <!-- What is going on ------------------------------------------------- -->
      <div class="mt-3 rounded-3xl border border-white/10 bg-white/[0.07] px-4 py-3">
        <div class="flex items-center justify-between gap-2">
          <span class="font-display text-xs font-bold uppercase tracking-[0.12em] text-white/50">
            On the table
          </span>
          <span
            class="rounded-full bg-white/10 px-3 py-1 font-display text-xs font-bold uppercase tracking-wide text-white/80"
          >
            {{ v.pileCount }} card<span v-if="v.pileCount !== 1">s</span>
          </span>
        </div>

        <ul v-if="feed.length" class="mt-2 space-y-1">
          <li
            v-for="line in feed"
            :key="line.key"
            class="truncate font-display font-bold leading-snug"
            :class="[
              line.latest ? 'text-base' : 'text-sm',
              line.called
                ? 'text-coral'
                : line.latest && line.mine
                  ? 'text-sunny'
                  : line.latest
                    ? 'text-white'
                    : 'text-white/60',
            ]"
          >
            {{ line.text
            }}<span v-if="line.tail" class="font-body font-semibold text-white/50">
              · {{ line.tail }}</span
            >
          </li>
        </ul>
        <p v-else class="mt-2 font-display text-sm font-bold text-white/40">Nothing claimed yet.</p>

        <p v-if="v.passStreak" class="mt-1.5 text-xs font-semibold text-white/45">
          {{ v.passStreak }} of {{ v.activeCount }} passed in a row — at {{ v.activeCount }} the
          table is cleared.
        </p>
      </div>

      <!-- An offer to stop, when two are left ------------------------------- -->
      <div v-if="v.endVote && !v.spectating" class="mt-2 rounded-3xl bg-sunny px-3 py-3 text-center">
        <p class="font-display text-sm font-bold text-ink">
          {{
            v.endVote.by === bluff.me
              ? 'Waiting for them to answer…'
              : `${who(v.endVote.by)} wants to end the game here.`
          }}
        </p>
        <p class="mt-0.5 text-xs font-semibold text-ink-soft">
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

      <!-- Rank picker, only when opening a fresh round ----------------------- -->
      <div v-if="opening && !v.endVote" class="mt-3">
        <p
          class="mb-1.5 text-center font-display text-xs font-bold uppercase tracking-wide text-white/55"
        >
          Name your rank
        </p>
        <div class="flex flex-wrap justify-center gap-1.5">
          <button
            v-for="r in RANKS"
            :key="r"
            type="button"
            class="h-9 w-9 rounded-xl font-display text-sm font-bold transition"
            :class="
              bluff.claimRank === r ? 'bg-sunny text-ink shadow-float' : 'bg-white/15 text-white'
            "
            @click="bluff.setClaim(r)"
          >
            {{ r }}
          </button>
        </div>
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
      class="-mx-4 mt-auto rounded-t-[2rem] border-t border-white/10 bg-white/[0.08] px-4 pb-2 pt-3"
    >
      <div class="mb-1 flex items-baseline justify-between px-1">
        <span
          class="flex items-center gap-2 font-display text-xs font-bold uppercase tracking-[0.12em] text-white/60"
        >
          <Icon name="cards" :size="16" /> Your hand · {{ bluff.hand.length }}
        </span>
        <span v-if="bluff.selected.length" class="font-display text-xs font-bold text-sunny">
          {{ bluff.selected.length }} selected
        </span>
      </div>

      <div class="no-bar overflow-x-auto pb-2 pt-5">
        <div
          class="relative mx-auto h-[128px]"
          :style="{ width: `${fan.width}px` }"
          role="group"
          aria-label="Your hand"
        >
          <button
            v-for="(card, i) in bluff.hand"
            :key="card.id"
            type="button"
            class="absolute bottom-0 top-0 transition-[left,width] duration-200 ease-out"
            :style="strip(i)"
            :aria-pressed="bluff.selected.includes(card.id)"
            :aria-label="`${RANK_NAME[card.rank] ?? card.rank} of ${SUIT_NAME[card.suit]}`"
            @click="bluff.toggleCard(card.id)"
          >
            <!-- The card itself overflows its strip and takes no taps of its
                 own, so only the visible sliver is a target. -->
            <span
              class="pointer-events-none absolute bottom-0 left-0 block origin-bottom transition-transform duration-150"
              :style="{
                transform: `translateY(${curve(i, bluff.hand.length).lift}px) rotate(${curve(i, bluff.hand.length).deg}deg)`,
              }"
            >
              <PlayingCard
                :card="card"
                size="lg"
                :selected="bluff.selected.includes(card.id)"
                :dim="!bluff.myTurn || bluff.revealing"
              />
            </span>
          </button>
        </div>
      </div>

      <!-- Actions ----------------------------------------------------------- -->
      <div v-if="!v.endVote" class="pb-2 safe-b">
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

        <p
          v-if="bluff.myTurn && bluff.selected.length && !bluff.activeRank"
          class="mt-2 text-center text-xs font-bold text-sunny"
        >
          Pick the rank you are claiming.
        </p>
        <p
          v-else-if="bluff.myTurn && !canPass && !v.pendingWin"
          class="mt-2 text-center text-xs font-semibold text-white/50"
        >
          You opened the rank, so you have to play something.
        </p>
        <p
          v-else-if="bluff.myTurn"
          class="mt-2 text-center font-display text-sm font-bold text-white/80"
        >
          {{ headline }}
        </p>

        <button
          v-if="bluff.canEnd"
          type="button"
          class="mt-3 w-full text-center text-xs font-bold text-white/50 underline underline-offset-4"
          @click="bluff.proposeEnd()"
        >
          Just the two of you — offer to end it here
        </button>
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
