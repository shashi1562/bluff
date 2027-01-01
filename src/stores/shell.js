import { ref } from 'vue'
import { defineStore } from 'pinia'

/**
 * Which half of the app is on screen: the local game against bots, or an
 * online room. Small enough to live on its own rather than be smuggled into
 * one of the game stores, where it would not belong.
 */
export const useShellStore = defineStore('shell', () => {
  const mode = ref('online') // 'online' | 'local'
  return { mode }
})
