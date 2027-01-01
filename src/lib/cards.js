/**
 * Cards, decks and the deal.
 *
 * Every physical card carries a unique `id` even when two decks hold the same
 * rank and suit, because the pile has to be able to say exactly which card
 * came back to whose hand. `rank` and `suit` are never enough for that.
 */

export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']
export const SUITS = ['S', 'H', 'D', 'C']

export const SUIT_NAME = { S: 'Spades', H: 'Hearts', D: 'Diamonds', C: 'Clubs' }
export const SUIT_GLYPH = { S: '\u2660', H: '\u2665', D: '\u2666', C: '\u2663' }
export const RED_SUITS = new Set(['H', 'D'])

export const RANK_NAME = {
  A: 'Ace', J: 'Jack', Q: 'Queen', K: 'King',
  2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six',
  7: 'Seven', 8: 'Eight', 9: 'Nine', 10: 'Ten',
}

export const CARDS_PER_DECK = RANKS.length * SUITS.length // 52, no jokers
export const COPIES_PER_RANK = SUITS.length // 4 in one deck

/** How many of one rank exist in the whole game. Caps what anyone may claim. */
export function maxCopies(decks = 1) {
  return COPIES_PER_RANK * decks
}

export function isRank(rank) {
  return RANKS.includes(rank)
}

/** "Q" + "H" -> "Queen of Hearts". For the reveal, where it is read aloud. */
export function cardName(card) {
  if (!card) return ''
  return `${RANK_NAME[card.rank] ?? card.rank} of ${SUIT_NAME[card.suit] ?? card.suit}`
}

export function cardShort(card) {
  return card ? `${card.rank}${SUIT_GLYPH[card.suit] ?? ''}` : ''
}

/**
 * `decks` full 52-card decks. The deck index is part of the id, which is what
 * keeps the second deck's Ace of Spades distinct from the first one's.
 */
export function buildDeck(decks = 1) {
  const n = Math.max(1, Math.floor(decks))
  const out = []
  for (let d = 0; d < n; d++) {
    for (const rank of RANKS) {
      for (const suit of SUITS) {
        out.push({ id: `${d}${rank}${suit}`, rank, suit, deck: d })
      }
    }
  }
  return out
}

/**
 * Fisher-Yates, on a copy. `rng` is injected so a test can seed it; live play
 * uses Math.random, and the shuffle runs once on the host inside the same
 * transaction that deals, so no client ever chooses its own cards.
 */
export function shuffle(cards, rng = Math.random) {
  const out = [...cards]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * Deal the whole deck out as evenly as it goes. The remainder is handed round
 * one card at a time in seat order, so with 52 cards and 3 players the first
 * seat holds 18 and the other two hold 17 — nobody is ever two cards up.
 */
export function deal(cards, order) {
  const hands = {}
  for (const uid of order) hands[uid] = []
  if (!order.length) return hands
  cards.forEach((card, i) => {
    hands[order[i % order.length]].push(card)
  })
  return hands
}

/**
 * Whoever was dealt the Ace of Spades opens the game. It is nothing more than
 * a marker: the card stays in their hand and can be played like any other.
 * With several decks in play more than one seat can hold one, and the earliest
 * seat in the established order takes it, so every device agrees.
 */
export function findStarter(hands, order) {
  for (const uid of order) {
    if ((hands[uid] ?? []).some((c) => c.rank === 'A' && c.suit === 'S')) return uid
  }
  return order[0] ?? null
}

/** Sorted the way a person holds a hand: by rank, then suit. */
export function sortHand(cards) {
  return [...cards].sort(
    (a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank) || SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit),
  )
}

/** How many of `rank` this hand actually holds. The honest-play helper. */
export function countRank(cards, rank) {
  return cards.filter((c) => c.rank === rank).length
}
