<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useBluffStore } from './stores/bluff.js'
import { useRoomStore } from './stores/room.js'
import { useShellStore } from './stores/shell.js'
import Icon from './components/Icon.vue'
import HomeView from './views/HomeView.vue'
import TableView from './views/TableView.vue'
import WinnerView from './views/WinnerView.vue'
import HomeOnline from './views/online/HomeOnline.vue'
import LobbyView from './views/online/LobbyView.vue'
import OnlineTable from './views/online/OnlineTable.vue'

const bluff = useBluffStore()
const room = useRoomStore()
const shell = useShellStore()

const online = computed(() => shell.mode === 'online')
const store = computed(() => (online.value ? room : bluff))
const phase = computed(() => store.value.phase)

const localViews = { home: HomeView, table: TableView, over: WinnerView }
const onlineViews = { home: HomeOnline, lobby: LobbyView, table: OnlineTable, over: WinnerView }
const current = computed(() =>
  online.value ? (onlineViews[phase.value] ?? HomeOnline) : (localViews[phase.value] ?? HomeView),
)

const inGame = computed(() => phase.value !== 'home')
const muted = computed(() => store.value.muted)

/**
 * Only the screens that take a store get one. Spreading it over every view
 * would land the object on a root element as a stringified attribute.
 */
const viewProps = computed(() => {
  if (phase.value === 'over') {
    return {
      source: store.value,
      againLabel: online.value && !room.isHost ? 'Back to the room' : 'Start a new game',
      backLabel: online.value ? 'Leave the room' : 'Change the table',
    }
  }
  if (phase.value === 'table' && !online.value) return { source: bluff }
  return {}
})

const copied = ref(false)
async function copyCode() {
  try {
    await navigator.clipboard.writeText(room.code)
    copied.value = true
    setTimeout(() => (copied.value = false), 1600)
  } catch {
    // Clipboard refused — the code is on screen anyway.
  }
}

function leave() {
  if (online.value) room.leave()
  else bluff.quit()
}

function again() {
  // Online, "play again" means dealing the same room a fresh hand; the host
  // is the only one who can, so everyone else goes back to the lobby.
  if (!online.value) return bluff.start()
  if (room.isHost) return room.playAgain()
  room.phase = 'lobby'
}

onMounted(() => {
  bluff.init()
  room.init()
  // A ?demo=1 link is an invitation to play against bots right away.
  if (room.demo) room.create()
})
onBeforeUnmount(() => {
  bluff.stop()
  room.teardown()
})
</script>

<template>
  <div class="sky-bg" aria-hidden="true" />
  <div class="sky-dots" aria-hidden="true" />

  <div class="mx-auto flex h-[100svh] w-full max-w-[30rem] flex-col overflow-hidden px-4">
    <header class="flex shrink-0 items-start justify-between gap-2 py-2">
      <button
        v-if="inGame"
        type="button"
        class="grid h-11 w-11 place-items-center rounded-2xl border border-white/15 bg-white/10 text-white backdrop-blur-sm transition active:scale-95"
        :aria-label="online ? 'Leave the room' : 'Leave the game'"
        @click="leave"
      >
        <Icon name="exit" :size="22" />
      </button>
      <span v-else class="pill bg-white/15 py-2 text-white">
        <Icon :name="online ? 'globe' : 'cards'" :size="16" />
        {{ online ? 'Online' : 'Bots' }} · 3–8
      </span>

      <div v-if="online && inGame" class="flex min-w-0 flex-1 items-center justify-center gap-2">
        <button
          type="button"
          class="flex min-w-0 items-center gap-2 rounded-full border border-white/15 bg-white/10 px-4 py-2.5 backdrop-blur-sm transition active:scale-95"
          :aria-label="`Room code ${room.code}, tap to copy`"
          @click="copyCode"
        >
          <span class="font-display text-base font-bold text-white">Room</span>
          <strong class="font-display text-base tracking-widest text-sunny">{{ room.code }}</strong>
          <Icon :name="copied ? 'check' : 'copy'" :size="16" class="shrink-0 text-white/60" />
        </button>
        <span
          class="flex shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-2.5 backdrop-blur-sm"
          :title="`${room.order.length} players`"
        >
          <span class="h-2.5 w-2.5 rounded-full bg-grass shadow-[0_0_8px_rgba(43,194,74,0.8)]" />
          <span class="font-display text-base font-bold text-white">{{ room.order.length }}</span>
        </span>
      </div>
      <span v-else-if="inGame && store.view" class="pill bg-white/15 py-2 text-white">
        {{ store.view.order.length }} players · {{ store.view.decks }}
        deck<span v-if="store.view.decks !== 1">s</span>
      </span>

      <button
        type="button"
        class="grid h-11 w-11 place-items-center rounded-2xl border border-white/15 bg-white/10 text-white backdrop-blur-sm transition active:scale-95"
        :aria-pressed="muted"
        :aria-label="muted ? 'Unmute' : 'Mute'"
        @click="store.setMute(!muted)"
      >
        <Icon :name="muted ? 'volume-x' : 'volume'" :size="21" />
      </button>
    </header>

    <p
      v-if="online && room.demo && inGame"
      class="mb-2 rounded-xl bg-black/20 px-3 py-1.5 text-center text-[0.7rem] font-semibold text-white/70"
    >
      Demo mode — the other players are bots on this device
    </p>

    <main class="flex min-h-0 flex-1 flex-col">
      <Transition
        mode="out-in"
        enter-active-class="transition duration-250 ease-out"
        enter-from-class="opacity-0 translate-y-3"
        leave-active-class="transition duration-150 ease-in"
        leave-to-class="opacity-0 -translate-y-2"
      >
        <component
          :is="current"
          :key="`${shell.mode}-${phase}`"
          v-bind="viewProps"
          @again="again"
          @back="leave"
        />
      </Transition>
    </main>
  </div>
</template>
