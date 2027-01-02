<script setup>
import { computed, ref } from 'vue'
import { useRoomStore } from '../../stores/room.js'
import { DIFFICULTIES } from '../../lib/bots.js'
import PopButton from '../../components/PopButton.vue'
import PlayerAvatar from '../../components/PlayerAvatar.vue'
import Icon from '../../components/Icon.vue'

const room = useRoomStore()
const copied = ref(false)

const DECKS = [1, 2, 3]

const short = computed(() => room.MIN_PLAYERS - room.order.length)
const perHand = computed(() =>
  room.order.length ? Math.floor((room.decks * 52) / room.order.length) : 0,
)

async function copyCode() {
  try {
    await navigator.clipboard.writeText(room.code)
    copied.value = true
    setTimeout(() => (copied.value = false), 1600)
  } catch {
    // Clipboard refused — the code is on screen anyway.
  }
}
</script>

<template>
  <div class="no-bar flex flex-1 overflow-y-auto flex-col pt-1">
    <h1 class="text-center font-display text-2xl font-bold text-white">Waiting room</h1>

    <div class="card mt-4 p-5 text-center">
      <p class="font-display text-xs font-bold uppercase tracking-wide text-ink-faint">
        Room code
      </p>
      <button
        type="button"
        class="mt-1 flex w-full items-center justify-center gap-3"
        @click="copyCode"
      >
        <span class="font-display text-4xl font-bold tracking-[0.25em] text-violet-700">{{
          room.code
        }}</span>
        <Icon :name="copied ? 'check' : 'copy'" :size="22" class="text-ink-faint" />
      </button>
      <p class="mt-1 text-xs font-semibold" :class="copied ? 'text-grass' : 'text-ink-faint'">
        {{ copied ? 'Copied — send it to your friends' : 'Tap to copy' }}
      </p>
    </div>

    <div class="card mt-3 p-4">
      <div class="flex items-baseline justify-between">
        <h2 class="font-display text-base font-bold text-ink">
          At the table
        </h2>
        <span class="font-display text-sm font-semibold text-ink-faint">
          {{ room.order.length }} / {{ room.MAX_PLAYERS }}
        </span>
      </div>

      <ul class="mt-2 space-y-1.5">
        <li
          v-for="uid in room.order"
          :key="uid"
          class="flex items-center gap-2.5 rounded-2xl bg-surface px-2.5 py-2"
          :class="room.players[uid]?.online === false ? 'opacity-50' : ''"
        >
          <PlayerAvatar :seed="uid" :size="32" />
          <span class="min-w-0 flex-1 truncate font-display text-sm font-bold text-ink">
            {{ uid === room.me ? 'You' : room.players[uid]?.name }}
            <span v-if="uid === room.hostId" class="text-xs font-bold text-violet-600">· host</span>
            <span v-else-if="room.players[uid]?.bot" class="text-xs font-bold text-ink-faint"
              >· bot</span
            >
          </span>
          <button
            v-if="room.isHost && uid !== room.me"
            type="button"
            class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-sink text-ink-faint transition hover:bg-coral hover:text-white"
            :aria-label="`Remove ${room.players[uid]?.name}`"
            @click="room.removePlayer(uid)"
          >
            <Icon name="close" :size="14" :stroke="2.6" />
          </button>
        </li>
      </ul>

      <PopButton
        v-if="room.isHost && room.order.length < room.MAX_PLAYERS"
        tone="lilac"
        size="sm"
        block
        class="mt-3"
        @click="room.addBot()"
      >
        <Icon name="users" :size="17" /> Add a bot
      </PopButton>
    </div>

    <!-- Host settings -->
    <div v-if="room.isHost" class="card mt-3 p-4">
      <h2 class="font-display text-sm font-bold text-ink-soft">Decks</h2>
      <div class="mt-1.5 grid grid-cols-3 gap-2">
        <button
          v-for="d in DECKS"
          :key="d"
          type="button"
          class="rounded-2xl border-2 px-2 py-2 font-display text-sm font-bold transition"
          :class="
            room.decks === d
              ? 'border-violet-500 bg-violet-600 text-white'
              : 'border-surface-sink bg-surface text-ink'
          "
          @click="room.setDecks(d)"
        >
          {{ d * 52 }}
        </button>
      </div>

      <h2 class="mt-4 font-display text-sm font-bold text-ink-soft">New bots play</h2>
      <div class="mt-1.5 grid grid-cols-3 gap-2">
        <button
          v-for="d in DIFFICULTIES"
          :key="d"
          type="button"
          class="rounded-2xl border-2 px-2 py-2 font-display text-sm font-bold capitalize transition"
          :class="
            room.difficulty === d
              ? 'border-violet-500 bg-violet-600 text-white'
              : 'border-surface-sink bg-surface text-ink'
          "
          @click="((room.difficulty = d), room.save())"
        >
          {{ d }}
        </button>
      </div>
    </div>

    <p
      v-else
      class="mt-3 rounded-2xl bg-black/20 px-3 py-2 text-center text-xs font-bold text-white/70"
    >
      {{ room.players[room.hostId]?.name ?? 'The host' }} sets the decks and starts the game.
    </p>

    <div class="mt-auto pb-4 pt-5 safe-b">
      <p class="mb-2 text-center text-xs font-bold text-white/70">
        {{ room.decks * 52 }} cards · about {{ perHand }} each
      </p>
      <PopButton
        v-if="room.isHost"
        tone="sunny"
        size="lg"
        block
        :disabled="!room.canStart || room.busy"
        @click="room.start()"
      >
        <Icon name="play" :size="22" />
        {{ short > 0 ? `${short} more player${short === 1 ? '' : 's'} needed` : 'Deal' }}
      </PopButton>
      <p v-else class="text-center text-sm font-bold text-white/75 animate-bob">
        Waiting for the host…
      </p>
    </div>
  </div>
</template>
