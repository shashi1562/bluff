<script setup>
import { computed, onMounted } from 'vue'
import confetti from 'canvas-confetti'
import PlayerAvatar from '../components/PlayerAvatar.vue'
import PopButton from '../components/PopButton.vue'
import Icon from '../components/Icon.vue'

/**
 * Shared by the local game and an online room. Every place is played for, so
 * this is a full table rather than a single winner — and the player left
 * holding the cards gets named, because that is the part people remember.
 */
const props = defineProps({
  source: { type: Object, required: true },
  againLabel: { type: String, default: 'Start a new game' },
  backLabel: { type: String, default: 'Change the table' },
})
const emit = defineEmits(['again', 'back'])

const v = computed(() => props.source.view)
const table = computed(() => props.source.table ?? [])
const winner = computed(() => v.value?.winner ?? null)
const iWon = computed(() => winner.value === props.source.me)
const name = computed(() =>
  iWon.value ? 'You' : (props.source.seats[winner.value]?.name ?? 'Somebody'),
)

const myPlace = computed(() => table.value.find((p) => p.uid === props.source.me)?.place ?? null)
const loser = computed(() => v.value?.lastPlayer ?? null)
const agreed = computed(() =>
  Boolean((v.value?.history ?? []).some((h) => h.type === 'game-over' && h.agreed)),
)

const ordinal = (n) => ['', '1st', '2nd', '3rd'][n] ?? `${n}th`
const medal = (place) => ['', 'bg-sunny text-ink', 'bg-surface-sink text-ink', 'bg-tangerine text-white'][place] ?? 'bg-surface text-ink-soft'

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
  <div class="no-bar flex flex-1 overflow-y-auto flex-col items-center pt-3">
    <Icon name="trophy" :size="50" class="animate-bob text-sunny" />
    <h1 class="mt-2 text-center font-display text-3xl font-bold text-white">
      {{ name }} win{{ iWon ? '' : 's' }}!
    </h1>
    <p v-if="myPlace" class="mt-1 text-sm font-semibold text-white/70">
      {{ iWon ? 'Out first, with nobody able to call it.' : `You finished ${ordinal(myPlace)}.` }}
    </p>
    <p v-if="agreed" class="mt-1 text-xs font-semibold text-white/50">
      Called early, by agreement.
    </p>

    <div class="card mt-5 w-full p-4">
      <h2 class="font-display text-base font-bold text-ink">Final places</h2>
      <ul class="mt-2 space-y-1.5">
        <li
          v-for="p in table"
          :key="p.uid"
          class="flex items-center gap-2.5 rounded-2xl px-2.5 py-2"
          :class="[
            p.place === 1 ? 'bg-sunny/30' : 'bg-surface',
            p.uid === loser ? 'ring-2 ring-coral/40' : '',
          ]"
        >
          <span
            class="grid h-6 w-7 shrink-0 place-items-center rounded-lg font-display text-xs font-bold"
            :class="medal(p.place)"
          >
            {{ ordinal(p.place) }}
          </span>
          <PlayerAvatar :seed="p.uid" :size="30" />
          <span class="min-w-0 flex-1 truncate font-display text-sm font-bold text-ink">
            {{ p.uid === source.me ? 'You' : source.seats[p.uid]?.name }}
          </span>
          <span
            class="shrink-0 rounded-full px-2.5 py-0.5 font-display text-xs font-bold"
            :class="
              p.out ? 'bg-grass text-white' : 'bg-coral text-white'
            "
          >
            {{ p.out ? 'out' : `${p.cards} left` }}
          </span>
        </li>
      </ul>
      <p v-if="loser" class="mt-2 text-center text-xs font-semibold text-ink-faint">
        {{ loser === source.me ? 'You were' : `${source.seats[loser]?.name} was` }} left holding
        the cards.
      </p>
    </div>

    <div class="mt-auto w-full pb-4 pt-5 safe-b">
      <PopButton tone="sunny" size="lg" block @click="emit('again')">
        <Icon name="play" :size="22" /> {{ againLabel }}
      </PopButton>
      <PopButton tone="lilac" size="md" block class="mt-2" @click="emit('back')">
        {{ backLabel }}
      </PopButton>
    </div>
  </div>
</template>
