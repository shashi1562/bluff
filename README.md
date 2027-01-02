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
- On your turn you may **play** or **pass**.
- **Anyone may call a bluff**, turn or no turn — everyone except the player who
  made the claim. A claim stands until the **next claim is played on top of
  it**, until somebody calls it, or until the rank ends and the pile is swept.
  **Passing does not shut the window** — it says you will not follow the claim,
  not that you believe it — so everybody gets a turn in which they could still
  call it. The **first call wins**: two people reaching for it at once is
  settled by whoever gets there first, and the slower one is told so.
- A challenge turns over **only the latest submission**. Everything buried
  under it in the pile stays face-down.
  - **They were lying** → they take the whole pile, and you open the next rank.
  - **They were honest** → you take the whole pile, and they open the next rank.
- A **pass is not a claim**. You may pass holding four of the declared rank.
- A rank ends only when **every player passes in an unbroken run**. Nobody
  wanted the pile and nobody was caught, so it is **swept off the table** —
  those cards leave the game face-down and unseen, which is what stops a long
  game growing for ever. The last player who actually submitted cards opens
  the next rank on a clean table.
- Playing your last card does **not** win immediately. The next player may
  challenge it or let it stand. An honest last card still goes out even when
  challenged — the challenger just picked up the pile for nothing.

### Every place is played for

The game does **not** stop at the first empty hand. Whoever empties first takes
**first place and sits out**, watching; everyone still holding cards plays on
for second, then third, and so on. It ends when one player is left holding
everything — that player comes last, and is the only real loser.

A finished player is skipped in the turn order, cannot call a bluff, and a run
of passes is counted against the players **still in the game**: with two left,
two passes in a row clears the table.

When it is down to **two players**, either may offer to end it there. The other
has to agree — accept, and the last two places are settled by who is holding
fewer cards; decline, and play carries on.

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

142 tests cover the deck, the deal, every rule above, bot legality across 40
full games, the online patch layer against a rule-enforcing mock database, the
race when several players call a bluff at once, playing out every place down
to the last card-holder, the two-player end vote, and that no hidden card ever
reaches the wrong player — locally or online.

## Online play

Everyone on their own phone. One player opens a room, reads the six-letter
code out, and the rest join. The host picks the decks, can fill empty seats
with bots, and deals. There is a chat panel at the table. `?demo=1` runs a
room against bots on one device, on an in-memory server.

### How a hand stays hidden without a server

There is no server process — just Realtime Database rules — so the design has
to make the rules do the work:

- `hands/$uid` is readable **only by its owner**. Not by the host, not by
  anyone. A player's browser computes its own move from its own hand and the
  public table, and writes only the paths that change.
- The cards behind a claim live at `play`, sealed while `table/phase` is
  `play`. A challenge is therefore **three steps**: the challenger claims the
  call with a compare-and-set on `table` — which is what makes "first one
  wins" safe across devices — flipping the phase and unsealing the cards *for
  everyone at once*;
  the outcome is then a pure function of public data, so every device agrees;
  and finally the loser — the only one the rules let read `pile` — folds it
  into their hand. Reading cards that are about to be yours leaks nothing.
- Bots keep their cards at `botHands`, readable by the host, who plays them.
  A bot is handed the same `publicView` a person gets.
- Turn handover runs as a transaction on `table`, so two people tapping at the
  same instant cannot both spend the turn.

`src/lib/onlineRoom.js` holds that as pure patch functions, and
`src/lib/mockTransport.js` is an in-memory database that **enforces the same
read rules**, so the tests prove a refusal is really a refusal rather than
assuming it.

### What this does not do

Whoever deals has to write every hand, so a **modified host client could keep
what it dealt**. The rules stop it reading any of them back afterwards, and
stop every other player outright, but closing that gap properly needs an
authoritative server — Cloud Functions, a paid plan and a deploy step. A
stock client cannot see another hand; a tampered host at deal time can.
It is a friends-around-a-table guarantee, not a casino one.

If an absent player is the one who has to pick the pile up, the room waits for
them: the rules will not show their cards to anyone else, the host included.

### Rules

**Published and verified on 2027-01-01**, so online rooms work. To change them:

```sh
DRY_RUN=1 npm run rules:publish   # see what would go up
npm run rules:publish
node scripts/check-db.mjs         # proves the private paths really are private
```

`check-db.mjs` asserts the **refusals**, not just the writes: a rule that is
accidentally too generous is invisible from inside the game and this is what
catches it. It covers every private path — another player's hand, the whole
`hands` node, the sealed claim at each phase, `botHands` for a non-host, and
the pile both for the named collector and for a host standing in for a bot.

A rules deploy replaces the **whole** project ruleset, so `database.rules.json`
here carries every game sharing the `guessmynum` Firebase project — CineGuess,
Mind Match, Who Am I? and Bluff. None of those blocks may be dropped.

## Git

This repo is pinned to the **shashi1562** account via a repo-local credential
helper. The machine's default `gh` account is a different one, so `gh`
subcommands need `GH_TOKEN="$(gh auth token -u shashi1562)"` in front.
