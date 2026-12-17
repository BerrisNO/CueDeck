-- Developer shim, not part of the product (the release build leaves this file out).
-- Show files made before the grandMA3 side was renamed load "MA3Deck.lua" from this folder by path.
-- The code now lives in CueDeck.lua next to this file; pass the call on to it.
local here = debug.getinfo(1, 'S').source:match('^@(.*[/\\])') or ''
local chunk, err = loadfile(here .. 'CueDeck.lua')
if not chunk then error('CueDeck: ' .. tostring(err), 0) end
return chunk(...)
