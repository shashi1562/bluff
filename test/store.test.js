import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { useBluffStore } from '../src/stores/bluff.js'
import { useShellStore } from '../src/stores/shell.js'
import App from '../src/App.vue'
import { RANKS } from '../src/lib/cards.js'
import { applyAction } from '../src/lib/bluff.js'

/** The width the hand lays itself out against before anything measures it. */
const HAND_W = 344
/** Rendered text, with its line breaks flattened, for matching a phrase. */
const flat = (text) => text.replace(/\s+/g, ' ')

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
    expect(flat(wrapper.text())).toContain('Hand ·')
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
    expect(flat(wrapper.text())).not.toContain('Hand ·')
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

    const px = (style, key) => Number(new RegExp(`${key}:\\s*([\\d.]+)px`).exec(style)?.[1] ?? 0)
    // The hand is laid in rows; each row tiles on its own.
    const rows = () =>
      wrapper
        .find('[aria-label="Your hand"]')
        .findAll('[role="group"] > div')
        .map((row) =>
          row.findAll('button').map((b) => {
            const style = b.attributes('style') ?? ''
            return { left: px(style, 'left'), width: px(style, 'width') }
          }),
        )

    const tiles = (list) => {
      for (const box of list) expect(box.width).toBeGreaterThan(0)
      for (let i = 0; i < list.length - 1; i++) {
        // Each strip ends exactly where the next begins: no overlap, no gap.
        expect(list[i].left + list[i].width).toBeCloseTo(list[i + 1].left, 5)
      }
    }

    const before = rows()
    expect(before.length).toBeGreaterThan(0)
    expect(before.flat()).toHaveLength(13)
    for (const row of before) tiles(row)

    // Now pick one in the middle of the first row, as you would mid-game.
    s.state = { ...s.state, seat: s.state.order.indexOf(s.me), rank: null }
    const pick = 2
    s.toggleCard(s.hand[pick].id)
    await wrapper.vm.$nextTick()

    const after = rows()
    for (const row of after) tiles(row)

    // The picked card opens a gap behind it, so it hides nobody: its strip is
    // wider than the plain ones beside it.
    const row0 = after[0]
    expect(row0[pick].width).toBeGreaterThan(row0[pick - 1].width)
    expect(row0[pick + 1].left).toBeGreaterThan(row0[pick].left + row0[pick - 1].width)

    // And the card immediately after the lifted one still takes a tap.
    await wrapper
      .find('[aria-label="Your hand"]')
      .findAll('button')
      [pick + 1].trigger('click')
    expect(s.selected).toHaveLength(2)
    expect(s.selected).toContain(s.hand[pick + 1].id)
    wrapper.unmount()
  })

  /**
   * The whole point of laying the hand in rows: a hand of any size is held
   * entirely on screen. Nothing is parked off the right-hand edge behind a
   * sideways scroll, where a card you cannot see is a card you will not play.
   */
  it('holds the whole hand on screen, however many cards it runs to', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.settings.decks = 2
    s.start()

    for (const n of [13, 26, 40, 60]) {
      const deck = Array.from({ length: n }, (_, i) => ({
        id: `h${i}`,
        rank: RANKS[i % RANKS.length],
        suit: 'S',
      }))
      s.state = { ...s.state, hands: { ...s.state.hands, [s.me]: deck } }
      await wrapper.vm.$nextTick()

      const group = wrapper.find('[aria-label="Your hand"]')
      // Nothing in the tray scrolls sideways.
      expect(group.attributes('class') ?? '').not.toContain('overflow-x')
      expect(group.findAll('button')).toHaveLength(n)

      // Every row is laid inside the width the tray was measured at.
      const widths = group
        .findAll('[role="group"] > div')
        .map((row) => Number(/width:\s*([\d.]+)px/.exec(row.attributes('style') ?? '')?.[1] ?? 0))
      expect(widths.length).toBeGreaterThan(0)
      for (const w of widths) expect(w).toBeLessThanOrEqual(HAND_W)
    }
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
    // The pile total is said twice over: on the heap itself and in the panel.
    expect(text).toContain('6 cards')
    expect(text).toContain('On the table')
    expect(flat(text)).toContain('Hand · 13')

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
   * The table is one screen and stays one screen. Everything is sized to fit
   * rather than left to run off the bottom, because a card game you have to
   * scroll is a card game you cannot read while you play it.
   */
  it('fits the whole game on one screen, with nothing left to scroll', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()
    await wrapper.vm.$nextTick()

    // The shell is exactly one screen tall and clips rather than scrolls.
    const shell = wrapper.findAll('div').find((d) => d.classes().includes('h-[100svh]'))
    expect(shell).toBeTruthy()
    expect(shell.classes()).toContain('overflow-hidden')
    expect(shell.classes()).not.toContain('min-h-[100svh]')

    // The table gives up its room first: it is the part that scales.
    const stage = wrapper.findAll('div').find((d) => /scale\(/.test(d.attributes('style') ?? ''))
    expect(stage).toBeTruthy()

    // The panels around it hold their size instead of being squeezed away.
    const tray = wrapper
      .findAll('div')
      .find((d) => d.classes().includes('shrink-0') && flat(d.text()).includes('Hand ·'))
    expect(tray).toBeTruthy()
    const panel = wrapper.findAll('div').find((d) => d.classes().includes('shrink-0') && d.text().includes('On the table'))
    expect(panel).toBeTruthy()
    expect(panel.text()).not.toContain('Hand ·')
    wrapper.unmount()
  })

  /**
   * Straight from a bug report: Meloni claimed, Tango and Biscuit both passed,
   * and by the time it came round the call had quietly expired. Passes leave
   * the claim standing now, so the call is still there to take.
   */
  it('still offers the call after everyone else has passed on the claim', async () => {
    useShellStore().mode = 'local'
    const wrapper = mount(App)
    const s = useBluffStore()
    s.settings.bots = 3
    s.start()

    const [meloni, tango, biscuit] = s.state.order.filter((uid) => uid !== s.me)
    const claim = s.state.hands[meloni][0]
    s.state = {
      ...s.state,
      seat: s.state.order.indexOf(meloni),
      rank: null,
    }
    s.state = applyAction(s.state, {
      type: 'play',
      by: meloni,
      cardIds: [claim.id],
      rank: claim.rank === 'K' ? 'Q' : 'K',
    })
    for (const uid of [tango, biscuit]) {
      s.state = applyAction(s.state, { type: 'pass', by: uid })
    }
    await wrapper.vm.$nextTick()

    expect(s.state.order[s.state.seat]).toBe(s.me) // our go has come round
    expect(s.view.legal).toContain('challenge')
    expect(wrapper.text()).toContain('Bluff!')

    // And the table says whose claim it is, not just who passed last.
    expect(flat(wrapper.text())).toContain('open to call')

    await wrapper.findAll('button').find((b) => b.text().includes('Bluff!')).trigger('click')
    expect(s.view.reveal.accused).toBe(meloni)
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
