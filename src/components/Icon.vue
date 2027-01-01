<script setup>
import { computed } from 'vue'

const props = defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 24 },
  stroke: { type: Number, default: 2.1 },
})

// Hand-drawn 24x24 set. Line icons share a stroke weight and round caps so
// they read as one family; the trophy is solid, where an outline looks weedy.
// `chat`, `users`, `globe`, `copy` and `check` are here for the online lobby.
const LINE = {
  eye: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z|M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  chat: 'M21 11.5a8 8 0 0 1-8.5 8 9 9 0 0 1-3.6-.7L4 20.5l1.4-4.2A8 8 0 0 1 12.5 3.5a8 8 0 0 1 8.5 8Z|M9 11h.01|M12 11h.01|M15 11h.01',
  users: 'M16 20v-1.8a3.6 3.6 0 0 0-3.6-3.6H6.6A3.6 3.6 0 0 0 3 18.2V20|M9.5 11.2a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2|M21 20v-1.8a3.6 3.6 0 0 0-2.7-3.5|M15.5 4.2a3.6 3.6 0 0 1 0 7',
  cards: 'M5.2 8.6 13 6.3a1.8 1.8 0 0 1 2.2 1.2l2.7 9a1.8 1.8 0 0 1-1.2 2.2l-7.8 2.3a1.8 1.8 0 0 1-2.2-1.2l-2.7-9a1.8 1.8 0 0 1 1.2-2.2Z|M11.6 3.2 18.4 2a1.8 1.8 0 0 1 2.1 1.5l1.3 7.4',
  play: 'M8 5.5v13l10.5-6.5z',
  exit: 'M15 4.5h2.5A2.5 2.5 0 0 1 20 7v10a2.5 2.5 0 0 1-2.5 2.5H15|M10 16l-4-4 4-4|M6 12h10',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z|M3.4 9.5h17.2|M3.4 14.5h17.2|M12 3a14 14 0 0 1 0 18|M12 3a14 14 0 0 0 0 18',
  copy: 'M9.5 9.5h9a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 8 20v-9A1.5 1.5 0 0 1 9.5 9.5Z|M5 15.5A1.5 1.5 0 0 1 3.5 14V5A1.5 1.5 0 0 1 5 3.5h9A1.5 1.5 0 0 1 15.5 5',
  check: 'M4.5 12.8 9.5 17.5 19.5 6.8',
  close: 'M6 6l12 12M18 6 6 18',
  chevron: 'M6 9.5 12 15.5 18 9.5',
  volume: 'M11 5 6.5 8.8H3.5v6.4h3L11 19z|M15.2 9.2a4 4 0 0 1 0 5.6|M18 6.5a8 8 0 0 1 0 11',
  'volume-x': 'M11 5 6.5 8.8H3.5v6.4h3L11 19z|M16 9.5l5 5|M21 9.5l-5 5',
}

const SOLID = {
  trophy:
    'M6.6 3h10.8v1.9h3.3v2.4a4.9 4.9 0 0 1-4.1 4.8 5 5 0 0 1-3.4 3v2.6h3.5V21H7.3v-3.3h3.5v-2.6a5 5 0 0 1-3.4-3A4.9 4.9 0 0 1 3.3 7.3V4.9h3.3Zm0 3.8H5.2v.5a3 3 0 0 0 1.4 2.4Zm10.8 0v2.9a3 3 0 0 0 1.4-2.4v-.5Z',
}

const parts = computed(() => (LINE[props.name] ?? '').split('|').filter(Boolean))
const solid = computed(() => SOLID[props.name] ?? null)
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    class="shrink-0"
  >
    <path v-if="solid" :d="solid" fill="currentColor" />
    <path
      v-for="(d, i) in parts"
      :key="i"
      :d="d"
      stroke="currentColor"
      :stroke-width="stroke"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
