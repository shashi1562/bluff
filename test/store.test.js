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

  it('offers the bluff call when it is somebody else\u2019s turn', () => {
    const s = useBluffStore()
    s.init()
    s.settings.bots = 3
    s.start()

    // A bot two seats away has just claimed something; we are not on turn.
    const others = s.state.order.filter((u) => u !== s.me)
    const claimer = others[0]
    const far = s.state.order.indexOf(others[1])
    s.state = {
      ...s.state,
      seat: far,
      rank: '9',
      lastPlay: { uid: claimer, seat: 0, rank: '9', count: 2, cardIds: [] },
      lastSubmitter: claimer,
    }

    expect(s.myTurn).toBe(false)
    expect(s.view.legal).toEqual(['challenge'])
    s.callBluff()
    expect(s.error).toBe('')
    expect(s.state.reveal).toBeTruthy()
    expect(s.state.reveal.challenger).toBe(s.me)
  })

  it('refuses a second call once the first has landed', () => {
    const s = useBluffStore()
    s.init()
    s.settings.bots = 3
    s.start()
    const claimer = s.state.order.find((u) => u !== s.me)
    s.state = {
      ...s.state,
      rank: '9',
      lastPlay: { uid: claimer, seat: 0, rank: '9', count: 1, cardIds: [] },
      lastSubmitter: claimer,
    }
    s.callBluff()
    expect(s.state.reveal).toBeTruthy()
    // The claim is resolved and gone, so there is nothing left to call.
    expect(s.view.legal).not.toContain('challenge')
  })

  it('clears the table when a rank dies of passes', () => {
    const s = useBluffStore()
    s.init()
    s.settings.bots = 3
    s.start()
    const mySeat = s.state.order.indexOf(s.me)
    s.state = {
      ...s.state,
      seat: mySeat,
      rank: '4',
      pile: [{ id: 'x1', rank: '4', suit: 'S' }, { id: 'x2', rank: '9', suit: 'H' }],
      passStreak: 3,
      lastSubmitter: s.state.order[0],
      lastPlay: null,
    }
    s.passTurn()
    expect(s.state.pile).toHaveLength(0)
    expect(s.state.discarded).toBe(2)
    expect(s.state.rank).toBe(null)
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
    expect(s.state.finished.length).toBe(s.state.order.length - 1)
    expect(s.state.hands[s.state.finished[0]]).toHaveLength(0)
    // Every card is still accounted for at the end.
    const held = Object.values(s.state.hands).reduce((n, h) => n + h.length, 0)
    expect(held + s.state.pile.length + (s.state.discarded ?? 0)).toBe(52)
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

  it('puts a finished player in the stands, with no hand', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()
    // We went out first; the bots play on for second.
    s.state = { ...s.state, finished: [s.me], hands: { ...s.state.hands, [s.me]: [] } }
    await wrapper.vm.$nextTick()

    expect(s.spectating).toBe(true)
    expect(wrapper.text()).toContain('You finished 1st')
    expect(wrapper.text()).toContain('still playing for the next place')
    expect(wrapper.text()).not.toContain('Your hand')
    wrapper.unmount()
  })

  it('asks the last two to agree before ending early', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()

    const [a, b] = s.state.order.filter((u) => u !== s.me).slice(0, 2)
    s.state = { ...s.state, finished: [a, b] } // two of the bots are out
    await wrapper.vm.$nextTick()
    expect(s.canEnd).toBe(true)
    expect(wrapper.text()).toContain('offer to end it here')

    s.proposeEnd()
    await wrapper.vm.$nextTick()
    expect(s.endVote.by).toBe(s.me)
    expect(wrapper.text()).toContain('Waiting for them to answer')
    wrapper.unmount()
  })

  /**
   * Two defects, one cause. The cards in the fan overlap heavily, and a
   * selected card is lifted clear of the rest — so it covered the two or
   * three cards after it completely. You could neither see nor reach the
   * card you wanted next: tapping where the 6 should be hit the lifted 5.
   *
   * Picking a card now opens a gap after it, and the tap strips tile the
   * hand exactly, so every card keeps a target of its own.
   */
  it('tiles the hand with tap targets that never overlap', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()
    await wrapper.vm.$nextTick()

    const CARD_W = 74
    const px = (style, key) => Number(new RegExp(`${key}:\\s*([\\d.]+)px`).exec(style)?.[1] ?? 0)
    const boxes = () =>
      wrapper
        .find('[aria-label="Your hand"]')
        .findAll('button')
        .map((b) => {
          const style = b.attributes('style') ?? ''
          return { left: px(style, 'left'), width: px(style, 'width') }
        })

    const tiles = (list) => {
      for (const box of list) expect(box.width).toBeGreaterThan(0)
      for (let i = 0; i < list.length - 1; i++) {
        // Each strip ends exactly where the next begins: no overlap, no gap.
        expect(list[i].left + list[i].width).toBeCloseTo(list[i + 1].left, 5)
      }
    }

    const before = boxes()
    expect(before).toHaveLength(13)
    tiles(before)
    expect(before.at(-1).width).toBe(CARD_W)

    // Now pick one in the middle, as you would mid-game.
    s.state = { ...s.state, seat: s.state.order.indexOf(s.me), rank: null }
    s.toggleCard(s.hand[5].id)
    await wrapper.vm.$nextTick()

    const after = boxes()
    tiles(after)
    // The picked card gets a whole card's width, so it hides nobody.
    expect(after[5].width).toBeGreaterThanOrEqual(CARD_W)
    // The cards after it have moved along rather than disappeared beneath it.
    expect(after[6].left).toBeGreaterThanOrEqual(after[5].left + CARD_W)
    for (let i = 6; i < after.length; i++) {
      expect(after[i].left).toBeGreaterThan(before[i].left)
    }
    // The ones before it have not moved at all.
    for (let i = 0; i <= 5; i++) expect(after[i].left).toBe(before[i].left)

    // And the card immediately after the lifted one still takes a tap.
    await wrapper.find('[aria-label="Your hand"]').findAll('button')[6].trigger('click')
    expect(s.selected).toHaveLength(2)
    expect(s.selected).toContain(s.hand[6].id)
    wrapper.unmount()
  })

  /**
   * The defect this guards against: the pile's cards were absolutely
   * positioned inside a `grid place-items-center` box, where an absolutely
   * positioned child has no defined static position. They scattered from the
   * corner instead of the middle and spilled off the felt entirely.
   */
  it('keeps every card of the pile inside the felt', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()
    s.state = {
      ...s.state,
      pile: Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, rank: '4', suit: 'S' })),
    }
    await wrapper.vm.$nextTick()

    const CARD_W = 74
    const CARD_H = 104
    // The box the heap is allowed to occupy, from the template.
    const BOX_W = 236
    const BOX_H = 196

    const backs = wrapper.findAll('[aria-label="Face-down card"]')
    expect(backs.length).toBeGreaterThan(0)

    for (const back of backs) {
      const style = back.attributes('style') ?? ''
      // Centred first, or the heap spreads from the corner.
      expect(style).toContain('translate(-50%, -50%)')

      // A card may be moved more than once; the offsets add up.
      let dx = 0
      let dy = 0
      for (const m of style.matchAll(/translate\(\s*(-?[\d.]+)px,\s*(-?[\d.]+)px\)/g)) {
        dx += Number(m[1])
        dy += Number(m[2])
      }
      const deg = Number(/rotate\(\s*(-?[\d.]+)deg\)/.exec(style)?.[1] ?? NaN)
      expect(Number.isFinite(deg)).toBe(true)

      // The bounding box of a rotated rectangle, offset by where it sits.
      const r = (deg * Math.PI) / 180
      const w = Math.abs(CARD_W * Math.cos(r)) + Math.abs(CARD_H * Math.sin(r))
      const h = Math.abs(CARD_W * Math.sin(r)) + Math.abs(CARD_H * Math.cos(r))
      expect(Math.abs(dx) + w / 2).toBeLessThanOrEqual(BOX_W / 2)
      expect(Math.abs(dy) + h / 2).toBeLessThanOrEqual(BOX_H / 2)
    }
  })

  /**
   * The defect this guards against: PlayingCard carried `relative` on its
   * root, and the pile asks for `absolute`. Tailwind emits `.relative` after
   * `.absolute`, so `relative` won on specificity-by-order and every card
   * dropped back into normal flow — wrapping across the felt and hanging off
   * the bottom of the table instead of stacking in the middle of it.
   */
  it('stacks the pile rather than letting it flow across the table', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()
    s.state = {
      ...s.state,
      pile: Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, rank: '4', suit: 'S' })),
    }
    await wrapper.vm.$nextTick()

    const backs = wrapper.findAll('[aria-label="Face-down card"]')
    expect(backs).toHaveLength(5)
    for (const back of backs) {
      const classes = back.classes()
      expect(classes).toContain('absolute')
      // The one that fought it. If this comes back, the pile flows again.
      expect(classes).not.toContain('relative')
      expect(classes).toContain('left-1/2')
      expect(classes).toContain('top-1/2')
    }
  })

  it('fans the pile in one place, newest on top, and caps how many show', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()
    s.state = {
      ...s.state,
      pile: Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, rank: '4', suit: 'S' })),
    }
    await wrapper.vm.$nextTick()

    const backs = wrapper.findAll('[aria-label="Face-down card"]')
    expect(backs).toHaveLength(7) // the fan is capped...
    expect(wrapper.text()).toContain('30 card') // ...but the count is honest

    const z = backs.map((b) => Number(/z-index:\s*(\d+)/.exec(b.attributes('style'))?.[1] ?? 0))
    expect(z).toEqual([...z].sort((a, b) => a - b))
  })

  it('lays the table out: seats on the rim, fan in the middle, rank on show', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.name = 'Shashi'
    s.settings.bots = 3
    s.start()
    s.state = {
      ...s.state,
      rank: '3',
      pile: Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, rank: '3', suit: 'S' })),
    }
    await wrapper.vm.$nextTick()

    const text = wrapper.text()
    // The declared rank is named in full, not as a bare letter.
    expect(text).toContain('Rank Three')
    // The pile total is said twice over: on the felt and in the panel.
    expect(text).toContain('6 cards on table')
    expect(text).toContain('On the table')
    expect(text).toContain('Your hand')

    // Every opponent is seated by coordinate, not stacked in a row.
    for (const o of s.opponents) {
      expect(text).toContain(o.name)
      expect(text).toContain(String(o.cards))
    }
    const seated = wrapper
      .findAll('div')
      .filter((d) => /left:\s*[\d.]+%;?\s*top:\s*[\d.]+%/.test(d.attributes('style') ?? ''))
    expect(seated).toHaveLength(3)
    wrapper.unmount()
  })

  /**
   * The hand tray is pushed to the bottom with `mt-auto`, which collapses to
   * nothing the moment the screen is full — and then the commentary panel and
   * the hand tray sit flush against each other with no seam between them.
   */
  it('always leaves a gap between the commentary and the hand', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()
    await wrapper.vm.$nextTick()

    // Everything between the felt and the hand carries its own bottom margin.
    const middle = wrapper.findAll('div').find((d) => d.classes().includes('mb-4'))
    expect(middle).toBeTruthy()
    expect(middle.text()).toContain('On the table')
    // ...and the hand is outside it, so the margin actually separates them.
    expect(middle.text()).not.toContain('Your hand')

    const tray = wrapper.findAll('div').find((d) => d.classes().includes('mt-auto'))
    expect(tray).toBeTruthy()
    expect(tray.text()).toContain('Your hand')
    wrapper.unmount()
  })

  it('says who everyone is waiting on when it is not your go', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()

    const other = s.state.order.find((u) => u !== s.me)
    s.state = { ...s.state, seat: s.state.order.indexOf(other), rank: '5' }
    await wrapper.vm.$nextTick()

    expect(s.myTurn).toBe(false)
    expect(wrapper.text()).toContain(`Waiting for ${s.seats[other].name}`)
    // And the buttons that are not yours to press are not there at all.
    expect(wrapper.text()).not.toContain('Pass')
    wrapper.unmount()
  })

  it('says out loud what just happened', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()

    const [x, y] = s.state.order.filter((u) => u !== s.me)
    const seen = async (history) => {
      s.state = { ...s.state, history }
      await wrapper.vm.$nextTick()
      return wrapper.text()
    }
    const nameOf = (uid) => s.seats[uid].name

    expect(await seen([{ type: 'pass', uid: x }])).toContain(`${nameOf(x)} passed their turn`)
    expect(await seen([{ type: 'play', uid: x, rank: 'K', count: 2 }])).toContain(
      `${nameOf(x)} played 2 cards as Kings`,
    )
    expect(await seen([{ type: 'out', uid: y, place: 1 }])).toContain(
      `${nameOf(y)} went out — 1st place`,
    )
    expect(await seen([{ type: 'end-proposed', uid: y }])).toContain(
      `${nameOf(y)} wants to end this game`,
    )
    expect(
      await seen([{ type: 'challenge', uid: x, accused: y, bluffing: true, picked: 5 }]),
    ).toContain('caught bluffing! 5 cards')
    expect(await seen([{ type: 'rank-ended', rank: '4', swept: 3 }])).toContain(
      'Everyone passed — 3 cards cleared',
    )
    wrapper.unmount()
  })

  it('says how many cards a play left that player holding', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()

    const other = s.state.order.find((u) => u !== s.me)
    s.state = {
      ...s.state,
      hands: { ...s.state.hands, [other]: [{ id: 'z1', rank: '2', suit: 'S' }] },
      history: [{ type: 'play', uid: other, rank: '9', count: 3 }],
    }
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('left with 1 card')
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
    expect(wrapper.text()).toContain('Final places')
    // Every seat gets a place, not just the first one out.
    expect(wrapper.text()).toContain('1st')
    expect(wrapper.text()).toContain('4th')
    expect(wrapper.text()).toContain('left holding')
    wrapper.unmount()
  })
})
