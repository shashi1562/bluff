<script setup>
import { computed, onMounted } from 'vue'
import confetti from 'canvas-confetti'
import PlayerAvatar from '../components/PlayerAvatar.vue'
import PopButton from '../components/PopButton.vue'
import Icon from '../components/Icon.vue'

/**
 * Shared by the local game and an online room: `again` is what the primary
 * button does, which is the only thing the two genuinely disagree about.
 */
const props = defineProps({
  source: { type: Object, required: true },
  againLabel: { type: String, default: 'Play again' },
  backLabel: { type: String, default: 'Change the table' },
})
const emit = defineEmits(['again', 'back'])

const bluff = computed(() => props.source)
const winner = computed(() => props.source.view?.winner ?? null)
const iWon = computed(() => winner.value === props.source.me)
const name = computed(() =>
  iWon.value ? 'You' : (props.source.seats[winner.value]?.name ?? 'Somebody'),
)

/** Some environments hand back a canvas with no 2D context; confetti then
 *  throws from inside its own animation frame, where nothing can catch it. */
function canvasWorks() {
  try {
    return Boolean(document.createElement('canvas').getContext('2d'))
  } catch {
    return false
  }
}

onMounted(() => {
  if (props.source.muted || !canvasWorks()) return
  confetti({ particleCount: 90, spread: 70, origin: { y: 0.35 }, disableForReducedMotion: true })
})
</script>

<template>
  <div class="flex flex-1 flex-col items-center pt-4">
    <Icon name="trophy" :size="56" class="animate-bob text-sunny" />
    <h1 class="mt-3 text-center font-display text-3xl font-bold text-white">
      {{ name }} win{{ iWon ? '' : 's' }}!
    </h1>
    <p class="mt-1 text-sm font-semibold text-white/70">
      {{ iWon ? 'Last card down and nobody called it.' : 'Emptied their hand first.' }}
    </p>

    <PlayerAvatar
      :seed="winner ?? 'you'"
      :size="96"
      ring="done"
      class="mt-5 animate-pop-in"
    />

    <div class="card mt-6 w-full p-4">
      <h2 class="font-display text-base font-bold text-ink">Final standings</h2>
      <ul class="mt-2 space-y-1.5">
        <li
          v-for="p in bluff.table"
          :key="p.uid"
          class="flex items-center gap-2.5 rounded-2xl px-2.5 py-2"
          :class="p.winner ? 'bg-sunny/30' : 'bg-surface'"
        >
          <span class="w-5 text-center font-display text-sm font-bold text-ink-faint">
            {{ p.place }}
          </span>
          <PlayerAvatar :seed="p.uid" :size="30" />
          <span class="min-w-0 flex-1 truncate font-display text-sm font-bold text-ink">
            {{ p.uid === bluff.me ? 'You' : bluff.seats[p.uid]?.name }}
          </span>
          <span
            class="rounded-full px-2.5 py-0.5 font-display text-xs font-bold"
            :class="p.winner ? 'bg-grass text-white' : 'bg-surface-sink text-ink-soft'"
          >
            {{ p.winner ? 'out' : `${p.cards} left` }}
          </span>
        </li>
      </ul>
    </div>

    <div class="mt-auto w-full pb-4 pt-6 safe-b">
      <PopButton tone="sunny" size="lg" block @click="emit('again')">
        <Icon name="play" :size="22" /> {{ againLabel }}
      </PopButton>
      <PopButton tone="lilac" size="md" block class="mt-2" @click="emit('back')">
        {{ backLabel }}
      </PopButton>
    </div>
  </div>
</template>
