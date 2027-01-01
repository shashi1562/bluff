<script setup>
import { computed } from 'vue'
import { RED_SUITS, SUIT_GLYPH, cardName } from '../lib/cards.js'

const props = defineProps({
  card: { type: Object, default: null },
  // A back is shown whenever there is no card to show, or face is false.
  face: { type: Boolean, default: true },
  size: { type: String, default: 'md' }, // sm | md | lg
  selected: { type: Boolean, default: false },
  dim: { type: Boolean, default: false },
})

const SIZES = {
  sm: { w: 34, h: 48, corner: 'text-[0.6rem]', pip: 'text-base', r: 'rounded-md' },
  md: { w: 54, h: 76, corner: 'text-[0.72rem]', pip: 'text-2xl', r: 'rounded-lg' },
  lg: { w: 74, h: 104, corner: 'text-sm', pip: 'text-4xl', r: 'rounded-xl' },
}

const s = computed(() => SIZES[props.size] ?? SIZES.md)
const red = computed(() => props.card && RED_SUITS.has(props.card.suit))
const glyph = computed(() => (props.card ? SUIT_GLYPH[props.card.suit] : ''))
const label = computed(() => (props.face && props.card ? cardName(props.card) : 'Face-down card'))
</script>

<template>
  <span
    class="relative inline-grid shrink-0 select-none place-items-center border border-black/10 bg-white transition-transform duration-150"
    :class="[
      s.r,
      selected ? '-translate-y-3 shadow-float ring-[3px] ring-sunny' : 'shadow-card',
      dim ? 'opacity-45' : '',
    ]"
    :style="{ width: `${s.w}px`, height: `${s.h}px` }"
    :aria-label="label"
    role="img"
  >
    <!-- Face -->
    <template v-if="face && card">
      <span
        class="absolute left-[3px] top-[1px] font-display font-bold leading-none"
        :class="[s.corner, red ? 'text-coral-deep' : 'text-ink']"
        >{{ card.rank }}</span
      >
      <span
        class="absolute bottom-[1px] right-[3px] rotate-180 font-display font-bold leading-none"
        :class="[s.corner, red ? 'text-coral-deep' : 'text-ink']"
        >{{ card.rank }}</span
      >
      <span
        class="leading-none"
        :class="[s.pip, red ? 'text-coral-deep' : 'text-ink']"
        aria-hidden="true"
        >{{ glyph }}</span
      >
    </template>

    <!-- Back: the same violet the rest of the game wears. -->
    <span
      v-else
      class="absolute inset-[3px] overflow-hidden"
      :class="s.r"
      style="
        background:
          repeating-linear-gradient(45deg, #6d45de 0 6px, #5b36c4 6px 12px),
          linear-gradient(160deg, #7c5ce6, #4a2ba6);
      "
    >
      <span class="absolute inset-0 grid place-items-center">
        <span class="h-3.5 w-3.5 rotate-45 rounded-[3px] bg-white/35" />
      </span>
    </span>
  </span>
</template>
