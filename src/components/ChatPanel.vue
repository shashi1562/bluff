<script setup>
import { nextTick, ref, watch } from 'vue'
import { useRoomStore } from '../stores/room.js'
import Icon from './Icon.vue'
import PlayerAvatar from './PlayerAvatar.vue'

const room = useRoomStore()
const draft = ref('')
const log = ref(null)

async function scroll() {
  await nextTick()
  if (log.value) log.value.scrollTop = log.value.scrollHeight
}

watch(() => room.chat.length, scroll)
watch(
  () => room.chatOpen,
  (open) => open && scroll(),
)

function send() {
  const text = draft.value.trim()
  if (!text) return
  draft.value = ''
  room.sendChat(text)
}
</script>

<template>
  <!-- The tab. Sits out of the way until there is something to say. -->
  <button
    type="button"
    class="absolute -top-1 right-0 z-30 grid h-12 w-12 place-items-center rounded-2xl border border-white/15 bg-white/10 text-white backdrop-blur-sm transition active:scale-95"
    :aria-label="room.chatOpen ? 'Close chat' : 'Open chat'"
    :aria-expanded="room.chatOpen"
    @click="room.openChat(!room.chatOpen)"
  >
    <Icon :name="room.chatOpen ? 'close' : 'chat'" :size="21" />
    <span
      v-if="room.unread && !room.chatOpen"
      class="absolute -right-0.5 -top-0.5 grid h-4 min-w-[1rem] place-items-center rounded-full bg-coral px-1 font-display text-[0.6rem] font-bold text-white"
      >{{ room.unread > 9 ? '9+' : room.unread }}</span
    >
  </button>

  <Transition
    enter-active-class="transition duration-200 ease-out"
    enter-from-class="opacity-0 translate-y-3"
    leave-active-class="transition duration-150 ease-in"
    leave-to-class="opacity-0 translate-y-3"
  >
    <div
      v-if="room.chatOpen"
      class="absolute inset-x-0 top-14 z-20 flex max-h-[58vh] flex-col rounded-4xl bg-white p-3 shadow-float"
    >
      <div ref="log" class="no-bar min-h-[6rem] flex-1 space-y-2 overflow-y-auto pr-1">
        <p v-if="!room.chat.length" class="py-6 text-center text-sm font-semibold text-ink-faint">
          Say something. Sow some doubt.
        </p>
        <div
          v-for="(m, i) in room.chat"
          :key="i"
          class="flex items-start gap-2"
          :class="m.uid === room.me ? 'flex-row-reverse' : ''"
        >
          <PlayerAvatar :seed="m.uid" :size="26" class="mt-0.5" />
          <div
            class="max-w-[75%] rounded-2xl px-3 py-1.5"
            :class="m.uid === room.me ? 'bg-violet-600 text-white' : 'bg-surface text-ink'"
          >
            <p
              v-if="m.uid !== room.me"
              class="font-display text-[0.7rem] font-bold text-ink-faint"
            >
              {{ m.name }}
            </p>
            <p class="break-words text-sm font-semibold">{{ m.text }}</p>
          </div>
        </div>
      </div>

      <form class="mt-2 flex gap-2" @submit.prevent="send">
        <input
          v-model="draft"
          type="text"
          maxlength="200"
          autocomplete="off"
          placeholder="Message the table"
          class="h-10 w-full rounded-2xl border-2 border-surface-sink bg-surface px-3 font-body text-sm font-bold text-ink placeholder:font-normal placeholder:text-ink-faint focus:border-violet-500 focus:outline-none"
          aria-label="Message the table"
        />
        <button
          type="submit"
          class="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-violet-600 text-white disabled:opacity-40"
          :disabled="!draft.trim()"
          aria-label="Send"
        >
          <Icon name="play" :size="17" />
        </button>
      </form>
    </div>
  </Transition>
</template>
