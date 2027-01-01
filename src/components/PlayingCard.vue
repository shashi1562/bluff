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
  sm: { w: 34, h: 48, corner: 'text-[0.62rem]', mini: 7, pip: 'text-base', r: 'rounded-[5px]' },
  md: { w: 54, h: 76, corner: 'text-sm', mini: 10, pip: 'text-2xl', r: 'rounded-[7px]' },
  lg: { w: 74, h: 104, corner: 'text-lg', mini: 13, pip: 'text-[2.1rem]', r: 'rounded-[10px]' },
}

const s = computed(() => SIZES[props.size] ?? SIZES.md)
const red = computed(() => props.card && RED_SUITS.has(props.card.suit))
const glyph = computed(() => (props.card ? SUIT_GLYPH[props.card.suit] : ''))
const label = computed(() =>
  props.face && props.card ? cardName(props.card) : 'Face-down card',
)
const ink = computed(() => (red.value ? 'text-[#E0453F]' : 'text-[#1F1B33]'))
</script>

<template>
  <!--
    No position utility on the root, deliberately. A caller that needs to
    place a card gives it `absolute`, and Tailwind emits `.relative` after
    `.absolute`, so a `relative` here would quietly win and drop the card
    back into normal flow — which is how a fanned pile ends up wrapping
    across the table instead of stacking on it. The positioning context the
    face and back need lives on the inner span instead.
  -->
  <span
    class="inline-block shrink-0 select-none overflow-hidden bg-white transition-transform duration-150"
    :class="[
      s.r,
      selected ? 'shadow-float ring-[3px] ring-sunny' : 'shadow-[0_4px_10px_-2px_rgba(26,16,60,0.45)]',
      dim ? 'opacity-50' : '',
    ]"
    :style="{ width: `${s.w}px`, height: `${s.h}px` }"
    :aria-label="label"
    role="img"
  >
    <span class="relative block h-full w-full">
    <!-- Face -------------------------------------------------------------- -->
    <template v-if="face && card">
      <!-- index, top left -->
      <span class="absolute left-[7%] top-[3%] flex flex-col items-center leading-none">
        <span class="font-display font-bold" :class="[s.corner, ink]">{{ card.rank }}</span>
        <span
          class="leading-none"
          :class="ink"
          :style="{ fontSize: `${s.mini}px`, marginTop: '1px' }"
          aria-hidden="true"
          >{{ glyph }}</span
        >
      </span>

      <!-- the big one, sitting low and right the way a real face does -->
      <span
        class="absolute bottom-[14%] right-[12%] leading-none opacity-95"
        :class="[s.pip, ink]"
        aria-hidden="true"
        >{{ glyph }}</span
      >

      <!-- index again, upside down -->
      <span
        class="absolute bottom-[3%] right-[7%] flex rotate-180 flex-col items-center leading-none"
      >
        <span class="font-display font-bold" :class="[s.corner, ink]">{{ card.rank }}</span>
        <span
          class="leading-none"
          :class="ink"
          :style="{ fontSize: `${s.mini}px`, marginTop: '1px' }"
          aria-hidden="true"
          >{{ glyph }}</span
        >
      </span>
    </template>

    <!-- Back: the same violet the rest of the game wears ------------------- -->
    <span
      v-else
      class="absolute inset-[3px] overflow-hidden"
      :class="s.r"
      style="
        background:
          repeating-linear-gradient(
            48deg,
            rgba(255, 255, 255, 0.14) 0 5px,
            rgba(255, 255, 255, 0) 5px 11px
          ),
          linear-gradient(155deg, #8a6ae8 0%, #6d45de 52%, #5a34bd 100%);
      "
    >
      <span class="absolute inset-0 grid place-items-center">
        <span
          class="rotate-45 rounded-[4px] bg-white/25"
          :style="{ width: `${s.mini + 4}px`, height: `${s.mini + 4}px` }"
        />
      </span>
    </span>
    </span>
  </span>
</template>
