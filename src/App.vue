<script setup>
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useBluffStore } from './stores/bluff.js'
import Icon from './components/Icon.vue'
import HomeView from './views/HomeView.vue'
import TableView from './views/TableView.vue'
import WinnerView from './views/WinnerView.vue'

const bluff = useBluffStore()

const views = { home: HomeView, table: TableView, over: WinnerView }
const current = computed(() => views[bluff.phase] ?? HomeView)
const inGame = computed(() => bluff.phase !== 'home')

onMounted(() => bluff.init())
onBeforeUnmount(() => bluff.stop())
</script>

<template>
  <div class="sky-bg" aria-hidden="true" />
  <div class="sky-dots" aria-hidden="true" />

  <div class="mx-auto flex min-h-[100svh] w-full max-w-[30rem] flex-col px-4">
    <header class="flex items-center justify-between gap-2 py-3">
      <button
        v-if="inGame"
        type="button"
        class="grid h-10 w-10 place-items-center glass text-lg"
        aria-label="Leave the game"
        @click="bluff.quit()"
      >
        <Icon name="exit" :size="20" />
      </button>
      <span v-else class="pill bg-white/20 text-white">
        <Icon name="cards" :size="16" /> 3–8 players
      </span>

      <span v-if="inGame && bluff.view" class="pill bg-white/20 text-white">
        {{ bluff.view.order.length }} players · {{ bluff.settings.decks }}
        deck<span v-if="bluff.settings.decks !== 1">s</span>
      </span>

      <button
        type="button"
        class="grid h-10 w-10 place-items-center glass text-base"
        :aria-pressed="bluff.muted"
        :aria-label="bluff.muted ? 'Unmute' : 'Mute'"
        @click="bluff.setMute(!bluff.muted)"
      >
        <Icon :name="bluff.muted ? 'volume-x' : 'volume'" :size="19" />
      </button>
    </header>

    <main class="flex flex-1 flex-col">
      <Transition
        mode="out-in"
        enter-active-class="transition duration-250 ease-out"
        enter-from-class="opacity-0 translate-y-3"
        leave-active-class="transition duration-150 ease-in"
        leave-to-class="opacity-0 -translate-y-2"
      >
        <component :is="current" :key="bluff.phase" />
      </Transition>
    </main>
  </div>
</template>
