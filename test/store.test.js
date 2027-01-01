import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { useBluffStore } from '../src/stores/bluff.js'
import { useShellStore } from '../src/stores/shell.js'
import App from '../src/App.vue'

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/** Run the bot timers forward until the game settles or we give up. */
function spin(store, ticks = 4000) {
  for (let i = 0; i < ticks && store.phase !== 'over'; i++) {
    vi.advanceTimersByTime(200)
    // Once it is the human's turn the table stops by design; take the simplest
    // legal move so the game keeps moving and the loop still terminates.
    if (store.myTurn && !store.revealing && store.view.legal.length) {
      const legal = store.view.legal
      if (legal.includes('pass')) store.passTurn()
      else if (legal.includes('play')) {
        const rank = store.view.rank ?? store.hand[0]?.rank
        store.setClaim(rank)
        store.toggleCard(store.hand[0].id)
        store.playSelected()
      }
    }
  }
}

describe('the game store', () => {
  it('deals a full table and opens on the Ace of Spades', () => {
    const s = useBluffStore()
    s.init()
    s.settings.name = 'Shashi'
    s.settings.bots = 3
    s.settings.decks = 1
    s.start()

    expect(s.phase).toBe('table')
    expect(s.view.order).toHaveLength(4)
    expect(s.hand).toHaveLength(13)
    expect(s.view.counts[s.me]).toBe(13)

    const opener = s.view.turnUid
    expect(s.state.hands[opener].some((c) => c.rank === 'A' && c.suit === 'S')).toBe(true)
  })

  it('never shows the player another hand or the pile', () => {
    const s = useBluffStore()
    s.init()
    s.settings.bots = 3
    s.start()

    expect(s.view).not.toHaveProperty('hands')
    expect(s.view).not.toHaveProperty('pile')
    const json = JSON.stringify(s.view)
    for (const uid of s.view.order.filter((u) => u !== s.me)) {
      for (const card of s.state.hands[uid]) expect(json).not.toContain(`"${card.id}"`)
    }
  })

  it('holds a card selection and refuses to play without a rank', () => {
    const s = useBluffStore()
    s.init()
    s.settings.bots = 3
    s.start()
    // Force it to be our turn, opening a fresh rank.
    s.state = { ...s.state, seat: s.state.order.indexOf(s.me), rank: null }

    s.toggleCard(s.hand[0].id)
    expect(s.selected).toHaveLength(1)
    expect(s.canPlay).toBe(false) // no rank named yet

    s.setClaim('K')
    expect(s.canPlay).toBe(true)

    s.toggleCard(s.hand[0].id) // tap again to deselect
    expect(s.selected).toHaveLength(0)
    expect(s.canPlay).toBe(false)
  })

  it('will not select more cards than the decks allow', () => {
    const s = useBluffStore()
    s.init()
    s.settings.bots = 3
    s.settings.decks = 1
    s.start()
    s.state = { ...s.state, seat: s.state.order.indexOf(s.me), rank: null }

    for (const card of s.hand.slice(0, 6)) s.toggleCard(card.id)
    expect(s.selected).toHaveLength(4) // the four copies of a rank in one deck
  })

  it('surfaces a rejected move instead of throwing', () => {
    const s = useBluffStore()
    s.init()
    s.settings.bots = 3
    s.start()
    // Hand the turn to somebody else, then try to act.
    const notMe = s.state.order.findIndex((u) => u !== s.me)
    s.state = { ...s.state, seat: notMe, rank: '5' }

    s.passTurn()
    expect(s.error).toMatch(/not your turn/i)
    expect(s.state.seat).toBe(notMe) // nothing moved
    expect(s.state.status).toBe('playing')
  })

  it('plays a whole game through to a winner', () => {
    const s = useBluffStore()
    s.init()
    s.settings.bots = 3
    s.settings.difficulty = 'medium'
    s.start()

    spin(s)

    expect(s.phase).toBe('over')
    expect(s.state.status).toBe('finished')
    expect(s.state.winner).toBeTruthy()
    expect(s.state.hands[s.state.winner]).toHaveLength(0)
    // Every card is still accounted for at the end.
    const held = Object.values(s.state.hands).reduce((n, h) => n + h.length, 0)
    expect(held + s.state.pile.length).toBe(52)
  })

  it('remembers settings between sessions', () => {
    const a = useBluffStore()
    a.init()
    a.settings.name = 'Shashi'
    a.settings.decks = 2
    a.settings.difficulty = 'hard'
    a.save()

    setActivePinia(createPinia())
    const b = useBluffStore()
    b.init()
    expect(b.settings.name).toBe('Shashi')
    expect(b.settings.decks).toBe(2)
    expect(b.settings.difficulty).toBe('hard')
  })

  it('survives a corrupt prefs blob', () => {
    localStorage.setItem('bluff:prefs:v1', '{not json')
    const s = useBluffStore()
    expect(() => s.init()).not.toThrow()
    expect(s.settings.decks).toBe(1)
  })

  it('keeps the table to at least three players', () => {
    const s = useBluffStore()
    expect(s.clampBots(0)).toBe(2)
    expect(s.clampBots(99)).toBe(7)
  })
})

describe('the screens render', () => {
  it('opens on the online room by default', () => {
    const wrapper = mount(App)
    expect(wrapper.text()).toContain('Open a room')
    expect(wrapper.text()).toContain('BLUFF')
    wrapper.unmount()
  })

  it('mounts the home screen and deals into the table', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    expect(wrapper.text()).toContain('BLUFF')

    const s = useBluffStore()
    s.settings.name = 'Shashi'
    s.start()
    await wrapper.vm.$nextTick()

    expect(s.phase).toBe('table')
    expect(wrapper.text()).toContain('Your hand')
    wrapper.unmount()
  })

  it('renders the winner screen with the final standings', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.start()
    spin(s)
    await wrapper.vm.$nextTick()

    expect(s.phase).toBe('over')
    expect(wrapper.text()).toMatch(/win/i)
    expect(wrapper.text()).toContain('Final standings')
    wrapper.unmount()
  })
})
