<script setup>
import { computed } from 'vue'
import { RANKS, RANK_NAME } from '../lib/cards.js'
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

/** The face-down stack in the middle, capped so a huge pile still fits. */
const pileCards = computed(() => Math.min(v.value?.pileCount ?? 0, 6))

const claimWord = computed(() => {
  const r = bluff.value.activeRank
  return r ? (RANK_NAME[r] ?? r) : ''
})

const headline = computed(() => {
  const view = v.value
  if (!view) return ''
  if (bluff.value.revealing) return view.reveal.bluffing ? 'Caught bluffing!' : 'That was honest.'
  if (view.pendingWin) {
    const who = bluff.value.seats[view.pendingWin]?.name ?? 'They'
    return view.pendingWin === bluff.value.me
      ? 'Your last card is down — can they call it?'
      : `${who} is out of cards. Call it or let it go.`
  }
  if (!bluff.value.myTurn) {
    const who = bluff.value.seats[view.turnUid]?.name ?? ''
    return `${who} is thinking…`
  }
  if (!view.rank) return 'Your turn — open with any rank.'
  return `Playing ${claimWord.value}s.`
})

const lastLine = computed(() => {
  const h = v.value?.history ?? []
  for (let i = h.length - 1; i >= 0; i--) {
    const e = h[i]
    const who = (uid) => (uid === bluff.value.me ? 'You' : (bluff.value.seats[uid]?.name ?? '?'))
    if (e.type === 'play') {
      return `${who(e.uid)} put down ${e.count} × ${RANK_NAME[e.rank] ?? e.rank}`
    }
    if (e.type === 'pass') return `${who(e.uid)} passed`
    if (e.type === 'challenge') {
      return e.bluffing
        ? `${who(e.uid)} caught ${who(e.accused)} — ${e.picked} cards`
        : `${who(e.accused)} was honest — ${who(e.uid)} took ${e.picked}`
    }
    if (e.type === 'rank-ended') return 'Everyone passed — rank over'
  }
  return 'Cards dealt.'
})

const canPass = computed(
  () => bluff.value.myTurn && !bluff.value.revealing && v.value?.legal.includes('pass'),
)
const canCall = computed(
  () => bluff.value.myTurn && !bluff.value.revealing && v.value?.legal.includes('challenge'),
)
const opening = computed(
  () => bluff.value.myTurn && !v.value?.rank && !v.value?.pendingWin,
)
</script>

<template>
  <div v-if="v" class="relative flex flex-1 flex-col">
    <slot name="chat" />

    <!-- Opponents --------------------------------------------------------- -->
    <div class="flex justify-center gap-2">
      <div
        v-for="o in bluff.opponents"
        :key="o.uid"
        class="flex w-[4.4rem] flex-col items-center gap-1 rounded-2xl px-1 py-2 transition"
        :class="o.onTurn ? 'bg-white/20' : ''"
      >
        <span class="relative">
          <PlayerAvatar :seed="o.uid" :size="42" :ring="o.onTurn ? 'turn' : ''" />
          <span
            class="absolute -bottom-1 -right-1 grid h-5 min-w-[1.25rem] place-items-center rounded-full px-1 font-display text-[0.7rem] font-bold text-white"
            :class="o.cards === 0 ? 'bg-coral' : 'bg-ink'"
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
    </div>

    <!-- The middle -------------------------------------------------------- -->
    <div class="relative mt-3 flex flex-1 flex-col items-center justify-center">
      <p class="px-2 text-center font-display text-base font-bold text-white">{{ headline }}</p>

      <!-- Pile -->
      <div class="relative mt-4 grid h-[104px] place-items-center">
        <PlayingCard
          v-for="i in pileCards"
          :key="i"
          :face="false"
          size="lg"
          class="absolute"
          :style="{
            transform: `translate(${(i - 3) * 5}px, ${(i - 3) * -3}px) rotate(${(i - 3) * 4}deg)`,
          }"
        />
        <span
          v-if="!v.pileCount"
          class="grid h-[104px] w-[74px] place-items-center rounded-xl border-2 border-dashed border-white/30 text-center text-[0.65rem] font-bold text-white/50"
          >empty</span
        >
      </div>

      <p class="mt-3 font-display text-sm font-bold text-white/80">
        {{ v.pileCount }} card<span v-if="v.pileCount !== 1">s</span> on the table
      </p>

      <!-- Rank and pass counter -->
      <div class="mt-3 flex flex-wrap items-center justify-center gap-2">
        <span v-if="v.rank" class="pill bg-sunny text-ink">
          Rank <strong>{{ claimWord }}</strong>
        </span>
        <span v-else class="pill bg-white/20 text-white">No rank yet</span>
        <span v-if="v.lastPlay" class="pill bg-white/20 text-white">
          claimed {{ v.lastPlay.count }}
        </span>
        <span
          v-if="v.passStreak"
          class="pill bg-white/20 text-white"
          :title="`${v.passStreak} of ${v.order.length} players have passed in a row`"
        >
          <Icon name="chevron" :size="14" /> {{ v.passStreak }}/{{ v.order.length }} passed
        </span>
      </div>

      <p class="mt-2 px-3 text-center text-xs font-semibold text-white/60">{{ lastLine }}</p>

      <!-- Challenge reveal -->
      <Transition
        enter-active-class="transition duration-200"
        enter-from-class="opacity-0 scale-90"
        leave-active-class="transition duration-200"
        leave-to-class="opacity-0"
      >
        <div
          v-if="bluff.revealing"
          class="absolute inset-x-0 top-1/2 z-30 mx-auto w-[19rem] -translate-y-1/2 rounded-4xl p-4 text-center shadow-float"
          :class="v.reveal.bluffing ? 'bg-coral' : 'bg-grass'"
          role="status"
        >
          <p class="font-display text-lg font-bold text-white">
            {{ v.reveal.bluffing ? 'Bluff!' : 'Honest.' }}
          </p>
          <p class="text-xs font-bold text-white/85">
            claimed {{ v.reveal.cards.length }} ×
            {{ RANK_NAME[v.reveal.rank] ?? v.reveal.rank }}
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
            {{ v.reveal.collector === bluff.me ? 'You take' : `${bluff.seats[v.reveal.collector]?.name} takes` }}
            {{ v.reveal.pileSize }} cards
          </p>
        </div>
      </Transition>
    </div>

    <!-- Rank picker, only when opening a fresh round ----------------------- -->
    <div v-if="opening" class="mt-2">
      <p class="mb-1.5 text-center font-display text-xs font-bold uppercase tracking-wide text-white/60">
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

    <!-- Hand --------------------------------------------------------------- -->
    <div class="mt-3">
      <div class="mb-1.5 flex items-baseline justify-between px-1">
        <span class="font-display text-xs font-bold uppercase tracking-wide text-white/60">
          Your hand · {{ bluff.hand.length }}
        </span>
        <span v-if="bluff.selected.length" class="font-display text-xs font-bold text-sunny">
          {{ bluff.selected.length }} selected
        </span>
      </div>
      <div class="no-bar -mx-4 overflow-x-auto px-4 pb-3 pt-3">
        <div class="flex gap-1.5">
          <button
            v-for="card in bluff.hand"
            :key="card.id"
            type="button"
            class="shrink-0"
            :aria-pressed="bluff.selected.includes(card.id)"
            @click="bluff.toggleCard(card.id)"
          >
            <PlayingCard
              :card="card"
              size="lg"
              :selected="bluff.selected.includes(card.id)"
              :dim="!bluff.myTurn || bluff.revealing"
            />
          </button>
        </div>
      </div>
    </div>

    <!-- Actions ------------------------------------------------------------ -->
    <div class="pb-3 safe-b">
      <div class="flex gap-2">
        <PopButton
          v-if="canCall"
          tone="coral"
          size="md"
          class="flex-1"
          @click="bluff.callBluff()"
        >
          <Icon name="eye" :size="19" /> Bluff!
        </PopButton>
        <PopButton
          v-if="!v.pendingWin"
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
          tone="lilac"
          size="md"
          :class="canCall && !v.pendingWin ? '' : 'flex-1'"
          :disabled="!canPass"
          @click="bluff.passTurn()"
        >
          Pass
        </PopButton>
      </div>
      <p
        v-if="bluff.myTurn && !v.pendingWin && bluff.selected.length && !bluff.activeRank"
        class="mt-2 text-center text-xs font-bold text-sunny"
      >
        Pick the rank you are claiming.
      </p>
      <p
        v-else-if="bluff.myTurn && !canPass && !v.pendingWin"
        class="mt-2 text-center text-xs font-semibold text-white/55"
      >
        You opened the rank, so you have to play something.
      </p>
    </div>

    <!-- A rejected move says why -->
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
