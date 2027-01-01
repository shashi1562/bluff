import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { useRoomStore } from '../src/stores/room.js'
import { useShellStore } from '../src/stores/shell.js'
import App from '../src/App.vue'

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

/** A demo room runs on the mock transport — the same one the online tests use. */
async function openDemoRoom({ name = 'Shashi' } = {}) {
  const room = useRoomStore()
  room.init()
  room.demo = true
  room.name = name
  await room.create()
  return room
}

describe('the online room store', () => {
  it('opens a room with a code and seats the host', async () => {
    const room = await openDemoRoom()
    expect(room.phase).toBe('lobby')
    expect(room.code).toHaveLength(6)
    expect(room.isHost).toBe(true)
    // A demo table fills itself so there is something to play against.
    expect(room.order.length).toBe(4)
    expect(room.canStart).toBe(true)
  })

  it('will not deal below three players', async () => {
    const room = useRoomStore()
    room.init()
    room.demo = false
    expect(room.canStart).toBe(false)
  })

  it('deals, and shows the player only their own hand', async () => {
    const room = await openDemoRoom()
    await room.start()
    expect(room.phase).toBe('table')
    expect(room.hand).toHaveLength(13)
    expect(room.view.counts[room.me]).toBe(13)

    const json = JSON.stringify(room.view)
    expect(room.view).not.toHaveProperty('hands')
    expect(room.view).not.toHaveProperty('pile')
    // The mirror carries no other hand, so there is nothing to leak into it.
    expect(room.room).not.toHaveProperty('pile')
  })

  it('rejects a move made out of turn, in words', async () => {
    const room = await openDemoRoom()
    await room.start()
    // Point the table at somebody else, then try to act.
    const notMe = room.order.findIndex((u) => u !== room.me)
    room.room = { ...room.room, table: { ...room.room.table, seat: notMe, rank: '5' } }
    await room.passTurn()
    expect(room.error).toMatch(/not your turn/i)
  })

  it('carries chat to the room', async () => {
    const room = await openDemoRoom()
    await room.sendChat('  holding nothing, promise  ')
    expect(room.chat).toHaveLength(1)
    expect(room.chat[0].text).toBe('holding nothing, promise')
    expect(room.chat[0].uid).toBe(room.me)
  })

  it('counts unread lines only while the panel is shut', async () => {
    const room = await openDemoRoom()
    await room.sendChat('one')
    expect(room.unread).toBe(1)
    room.openChat(true)
    expect(room.unread).toBe(0)
    await room.sendChat('two')
    expect(room.unread).toBe(0) // the panel is open, so it has been seen
  })

  it('plays a demo room through to a winner', async () => {
    vi.useFakeTimers()
    const room = await openDemoRoom()
    await room.start()

    for (let i = 0; i < 4000 && room.phase !== 'over'; i++) {
      await vi.advanceTimersByTimeAsync(200)
      if (room.myTurn && !room.revealing && room.view.legal.length) {
        const legal = room.view.legal
        if (legal.includes('pass')) await room.passTurn()
        else if (legal.includes('play')) {
          room.setClaim(room.view.rank ?? room.hand[0].rank)
          room.toggleCard(room.hand[0].id)
          await room.playSelected()
        }
      }
    }

    expect(room.phase).toBe('over')
    expect(room.view.winner).toBeTruthy()
    expect(room.view.counts[room.view.winner]).toBe(0)
    // Every card is still on the table somewhere.
    const held = room.order.reduce((n, u) => n + room.view.counts[u], 0)
    expect(held + room.view.pileCount + room.view.discarded).toBe(52)
  })

  it('leaves cleanly and forgets the room', async () => {
    const room = await openDemoRoom()
    await room.start()
    await room.leave()
    expect(room.phase).toBe('home')
    expect(room.room).toBe(null)
    expect(room.selected).toEqual([])
  })
})

describe('the online screens render', () => {
  it('shows the lobby with the room code and the player list', async () => {
    useShellStore().mode = 'online'
    const wrapper = mount(App)
    const room = await openDemoRoom()
    await wrapper.vm.$nextTick()

    expect(room.phase).toBe('lobby')
    expect(wrapper.text()).toContain('Waiting room')
    expect(wrapper.text()).toContain(room.code)
    expect(wrapper.text()).toContain('At the table')
    wrapper.unmount()
  })

  it('shows the table with a chat button once dealt', async () => {
    useShellStore().mode = 'online'
    const wrapper = mount(App)
    const room = await openDemoRoom()
    await room.start()
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('Your hand')
    expect(wrapper.find('[aria-label="Open chat"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps the chat reachable from the table', async () => {
    useShellStore().mode = 'online'
    const wrapper = mount(App)
    const room = await openDemoRoom()
    await room.start()
    await wrapper.vm.$nextTick()

    // Exactly one way in, and it sits with the other controls rather than
    // being lost behind the table.
    const tabs = wrapper.findAll('[aria-label="Open chat"]')
    expect(tabs).toHaveLength(1)
    expect(tabs[0].classes()).toContain('absolute')
    expect(Number(/z-(\d+)/.exec(tabs[0].classes().join(' '))?.[1] ?? 0)).toBeGreaterThanOrEqual(30)
    wrapper.unmount()
  })

  it('opens the chat panel and sends a line', async () => {
    useShellStore().mode = 'online'
    const wrapper = mount(App)
    const room = await openDemoRoom()
    await room.start()
    await wrapper.vm.$nextTick()

    await wrapper.find('[aria-label="Open chat"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('Sow some doubt')

    const input = wrapper.find('input[aria-label="Message the table"]')
    await input.setValue('kings, obviously')
    await wrapper.find('form').trigger('submit')
    await wrapper.vm.$nextTick()

    expect(room.chat.at(-1).text).toBe('kings, obviously')
    expect(wrapper.text()).toContain('kings, obviously')
    wrapper.unmount()
  })
})
