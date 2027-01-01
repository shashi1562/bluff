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
 * Seats around a round table: the others arc across the top, you sit at the
 * bottom behind your own cards. Spread over the upper half so a three-player
 * game does not leave somebody marooned off at the side.
 */
const ring = computed(() => {
  const list = bluff.value.opponents
  const n = list.length
  return list.map((o, i) => {
    // 180deg (left) round to 0deg (right), evenly spaced, ends inset.
    const rad = ((180 - ((i + 1) * 180) / (n + 1)) * Math.PI) / 180
    return {
      ...o,
      style: {
        left: `${50 + 46 * Math.cos(rad)}%`,
        top: `${52 - 46 * Math.sin(rad)}%`,
      },
    }
  })
})

/**
 * The pile, as a heap rather than a row: cards land on top of one another at
 * whatever angle they fall, newest on top, the way they do on a real table.
 *
 * The scatter is pseudo-random but seeded by position, so a card does not
 * jump to a new angle every time the component re-renders — the heap only
 * ever grows, and what is already down stays where it was.
 */
const heap = computed(() => {
  const n = Math.min(v.value?.pileCount ?? 0, 12)
  const jitter = (i, k) => {
    const x = Math.sin((i + 1) * k) * 10000
    return x - Math.floor(x) - 0.5
  }
  return Array.from({ length: n }, (_, i) => ({
    key: i,
    style: {
      // Centred explicitly, then nudged. A card rotated this far has a
      // bounding box of roughly 126x116, so the spread is kept small enough
      // that the whole heap stays on the felt rather than spilling over it.
      transform: [
        'translate(-50%, -50%)',
        `translate(${jitter(i, 12.9898) * 24}px, ${jitter(i, 78.233) * 14}px)`,
        `rotate(${jitter(i, 43.17) * 44}deg)`,
      ].join(' '),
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
        ? `${name} called ${who(e.accused)} — caught bluffing, ${e.picked} cards`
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

/** The newest event, plus how many cards it left that player holding. */
const latest = computed(() => {
  const h = v.value?.history ?? []
  const e = [...h].reverse().find((x) => narrate(x))
  if (!e) return null
  const left = e.type === 'play' ? (v.value.counts[e.uid] ?? 0) : null
  return {
    text: narrate(e),
    tail:
      left === null
        ? ''
        : left === 0
          ? 'and is out of cards'
          : `left with ${left} card${left === 1 ? '' : 's'}`,
    mine: e.uid === bluff.value.me,
  }
})

/** The three before it, so the table reads as a short running commentary. */
const feed = computed(() =>
  [...(v.value?.history ?? [])]
    .reverse()
    .map(narrate)
    .filter(Boolean)
    .slice(1, 4),
)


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
  if (!bluff.value.myTurn) return `${who(view.turnUid)} is thinking…`
  if (!view.rank) return 'Your turn — open with any rank.'
  return `Playing ${claimWord.value}s.`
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
 * The hand sits as one fanned deck rather than a row that scrolls away. The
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
  // What a lifted card needs on top of its sliver to stand clear of the next.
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

const tilt = (i, n) => (n < 2 ? 0 : (i - (n - 1) / 2) * Math.min(3, 26 / n))
</script>

<template>
  <div v-if="v" class="relative flex flex-1 flex-col">
    <slot name="chat" />

    <!-- The table ---------------------------------------------------------- -->
    <div class="relative mt-1 h-[20.5rem] w-full">
      <div
        class="absolute left-1/2 top-[52%] h-[14rem] w-[18.5rem] -translate-x-1/2 -translate-y-1/2 rounded-[50%] border-[3px] border-white/15 bg-violet-800/45 shadow-[inset_0_8px_24px_rgba(0,0,0,0.35)]"
        aria-hidden="true"
      />

      <!-- what is actually on the table -->
      <div
        class="absolute left-1/2 top-[52%] flex -translate-x-1/2 -translate-y-1/2 flex-col items-center"
      >
        <!--
          Sized to hold the heap at its widest. A 74x104 card turned 22deg has
          a bounding box of about 108x124, and the scatter adds 24 by 14 on
          top, so 150x142 contains the lot and the felt contains that.
        -->
        <div class="relative h-[142px] w-[150px]">
          <TransitionGroup
            enter-active-class="transition duration-300 ease-out"
            enter-from-class="opacity-0 scale-110"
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
            class="absolute left-1/2 top-1/2 grid h-[104px] w-[74px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-xl border-2 border-dashed border-white/25 text-[0.65rem] font-bold text-white/40"
            >empty</span
          >
          <span
            v-if="v.pileCount"
            class="absolute bottom-0 left-1/2 z-20 grid h-7 min-w-[1.75rem] -translate-x-1/2 translate-y-1/2 place-items-center rounded-full bg-ink px-2 font-display text-sm font-bold text-white shadow-float"
            :title="`${v.pileCount} cards face-down on the table`"
            >{{ v.pileCount }}</span
          >
        </div>

        <span v-if="v.rank" class="pill relative z-20 mt-4 bg-sunny text-ink shadow-float">
          Rank <strong>{{ claimWord }}</strong>
        </span>
        <span v-else class="pill relative z-20 mt-4 bg-white/20 text-white">No rank yet</span>
      </div>

      <!-- everyone else, around the rim -->
      <div
        v-for="o in ring"
        :key="o.uid"
        class="absolute flex w-[4.6rem] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-0.5"
        :style="o.style"
      >
        <span class="relative">
          <PlayerAvatar :seed="o.uid" :size="44" :ring="o.onTurn ? 'turn' : ''" />
          <span
            class="absolute -bottom-1 -right-1 grid h-5 min-w-[1.25rem] place-items-center rounded-full px-1 font-display text-[0.7rem] font-bold text-white"
            :class="o.cards === 0 ? 'bg-coral' : 'bg-ink'"
            :title="`${o.cards} cards in hand`"
            >{{ o.cards }}</span
          >
        </span>
        <span
          class="max-w-full truncate font-display text-xs font-bold"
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
        <span
          v-else-if="o.lastSubmitter"
          class="rounded-full bg-white/25 px-1.5 text-[0.6rem] font-bold text-white"
          >played</span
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
          class="absolute left-1/2 top-[52%] z-30 w-[19rem] -translate-x-1/2 -translate-y-1/2 rounded-4xl p-4 text-center shadow-float"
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

    <!-- What is going on --------------------------------------------------- -->
    <p class="px-2 text-center font-display text-base font-bold text-white">{{ headline }}</p>

    <div class="mt-2 rounded-2xl bg-black/20 px-3 py-2">
      <div class="flex items-center justify-between gap-2">
        <span class="font-display text-xs font-bold uppercase tracking-wide text-white/55">
          On the table
        </span>
        <span class="flex items-center gap-2">
          <span class="pill bg-white/15 py-0.5 text-xs text-white">
            {{ v.pileCount }} card<span v-if="v.pileCount !== 1">s</span>
          </span>
          <span
            v-if="v.discarded"
            class="pill bg-white/10 py-0.5 text-xs text-white/60"
            title="Swept away when a rank ended with everyone passing"
          >
            {{ v.discarded }} cleared
          </span>
        </span>
      </div>

      <p
        v-if="latest"
        class="mt-1 font-display text-sm font-bold leading-snug"
        :class="latest.mine ? 'text-sunny' : 'text-white'"
      >
        {{ latest.text
        }}<span v-if="latest.tail" class="font-body font-semibold text-white/60">
          · {{ latest.tail }}</span
        >
      </p>
      <p v-else class="mt-1 font-display text-sm font-bold text-white/50">Nothing claimed yet.</p>

      <ul v-if="feed.length" class="mt-1 space-y-0.5">
        <li
          v-for="(line, i) in feed"
          :key="i"
          class="truncate text-xs font-semibold"
          :class="i === 0 ? 'text-white/45' : 'text-white/30'"
        >
          {{ line }}
        </li>
      </ul>

      <p v-if="v.passStreak" class="mt-1 text-xs font-semibold text-white/55">
        {{ v.passStreak }} of {{ v.activeCount }} passed in a row — at {{ v.activeCount }} the
        table is cleared.
      </p>
    </div>

    <!-- An offer to stop, when two are left ------------------------------- -->
    <div
      v-if="v.endVote && !v.spectating"
      class="mt-2 rounded-2xl bg-sunny px-3 py-3 text-center"
    >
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
    <div v-if="opening && !v.endVote" class="mt-2">
      <p
        class="mb-1.5 text-center font-display text-xs font-bold uppercase tracking-wide text-white/60"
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
            bluff.claimRank === r ? 'bg-sunny text-ink shadow-float' : 'bg-white/20 text-white'
          "
          @click="bluff.setClaim(r)"
        >
          {{ r }}
        </button>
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

    <!-- Your hand, fanned in one place -------------------------------------- -->
    <div v-else class="mt-auto">
      <div class="mb-1 flex items-baseline justify-between px-1">
        <span class="font-display text-xs font-bold uppercase tracking-wide text-white/60">
          Your hand · {{ bluff.hand.length }}
        </span>
        <span v-if="bluff.selected.length" class="font-display text-xs font-bold text-sunny">
          {{ bluff.selected.length }} selected
        </span>
      </div>

      <div class="no-bar overflow-x-auto pb-1 pt-4">
        <div
          class="relative mx-auto h-[124px]"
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
              :style="{ transform: `rotate(${tilt(i, bluff.hand.length)}deg)` }"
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
    </div>

    <!-- Actions ------------------------------------------------------------ -->
    <div v-if="!v.spectating && !v.endVote" class="pb-3 pt-1 safe-b">
      <div class="flex gap-2">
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

      <p
        v-if="!bluff.myTurn && !canCall"
        class="mt-2 text-center text-xs font-semibold text-white/50"
      >
        Waiting for {{ who(v.turnUid) }}.
      </p>
      <p
        v-else-if="!bluff.myTurn"
        class="mt-2 text-center text-xs font-semibold text-white/55"
      >
        Not your turn — but anyone can call a bluff.
      </p>
      <p
        v-else-if="bluff.selected.length && !bluff.activeRank"
        class="mt-2 text-center text-xs font-bold text-sunny"
      >
        Pick the rank you are claiming.
      </p>
      <p
        v-else-if="!canPass && !v.pendingWin"
        class="mt-2 text-center text-xs font-semibold text-white/55"
      >
        You opened the rank, so you have to play something.
      </p>

      <!-- Down to two: either may offer to call it there. -->
      <button
        v-if="bluff.canEnd"
        type="button"
        class="mt-3 w-full text-center text-xs font-bold text-white/60 underline underline-offset-4"
        @click="bluff.proposeEnd()"
      >
        Just the two of you — offer to end it here
      </button>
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
