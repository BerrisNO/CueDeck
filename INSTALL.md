# Installing CueDeck

CueDeck has two halves that find each other by themselves:

- a **Stream Deck plugin**, installed on the computer your Stream Deck is plugged into, and
- a small **grandMA3 plugin**, imported into your show file. It runs inside grandMA3 and answers the Stream Deck.

There is no OSC to configure and there are no IP addresses to type in.

**In short:** install the files (step 1), import the plugin into your show and tap it (step 2). Step 1 is different
on Windows and macOS; from step 2 on it is the same for everyone.

## Download

CueDeck is free. Download it from the [latest release](https://github.com/BerrisNO/CueDeck/releases/latest) on GitHub:

| You use | Download |
| --- | --- |
| Windows | `CueDeck-Setup-<version>.exe` — the installer. |
| macOS | `CueDeck-<version>.zip` — every file, installed by hand. |
| A console, or grandMA3 on another computer | The zip as well, for the two grandMA3 files. The Stream Deck computer can still use the installer. |

## Requirements

- Elgato **Stream Deck** software 7.1 or newer, on **Windows 10 or newer** or **macOS 13 or newer**. CueDeck is
  developed on Windows; on macOS it has not been tried yet. A Stream Deck + is recommended for the dials.
- What you get depends on the model. Only the Stream Deck + has dials and a touch strip, so the Encoder, the Fader with
  its cue list, the Cue Picker and the Parameter Wheel need that model. On the small keys of a 15-key Stream Deck, a
  Module 15 or a Mini, an executor key shows less — name, current and next cue, level — in larger text.
  See [Stream Deck models](https://github.com/BerrisNO/CueDeck/wiki/Stream-Deck-models).
- **grandMA3 2.5** or newer: onPC (Windows or macOS) or a console.
- If grandMA3 runs on another machine than the Stream Deck, both must be on the same network (same subnet).

## 1. Install the files

### On Windows: the installer

Install the **Stream Deck app** and **grandMA3 onPC** first, if they are to run on this computer: the installer looks
for them.

1. Run `CueDeck-Setup-<version>.exe`. It is not code-signed, so Windows may say "Windows protected your PC": choose
   **More info**, then **Run anyway**. It installs for your Windows user only and does not ask for administrator rights.
2. If grandMA3 onPC is installed, the installer offers to **copy the grandMA3 plugin files** to grandMA3's plugin folder
   (`C:\ProgramData\MALightingTechnology\gma3_library\datapools\plugins`). Leave it ticked.
3. On the last page, leave **Install the Stream Deck plugin now** ticked and click **Finish**. The Stream Deck app
   opens and asks whether to install CueDeck: confirm. (The box is not there when the Stream Deck app is not
   installed — install it, then double-click `app.cuedeck.streamDeckPlugin` in the CueDeck folder.)
4. In the Stream Deck app, the actions appear under **CueDeck** in the action list on the right. Drag the
   **Connection** action onto a key: it shows whether grandMA3 has been found.

The installer also puts the starter profiles, this guide as a PDF and a copy of the two grandMA3 files in a
**CueDeck** folder (`%LOCALAPPDATA%\Programs\CueDeck`). The Start menu has a **CueDeck** group with **CueDeck folder**,
**CueDeck Install Guide** and **Uninstall CueDeck**.

grandMA3 on a **console**, or onPC on **another computer**? The installer cannot reach it. Copy `CueDeck.xml` and
`CueDeck.lua` from the `grandMA3` folder inside the CueDeck folder to that grandMA3, as in *By hand* below.

Then go on with **2. Import the plugin into your show**.

### On macOS, or by hand: the zip

Unzip `CueDeck-<version>.zip`. It holds:

| File | What it is |
| --- | --- |
| `app.cuedeck.streamDeckPlugin` | The Stream Deck plugin. |
| `grandMA3/CueDeck.xml` and `grandMA3/CueDeck.lua` | The grandMA3 plugin. Always keep the two files together. |
| `Profiles/CueDeck Plus.streamDeckProfile` | A starter profile for Stream Deck +. Optional. |
| `Profiles/CueDeck 15.streamDeckProfile` | A starter profile for the 15-key Stream Deck. Optional. |
| `Profiles/CueDeck XL.streamDeckProfile` | A starter profile for Stream Deck XL. Optional. |
| `Profiles/CueDeck Neo.streamDeckProfile` | A starter profile for Stream Deck Neo. Optional. |
| `Profiles/CueDeck Mini.streamDeckProfile` | A starter profile for Stream Deck Mini. Optional. |
| `CueDeck Install Guide.pdf` | This guide as a PDF, with pictures. |
| `INSTALL.md` | This guide. |
| `LICENSE.txt` | The licence (MIT). |
| `CHANGELOG.md` | What is new in each version. |

**The Stream Deck plugin**

1. Double-click `app.cuedeck.streamDeckPlugin`. The Stream Deck app opens and asks whether to install it.
2. The actions appear under **CueDeck** in the action list on the right.
3. Drag the **Connection** action onto a key. That key shows whether grandMA3 has been found, and its settings repeat
   the steps below.

**The grandMA3 files**

Copy `CueDeck.xml` **and** `CueDeck.lua` from the `grandMA3` folder into the plugin folder of the grandMA3 you want to
control. Create the folders if they do not exist.

| grandMA3 | Folder |
| --- | --- |
| onPC on Windows | `C:\ProgramData\MALightingTechnology\gma3_library\datapools\plugins` |
| onPC on macOS | `~/MALightingTechnology/gma3_library/datapools/plugins` |
| Console | A USB stick, in `grandMA3/gma3_library/datapools/plugins` (the `grandMA3` folder sits at the top level of the stick) |

`ProgramData` is a hidden folder on Windows: paste the path into the address bar of File Explorer. On macOS, use
**Go > Go to Folder…** in Finder.

Lost the files? Open the settings of the **Connection** key in the Stream Deck app and click **Save to Desktop**.
It writes the same two files to a folder called `CueDeck for grandMA3` on your Desktop.

## 2. Import the plugin into your show

This step happens inside grandMA3, once per show file. No installer can do it for you.

1. In grandMA3, open a **Plugins** pool window.
2. Press **Edit** and tap an empty pool object. The plugin editor opens.
3. Tap **Import**. Choose the drive — **Internal**, or the USB stick on a console — select **CueDeck** and tap
   **Import** again.
4. Close the editor. The pool object is now called **CueDeck**.

The plugin is stored inside the show file. Once it is imported, the files and the USB stick are no longer needed, and
the plugin follows the show to any other console or onPC.

### Start it

Tap the **CueDeck** plugin. It answers "Running", and within a few seconds the **Connection** key on the Stream Deck
shows the name of your show. From here on every CueDeck key and dial is live.

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki/connection.png" width="594" alt="The four things the Connection key can say">

The plugin keeps running until grandMA3 closes or another show is loaded.

### Let it start by itself (recommended)

1. Tap the **CueDeck** plugin again while it is running. A small menu opens.
2. Choose **Turn autostart on**.
3. **Save the show.**

CueDeck now starts by itself every time this show is loaded. The same menu has **Restart**, **Stop** and
**Turn autostart off**.

What autostart adds to your show: one macro and one DMX remote, both named `CueDeck Autostart`. grandMA3 has no
"run on show load" setting, so the DMX remote does the job — it fires once when the show has finished loading and
runs the macro, which starts the plugin. It also switches **DMX Remotes** on (Menu > In & Out > DMX Remotes).
**Turn autostart off** removes both objects again.

## 3. Starter profiles (optional)

CueDeck is made for building your own layout: every action is a building block. The starter profiles are a
working example to begin from — nothing in them is tied to a particular show. They show whatever is in the show
that is open in grandMA3.

The profiles are in the `Profiles` folder: in the CueDeck folder after the Windows installer (Start menu → CueDeck →
**CueDeck folder**), or in the zip. Double-click the one for your Stream Deck. It is added as a **new** profile; your
own profiles are not changed. Change it like any other profile, or delete it. (Importing them on macOS has not been
tried yet.)

| Profile | For | What it has |
| --- | --- | --- |
| CueDeck Plus | Stream Deck + | Five pages: Encoder, Playbacks, Sequences, Groups, Pools. Swipe the touch strip to change page. |
| CueDeck 15 | 15 keys | One page. The top row picks what the ten keys below show: Playbacks, Sequences, Groups or presets. |
| CueDeck XL | XL, 32 keys | Two pages: three rows of executors with shortcuts, and a mode row with the show's pools. Not tried on a real deck yet. |
| CueDeck Neo | Neo, 8 keys | Five pages of eight: Playbacks, Sequences, Groups, Presets, Keys. Not tried on a real deck yet. |
| CueDeck Mini | Mini, 6 keys | One page: a mode key, four keys that follow it, and the Connection key. Not tried on a real deck yet. |

<img src="https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/hero.png" width="914" alt="Two of the starter profiles, on a Stream Deck + and a 15-key Stream Deck">

Every page with a picture, and how to make the profiles start on your own executor, sequence and preset numbers:
[Starter profiles](https://github.com/BerrisNO/CueDeck/wiki/Starter-profiles).

## Network and firewall

CueDeck uses two UDP ports:

| Port | Where | Used for |
| --- | --- | --- |
| UDP **8002** (or the next free one, up to 8010) | on the grandMA3 machine | commands and requests from the Stream Deck |
| UDP **8001** | on the Stream Deck computer | answers from grandMA3, and the broadcast grandMA3 sends so it can be found |

- When grandMA3 onPC and the Stream Deck are on the **same computer**, nothing needs to be set up.
- If another program already uses 8002, CueDeck takes the next free port up to 8010 by itself and tells the Stream
  Deck which one. The settings of the **Connection** key show the port in use. Under **Connection port** you can set
  one by hand instead (for example to match a firewall rule), and **Restart grandMA3 plugin** restarts it from there.
- Across a network, a firewall on either computer must allow these ports. If Windows or macOS asks whether Stream Deck
  or grandMA3 onPC may use the network, allow it (on Windows: for private networks).
- grandMA3 announces itself with a broadcast every two seconds. Some networks — managed switches, guest Wi-Fi, VPNs —
  do not pass broadcasts. In that case open the settings of the **Connection** key and type the IP address of the
  grandMA3 machine into **Fixed IP**.
- With several grandMA3 stations on the network, pick the one to control in the same settings.

## Updating

1. **Windows:** run the new `CueDeck-Setup-<version>.exe`; it installs over the old version. Leave both boxes ticked,
   so the Stream Deck plugin and the grandMA3 files are both replaced.
   **By hand:** double-click the new `app.cuedeck.streamDeckPlugin`, and copy the new `CueDeck.xml` and `CueDeck.lua`
   to the plugin folder, as above.
2. **In grandMA3, in every show that uses CueDeck:** delete the old **CueDeck** plugin from the Plugins pool, then
   import the new one into the empty pool object, exactly as in *Import the plugin into your show*. Tap it to start it,
   and save the show. Autostart keeps working — it finds the plugin by its name.

If the two halves are of different versions, the **Connection** key says "Update CueDeck in MA3". When grandMA3 onPC
runs on the same computer as the Stream Deck, the Stream Deck plugin updates the running grandMA3 plugin by itself for
the current session — but the show file still holds the old version until you import the new one.

## Uninstalling

- **Windows installer:** Settings → Apps → **CueDeck** → Uninstall (or Start menu → CueDeck → **Uninstall CueDeck**).
  It removes the CueDeck folder and the two grandMA3 files it copied.
- **The Stream Deck plugin** is removed in the Stream Deck app: in its settings, under **Plugins**, select CueDeck and
  uninstall it.
- **In grandMA3**, the plugin is part of each show it was imported into. Turn autostart off first (tap the plugin,
  **Turn autostart off**), then delete the CueDeck plugin from the Plugins pool and save the show.

## Troubleshooting

**Windows says "Windows protected your PC" when I run the installer.**
The installer is not code-signed. Choose **More info**, then **Run anyway**.

**The installer did not offer to copy the grandMA3 files.**
It only offers that when grandMA3 onPC is installed on the same computer. Copy the two files from the `grandMA3` folder
in the CueDeck folder by hand — see *By hand* above.

**There was no "Install the Stream Deck plugin" box.**
The Stream Deck app was not installed. Install it, then double-click `app.cuedeck.streamDeckPlugin` in the CueDeck
folder.

**The Connection key says "Start CueDeck in MA3".**
The grandMA3 plugin is not running, or cannot be heard. Tap the CueDeck plugin in grandMA3. If it does run (tap it
again — the menu says "Running"), see *Network and firewall* above and try **Fixed IP**.

**It worked, but not after I loaded the show again.**
The plugin stops when a show is loaded. Tap it again, or turn on autostart — and save the show afterwards.

**Autostart is on, but it does not start.**
- Was the show saved after autostart was turned on?
- Menu > In & Out > DMX Remotes: is the remote `CueDeck Autostart` still there, and are DMX Remotes enabled?
- The remote listens on DMX input address 99.512 and fires when that input is 0. If your show receives DMX on that
  address, move the remote to an unused address.
- In a session with several stations, the remote fires on the session master.
- If you renamed the CueDeck plugin, tap it once by hand; that repairs the autostart macro.

**CueDeck is not in the list when I tap Import.**
The two files are not in the folder grandMA3 is looking in. Check the folder path above, and that the right drive
is selected in the import window. On a USB stick the `grandMA3` folder must be at the top level.

**"Could not open port …".**
Every port CueDeck tries (8002 to 8010, or the one set by hand) is in use by another program. Choose another port
under **Connection port** in the settings of the **Connection** key.

**The Connection key says "Update CueDeck in MA3".**
The grandMA3 plugin and the Stream Deck plugin are different versions. See *Updating*.

**Images from my Appearances do not show on the keys.**
Colours and names always come through. Appearance images are read from the grandMA3 machine's disk, so they only
show when grandMA3 onPC runs on the same computer as the Stream Deck.

---

CueDeck is an independent project and is not affiliated with or endorsed by MA Lighting or Elgato.
grandMA3 is a trademark of MA Lighting Technology GmbH; Stream Deck is a trademark of Elgato / Corsair.
