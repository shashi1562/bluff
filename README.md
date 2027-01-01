# Bluff

A party card game for 3–8 players. Dump your cards, lie about what they are,
and call everyone else out. First empty hand wins.

Built on the UI shell from [`who-am-i`](https://github.com/shashi1562/who-am-i) —
Vue 3, Pinia, Tailwind, the violet theme and the hand-drawn icon set are shared,
so **a visual fix in one is worth porting to the other**.

## The rules we play

A deck of 52 per player-set is dealt out as evenly as it goes; the remainder
goes round one card at a time, so nobody is ever two cards up. **Whoever is
dealt the Ace of Spades opens**, and it stays in their hand as an ordinary card.

- The opening player **names a rank** and puts any number of cards face-down,
  claiming they are all that rank. They may be lying.
- Everyone after them must claim that **same rank** until the rank ends.
- On your turn you may **play**, **pass**, or **call the last player a bluff**.
- Only the **immediate next player** may challenge, and only before they do
  anything else. The window shuts the moment any other action is taken.
- A challenge turns over **only the latest submission**. Everything buried
  under it in the pile stays face-down.
  - **They were lying** → they take the whole pile, and you open the next rank.
  - **They were honest** → you take the whole pile, and they open the next rank.
- A **pass is not a claim**. You may pass holding four of the declared rank.
- A rank ends only when **every player passes in an unbroken run**. The pile
  stays on the table, face-down and uncollected; the last player who actually
  submitted cards opens the next rank.
- Playing your last card does **not** win immediately. The next player may
  challenge it or let it stand. An honest last card wins even when challenged —
  the challenger just picked up the pile for nothing.

Claims are capped at the number of copies in play: four of a rank per deck.

## Where the rules live

`src/lib/bluff.js` is the whole rulebook, as pure functions over a game
snapshot — nothing in it touches Vue, the network or the clock. That is what
lets the same code run a unit test, a bot and a live transaction, and it is
where to look first for anything about how the game behaves.

`src/lib/cards.js` builds and deals the decks. Every physical card carries a
unique `id`, so the second deck's Ace of Spades is never confused with the
first one's when the pile comes back to somebody's hand.

`publicView(state, uid)` at the bottom of `bluff.js` is the only snapshot a
player or a bot is ever handed: your own hand in full, everyone else as a
count, the pile as a number. Bots take that and nothing else, which is why
they cannot cheat even in the local game, where there is no network between
them and the state.

## Bots

`src/lib/bots.js`, three difficulties. They reason from their own hand and
what has been said out loud — an impossible claim (more copies than can exist,
given what they hold) is called at every level; everything above that is
nerve, and varies.

## Develop

```sh
npm install
npm run dev
npm test
```

71 tests cover the deck, the deal, every rule above, the bot legality across
40 full games, and that no hidden card ever reaches the wrong player.

## Online play

**Not wired up yet.** The game is fully playable against bots on one device.
The room plumbing (`src/lib/room.js`, `src/lib/sweep.js`, the scripts) came
across from `who-am-i` and is waiting for a Bluff transport.

The Realtime Database rules for it are written and shaped for this game —
`hands/$uid` readable only by its owner, `pile` readable only by the player
named to collect it — but **they are not published**. Verify with:

```sh
DRY_RUN=1 npm run rules:publish   # see what would go up
npm run rules:publish             # must be run by hand, in a real terminal
node scripts/check-db.mjs         # proves the private paths really are private
```

A rules deploy replaces the **whole** project ruleset, so `database.rules.json`
here carries every game sharing the `guessmynum` Firebase project — CineGuess,
Mind Match, Who Am I? and Bluff. None of those blocks may be dropped.

## Git

This repo is pinned to the **shashi1562** account via a repo-local credential
helper. The machine's default `gh` account is a different one, so `gh`
subcommands need `GH_TOKEN="$(gh auth token -u shashi1562)"` in front.
