CueDeck draws its keys from what grandMA3 reports, and tries to look like grandMA3's own pool cells and executors.

## Executor keys

An executor on a key is drawn like the playback window in grandMA3.

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/executor-anatomy.png" width="742" alt="An executor key with its parts named">

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/executor-states.png" width="734" alt="Executor keys: running, off, a loaded cue, no Appearance, empty">

- The cue list goes round: after the last cue comes the first. When a sequence is off, grandMA3 shows the last cue in the middle and cue 1 as the next — so does CueDeck.
- **Loaded** means a cue has been loaded, with the Load command or by [holding a Fader dial in and turning](Dials#loading-a-cue). It runs on the next Go+.

## Pool keys

Groups, presets, sequences, macros, Quickeys — anything a [Slot](Keys#slot) key shows.

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/pool-key-anatomy.png" width="682" alt="A pool key with its parts named">

- A **dark key with only a number**: that object does not exist in the show.
- grandMA3 keeps names unique by adding `#2`, `#3`. The keys hide that ending.

## Presets

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/preset-keys.png" width="734" alt="Preset keys: a colour, a dimmer level, several steps, a position, a preset with its own Appearance">

## Feature keys

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/feature-keys.png" width="594" alt="Feature keys: selected, selected with page 1 of 2, not selected, dimmed">

## Dial tiles

The colour of the ring tells you what the dial is.

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/rings.png" width="858" alt="Ring colours: gold, cyan, light grey, green">

## Small keys

Decks with small keys get fewer lines and larger text. See [Stream Deck models](Stream-Deck-models).

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/key-sizes.png" width="708" alt="The same executor and group key on a large key and on a small key">

## Pictures from Appearances

Colours and names always come through. Appearance **pictures** are read from the disk of the grandMA3 machine, so they only show when grandMA3 onPC runs on the same computer as the Stream Deck.
