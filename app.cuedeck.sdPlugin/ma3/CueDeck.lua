-- CueDeck – the grandMA3 side of the CueDeck plugin for Elgato Stream Deck.
--
-- Import CueDeck.xml into the plugin pool and tap the plugin. It then runs inside grandMA3 as a small server until
-- MA3 closes or another show is loaded, and the Stream Deck connects by itself: no OSC and no IP addresses.
-- Tap the plugin again while it is running for the options: autostart when the show loads, restart, stop.
-- The code is stored in the show file, so it follows the show to other consoles and onPC stations.
--
-- CueDeck is an independent product and is not affiliated with or endorsed by MA Lighting.
--
-- ---------------------------------------------------------------------------------------------------------------
-- Dette er en vanlig MA3-plugin og samtidig SERVEREN: den roper «her er jeg» på nettverket hvert 2. sekund, og
-- Stream Deck kobler seg til av seg selv – på samme PC, en annen PC eller en konsoll.
--
-- Protokoll (UDP, tekst, tab-separert). Server lytter på 8002, Stream Deck på 8001.
--   Server -> alle:   MD-HERE\t<VERSION>\t<maskinnavn>\t<show>\t<hosttype>                       annonsering
--   Klient -> server: MD1 <svarport> <nonce>  +  én linje per ting å følge med på:  <id>\t<type>\t<adresse>
--        (sendes hvert sekund = hjerteslag; besvares med  a\t<generasjon>\t<VERSION>)
--        f = fadernivå                              adresse «Page 1.201», «Master 2.1», «Sequence 61»
--        s = sekvens (navn + aktiv cue)             adresse «Sequence 115» eller executoren den ligger på
--        e = programmer-encoder                     attributtnavn («Tilt») eller «@n/antall» = attributt nr. n i
--                                                   feature-gruppen som er aktiv i MA3 (antall = hjul som følger)
--        g = feature-gruppe                         «Position»
--        q = Quickey                                nummer
--        p = vilkårlig pool-objekt / executor       «Group 3», «Preset 2.4», «Page 1.191», «Page *.191» (aktiv side)
--        l = liste over Quickeys, k = liste over X-taster med innhold, G = liste over grupper      adresse «-»
--        c = cue-liste + aktiv cue (cue-velgeren)   adresse «Sequence 115» eller executoren den ligger på
--        t = egenskap på objekter med en tag        adresse «<pool>|<tag>[+<tag>]|<egenskap>[|<fra>-<til>]», f.eks. «MAtricks|SFX_WINGS|XWings|1-20»
--        m = alle tagger i showet + antall objekter i poolen med hver tag    adresse = poolen, f.eks. «MAtricks»
--        P = executor-sider med innhold        adresse «-» (alle executorer) eller «101-116,201-216» (bare de som teller)
--   Server -> klient, KUN ved endring:
--        f\t<id>\t<nivå 0-100>\t<navn>\t<appearance>
--        s\t<id>\t<aktiv 0/1>\t<sekvensnavn>\t<cue-nr>\t<cue-navn>\t<appearance>
--        e\t<id>\t<attributt>\t<prosent | ''>\t<fysisk verdi | ''>\t<antall valgte>\t<bank>\t<banker>\t<align-modus>
--        g\t<id>\t<aktiv 0/1>\t<tilgjengelig for utvalget 0/1>
--        q\t<id>\t<finnes 0/1>\t<navn>\t<tastekode>\t<appearance>
--        p\t<id>\t<finnes 0/1>\t<klasse>\t<navn>\t<aktiv 0/1>\t<appearance>[\t<tastefunksjon>\t<full adresse>]   (de to siste for executorer)
--        l\t<id>\t<nr>=<navn>;…   G\t<id>\t<nr>=<navn>;…   k\t<id>\tcur=<aktiv side>;<side>.<nr>=<navn>;…
--        c\t<id>\t<aktiv 0/1>\t<sekvensnr>\t<sekvensnavn>\t<aktiv cue-nr>\t<appearance>\t<cue-nr>=<navn>;…
--        <appearance> = bakgrunn RRGGBBAA | bildetoning RRGGBBAA | bildefil (full sti) | ImageMode | rotasjon | speiling
--   Klient -> server, handlinger (bare fra en tilkoblet Stream Deck eller denne maskinen):
--        C\t<kommando>                         utfør en MA3-kommando
--        E\t<adresse>\t<steg ±>\t<stegstørrelse>    encoder-vri          G\t<gruppe>   velg feature-gruppe
--        B\tnext | B\tprev | B\tfirst          bla encoder-bank (hjul-sett)    QC\t<nr>\t<navn>\t<kode>   lag Quickey på ledig nummer
--        T\t<pool>\t<tag>\t<egenskap>\t<verdi>[\t<fra>-<til>]   sett egenskapen på alle objekter i poolen (evt. bare i området) som har taggen (stille)
--        RELOAD\t<full sti til CueDeck.lua>    last filen på nytt fra disk og fortsett med den (kun fra denne maskinen)
--   (t-tilstand:  t\t<id>\t<antall objekter med taggen>\t<verdien på det første>)
--   (P-tilstand:  P\t<id>\tcur=<aktiv side>;<side>,<side>,…  – sidene der minst én executor har noe på seg)

-- MA3 kaller hver Lua-komponent med (pluginnavn, komponentnavn, signaltabell, håndtak til komponenten) når den lastes
-- fra plugin-poolen. Lastes filen i stedet rett fra disk (utviklerens stubber med loadfile, eller RELOAD), er håndtaket
-- nil – da finnes det ikke noe pool-objekt som er «oss», og pluginen oppfører seg som før: hvert kall starter på nytt.
local myHandle = select(4, ...)

local socket = require('socket')

local VERSION = 32 -- øk ved endring i protokollen; Stream Deck bytter ut en eldre kjørende instans
local PORT_LO, PORT_HI = 8002, 8010     -- fallback-range: binder første ledige port om 8002 er opptatt
local LISTEN_PORT = PORT_LO             -- faktisk bundet port; settes i serve() og annonseres i beaconen
local preferredPort = nil              -- manuelt valgt port fra Stream Deck (MDPORT); prøves før range-en, nil = auto
local TICK_S = 0.05          -- 20 Hz: responsivt nok for cue-navn og fadere, og gir UI-et god tid
local CLIENT_PORT = 8001        -- Stream Deck-pluginen lytter her (svar + «her er jeg»-rop)
local BEACON_S = 2              -- hvor ofte vi annonserer oss på nettverket
local CLIENT_TIMEOUT_S = 6      -- en Stream Deck uten hjerteslag så lenge regnes som frakoblet
local RERESOLVE_S = 3        -- slå opp adresser på nytt (objekter kan være slettet/flyttet)
local MAX_ERRORS = 40

local clock = socket.gettime   -- veggklokke (os.clock er CPU-tid på konsoll)

local function resolve(addr)
  if not addr:match('^[%w%s%._]+$') then return nil end
  local ok, list = pcall(ObjectList, addr)
  if ok and list and list[1] then return list[1] end
  return nil
end

local function alive(o)
  return o ~= nil and IsObjectValid(o)
end

-- ---------------------------------------------------------------- Appearance (knappene på Stream Deck skal se ut som i MA3)
local imagePathCache = {}
local IMAGE_LIBS = { SYMBOL = { 'SymbolImageLibrary', 'UserSymbols' }, CUSTOM = { 'UserImageLibrary' } }
local ALL_IMAGE_LIBS = { 'UserImageLibrary', 'SymbolImageLibrary', 'UserSymbols', 'ImageLibrary' }

local function fileExists(p)
  local f = io.open(p, 'rb')
  if f then f:close() return true end
  return false
end

-- MediaFileName er "CUSTOM/fil.png" eller "SYMBOL/object/macro.png": prefikset peker på biblioteket.
local function imagePath(media)
  if media == '' then return '' end
  local cached = imagePathCache[media]
  if cached then return cached end
  local prefix, rest = media:match('^([^/]+)/(.+)$')
  local found = ''
  local function try(libs, rel)
    for _, lib in ipairs(libs) do
      local pt = Enums.PathType[lib]
      local base = pt and GetPath(pt)
      if base and found == '' and fileExists(base .. '/' .. rel) then found = base .. '/' .. rel end
    end
  end
  if rest then try(IMAGE_LIBS[prefix] or {}, rest) end
  if found == '' and rest then try(ALL_IMAGE_LIBS, rest) end
  if found == '' then try(ALL_IMAGE_LIBS, (rest or media):match('[^/]+$')) end
  imagePathCache[media] = found
  return found
end

local function appearanceOf(obj)
  local ok, result = pcall(function()
    local ap = obj.Appearance
    if not alive(ap) then return '' end
    local back = string.format('%02X%02X%02X%02X', ap.BackR or 0, ap.BackG or 0, ap.BackB or 0, ap.BackAlpha or 0)
    local tint = string.format('%02X%02X%02X%02X', ap.ImageR or 255, ap.ImageG or 255, ap.ImageB or 255, ap.ImageAlpha or 255)
    local media = alive(ap.Image) and tostring(ap.MediaFileName or '') or ''
    local mode = tostring(ap:Get('ImageMode', Enums.Roles.Display) or '')
    local rotation = tostring(ap:Get('ImageRotation', Enums.Roles.Display) or ''):match('%d+') or '0'
    local mirror = tostring(ap:Get('ImageMirror', Enums.Roles.Display) or '')
    return back .. '|' .. tint .. '|' .. imagePath(media) .. '|' .. mode .. '|' .. rotation .. '|' .. mirror
  end)
  return ok and result or ''
end

-- token: hvilket håndtak som leses – nil = Master; «FaderTemp» = Temp-faderen (adressen skrives da «Page 1.210 @FaderTemp»)
local function readFader(o, token)
  local ok, v = pcall(function() return o:GetFader(token and { token = token } or {}) end)
  if ok and type(v) == 'number' then
    local shown = o                                   -- en executor viser utseendet til objektet som ligger på den
    if o:GetClass() == 'Executor' and alive(o.Object) then shown = o.Object end
    -- Teksten MA3 selv viser i knotten («108 B», «100%») og objekttypen (MasterSpeed = cyan knott, ellers gul) –
    -- så Stream Deck kan tegne knotten slik MA3 gjør.
    local okT, text = pcall(function() return o:GetFaderText(token and { token = token } or {}) end)
    return string.format('%.1f', v) .. '\t' .. tostring(o.name or '') .. '\t' .. appearanceOf(shown)
      .. '\t' .. (okT and tostring(text or '') or '') .. '\t' .. tostring(shown:GetClass() or '')
  end
  return nil
end

-- MA3 2.5 har døpt om HasActivePlayback til IsRunningPlayback; den gamle gir en advarsel i System Monitor per kall.
local function isPlaying(seq)
  if seq.IsRunningPlayback then return seq:IsRunningPlayback() end
  return seq:HasActivePlayback()
end
local function readSequence(o)
  local seq = o
  if o:GetClass() == 'Executor' then
    seq = o.Object
    if not alive(seq) then return '0\t\t\t' end
  end
  if seq:GetClass() ~= 'Sequence' then return '0\t' .. tostring(seq.name or '') .. '\t\t' end
  local active = isPlaying(seq) and '1' or '0'
  local cueNo, cueName = '', ''
  local cue = seq:CurrentChild()
  if alive(cue) then
    cueNo = tostring((cue.no or 0) / 1000):gsub('%.0$', '')
    cueName = tostring(cue.name or '')
  end
  return active .. '\t' .. tostring(seq.name or '') .. '\t' .. cueNo .. '\t' .. cueName .. '\t' .. appearanceOf(seq)
end

-- ---------------------------------------------------------------- programmer-encodere
local patchBuiltAt = 0
local patchAttrs = nil        -- attributter som finnes i patchen: { {name=, index=, group=}, ... } i definisjonsrekkefølge
local selCache = { key = nil, groups = {}, order = {} }   -- gruppe -> { attributtnavn, ... } for gjeldende utvalg
local rangeCache = {}         -- ui-kanal -> { from, to } fra ChannelFunction (false = ukjent)
-- Underfunksjoner (se «underfunksjoner (ChannelFunctions)» lenger ned). Deklarert her fordi utvalget nullstiller valgene.
local cfCache = {}            -- ui-kanal -> { funcs = {…}, selectable } (false = ukjent)
local cfChoice = {}           -- attributtnavn -> funksjonen brukeren har valgt på hjulet (1-basert); nil = den verdien står i
local prettyNames = nil       -- attributtnavn -> MA3s korte navn («Gobo1» -> «G1», «Gobo1WheelSpin» -> «Wheel Spin»)
local bank = 0                -- hvilken bank med 4 attributter hjulene viser (felles for alle hjul)
local bankKey = nil

local function uiChannelByIndex(sf, ai)
  local ui = GetUIChannelIndex(sf, ai)
  if type(ui) ~= 'number' or not GetUIChannel(ui) then return nil end
  return ui
end

local function uiChannel(sf, attrName)
  local ai = GetAttributeIndex(attrName)
  return ai and uiChannelByIndex(sf, ai) or nil
end

local function groupOf(attr)
  local ok, feat = pcall(function() return attr:Get('Feature', Enums.Roles.Display) end)
  return ok and feat and tostring(feat):match([[FeatureGroup %d+ '([^']+)']]) or nil
end

-- Én gjennomgang av hele patchen (attributter x subfixtures), så senere oppslag bare ser på dem som er i bruk.
local function buildPatchAttrs()
  patchAttrs = {}
  cfCache, prettyNames = {}, nil        -- fixturetypene kan være endret: les underfunksjoner og navn på nytt ved behov
  local count = GetSubfixtureCount() or 0
  for _, at in ipairs(Root().ShowData.LivePatch.AttributeDefinitions.Attributes:Children()) do
    local ai, group = GetAttributeIndex(at.name), groupOf(at)
    if ai and group then
      for sf = 0, count - 1 do
        if uiChannelByIndex(sf, ai) then
          patchAttrs[#patchAttrs + 1] = { name = at.name, index = ai, group = group }
          break
        end
      end
    end
  end
end

-- Attributtene de valgte fixturene har, per feature group. Uten utvalg: alt som finnes i patchen.
local function selectionGroups()
  local first, count = SelectionFirst(), SelectionCount()
  local key = tostring(first) .. '|' .. count
  if selCache.key == key then return selCache end
  if not patchAttrs or clock() - patchBuiltAt > 60 then buildPatchAttrs(); patchBuiltAt = clock() end   -- ~80 ms, derfor sjelden
  local sfs, sf = {}, first
  while sf and #sfs < 200 do sfs[#sfs + 1] = sf; sf = SelectionNext(sf) end
  local groups, order = {}, {}
  for _, a in ipairs(patchAttrs) do
    local has = #sfs == 0
    for _, s in ipairs(sfs) do
      if uiChannelByIndex(s, a.index) then has = true break end
    end
    if has then
      if not groups[a.group] then groups[a.group] = {}; order[#order + 1] = a.group end
      table.insert(groups[a.group], a.name)
    end
  end
  selCache = { key = key, groups = groups, order = order }
  cfChoice = {}                -- nytt utvalg (kanskje en annen fixturetype): hjulene står på funksjonen verdien ligger i
  return selCache
end

-- Gruppen som er aktiv i MA3s encoder-bar (MA3 er fasit, så konsoll og Stream Deck alltid viser det samme).
local function activeGroup()
  local sel = GetSelectedAttribute()
  return alive(sel) and groupOf(sel) or nil
end

local bankSize = 4             -- antall hjul som følger MA3 (3 når det fjerde hjulet er sidehjul); fra "@n/antall"

local function slotList()
  local group = activeGroup()
  local list = group and selectionGroups().groups[group] or {}
  local key = tostring(group) .. '|' .. tostring(selCache.key)
  if key ~= bankKey then bankKey = key; bank = 0 end
  local banks = math.max(1, math.ceil(#list / bankSize))
  if bank >= banks then bank = 0 end
  return list, banks
end

local function encoderAttribute(spec)
  local slot, size = spec:match('^@(%d+)/?(%d*)$')
  if slot then
    bankSize = math.max(1, tonumber(size) or 4)
    local list = slotList()
    return list[bank * bankSize + tonumber(slot)]
  end
  if spec:match('^[%w_]+$') and GetAttributeIndex(spec) then return spec end
  return nil
end

-- Feature-knapp på Stream Deck: velg gruppens første attributt i MA3, så følger encoder-baren og hjulene med.
local function selectGroup(group)
  local list = selectionGroups().groups[group]
  if list and list[1] then Cmd('Attribute "' .. list[1] .. '"') end
end

-- active, available, og – for gruppen som er aktiv – hvilken side hjulene står på («Gobo 1 of 2»): side, antall sider.
local function readGroup(group)
  local available = selectionGroups().groups[group] ~= nil
  local active = activeGroup() == group
  local page, pages = '', ''
  if active then
    local _, banks = slotList()
    page, pages = tostring(bank + 1), tostring(banks)
  end
  return (active and '1' or '0') .. '\t' .. (available and '1' or '0') .. '\t' .. page .. '\t' .. pages
end

-- Fysisk område (grader o.l.) brukes bare når kanalen har ÉN funksjon med et ekte måleområde (Pan, Tilt, Zoom).
-- Normaliserte kanaler (Dimmer/Frost/Focus = 0..1) og kanaler med flere funksjoner (gobo-/fargehjul, shutter)
-- regnes i prosent av hele kanalen – ellers blir ett klikk hele skalaen.
local function physicalRange(ui)
  local r = rangeCache[ui]
  if r == nil then
    r = false
    pcall(function()
      local funcs = GetUIChannel(ui).logical_channel:Children()
      if #funcs ~= 1 then return end
      local from, to = tonumber(funcs[1].PhysicalFrom), tonumber(funcs[1].PhysicalTo)
      if from and to and math.abs(to - from) > 1.5 then r = { from = from, to = to } end
    end)
    rangeCache[ui] = r
  end
  return r or nil
end

local function progAbsolute(ui)
  local ok, pv = pcall(GetProgPhaserValue, ui, 0)      -- steg-indeksen er 0-basert
  if ok and pv and type(pv.absolute) == 'number' then return pv.absolute end
  return nil
end

-- ---------------------------------------------------------------- underfunksjoner (ChannelFunctions)
-- En kanal kan ha flere funksjoner etter hverandre på samme DMX-område – Gobo1 på en MegaPointe har «G1» (velg gobo),
-- Wheel Shake, Wheel Spin, Wheel Audio og Wheel Random. MA3 viser dem som en liste til venstre for hvert hjul.
-- Her leses de ut av fixturetypen, med området i prosent av hele kanalen og de navngitte feltene (gobo 1 1, open, stop …):
--   { funcs = { { attr, from, to, default, physFrom, physTo, sets = { { name, from, to }, … } }, … }, selectable }
-- selectable = flere funksjoner som ikke overlapper. Overlapper de (Gobo2Pos: indeks/rotasjon avhenger av en annen
-- kanal), kan de ikke velges herfra, og hjulet oppfører seg som før.
-- (cfCache, cfChoice og prettyNames er deklarert øverst i encoder-delen.)

local function hexPercent(value)
  local n = tonumber(tostring(value or ''), 16)       -- «C7C7C7» = 24 bit
  return n and n / 0xFFFFFF * 100 or nil
end

local function prettyName(attr)
  if not prettyNames then
    prettyNames = {}
    pcall(function()
      for _, at in ipairs(Root().ShowData.LivePatch.AttributeDefinitions.Attributes:Children()) do
        local ok, pretty = pcall(function() return at:Get('Pretty', Enums.Roles.Display) end)
        if ok and pretty and tostring(pretty) ~= '' then prettyNames[tostring(at.name)] = tostring(pretty) end
      end
    end)
  end
  return prettyNames[attr] or attr
end

local function channelFunctions(ui)
  local c = cfCache[ui]
  if c == nil then
    c = false
    pcall(function()
      local D = Enums.Roles.Display
      local list = {}
      for _, fn in ipairs(GetUIChannel(ui).logical_channel:Children()) do
        local from, to = hexPercent(fn:Get('DMXFrom', D)), hexPercent(fn:Get('DMXTo', D))
        if from and to and to >= from then
          local sets = {}
          for _, cs in ipairs(fn:Children()) do
            local sFrom, sTo = hexPercent(cs:Get('DMXFrom', D)), hexPercent(cs:Get('DMXTo', D))
            if sFrom and sTo then sets[#sets + 1] = { name = tostring(cs.name or ''):gsub('[%c]', ' '), from = sFrom, to = sTo } end
          end
          -- felt som kan «klikkes»: mange og smale (gobo- og fargehjul). Brede felt (rotasjon, animasjon) er trinnløse.
          local discrete = #sets >= 4
          for _, s in ipairs(sets) do
            if s.name == 'No Feature' or s.to - s.from > 8 then discrete = false end
          end
          list[#list + 1] = { attr = tostring(fn:Get('Attribute', D) or ''), from = from, to = to,
            default = hexPercent(fn:Get('Default', D)) or from,
            physFrom = tonumber(fn.PhysicalFrom), physTo = tonumber(fn.PhysicalTo), sets = sets, discrete = discrete }
        end
      end
      if #list == 0 then return end
      local selectable = #list > 1
      for i = 2, #list do
        if list[i].from <= list[i - 1].to then selectable = false end
      end
      c = { funcs = list, selectable = selectable }
    end)
    cfCache[ui] = c
  end
  return c or nil
end

-- Funksjonen en verdi (prosent av hele kanalen) ligger i.
local function functionAt(cf, abs)
  for i, f in ipairs(cf.funcs) do
    if abs >= f.from - 0.01 and abs <= f.to + 0.01 then return i end
  end
  return nil
end

-- Feltet (gobo 1 3, open, stop …) en verdi ligger i, som indeks i f.sets.
local function setAt(f, abs)
  for i, s in ipairs(f.sets) do
    if abs >= s.from - 0.01 and abs <= s.to + 0.01 then return i end
  end
  return nil
end

-- Funksjonen hjulet styrer: den brukeren har valgt, ellers den verdien står i, ellers den første.
local function chosenFunction(cf, name, abs)
  if not cf or not cf.selectable then return nil end
  local idx = cfChoice[name]
  if not idx or idx > #cf.funcs then idx = abs and functionAt(cf, abs) or 1 end
  return idx
end

-- ---------------------------------------------------------------- Align
-- Hjulene følger MA3s egen align-modus (Align-tasten / en Quickey med kode ALIGN / kommandoen «Align»).
-- Vekten sier hvor mye av endringen fixture nr. i av n (i utvalgsrekkefølge) får:
--   /  vifte rundt midten: første −1 … siste +1      <  første 0 … siste 1      >  første 1 … siste 0
--   >< endene 1, midten 0                             <> midten 1, endene 0
-- AlignTransition (Linear / Sinus / Slow / Fast) former kurven mellom ytterpunktene.
local lastAlignAttr = nil      -- attributtet align sist ble brukt på
local seenAlign = 'Off'        -- sist observerte modus; endres den (du trykket Align), starter vi på nytt

local function alignMode()
  local ok, mode = pcall(function() return CurrentEnvironment():Get('AlignMode', Enums.Roles.Display) end)
  mode = ok and mode and tostring(mode) or 'Off'
  if mode ~= seenAlign then seenAlign = mode; lastAlignAttr = nil end
  return mode
end

local function alignCurve(t)
  local ok, tr = pcall(function() return CurrentEnvironment():Get('AlignTransition', Enums.Roles.Display) end)
  tr = ok and tostring(tr) or 'Linear'
  if tr == 'Sinus' then return (1 - math.cos(math.pi * t)) / 2 end
  if tr == 'Slow' then return t * t end
  if tr == 'Fast' then return 1 - (1 - t) * (1 - t) end
  return t
end

local function alignWeight(mode, i, n)
  if mode == 'Off' or n < 2 then return 1 end
  local t = (i - 1) / (n - 1)
  if mode == '/' then return 2 * alignCurve(t) - 1 end
  if mode == '<' then return alignCurve(t) end
  if mode == '>' then return alignCurve(1 - t) end
  local edge = math.abs(2 * t - 1)                       -- 1 ved endene, 0 i midten
  if mode == '><' then return alignCurve(edge) end
  if mode == '<>' then return alignCurve(1 - edge) end
  return 1
end

local function readEncoder(spec)
  local count = SelectionCount()
  local name = encoderAttribute(spec)
  local banks = 1
  if spec:sub(1, 1) == '@' then local _, b = slotList(); banks = b end
  local tail = '\t' .. count .. '\t' .. bank .. '\t' .. banks .. '\t' .. alignMode()
  if not name then return '\t\t' .. tail end
  local pct, phys = '', ''
  local ai, sf, ui = GetAttributeIndex(name), SelectionFirst(), nil
  while sf and not ui do                  -- verdien vises fra første valgte fixture som har attributtet
    ui = uiChannelByIndex(sf, ai)
    sf = SelectionNext(sf)
  end
  local abs = ui and progAbsolute(ui)
  if abs then
    pct = string.format('%.1f', abs)
    local r = physicalRange(ui)
    if r then phys = string.format('%.1f', r.from + abs / 100 * (r.to - r.from)) end
  end
  -- Underfunksjonen hjulet står på, og feltet verdien ligger i – det MA3 viser til venstre for og under hjulet:
  --   kort navn («G1»), funksjon nr. / antall, funksjonens navn («Wheel Spin»), feltets navn («gobo 1 3»),
  --   verdien innenfor funksjonen (grader o.l., ellers prosent) og hvor langt ut i funksjonens område den står (0–100).
  local fnIndex, fnCount, fnName, setName, fnValue, fnLevel = '', '', '', '', '', ''
  local okF = pcall(function()
    local cf = ui and channelFunctions(ui)
    if not cf then return end
    local idx = chosenFunction(cf, name, abs)
    -- Overlappende funksjoner (Gobo2Pos: indeks eller rotasjon, styrt av en annen kanal): vi vet ikke hvilken som
    -- gjelder, så da vises heller ikke noe feltnavn.
    if not idx and #cf.funcs > 1 then return end
    local f = cf.funcs[idx or 1]
    if idx then
      fnIndex, fnCount = tostring(idx), tostring(#cf.funcs)
      fnName = f.attr == name and prettyName(name) or prettyName(f.attr)
    end
    if abs and f and abs >= f.from - 0.01 and abs <= f.to + 0.01 then
      local at = setAt(f, abs)
      if at and f.sets[at].name ~= 'No Feature' then setName = f.sets[at].name end
      if idx then
        local rel = (abs - f.from) / math.max(0.0001, f.to - f.from)
        fnLevel = string.format('%.1f', rel * 100)
        if f.physFrom and f.physTo and math.abs(f.physTo - f.physFrom) > 1.5 then
          fnValue = string.format('%.1f', f.physFrom + rel * (f.physTo - f.physFrom))
        else
          fnValue = string.format('%.0f%%', rel * 100)
        end
      end
    end
  end)
  if not okF then fnIndex, fnCount, fnName, setName, fnValue, fnLevel = '', '', '', '', '', '' end
  return name .. '\t' .. pct .. '\t' .. phys .. tail .. '\t' .. prettyName(name)
    .. '\t' .. fnIndex .. '\t' .. fnCount .. '\t' .. fnName .. '\t' .. setName .. '\t' .. fnValue .. '\t' .. fnLevel
end

-- Trykk på hjulet: neste (eller forrige / første) underfunksjon for attributtet hjulet står på. Verdien endres ikke
-- før hjulet vris – som når du velger en funksjon i listen ved siden av hjulet i MA3.
local function stepFunction(spec, direction)
  local name = encoderAttribute(spec)
  if not name then return end
  local ai, sf, ui = GetAttributeIndex(name), SelectionFirst(), nil
  while sf and not ui do
    ui = uiChannelByIndex(sf, ai)
    sf = SelectionNext(sf)
  end
  local cf = ui and channelFunctions(ui)
  if not cf or not cf.selectable then return end
  local count = #cf.funcs
  local idx = chosenFunction(cf, name, progAbsolute(ui)) or 1
  if direction == 'first' then idx = 1
  elseif direction == 'prev' then idx = (idx - 2) % count + 1
  else idx = idx % count + 1 end
  cfChoice[name] = idx
end

-- Relativ endring på alle valgte fixtures. Første vri henter gjeldende verdi inn i programmeren med én
-- kommando (At + 0); selve endringen skrives direkte, så kommandolinje-historikken ikke fylles opp.
local function turnEncoder(spec, steps, stepSize)
  local name = encoderAttribute(spec)
  if not name or steps == 0 then return end
  local chans, missing = {}, false
  local sf = SelectionFirst()
  while sf do
    local ui = uiChannel(sf, name)
    if ui then
      chans[#chans + 1] = ui
      if not progAbsolute(ui) then missing = true end
    end
    sf = SelectionNext(sf)
  end
  if #chans == 0 then return end
  if missing then Cmd('Attribute "' .. name .. '" At + 0') end

  -- Som på konsollen: align gjelder til du begynner å justere et ANNET attributt – da slås den av.
  local mode = alignMode()
  if mode ~= 'Off' then
    if lastAlignAttr and lastAlignAttr ~= name then
      Cmd('Align Off')
      mode, seenAlign, lastAlignAttr = 'Off', 'Off', nil
    else
      lastAlignAttr = name
    end
  else
    lastAlignAttr = nil
  end

  for i, ui in ipairs(chans) do
    local abs = progAbsolute(ui)
    if abs then
      local value = nil
      -- Funksjonen hjulet styrer: den valgte underfunksjonen, eller – på en kanal med én funksjon – den, når feltene
      -- kan klikkes (fargehjul o.l.). Finnes ingen av delene, oppfører hjulet seg som før.
      local f = nil
      pcall(function()
        local cf = channelFunctions(ui)
        if not cf then return end
        local idx = chosenFunction(cf, name, abs)
        if idx then f = cf.funcs[idx]
        elseif #cf.funcs == 1 and cf.funcs[1].discrete then f = cf.funcs[1] end
      end)
      if f then
        -- Står verdien utenfor funksjonen (du har nettopp valgt den), begynner hjulet på funksjonens standardverdi.
        local inside = abs >= f.from - 0.01 and abs <= f.to + 0.01
        local base = inside and abs or math.max(f.from, math.min(f.to, f.default))
        if f.discrete and stepSize >= 1 then
          -- Ett klikk = neste / forrige felt (gobo, farge). Hold inne og vri = trinnløst.
          local direction = steps > 0 and 1 or -1
          local clicks = math.max(1, math.floor(math.sqrt(math.abs(steps)) + 0.5)) * direction
          if not inside then clicks = clicks - direction end            -- første klikk lander på standardfeltet
          local target = f.sets[math.max(1, math.min(#f.sets, (setAt(f, base) or 1) + clicks))]
          value = (target.from + target.to) / 2
        else
          -- stepSize er prosent av FUNKSJONENS område, så 100 klikk går fra ende til ende uansett hvor smal den er
          local delta = steps * stepSize / 100 * (f.to - f.from) * alignWeight(mode, i, #chans)
          value = math.max(f.from, math.min(f.to, base + delta))
        end
      else
        -- Med fysisk område: stepSize er i grader o.l., og med klokka øker alltid den viste verdien (også når
        -- kanalen er invertert, f.eks. Pan 270..-270). Ellers: stepSize er prosent av hele kanalen.
        local r = physicalRange(ui)
        local delta = r and (steps * stepSize / (r.to - r.from) * 100) or (steps * stepSize)
        delta = delta * alignWeight(mode, i, #chans)
        value = math.max(0, math.min(100, abs + delta))
      end
      SetProgPhaserValue(ui, 0, { absolute = value })
    end
  end
end

-- ---------------------------------------------------------------- Quickeys (showets egen tastepool)
-- Er tastens funksjon «aktiv» akkurat nå – det samme som den lille firkanten i Quickey-poolen i MA3 viser?
--   * nøkkelordet står og venter på kommandolinjen (Store, Move, Copy, At …)
--   * Freeze er på, eller Align står i en modus
-- Blind, Highlight, Preview og Solo lar seg ikke lese ut av MA3 (2.5) og får derfor aldri «aktiv».
local cmdLineAt, cmdLineText = 0, ''
local function commandLine()
  local now = clock()
  if now - cmdLineAt > 0.04 then                       -- leses én gang per tikk, uansett hvor mange taster som spør
    cmdLineAt = now
    local ok, text = pcall(function() return CmdObj().CmdText end)
    cmdLineText = ' ' .. (ok and tostring(text or '') or ''):lower() .. ' '
  end
  return cmdLineText
end

local function quickeyActive(code)
  if code == 'FREEZE' then
    local ok, v = pcall(function() return CurrentEnvironment():Get('Freeze', Enums.Roles.Display) end)
    return ok and tostring(v) == 'Yes'
  end
  if code == 'ALIGN' then return alignMode() ~= 'Off' end
  if code == '' or code:find('[^%a]') then return false end            -- MA1, PAGE_UP, NUM1 … er ikke nøkkelord
  return commandLine():find(' ' .. code:lower() .. ' ', 1, true) ~= nil
end

local function quickeyCode(qk)
  local ok, code = pcall(function() return qk:Get('Code', Enums.Roles.Display) end)
  return ok and tostring(code or '') or ''
end

local function readQuickey(qk)
  local code = quickeyCode(qk)
  return '1\t' .. tostring(qk.name or '') .. '\t' .. code .. '\t' .. appearanceOf(qk) .. '\t' .. (quickeyActive(code) and '1' or '0')
end

-- Cuen som er lastet (Load) på en sekvens, som cue.no (1000 = cue 1), ellers nil. Egenskapen LoadedCue er tom når
-- ingenting er lastet, og ellers «Sequence 111 'NAVN'.Cue 1 '[navn]'» – nummeret leses derfra.
local function loadedCueNo(seq)
  local ok, text = pcall(function() return seq:Get('LoadedCue', Enums.Roles.Display) end)
  if not ok or not text then return nil end
  local no = tonumber(tostring(text):match('%.Cue%s+([%d%.]+)'))
  if not no then return nil end
  return math.floor(no * 1000 + 0.5)
end

-- En preset uten Appearance tegnes i MA3s pool-vindu ut fra INNHOLDET: fargepresets som en farget sirkel, dimmerpresets
-- som en hvit/svart sirkel, og phasere med ett felt per steg. Her leses det samme ut av presetens data:
--   «FF0000»             én farge              «FFFFFF;FF0000»  ett felt per steg (inntil fire)
--   «D100» / «D0»        dimmernivå i prosent  ''               ingenting å vise (posisjon, gobo …)
-- Fargen settes sammen av ColorRGB_R/G/B (eller C/M/Y), pluss hvitt.
local COLOR_ATTR = { ColorRGB_R = 'r', ColorRGB_G = 'g', ColorRGB_B = 'b', ColorRGB_C = 'c', ColorRGB_M = 'm', ColorRGB_Y = 'y', ColorRGB_W = 'w' }
local swatchCache = {}          -- 'pool.nr' -> { at, text }: leses på nytt hvert tredje sekund, ikke i hvert tikk

local function presetSwatch(p)
  local ok, data = pcall(GetPresetData, p, false, false)
  if not ok or type(data) ~= 'table' then return '' end
  local steps, maxStep = {}, 0
  for ui, st in pairs(data) do
    if type(ui) == 'number' and type(st) == 'table' then
      local okA, attr = pcall(GetAttributeByUIChannel, ui, true)
      local name = okA and attr and tostring(attr.name) or ''
      local key = COLOR_ATTR[name] or (name == 'Dimmer' and 'dim') or nil
      if key then
        for step, v in pairs(st) do
          if type(step) == 'number' and step <= 4 and type(v) == 'table' and type(v.absolute) == 'number' then
            steps[step] = steps[step] or {}
            if steps[step][key] == nil then steps[step][key] = v.absolute end
            if step > maxStep then maxStep = step end
          end
        end
      end
    end
  end
  local parts = {}
  for i = 1, maxStep do
    local s = steps[i]
    if s then
      local r, g, b = s.r, s.g, s.b
      if not (r or g or b) and (s.c or s.m or s.y) then r, g, b = 100 - (s.c or 0), 100 - (s.m or 0), 100 - (s.y or 0) end
      if r or g or b or s.w then
        local w = s.w or 0
        local function ch(v) return math.floor(math.max(0, math.min(100, (v or 0) + w)) * 2.55 + 0.5) end
        parts[#parts + 1] = string.format('%02X%02X%02X', ch(r), ch(g), ch(b))
      elseif s.dim then
        parts[#parts + 1] = 'D' .. tostring(math.floor(math.max(0, math.min(100, s.dim)) + 0.5))
      end
    end
  end
  return table.concat(parts, ';')
end

local function cachedSwatch(p)
  local okK, key = pcall(function() return tostring(p:Parent().no) .. '.' .. tostring(p.no) end)
  if not okK then return '' end
  local now = clock()
  local hit = swatchCache[key]
  if hit and now - hit.at < 3 then return hit.text end
  local ok, text = pcall(presetSwatch, p)
  swatchCache[key] = { at = now, text = ok and text or '' }
  return swatchCache[key].text
end

-- Et vilkårlig pool-objekt (Group 3, Preset 2.4, Sequence 61, Macro 5, Quickey 2 …) til plass-knappene.
local function readPoolItem(o)
  local class = o:GetClass()
  local function playing(x)
    if x:GetClass() ~= 'Sequence' then return '0' end
    local ok, a = pcall(function() return isPlaying(x) end)
    return ok and a and '1' or '0'
  end
  if class == 'Executor' then
    -- En executor (f.eks. en X-tast) vises som objektet som ligger på den. Tom executor = «finnes ikke».
    -- Ekstra felt: tastefunksjonen den er satt til i MA3 (Go+, Flash, Toggle …) og den fulle adressen.
    local obj = o.Object
    if not alive(obj) then return nil end
    local key = tostring(o:Get('Key', Enums.Roles.Display) or '')
    local look = appearanceOf(o)                         -- executorens egen Appearance går foran objektets
    if look == '' then look = appearanceOf(obj) end
    -- Resten er det MA3 selv viser på executor-flisen, så Stream Deck kan tegne den likt: hva som ligger der
    -- (Sequence, MasterSpeed …), objektets nummer, cue-linjen («1 [FULL/BUMP]») og master-teksten («100%», «108 B»).
    -- Cue-listen på flisen, som i MA3: cuen før, cuen som står (blå når sekvensen går) og cuen som kommer. Listen går
    -- i ring. Står sekvensen stille, viser MA3 den SISTE cuen i midten (innrammet) og første cue som neste – målt på 2.5.
    local cueLine, prevLine, nextLine, loaded = '', '', '', '0'
    if obj:GetClass() == 'Sequence' then
      local cues = {}
      for _, c in ipairs(obj:Children()) do
        if (tonumber(c.no) or 0) > 0 then cues[#cues + 1] = c end        -- ikke OffCue (uten nummer) og CueZero (0)
      end
      local at = #cues
      local okC, cur = pcall(function() return obj:CurrentChild() end)
      if okC and cur and (tonumber(cur.no) or 0) > 0 then
        for i, c in ipairs(cues) do
          if c.no == cur.no then at = i break end
        end
      end
      local function text(c)
        return ((string.format('%.3f', c.no / 1000):gsub('%.?0+$', '')) .. ' ' .. tostring(c.name or '')):gsub('[\t\n]', ' ')
      end
      if at > 0 then
        cueLine = text(cues[at])
        if #cues > 1 then
          prevLine = text(cues[(at - 2) % #cues + 1])
          nextLine = text(cues[at % #cues + 1])
        end
      end
      -- En cue som er lastet (Load) er den som kommer ved neste Go+. MA3 viser den på linjen for neste cue og
      -- blinker «Loaded» i rødt.
      local loadedNo = loadedCueNo(obj)
      if loadedNo then
        for _, c in ipairs(cues) do
          if c.no == loadedNo then nextLine = text(c) loaded = '1' break end
        end
      end
    end
    local okT, master = pcall(function() return o:GetFaderText({}) end)
    return '1\tExecutor\t' .. tostring(o.name or obj.name or '') .. '\t' .. playing(obj) .. '\t' .. look
      .. '\t' .. key .. '\tPage ' .. tostring(o:Parent().no) .. '.' .. tostring(o.no)
      .. '\t' .. tostring(obj:GetClass() or '') .. '\t' .. tostring(obj.no or '') .. '\t' .. cueLine
      .. '\t' .. (okT and tostring(master or '') or '') .. '\t' .. prevLine .. '\t' .. nextLine .. '\t' .. loaded
  end
  local active = class == 'Quickey' and (quickeyActive(quickeyCode(o)) and '1' or '0') or playing(o)
  local look = appearanceOf(o)
  -- En preset uten egen Appearance: send med det MA3 selv tegner i pool-vinduet (fargen / dimmernivået i preseten).
  local swatch = (class == 'Preset' and look == '') and cachedSwatch(o) or ''
  return '1\t' .. class .. '\t' .. tostring(o.name or '') .. '\t' .. active .. '\t' .. look .. '\t' .. swatch
end

-- X-tastene er executor 191–198 og 291–298. Listen (til innstillingssiden) tar bare med dem det ligger noe på.
local function isXKey(n) return (n >= 191 and n <= 198) or (n >= 291 and n <= 298) end

local function currentPageNo()
  local ok, page = pcall(CurrentExecPage)
  return ok and page and page.no or 1
end

local function listXKeys()
  local t = { 'cur=' .. currentPageNo() }
  for _, page in ipairs(DataPool().Pages:Children()) do
    for _, e in ipairs(page:Children()) do
      if isXKey(e.no or 0) and alive(e.Object) then
        local name = tostring(e.name or e.Object.name or ''):gsub('[;=%c]', ' ')
        t[#t + 1] = tostring(page.no) .. '.' .. tostring(e.no) .. '=' .. name
      end
    end
  end
  return table.concat(t, ';')
end

-- Executor-sidene det ligger noe på, så en «neste side»-knapp kan hoppe over de tomme (X-Touch). spec = «-» for alle
-- executorer, eller områder «101-116,201-216»: da teller bare de. Samme oppslag som listXKeys: Pages -> executorene.
local function listPages(spec)
  local ranges = {}
  for a, b in tostring(spec or ''):gmatch('(%d+)%-(%d+)') do ranges[#ranges + 1] = { tonumber(a), tonumber(b) } end
  local function counts(n)
    if #ranges == 0 then return true end
    for _, r in ipairs(ranges) do
      if n >= r[1] and n <= r[2] then return true end
    end
    return false
  end
  local pages = {}
  for _, page in ipairs(DataPool().Pages:Children()) do
    for _, e in ipairs(page:Children()) do
      if counts(e.no or 0) and alive(e.Object) then
        pages[#pages + 1] = tostring(page.no)
        break
      end
    end
  end
  return 'cur=' .. currentPageNo() .. ';' .. table.concat(pages, ',')
end

-- Alle grupper som finnes i showet, til gruppe-velgerens nedtrekksliste: «<nr>=<navn>;…».
local function listGroups()
  local t = {}
  local ok, kids = pcall(function() return DataPool().Groups:Children() end)
  if ok and kids then
    for _, g in ipairs(kids) do
      if alive(g) and g.no ~= nil then
        local name = tostring(g.name or ''):gsub('[;=%c]', ' ')
        t[#t + 1] = tostring(g.no) .. '=' .. name
      end
    end
  end
  return table.concat(t, ';')
end

-- Cue-velgeren: hele cue-listen til en sekvens + hvilken cue som står nå. Listen bygges høyst én gang i sekundet;
-- aktiv cue leses i hvert tikk. OffCue (uten nummer) og CueZero (0) er ikke noe man går til, og tas ikke med.
local function readCues(w, o, now)
  local seq = o
  if o:GetClass() == 'Executor' then seq = o.Object end
  if not alive(seq) or seq:GetClass() ~= 'Sequence' then return nil end
  if now - (w.listAt or 0) > 1 then
    w.listAt = now
    local t = {}
    for _, cue in ipairs(seq:Children()) do
      local n = cue.no
      if type(n) == 'number' and n > 0 and #t < 400 then
        local name = tostring(cue.name or ''):gsub('[;=%c]', ' ')
        t[#t + 1] = tostring(n / 1000):gsub('%.0$', '') .. '=' .. name
      end
    end
    w.list = table.concat(t, ';')
  end
  local current = ''
  local cue = seq:CurrentChild()
  if alive(cue) and type(cue.no) == 'number' and cue.no > 0 then current = tostring(cue.no / 1000):gsub('%.0$', '') end
  local loadedNo = loadedCueNo(seq)                      -- cuen som er lastet (Load) og venter på Go+
  local loaded = loadedNo and tostring(loadedNo / 1000):gsub('%.0$', '') or ''
  return (isPlaying(seq) and '1' or '0') .. '\t' .. tostring(seq.no) .. '\t' .. tostring(seq.name or '') .. '\t' .. current
    .. '\t' .. appearanceOf(seq) .. '\t' .. (w.list or '') .. '\t' .. loaded
end

-- ---------------------------------------------------------------- parametere via tags
-- Parameterhjulet endrer en egenskap (f.eks. XWings) på ALLE objekter i en pool som har en bestemt tag.
-- (Kommandoen «Set MAtricks Thru If Tags "X" Property …» svarer OK, men gjør ingenting i MA3 2.5 – derfor finner vi
-- objektene selv og setter egenskapen direkte. Det er også stille: ingenting havner i kommandolinje-historikken.)
local POOLS = { matricks = 'MAtricks', sequence = 'Sequences', group = 'Groups', macro = 'Macros', world = 'Worlds',
  filter = 'Filters', timecode = 'Timecodes', timer = 'Timers', layout = 'Layouts', plugin = 'Plugins', quickey = 'Quickeys' }
local tagCache = {}            -- 'pool|tag' -> { at, list }

-- wanted = { ['sfx_wings'] = true, … } – objektet må ha minst én av dem
local function hasTag(obj, wanted)
  local ok, tags = pcall(function() return obj.Tags end)
  if not ok or not tags then return false end
  for token in tostring(tags):gmatch('[^,;]+') do      -- «SFX_WINGS:0» – navnet står foran kolon
    local name = token:match('^%s*(.-):%d+%s*$') or token:match('^%s*(.-)%s*$')
    if name and wanted[name:lower()] then return true end
  end
  return false
end

-- tag: «SFX_WINGS» eller flere med + («SFX_WINGS+SFX_ALL»).  range: '' = hele poolen, ellers «1-20», «5-», «-20».
-- En tag som ikke finnes treffer INGENTING (MA3s egen «… If Tag "X"» dropper filteret og treffer alt når X ikke finnes).
local function taggedObjects(poolWord, tag, range)
  range = range or ''
  local key = poolWord .. '|' .. tag .. '|' .. range
  local hit = tagCache[key]
  if hit and clock() - hit.at < 1 then return hit.list end
  local wanted = {}
  for part in tag:gmatch('[^+]+') do
    local name = part:match('^%s*(.-)%s*$'):lower()
    if name ~= '' then wanted[name] = true end
  end
  local lo, hi = range:match('^(%d*)%-(%d*)$')
  lo, hi = tonumber(lo) or 0, tonumber(hi) or math.huge
  local list = {}
  local poolName = POOLS[poolWord:lower():gsub('s$', '')] or POOLS[poolWord:lower()]
  local pool = poolName and DataPool()[poolName]
  if pool then
    for _, obj in ipairs(pool:Children()) do
      local no = tonumber(obj.no) or 0
      if no >= lo and no <= hi and hasTag(obj, wanted) then list[#list + 1] = obj end
    end
  end
  tagCache[key] = { at = clock(), list = list }
  return list
end

-- Noen «egenskaper» ligger ikke på selve objektet:
--   OFFFADE på en sekvens = fade-tiden i sekvensens OffCue, dvs. tiden lyset bruker på å gå ut når sekvensen slås av
--   (f.eks. når en Temp-tast slippes). Flash-taster bruker ingen tider i det hele tatt.
--   (CUEFADE er bare en lesbar oppsummering «inn / ut» – det er CUEINFADE og CUEOUTFADE som kan settes. Vi setter begge,
--   så dimmeren – som går NED når sekvensen slås av og derfor bruker ut-tiden – og fargene får samme tid.)
-- Returnerer objektet egenskapen ligger på, og navnene som skal settes (det første er det som leses).
local function propTarget(obj, prop)
  if prop:upper() == 'OFFFADE' then
    local okK, kids = pcall(function() return obj:Children() end)
    local off = okK and kids and kids[1]
    if off and tostring(off.name) == 'OffCue' then
      local part = off:Children()[1]
      if part then return part, { 'CUEINFADE', 'CUEOUTFADE' } end
    end
    return nil, nil
  end
  return obj, { prop }
end

--   SWIPETIMEX (Y, Z) på en MAtricks = tiden et sveip bruker over lampene: den største av Delay From / Delay To. Når den
--   settes, beholder HVERT objekt sin egen retning (hvilken av de to som er 0). Slik kan to MAtricks med samme tag
--   sveipe hver sin vei – «fra midten og ut til venstre» og «fra midten og ut til høyre» – og likevel styres av ett hjul.
local swipeDir = {}            -- objektadresse -> 'from' | 'to': retningen sist det sto en tid (huskes når begge er 0)

local function numProp(obj, prop)
  local ok, v = pcall(function() return obj:Get(prop, Enums.Roles.Display) end)
  return ok and tonumber((tostring(v):gsub(',', '.'))) or 0
end

local function swipeOf(obj, axis)
  local from, to = numProp(obj, 'DELAYFROM' .. axis), numProp(obj, 'DELAYTO' .. axis)
  local okA, addr = pcall(function() return obj:ToAddr() end)
  local key = (okA and addr or tostring(obj)) .. axis
  if from ~= to then swipeDir[key] = from > to and 'from' or 'to' end
  return math.max(from, to), swipeDir[key] or 'to'
end

-- adresse «<pool>|<tag>|<egenskap>[|<område>]»  ->  <antall objekter med taggen>\t<verdien på det første>
local function readTagged(addr)
  local poolWord, tag, prop, range = addr:match('^([^|]+)|([^|]+)|([^|]+)|?([%d%-]*)$')
  if not poolWord then return '0\t' end
  local list = taggedObjects(poolWord, tag, range)
  local value = ''
  if alive(list[1]) then
    local axis = prop:upper():match('^SWIPETIME([XYZ])$')
    if axis then
      value = string.format('%.2f', (swipeOf(list[1], axis)))
    else
      local target, names = propTarget(list[1], prop)
      local ok, v = pcall(function() return target:Get(names[1], Enums.Roles.Display) end)
      if ok and v ~= nil then value = tostring(v) end
    end
  end
  return #list .. '\t' .. value
end

local function setTagged(poolWord, tag, prop, value, range)
  local axis = prop:upper():match('^SWIPETIME([XYZ])$')
  for _, obj in ipairs(taggedObjects(poolWord, tag, range)) do
    if alive(obj) then
      if axis then
        local _, dir = swipeOf(obj, axis)                     -- objektets egen retning beholdes
        -- «0» lagres som 0.01 s på den aktive siden (kortere enn én DMX-ramme – usynlig), så retningen står i selve
        -- showfilen og overlever at MA3 eller denne pluginen startes på nytt.
        local time = (tonumber(value) or 0) > 0 and value or '0.01'
        pcall(function()
          obj:Set('DELAYFROM' .. axis, dir == 'from' and time or '0')
          obj:Set('DELAYTO' .. axis, dir == 'from' and '0' or time)
        end)
      else
        local target, names = propTarget(obj, prop)
        if target then
          for _, name in ipairs(names) do pcall(function() target:Set(name, value) end) end
        end
        local delay, delayAxis = prop:upper():match('^DELAY(%a+)([XYZ])$')      -- look-tastene setter retningen: husk den
        if (delay == 'FROM' or delay == 'TO') and (tonumber(value) or 0) > 0 then
          local okA, addr = pcall(function() return obj:ToAddr() end)
          swipeDir[(okA and addr or tostring(obj)) .. delayAxis] = delay == 'FROM' and 'from' or 'to'
        end
      end
    end
  end
end

-- Alle tagger i showet + hvor mange objekter i poolen som har hver av dem:  «SFX_WINGS=3;SFX_PHASE=0»
-- (til nedtrekkslisten i Stream Deck – taggen velges, den skrives aldri inn for hånd)
local function listTags(poolWord)
  local counts, order = {}, {}
  local function see(name, add)
    name = tostring(name or ''):gsub('[;=|+%c]', ' '):match('^%s*(.-)%s*$')
    if name == '' then return end
    local key = name:lower()
    if not counts[key] then counts[key] = 0; order[#order + 1] = name end
    counts[key] = counts[key] + add
  end
  local ok, tags = pcall(function() return Root().ShowData.Tags:Children() end)
  if ok and tags then for _, t in ipairs(tags) do see(t.name, 0) end end
  local poolName = POOLS[poolWord:lower():gsub('s$', '')] or POOLS[poolWord:lower()]
  local pool = poolName and DataPool()[poolName]
  if pool then
    for _, obj in ipairs(pool:Children()) do
      local okT, objTags = pcall(function() return obj.Tags end)
      if okT and objTags then
        for token in tostring(objTags):gmatch('[^,;]+') do
          see(token:match('^%s*(.-):%d+%s*$') or token, 1)
        end
      end
    end
  end
  local t = {}
  for _, name in ipairs(order) do t[#t + 1] = name .. '=' .. counts[name:lower()] end
  return table.concat(t, ';')
end

local function listQuickeys()
  local t = {}
  for _, qk in ipairs(DataPool().Quickeys:Children()) do
    local name = tostring(qk.name or ''):gsub('[;=%c]', ' ')
    t[#t + 1] = tostring(qk.no) .. '=' .. name
  end
  return table.concat(t, ';')
end

-- Lager en Quickey bare når nummeret er ledig – eksisterende taster i showet røres aldri.
local function createQuickey(no, name, code)
  if alive(resolve('Quickey ' .. no)) then return end
  Cmd('Store Quickey ' .. no .. ' "' .. name .. '" /NC')
  local qk = resolve('Quickey ' .. no)
  if alive(qk) then qk.Code = code end
end

-- ---------------------------------------------------------------- server
-- Pluginen er SERVEREN: den startes i MA3 (trykk på den i plugin-poolen) og kjører til MA3 lukkes eller den startes
-- på nytt. Hvert 2. sekund roper den «her er jeg» på nettverket, så Stream Deck finner den uten IP-adresser og uten
-- OSC. Flere Stream Decker kan være koblet til samtidig; hver har sin egen overvåkningsliste.
local function notify(message, ms)
  pcall(MessageBox, { title = 'CueDeck', message = message, timeout = ms or 4000, commands = { { value = 1, name = 'OK' } } })
end

-- quiet = ingen melding på skjermen (autostart, eller lastet på nytt av oss selv)
local function serve(quiet)
  -- Generasjonstelleren heter fortsatt MA3DeckGen (fra før produktet het CueDeck), så en eldre instans som kjører
  -- også gir seg når denne starter.
  MA3DeckGen = (MA3DeckGen or 0) + 1
  local gen = MA3DeckGen
  local newUdp = socket.udp4 or socket.udp

  -- VIKTIG: bind til IPv4 ('0.0.0.0'), ikke '*'. På Windows gir '*' en ren IPv6-socket som aldri hører
  -- Stream Decks IPv4-datagrammer. Ny socket per forsøk: et mislykket bind ødelegger LuaSocket-objektet.
  local udp, bindErr = nil, nil
  -- Prøv et manuelt valgt port først (om satt), så fallback-range 8002..8010. Noen tikk per port, så en eldre
  -- instans rekker å slippe porten (MA3DeckGen-bumpen får den gamle til å gi seg).
  local tryPorts = {}
  if preferredPort then tryPorts[#tryPorts + 1] = preferredPort end
  for p = PORT_LO, PORT_HI do tryPorts[#tryPorts + 1] = p end
  for _, port in ipairs(tryPorts) do
    for _ = 1, 8 do
      local s = newUdp()
      s:settimeout(0)
      local ok, err = s:setsockname('0.0.0.0', port)
      if ok then udp = s LISTEN_PORT = port break end
      bindErr = err
      s:close()
      coroutine.yield(0.1)
      if MA3DeckGen ~= gen then return end
    end
    if udp then break end
  end
  if not udp then
    ErrPrintf('CueDeck: could not get port %d (%s)', LISTEN_PORT, tostring(bindErr))
    pcall(MessageBox, { title = 'CueDeck', message = 'Could not open port ' .. LISTEN_PORT .. '.\nIs another program using it?', timeout = 6000, commands = { { value = 1, name = 'OK' } } })
    return
  end
  pcall(function() udp:setoption('broadcast', true) end)
  -- Felles tilstand, så et nytt trykk på pluginen kan se at serveren går (se serverState lenger ned).
  local state = { gen = gen, startedAt = clock(), alive = clock(), clients = 0 }
  CueDeckState = state
  Printf('CueDeck: running (port %d)', LISTEN_PORT)
  if not quiet then
    if myHandle then
      notify('Running — the Stream Deck connects by itself.\nTap CueDeck again for autostart and other options.', 2500)
    else
      notify('Running — the Stream Deck connects by itself.', 1500)
    end
  end

  local reloadChunk = nil                -- satt av RELOAD: den nye filen, startes når denne instansen har ryddet opp
  local restartSelf = false              -- satt av MDPORT/MDRESTART: start serve() på nytt (f.eks. på en ny port)
  local clients = {}                     -- 'ip:port' -> { ip, port, lastBeat, lastList, watches, lastResolve }
  local errors, errorWindowAt = 0, 0
  local lastBeacon = 0

  local function hostName()
    local ok, name = pcall(socket.dns.gethostname)
    return ok and name or 'grandMA3'
  end

  local function beacon()
    local ok, show = pcall(function() return Root().ManetSocket.Showfile end)
    local msg = 'MD-HERE\t' .. VERSION .. '\t' .. hostName() .. '\t' .. tostring(ok and show or '') .. '\t' .. tostring(HostType()) .. '\t' .. LISTEN_PORT
    udp:sendto(msg, '127.0.0.1', CLIENT_PORT)             -- Stream Deck på samme maskin
    udp:sendto(msg, '255.255.255.255', CLIENT_PORT)       -- og alle andre på nettverket
  end

  local function buildWatches(body)
    local watches = {}
    for line in body:gmatch('[^\n]+') do
      local id, kind, addr = line:match('^([^\t]+)\t([fsegqlpkctmGP])\t(.+)$')
      if id then
        local w = { id = id, kind = kind, addr = addr, last = nil }
        if kind == 'q' then w.objAddr = 'Quickey ' .. addr elseif kind == 'f' or kind == 's' or kind == 'p' or kind == 'c' then w.objAddr = addr end
        if kind == 'f' then                                  -- «Page 1.210 @FaderTemp» = et annet håndtak enn Master
          local target, token = addr:match('^(.-)%s*@(Fader%a+)$')
          if target then w.objAddr, w.token = target, token end
        end
        -- «Page *.191» følger executor-siden som er aktiv i MA3 akkurat nå.
        w.followNo = kind == 'p' and addr:match('^Page %*%.(%d+)$') or nil
        if w.followNo then w.page = currentPageNo(); w.objAddr = 'Page ' .. w.page .. '.' .. w.followNo end
        if w.objAddr then w.obj = resolve(w.objAddr) end
        watches[#watches + 1] = w
      end
    end
    return watches
  end

  local function heartbeat(text, ip)
    local header, body = text:match('^(MD1[^\n]*)\n?(.*)$')
    if not header then return end
    local port = tonumber(header:match('^MD1 (%d+)'))
    if not port then return end
    local key = ip .. ':' .. port
    local c = clients[key]
    if not c then
      c = { ip = ip, port = port, watches = {}, lastList = nil, lastResolve = 0 }
      clients[key] = c
      Printf('CueDeck: Stream Deck connected from %s', ip)
    end
    c.lastBeat = clock()
    udp:sendto('a\t' .. gen .. '\t' .. VERSION, ip, port)     -- kvittering, så Stream Deck vet at vi lever
    if text == c.lastList then return end
    c.lastList = text
    c.watches = buildWatches(body)
    c.lastResolve = clock()
    rangeCache, selCache, imagePathCache = {}, { key = nil, groups = {}, order = {} }, {}
  end

  local function poll(c)
    local now = clock()
    local reresolve = now - c.lastResolve > RERESOLVE_S
    if reresolve then c.lastResolve = now end
    for _, w in ipairs(c.watches) do
      local state = nil
      if w.kind == 'e' then
        local ok, s = pcall(readEncoder, w.addr)
        state = ok and s or '\t\t\t0\t0\t1'
      elseif w.kind == 'g' then
        local ok, s = pcall(readGroup, w.addr)
        state = ok and s or '0\t0'
      elseif w.kind == 't' then
        local ok, s = pcall(readTagged, w.addr)
        state = ok and s or '0\t'
      elseif w.kind == 'l' or w.kind == 'k' or w.kind == 'm' or w.kind == 'G' or w.kind == 'P' then
        if now - (w.evalAt or 0) > 1 then            -- hele lister: holder med én gang i sekundet
          w.evalAt = now
          local ok, s = pcall(w.kind == 'l' and listQuickeys or w.kind == 'k' and listXKeys or w.kind == 'G' and listGroups or w.kind == 'P' and listPages or listTags, w.addr)
          w.cached = ok and s or ''
        end
        state = w.cached or ''
      else
        -- Objekt-baserte typer (f, s, q, p): adressen slås bare opp hvert 3. sekund, ikke i hvert tikk –
        -- et nytt objekt (f.eks. en nylaget Quickey) dukker derfor opp med inntil 3 s forsinkelse.
        local pageMoved = false
        if w.followNo then
          local page = currentPageNo()
          if page ~= w.page then w.page = page; w.objAddr = 'Page ' .. page .. '.' .. w.followNo; pageMoved = true end
        end
        if reresolve or pageMoved then w.obj = resolve(w.objAddr) end
        if alive(w.obj) then
          local ok, s
          if w.kind == 'c' then
            ok, s = pcall(readCues, w, w.obj, now)
          else
            local reader = w.kind == 'f' and readFader or w.kind == 's' and readSequence or w.kind == 'q' and readQuickey or readPoolItem
            ok, s = pcall(reader, w.obj, w.token)
          end
          if ok then state = s end
        end
        state = state or (w.kind == 'f' and 'x\t' or w.kind == 's' and '0\t\t\t' or w.kind == 'q' and '0\t\t' or w.kind == 'c' and '0\t\t\t\t\t' or '0\t\t\t0\t')
      end
      if state ~= w.last then
        w.last = state
        udp:sendto(w.kind .. '\t' .. w.id .. '\t' .. state, c.ip, c.port)
      end
    end
  end

  -- Handlinger tas bare imot fra denne maskinen eller fra en Stream Deck som er koblet til.
  local function trusted(ip)
    if ip == '127.0.0.1' then return true end
    for _, c in pairs(clients) do if c.ip == ip then return true end end
    return false
  end

  local taggedAt = nil        -- når Stream Deck sist endret noe via en tag (T-melding)

  local function handle(data, ip)
    if data:sub(1, 3) == 'MD1' then heartbeat(data, ip) return end
    if not trusted(ip) then return end
    if data == 'MDSTOP' then MA3DeckGen = MA3DeckGen + 1 return end
    -- Manuell port / omstart fra Stream Deck (kun fra denne maskinen). MDPORT <n|auto> velger porten og starter
    -- serveren på nytt på den; MDRESTART starter bare på nytt. restartSelf fanges opp når serve-loopen avslutter.
    local portSpec = data:match('^MDPORT\t(%S+)$')
    if portSpec then
      if ip == '127.0.0.1' then
        preferredPort = tonumber(portSpec)
        restartSelf = true
        MA3DeckGen = MA3DeckGen + 1
      end
      return
    end
    if data == 'MDRESTART' then
      if ip == '127.0.0.1' then restartSelf = true MA3DeckGen = MA3DeckGen + 1 end
      return
    end
    -- Last den nyeste filen fra disk og start den i stedet for oss (kun fra denne maskinen). Brukes av Stream Deck
    -- når MA3-siden er en eldre versjon enn Stream Deck-pluginen, så brukeren slipper å starte pluginen på nytt selv.
    local path = data:match('^RELOAD\t([^\n]+)$')
    if path then
      if ip == '127.0.0.1' then
        local chunk, err = loadfile(path)
        if chunk then reloadChunk = chunk; MA3DeckGen = MA3DeckGen + 1 else ErrPrintf('CueDeck: could not load %s: %s', path, tostring(err)) end
      end
      return
    end
    local command = data:match('^C\t([^\n]+)$')
    local spec, steps, stepSize = data:match('^E\t([^\t]+)\t(-?%d+)\t([%d%.]+)$')
    local group = data:match('^G\t([%w_ ]+)$')
    local bankCmd = data:match('^B\t(%a+)$')
    local fnSpec, fnCmd = data:match('^F\t([^\t]+)\t(%a+)$')        -- hjulet trykket: neste underfunksjon
    local qNo, qName, qCode = data:match('^QC\t(%d+)\t([%w%+%- ]+)\t([%u%d_]+)$')
    local tPool, tTag, tProp, tValue, tRange = data:match('^T\t(%a+)\t([^\t]+)\t([%w_]+)\t([^\t\n]*)\t?([%d%-]*)$')
    local ok, e = true, nil
    if tPool then
      ok, e = pcall(setTagged, tPool, tTag, tProp, tValue, tRange)
      taggedAt = clock()
    elseif command then
      ok, e = pcall(Cmd, command)
    elseif spec then
      ok, e = pcall(turnEncoder, spec, tonumber(steps), tonumber(stepSize))
    elseif group then
      ok, e = pcall(selectGroup, group)
    elseif bankCmd then
      local _, banks = slotList()
      if bankCmd == 'next' then bank = (bank + 1) % banks
      elseif bankCmd == 'prev' then bank = (bank - 1 + banks) % banks
      else bank = 0 end
    elseif fnSpec then
      ok, e = pcall(stepFunction, fnSpec, fnCmd)
    elseif qNo then
      ok, e = pcall(createQuickey, qNo, qName, qCode)
      for _, c in pairs(clients) do c.lastResolve = 0 end      -- slå opp på nytt straks, så nye taster vises med én gang
    end
    if not ok then ErrPrintf('CueDeck: %s', tostring(e)) end
  end

  while MA3DeckGen == gen do
    state.alive = clock()
    local ok, err = pcall(function()
      while true do
        local data, ip = udp:receivefrom()
        if not data then break end
        handle(data, ip)
      end
      local now = clock()
      if now - lastBeacon > BEACON_S then lastBeacon = now; beacon() end
      -- Valgfri krok for showets egne plugins: har showet definert den globale funksjonen CueDeckOnTagged (eller det
      -- eldre navnet MA3DeckOnTagged), kalles den litt etter at Stream Deck har endret noe via en tag (samlet, ikke
      -- per klikk) – f.eks. for å oppdatere en layout.
      if taggedAt and now - taggedAt > 0.25 then
        taggedAt = nil
        local hook = CueDeckOnTagged or MA3DeckOnTagged
        if type(hook) == 'function' then pcall(hook) end
      end
      local count = 0
      for key, c in pairs(clients) do
        if now - c.lastBeat > CLIENT_TIMEOUT_S then
          clients[key] = nil
          Printf('CueDeck: Stream Deck on %s disconnected', c.ip)
        else
          count = count + 1
          poll(c)
        end
      end
      state.clients = count
    end)
    if not ok then
      -- En server som går i timevis skal tåle en feil nå og da, men stoppe hvis noe feiler i hvert eneste tikk.
      local now = clock()
      if now - errorWindowAt > 60 then errorWindowAt, errors = now, 0 end
      errors = errors + 1
      ErrPrintf('CueDeck: %s', tostring(err))
      if errors > MAX_ERRORS then
        ErrPrintf('CueDeck: too many errors in a row — stopping. Tap the plugin to restart.')
        break
      end
    end
    coroutine.yield(TICK_S)
  end

  udp:close()
  state.alive, state.startedAt = 0, 0
  Printf('CueDeck: stopped')
  if reloadChunk then
    Printf('CueDeck: loading new version')
    local newMain = reloadChunk()
    reloadChunk = nil
    return newMain(true)                     -- fortsetter i samme plugin-kjøring, nå med den nye koden
  end
  if restartSelf then return serve(true) end  -- MDPORT/MDRESTART: start på nytt (leser preferredPort ved ny binding)
end

-- ---------------------------------------------------------------- trykk på pluginen: start, meny, autostart
-- Ett pool-objekt gjør alt. Første trykk starter serveren; et trykk mens den går åpner en liten meny (Restart / Stop /
-- autostart av eller på).
--
-- Autostart: MA3 har ingen «kjør ved showlast», og serveren dør når et show lastes. Løsningen er en DMX-remote som
-- trigger på DMX-verdi 0 – den fyrer rett etter at showet er ferdig lastet – og som kjører en makro med én linje:
-- denne pluginen med argumentet "auto". Makroen og remoten heter begge «CueDeck Autostart». De lages og fjernes bare
-- når brukeren ber om det i menyen, og de ligger i showfilen: showet må lagres etterpå.
local AUTOSTART = 'CueDeck Autostart'
local AUTOSTART_ADDRESS = '99.512'       -- DMX-inngangen remoten ser på; kommer det ikke DMX inn der, er verdien 0

-- Går det en server nå? Den som går, stempler CueDeckState.alive i hvert tikk. Et gammelt stempel betyr at den er
-- borte (showet ble lastet på nytt, eller MA3 stoppet pluginen) – uansett hva tellerne sier.
local function serverState()
  local s = CueDeckState
  if type(s) ~= 'table' or s.gen ~= MA3DeckGen then return nil end
  local now = clock()
  if now - (s.alive or 0) < 1.5 or now - (s.startedAt or 0) < 3 then return s end     -- 3 s: «Running»-meldingen står oppe
  return nil
end

-- Pool-objektet denne koden ligger i (håndtaket MA3 ga oss er Lua-komponenten; pluginen er forelderen).
local function ownPlugin()
  local ok, plugin = pcall(function()
    local h = myHandle
    if h:GetClass() == 'ComponentLua' then h = h:Parent() end
    return alive(h) and h or nil
  end)
  return ok and plugin or nil
end

local function findNamed(parent, name)
  local ok, kids = pcall(function() return parent:Children() end)
  if ok and kids then
    for _, o in ipairs(kids) do
      if alive(o) and tostring(o.name) == name then return o end
    end
  end
  return nil
end

local function dmxRemotes()
  local ok, pool = pcall(function() return Root().ShowData.Remotes.DmxRemotes end)
  return ok and alive(pool) and pool or nil
end

-- Makrolinjen kaller pluginen ved NAVN: flyttes den til en annen plass i poolen, treffer makroen fortsatt riktig
-- plugin (et nummer kunne ha startet noe helt annet som senere havnet på den gamle plassen).
local function autostartCommand(plugin)
  local name = tostring(plugin.name or '')
  if name == '' or name:find('"', 1, true) then return 'Plugin ' .. tostring(plugin.no) .. ' "auto"' end
  return 'Plugin "' .. name .. '" "auto"'
end

-- Får pluginen nytt navn, peker makroen feil. Det rettes hver gang pluginen startes for hånd.
local function healAutostart()
  local plugin, macro = ownPlugin(), findNamed(DataPool().Macros, AUTOSTART)
  local line = plugin and macro and macro:Children()[1]
  if line and line:Get('Command') ~= autostartCommand(plugin) then line:Set('Command', autostartCommand(plugin)) end
end

-- Returnerer true (+ en ekstra opplysning til brukeren, eller nil) – eller false + hva som gikk galt.
local function enableAutostart()
  local plugin, remotes = ownPlugin(), dmxRemotes()
  if not plugin or not remotes then return false, 'Could not find the CueDeck plugin object or the DMX remotes of this show.' end

  local macros = DataPool().Macros
  local macro = findNamed(macros, AUTOSTART)
  if not macro then
    local used, no = {}, 0
    for _, m in ipairs(macros:Children()) do
      local n = tonumber(m.no) or 0
      used[n] = true
      if n > no then no = n end
    end
    no = no + 1                                   -- etter den siste makroen i poolen, så ingenting i veien flyttes på
    if no > 9999 then no = 1; while used[no] do no = no + 1 end end
    Cmd('Store Macro ' .. no .. ' /NC')
    coroutine.yield(0.4)
    macro = macros[no]
    if not alive(macro) then return false, 'Could not create a macro.' end
    Cmd('Label Macro ' .. no .. ' "' .. AUTOSTART .. '"')
  end
  local line = macro:Children()[1] or macro:Append()
  line:Set('Command', autostartCommand(plugin))

  local wasEnabled = remotes:Get('Enabled')
  if not findNamed(remotes, AUTOSTART) then
    local quoted = '"' .. AUTOSTART .. '"'
    Cmd('CD Remote "DmxRemotes"')
    pcall(function()
      Cmd('Store ' .. quoted)
      Cmd('Set ' .. quoted .. ' Property "Address" "' .. AUTOSTART_ADDRESS .. '" "TriggerOn" 0 "TriggerOff" 0 "Key" "Go+"')
      Cmd('Assign Macro ' .. tostring(macro.no) .. ' At ' .. quoted)
    end)
    Cmd('CD Root')
    coroutine.yield(0.3)
  end
  local remote = findNamed(remotes, AUTOSTART)
  if not remote then return false, 'Could not create the DMX remote.' end
  local okT, target = pcall(function() return remote:Get('Target', Enums.Roles.Display) end)
  if not (okT and tostring(target or ''):find('Macro', 1, true)) then
    return false, 'The DMX remote "' .. AUTOSTART .. '" was created, but the macro could not be assigned to it.'
  end
  Cmd('Set Remote "DmxRemotes" "Enabled" "Yes"')
  local others = #remotes:Children() - 1
  if wasEnabled == false and others > 0 then
    return true, 'Note: DMX remotes were switched off in this show and are now on. ' .. others .. ' other DMX remote(s) are active too.'
  end
  return true
end

local function disableAutostart()
  local remotes = dmxRemotes()
  local remote = remotes and findNamed(remotes, AUTOSTART)
  if remote then Cmd('Delete ' .. remote:ToAddr() .. ' /NC') end
  local macro = findNamed(DataPool().Macros, AUTOSTART)
  if macro then Cmd('Delete ' .. macro:ToAddr() .. ' /NC') end
  coroutine.yield(0.3)
  if (remotes and findNamed(remotes, AUTOSTART)) or findNamed(DataPool().Macros, AUTOSTART) then
    return false, 'Could not remove everything. Delete the macro and the DMX remote named "' .. AUTOSTART .. '" by hand.'
  end
  return true
end

local function menu(state)
  local remotes = dmxRemotes()
  local auto = remotes ~= nil and findNamed(remotes, AUTOSTART) ~= nil
  local n = state.clients or 0
  -- «Close» har verdi 1 og alt ukjent (tidsavbrudd, lukket vindu) regnes som Close: menyen gjør aldri noe av seg selv.
  local ok, box = pcall(MessageBox, {
    title = 'CueDeck',
    message = 'Running on port ' .. LISTEN_PORT .. ' — ' .. (n == 1 and '1 Stream Deck connected' or n .. ' Stream Decks connected')
      .. '.\nAutostart when this show loads: ' .. (auto and 'On' or 'Off') .. '.',
    timeout = 20000,
    commands = {
      { value = 10, name = 'Restart' }, { value = 20, name = 'Stop' },
      { value = 30, name = auto and 'Turn autostart off' or 'Turn autostart on' }, { value = 1, name = 'Close' },
    },
  })
  local choice = ok and type(box) == 'table' and box.success ~= false and tonumber(box.result) or 1
  if choice == 10 then return serve(false) end
  if choice == 20 then
    MA3DeckGen = (MA3DeckGen or 0) + 1
    notify('Stopped. Tap CueDeck to start it again.', 3000)
  elseif choice == 30 then
    local ran, done, note = pcall(auto and disableAutostart or enableAutostart)
    if not ran then done, note = false, tostring(done) end
    if not done then
      ErrPrintf('CueDeck: autostart: %s', tostring(note))
      notify('Autostart was not changed.\n' .. tostring(note), 10000)
    elseif auto then
      notify('Autostart is off.\nSave the show to keep it that way.', 5000)
    else
      notify('Autostart is on: CueDeck starts by itself when this show has loaded.\nSave the show to keep it.'
        .. (note and '\n\n' .. note or ''), note and 12000 or 6000)
    end
  end
end

-- display = skjermen pluginen ble trykket på; arg = teksten etter pluginen på kommandolinjen (Plugin "CueDeck" "auto").
local function main(display, arg)
  if display == true then return serve(true) end             -- overtatt fra en eldre instans via RELOAD: den kaller main(true)
  if not myHandle then return serve(false) end                -- lastet rett fra disk: hvert kall starter på nytt, som før
  local state = serverState()
  if type(arg) == 'string' and arg:lower():match('^%s*auto%s*$') then
    if not state then return serve(true) end                  -- autostart: stille, og ingenting å gjøre om vi alt går
    return
  end
  if not state then
    pcall(healAutostart)
    return serve(false)
  end
  if clock() - state.startedAt < 1 then return end            -- dobbelttrykk, eller to triggere rett etter hverandre
  return menu(state)
end

return main
