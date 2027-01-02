<script setup>
import { computed } from 'vue'
import { useBluffStore } from '../stores/bluff.js'
import { useShellStore } from '../stores/shell.js'
import { DIFFICULTIES } from '../lib/bots.js'
import { MIN_PLAYERS } from '../lib/bluff.js'
import PopButton from '../components/PopButton.vue'
import PlayerAvatar from '../components/PlayerAvatar.vue'
import PlayingCard from '../components/PlayingCard.vue'
import Icon from '../components/Icon.vue'

const bluff = useBluffStore()
const shell = useShellStore()

const DECKS = [
  { v: 1, l: '1 deck', n: '52 cards' },
  { v: 2, l: '2 decks', n: '104 cards' },
  { v: 3, l: '3 decks', n: '156 cards' },
]
const SKILL = {
  easy: 'Plays it straight, rarely calls.',
  medium: 'Bluffs when it helps, counts the obvious.',
  hard: 'Reads the table and will catch you.',
}

const perHand = computed(() =>
  Math.floor(bluff.totalCards / bluff.playerCount),
)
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
      Dump your cards. Lie about them. Don't get caught.
    </p>

    <div class="card mt-5 p-5">
      <label class="font-display text-sm font-bold text-ink-soft" for="yourname">Your name</label>
      <div class="mt-1.5 flex items-center gap-2">
        <PlayerAvatar :seed="bluff.settings.name || 'you'" :size="40" />
        <input
          id="yourname"
          v-model="bluff.settings.name"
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
          class="rounded-2xl border-2 px-2 py-2.5 text-center transition"
          :class="
            bluff.settings.decks === d.v
              ? 'border-violet-500 bg-violet-600 text-white'
              : 'border-surface-sink bg-surface text-ink'
          "
          @click="((bluff.settings.decks = d.v), bluff.save())"
        >
          <span class="block font-display text-sm font-bold">{{ d.l }}</span>
          <span class="block text-[0.7rem] font-semibold opacity-70">{{ d.n }}</span>
        </button>
      </div>

      <h2 class="mt-5 font-display text-sm font-bold text-ink-soft">
        Opponents
        <span class="font-body font-semibold text-ink-faint">· bots on this device</span>
      </h2>
      <div class="mt-1.5 flex items-center gap-3">
        <button
          type="button"
          class="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-surface text-ink disabled:opacity-30"
          :disabled="bluff.settings.bots <= MIN_PLAYERS - 1"
          aria-label="One fewer opponent"
          @click="((bluff.settings.bots = bluff.clampBots(bluff.settings.bots - 1)), bluff.save())"
        >
          <Icon name="close" :size="15" :stroke="2.6" />
        </button>
        <span class="flex flex-1 justify-center gap-1">
          <PlayerAvatar
            v-for="i in bluff.settings.bots"
            :key="i"
            :seed="`bot-${i}`"
            :size="32"
          />
        </span>
        <button
          type="button"
          class="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-surface text-ink disabled:opacity-30"
          :disabled="bluff.playerCount >= 8"
          aria-label="One more opponent"
          @click="((bluff.settings.bots = bluff.clampBots(bluff.settings.bots + 1)), bluff.save())"
        >
          <span class="font-display text-lg font-bold leading-none">+</span>
        </button>
      </div>

      <h2 class="mt-5 font-display text-sm font-bold text-ink-soft">How sharp?</h2>
      <div class="mt-1.5 grid grid-cols-3 gap-2">
        <button
          v-for="d in DIFFICULTIES"
          :key="d"
          type="button"
          class="rounded-2xl border-2 px-2 py-2 font-display text-sm font-bold capitalize transition"
          :class="
            bluff.settings.difficulty === d
              ? 'border-violet-500 bg-violet-600 text-white'
              : 'border-surface-sink bg-surface text-ink'
          "
          @click="((bluff.settings.difficulty = d), bluff.save())"
        >
          {{ d }}
        </button>
      </div>
      <p class="mt-1.5 text-xs font-semibold text-ink-faint">
        {{ SKILL[bluff.settings.difficulty] }}
      </p>

      <p class="mt-5 rounded-2xl bg-surface px-3 py-2 text-center text-xs font-bold text-ink-soft">
        {{ bluff.playerCount }} players · {{ bluff.totalCards }} cards ·
        about {{ perHand }} each
      </p>
    </div>

    <div class="mt-auto pb-4 pt-5 safe-b">
      <PopButton tone="sunny" size="lg" block @click="bluff.start()">
        <Icon name="play" :size="22" /> Deal
      </PopButton>
      <p class="mt-3 text-center text-xs font-semibold text-white/55">
        Whoever holds the Ace of Spades goes first.
      </p>
      <button
        type="button"
        class="mt-4 w-full text-center text-sm font-bold text-white/70 underline underline-offset-4"
        @click="shell.mode = 'online'"
      >
        Play online with friends instead
      </button>
    </div>
  </div>
</template>
