## Before you start

**Which Stream Deck do I need?**
Any model shows the keys. The dials — encoders, faders with cue lists, the cue picker — need a **Stream Deck +**. Small keys show a simplified executor. The whole picture is in [Stream Deck models](Stream-Deck-models).

**Which grandMA3?**
grandMA3 2.5 or newer: onPC on Windows or macOS, or a console. CueDeck is developed against grandMA3 onPC 2.5.

**Does the Stream Deck computer have to run Windows?**
No. CueDeck is made for Windows 10 or newer and macOS 13 or newer. It is developed on Windows, and on macOS it has not been tried yet: if something is off, [open an issue](https://github.com/BerrisNO/CueDeck/issues). The grandMA3 it controls can be anywhere on the same network — another computer, a Mac, or a console.

**Do I need OSC, MIDI or a fixed IP address?**
No. A small plugin inside grandMA3 answers the Stream Deck directly, and the two find each other by themselves.

**Does it work with grandMA2?**
No.

## Connecting

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/connection.png" width="594" alt="The four things the Connection key can say">

**The Connection key says "Start CueDeck in MA3".**
The grandMA3 plugin is not running, or cannot be heard. Tap the CueDeck plugin in grandMA3. If it is running — tap it again, the menu says "Running" — the network is blocking the broadcast: open the settings of the Connection key and type the IP address of the grandMA3 machine into **Fixed IP**.

**It worked, but not after I loaded the show again.**
The plugin stops when a show is loaded. Tap it again, or better: tap it while it runs, choose **Turn autostart on**, and save the show.

**The Connection key says "Update CueDeck in MA3".**
The two halves are different versions. Import the new `CueDeck.xml` into the show — see *Updating* in [Installation](Installation).

**CueDeck is not in the list when I tap Import in grandMA3.**
The two files are not in the folder grandMA3 looks in, or the wrong drive is selected. The folders are listed in [Installation](Installation).

**Which ports does it use?**
UDP 8002 on the grandMA3 machine and UDP 8001 on the Stream Deck computer. Allow them if a firewall asks.

**I have several grandMA3 stations on the network.**
Pick the one to control in the settings of the Connection key.

## Keys

**A key is dark and shows only a number.**
That object does not exist in the show that is open — there is no Group 9, no Sequence 12.

**My preset keys have no colour.**
A preset shows a colour or a dimmer level when that is what it stores. Position, gobo, beam and focus presets show their name only. Give the preset an Appearance in grandMA3 if you want a colour or a picture on it. See [What the keys show](What-the-keys-show#presets).

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/preset-keys.png" width="734" alt="Preset keys: a colour, a dimmer level, several steps, a position, a preset with its own Appearance">

**The text is too small on my 15-key Stream Deck.**
Small keys get larger text by themselves. If yours do not, open the settings of the **Connection** key and set **Key text** to *Large on every deck*.

**My Appearance pictures do not show, only the colours.**
Pictures are read from the disk of the grandMA3 machine, so they only show when grandMA3 onPC runs on the same computer as the Stream Deck.

**The Slot keys on one deck follow the wheel on my other deck.**
A deck follows its own Page Wheel or mode key. A deck that has neither follows the one on another deck. Put a mode key on it to give it its own.

**A key says "Unknown source".**
The line in the Page Wheel, the mode key or the Slot is not understood. It should be `Name = Source`, where the source is `Features` or the first object to show: `Group 1`, `Preset 4.1`, `Sequence 101`, `Page 1.201`.

**I pressed a sequence key and it switched off instead.**
On a Slot key, a long press on a sequence is Off. Set **Press** on that key to Go+ or Toggle if you do not want that.

**My swipe and fade times do nothing.**
In grandMA3, times work on a **Temp** key. **Flash** uses no times.

## Dials

**Turning the encoder does nothing.**
Select fixtures first — the tile says "None selected". The Encoder dials follow the feature group that is selected in grandMA3.

**The feature group has more attributes than I have dials.**
Press the feature group's key again for the next page, or tap the touch strip.

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/encoder-pages.png" width="861" alt="The Gobo key goes from 1/2 to 2/2 and the dials show the next attributes">

**How do I get to Wheel Spin, Wheel Shake and the other functions of a gobo wheel?**
Press the dial, then turn. More in [Dials](Dials#attributes-with-several-functions).

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/encoder-functions.png" width="804" alt="Gobo 1: function 1 of 5, press twice for Wheel Spin, turn to set it">

**I pressed the dial and nothing happened.**
That attribute has one function. Pressing a dial steps through functions; pages are on the feature group's key and the touch strip.

**Can a fader jump when I touch the dial?**
No. A dial does nothing until it knows the level grandMA3 has.

**I held the fader dial in and turned, and the level did not change.**
On an executor with a sequence, that picks a cue to load. Set **Hold + turn** to *Nothing* on that dial if you do not want it.

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/fader-load.png" width="851" alt="Hold the dial in and turn to pick a cue, release to load it">

**Pressing the fader dial does not switch it off until I let go.**
That is on purpose: a press that turns into hold-and-turn must not switch the fader off first.

## Your show

**Does CueDeck change my show file?**
Only what you ask for:

- Importing the plugin adds one object to the Plugins pool.
- **Turn autostart on** adds a macro and a DMX remote, both named `CueDeck Autostart`, and switches DMX Remotes on. **Turn autostart off** removes them.
- **Create standard Quickeys** adds Quickeys on free numbers.

Everything else is a normal command, exactly as if you had typed it on the console.

**Does it follow the show to another console?**
Yes. The grandMA3 plugin is stored in the show file.

**Can I use several Stream Decks at once?**
Yes. Each deck has its own Slot keys and its own mode.

## Download and support

**Where is the download? What does it cost?**
CueDeck is free and open source (MIT). Download it from the [latest release](https://github.com/BerrisNO/CueDeck/releases/latest): the installer for Windows, or the zip for macOS and consoles. The source is in [the repository](https://github.com/BerrisNO/CueDeck).

**I found a bug, or I miss something.**
[Open an issue](https://github.com/BerrisNO/CueDeck/issues). Say which Stream Deck, which Stream Deck software version, which grandMA3 version, onPC or console, and what the Connection key says.
