# STAKE NIGHTS DX: Rules as implemented

This file is the rules text the engine (`engine/`) implements. It follows MASTER_PROMPT §3 exactly, with the §3.5 defaults applied (listed at the end). Every rule here is covered by `node tests/run.js`.

## Constants
- **Players:** 2 to 5. A game cannot start with fewer than 2; a 6th player cannot join.
- **Player colors (seat order):** Red `#E83B3B`, Blue `#4D9BE6`, Green `#1EBC73`, Yellow `#F9C22B`, Purple `#A884F3`.
- **Player name:** max 12 characters.
- **Rounds:** 4.
- **Dice:** 8 standard six-sided dice per player per round (reset to 8 at the start of every round).
- **Casinos:** 6, numbered 1 to 6. Casino *n* is bet on with dice showing *n*: 1 Neon Koi, 2 Roma Royale, 3 Jade Tiger, 4 The Grand Lagoon, 5 Sun Temple, 6 Sakura Tower.
- **Special dice:** none in Classic (no neutral/white dice, no big dice). High Stakes adds the one-off Golden Die.
- **Timers:** none. Turns are untimed.

## Classic

### Round setup (every round)
1. All 6 casinos are emptied (no dice, no money, all open).
2. A fresh 10-bill money deck is built: $90k, $80k, $70k, $60k, $50k, $50k, $40k, $30k, $20k, $10k (total $500k).
3. Deal: for casinos 1 to 6 in order, draw random bills one at a time until that casino's total is ≥ $50,000 (or the deck is empty), then sort its bills highest to lowest. Every casino ends with ≥ $50k and 1 to 3 bills; 0 to 4 bills are left over and discarded for the round.
4. Every player's dice are set to 8.
5. The start player is seat 1 (the first player who joined), every round. It does not rotate.

### Turn
1. The current player rolls **all** their remaining dice.
2. They choose one face value in the roll and place **all** dice of that value on the casino with that number. Placing is mandatory, and dice of one value cannot be split. (In High Stakes a power may be used instead.)
3. The other dice go back to the player's pool for their next turn.
4. Play passes clockwise in seat order (1→2→…→N→1). Players with 0 dice are skipped.
5. When every player has 0 dice, the round ends.

### Payout (end of every round), casinos 1 to 6 in order
1. List the players with ≥ 1 die there, sorted by dice count, highest first.
2. While there are contenders and bills left: if two or more players are tied for the highest remaining count, all of them are eliminated from this casino (ties cancel), and the next count down is considered. Otherwise the single highest player takes the highest remaining bill (+1 money card) and leaves the contender list.
3. Each player wins at most one bill per casino per round. Unclaimed bills are discarded.
   - Bills [$90k, $40k], A=3, B=3, C=2, D=1: A and B cancel, C takes $90k, D takes $40k.
   - Bills [$70k], A=2, B=2: nobody is paid.

### Round end
"Round X of 4 complete". Each player has a *This round* and *Total* row. Below that: the payout list ("Neon Koi paid Alice $90,000", or "No casino paid out this round.") and, in High Stakes, a separate power-payout list. Every player presses **Next round**; players who have pressed it see "Waiting for <names>…". The next round starts only when all players have confirmed. (After round 4 the game goes straight to the final results.)

### Game end (after round 4)
- Sort by total money, highest first.
- Tiebreak: most money cards. Only bills won through casino payouts count; Buy Casino money is not a money card.
- If money and money cards are both tied, those players share the win: "It's a tie. A and B share the win".
- If the tiebreak decided it: "<Name> wins on money cards (X to Y)".
- Standings use shared ranks for identical (money, money cards), e.g. 1, 1, 3.
- Final table: Rank, Player, Money, Money cards. Winners are highlighted. Buttons: Play again (back to setup with the same players, everyone un-readied) and Back to home.

## High Stakes = Classic + Event Cards + Powers

### Event deck
17 cards. A fresh deck is built and shuffled at the start of every round; cards are drawn without replacement. If the deck runs out mid-round, no more events happen that round.

The current player draws one card **before every roll except the very first roll of each round** (seat 1's opening turn), resolves it, and then rolls. The card is shown as the last event, e.g. "Renovation! The Sakura Tower is renovated! Its total value is DOUBLED. (Drawn by Alice)". Before the first draw of a round the panel shows "Waiting for the first turn...".

In card text, "{casino}" is the casino's sentence-form name: The Neon Koi, Roma Royale, The Jade Tiger, The Grand Lagoon, The Sun Temple, The Sakura Tower (with a lower-case "the" mid-sentence, e.g. "A mystery buyer acquires the Sakura Tower!").

Cards that target "{casino}" choose one casino uniformly at random from casinos that are **not closed**. If that casino has no bills left, the effect simply does nothing to money.

| Card | Copies | Effect | Text |
|---|---|---|---|
| Market Up | 2 | Every bill in all 6 casinos (closed ones included) +$10,000. | Bull market! All casinos gain +$10k on each money card. |
| Renovation! (Casino Renovated) | 2 | One random open casino: each bill ×2. | {casino} is renovated! Its total value is DOUBLED. |
| Event Day! | 1 | One random open casino: each bill ×5. | It's showtime! {casino}'s value is multiplied by 5! |
| Golden Die | 1 | The last die of the roll the drawer is about to make (this same turn) is a wild Golden Die; they must set it to 1–6 before doing anything else. | Lady Luck smiles! You get a Golden Die on your next roll. |
| Market Down | 2 | Every bill in all 6 casinos −$10,000, but never below $10,000, and never raised: a bill already under $10,000 (e.g. $5,000 after an Auction) stays as it is. ($20k→$10k, $10k→$10k, $5k→$5k.) | Bear market! All casinos lose -$10k on each money card. |
| Auction! (Casino Auctioned) | 2 | One random open casino: each bill halved, rounded down ($90k→$45k, $10k→$5k). | {casino} is auctioned off! Its total value is HALVED. |
| Casino Acquired | 2 | One random open casino is closed for the rest of the round. All dice placed there go back to their owners' pools (a player who was out of dice re-enters the rotation); its dice are cleared; its bills stay. Closed casinos are never chosen again by random-casino events or offered by Buy Casino. | A mystery buyer acquires {casino}! It is closed for the round. |
| Market Unchanged (Normal Day) | 5 | Nothing happens. | A quiet day on the strip. The market holds steady. |

Effects stack and compound (Renovation then Event Day on the same casino turns $90k into $900k). Bills keep their high-to-low order.

**Immunity:** if the drawer has Immunity, the card is cancelled entirely (no casino is chosen and nothing happens, even for a good card or a Normal Day) and the Immunity is used up. Display: the card text with "{casino}" replaced by "a casino", plus " But you were IMMUNE!".

**Golden Die:** while an unset Golden Die is in the roll, the player cannot place dice or use powers. Once its value (1–6) is picked, it behaves exactly like a normal die of that value for placement, power conditions and roll sum.

### Powers
Optional; only the current player, after rolling and before placing, when the unlock condition is met (Golden Die set first). The player may always place normally instead. **Each power costs dice:** the cost leaves the pool for the round, the rest of the roll goes back to the pool, nothing is placed, and the turn passes (place again on your next turn). A power can't be used if you can't pay. One power per roll.

| Power | Unlocks when | Effect | Cost |
|---|---|---|---|
| Buy Casino | Roll total ≥ 30 | Take the top bill of an **open** casino with ≥ 1 bill straight into your money. Not a money card. Logged as a power payout. | Half your dice, rounded up |
| Dice Heist | Three or more 6s | Pick any other player with ≥ 1 die in their pool: they lose 1, you gain 1. | Free |
| Director | Three or more 5s | Gain Immunity (cancels the next event card you draw; no stacking). | 2 dice |
| Shift Bet | You have dice on all 6 casinos | Move all your dice from one casino to another. | 1 die |

Director and Dice Heist unlock on different faces (three 5s vs three 6s), so one roll rarely qualifies for both; if it somehow did, the player still picks at most one power per roll.

### Always-enforced validation
The engine rejects: placing a value not in the roll; Buy Casino unless the roll total is ≥ 30 and the mode is High Stakes; powers or placement while a Golden Die is unset; Golden Die values outside 1–6; any action from a player who is not the current player (except Next round confirmation, which every player gives).

## Section 3.5 choices applied
| Q | Choice |
|---|---|
| Q1 Shift Bet | Enabled (Nov 2026): dice on all 6 casinos, costs 1 die, moves all your dice from one casino to another. |
| Q2 Closed casinos | (a) Faithful: after Casino Acquired, players can still place dice there and it still pays out. The UI shows "ACQUIRED · new bets open". |
| Q3 Start player | Seat 1 every round. |
| Q4 Immunity cancels good cards | Faithful. |
| Q5 Golden Die timing | Same-turn roll. |
| Q6 Power costs | Per-power dice costs (Nov 2026); the rest of the roll returns to the pool and the turn passes. |
| Q7 Event deck | Rebuilt every round; no draw on the first roll. |
| Q8 Disconnects | Online (M3): 60 s rejoin token, then a bot takes the seat. |
| Q9 Title | STAKE NIGHTS DX. |
