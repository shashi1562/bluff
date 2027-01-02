<script setup>
import { useRoomStore } from '../../stores/room.js'
import { useShellStore } from '../../stores/shell.js'
import { normaliseRoomCode } from '../../lib/room.js'
import PopButton from '../../components/PopButton.vue'
import PlayerAvatar from '../../components/PlayerAvatar.vue'
import PlayingCard from '../../components/PlayingCard.vue'
import Icon from '../../components/Icon.vue'

const room = useRoomStore()
const shell = useShellStore()

const DECKS = [
  { v: 1, l: '1 deck', n: '52' },
  { v: 2, l: '2 decks', n: '104' },
  { v: 3, l: '3 decks', n: '156' },
]

function onCode(e) {
  room.codeInput = normaliseRoomCode(e.target.value)
}
</script>

<template>
  <div class="no-bar flex flex-1 overflow-y-auto flex-col pt-1">
    <div class="flex justify-center gap-1.5">
      <PlayingCard :card="{ rank: 'A', suit: 'S' }" size="md" class="-rotate-12" />
      <PlayingCard :face="false" size="md" class="translate-y-1" />
      <PlayingCard :card="{ rank: 'K', suit: 'H' }" size="md" class="rotate-12" />
    </div>

    <h1 class="mt-4 text-center font-display text-4xl font-bold tracking-tight text-white">
      BLUFF
    </h1>
    <p class="mt-1 text-center text-sm font-semibold text-white/75">
      Everyone on their own phone. 3–8 players.
    </p>

    <div class="card mt-5 p-5">
      <label class="font-display text-sm font-bold text-ink-soft" for="yourname">Your name</label>
      <div class="mt-1.5 flex items-center gap-2">
        <PlayerAvatar :seed="room.name || 'you'" :size="40" />
        <input
          id="yourname"
          v-model="room.name"
          type="text"
          maxlength="14"
          autocomplete="off"
          spellcheck="false"
          placeholder="You"
          class="h-11 w-full rounded-2xl border-2 border-surface-sink bg-surface px-3 font-body text-base font-bold text-ink placeholder:font-normal placeholder:text-ink-faint focus:border-violet-500 focus:outline-none"
        />
      </div>

      <h2 class="mt-5 font-display text-sm font-bold text-ink-soft">Decks</h2>
      <div class="mt-1.5 grid grid-cols-3 gap-2">
        <button
          v-for="d in DECKS"
          :key="d.v"
          type="button"
          class="rounded-2xl border-2 px-2 py-2 text-center transition"
          :class="
            room.decks === d.v
              ? 'border-violet-500 bg-violet-600 text-white'
              : 'border-surface-sink bg-surface text-ink'
          "
          @click="room.setDecks(d.v)"
        >
          <span class="block font-display text-sm font-bold">{{ d.l }}</span>
          <span class="block text-[0.7rem] font-semibold opacity-70">{{ d.n }} cards</span>
        </button>
      </div>
      <p class="mt-1.5 text-xs font-semibold text-ink-faint">
        Only the host's choice counts — you can change it in the room.
      </p>

      <PopButton
        tone="grass"
        size="md"
        block
        class="mt-4"
        :disabled="room.busy"
        @click="room.create()"
      >
        <Icon name="play" :size="19" /> Open a room
      </PopButton>

      <div class="my-4 flex items-center gap-3">
        <span class="h-px flex-1 bg-surface-sink" />
        <span class="font-display text-xs font-bold uppercase text-ink-faint">or join one</span>
        <span class="h-px flex-1 bg-surface-sink" />
      </div>

      <div class="flex gap-2">
        <input
          :value="room.codeInput"
          type="text"
          inputmode="latin"
          autocapitalize="characters"
          autocomplete="off"
          spellcheck="false"
          maxlength="6"
          placeholder="CODE"
          aria-label="Room code"
          class="h-12 w-full rounded-2xl border-2 border-surface-sink bg-surface px-3 text-center font-display text-xl font-bold uppercase tracking-[0.3em] text-ink placeholder:tracking-normal placeholder:text-ink-faint focus:border-violet-500 focus:outline-none"
          @input="onCode"
          @keyup.enter="room.join()"
        />
        <PopButton
          tone="violet"
          size="md"
          :disabled="room.busy || room.codeInput.length !== 6"
          @click="room.join()"
        >
          Join
        </PopButton>
      </div>
    </div>

    <div class="mt-auto pb-4 pt-5 safe-b">
      <button
        type="button"
        class="w-full text-center text-sm font-bold text-white/70 underline underline-offset-4"
        @click="shell.mode = 'local'"
      >
        Play against bots on this phone instead
      </button>
    </div>

    <Transition
      enter-active-class="transition duration-200"
      enter-from-class="opacity-0 translate-y-2"
      leave-active-class="transition duration-200"
      leave-to-class="opacity-0"
    >
      <p
        v-if="room.error"
        class="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-[26rem] rounded-2xl bg-coral px-4 py-3 text-center font-display text-sm font-bold text-white shadow-float"
        role="status"
      >
        {{ room.error }}
      </p>
    </Transition>
  </div>
</template>
