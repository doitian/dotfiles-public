require("hs.ipc") -- enables the `hs` command line tool

local HOME = os.getenv("HOME")

-- Tap Control to send Escape; hold it to keep it a normal modifier.

local CTRL_KEYCODES = { [59] = true, [62] = true } -- left and right control
local TAP_TIMEOUT = 0.3

local ctrlDown = false
local pressedAt = nil
local usedAsModifier = false

local function sendEscape()
  hs.eventtap.event.newKeyEvent({}, "escape", true):post()
  hs.eventtap.event.newKeyEvent({}, "escape", false):post()
end

local function onFlagsChanged(event)
  local flags = event:getFlags()
  if CTRL_KEYCODES[event:getKeyCode()] then
    if flags.ctrl and not ctrlDown then
      ctrlDown = true
      pressedAt = hs.timer.secondsSinceEpoch()
      usedAsModifier = false
    elseif not flags.ctrl and ctrlDown then
      ctrlDown = false
      local alone = not usedAsModifier and not flags.shift and not flags.alt and not flags.cmd
      if alone and pressedAt and hs.timer.secondsSinceEpoch() - pressedAt <= TAP_TIMEOUT then
        sendEscape()
      end
      pressedAt = nil
    end
  elseif ctrlDown then
    usedAsModifier = true -- some other modifier changed while ctrl was held
  end
  return false
end

local function markModifierUse()
  if ctrlDown then
    usedAsModifier = true
  end
  return false
end

-- Left-Option+m prefix: h/l/j/k tiles the focused window; 1/2 focuses or opens an app.

local LEFT_ALT_KEYCODE = 58
local M_KEYCODE = 46
local leftAltDown = false

local leaderModal = hs.hotkey.modal.new()

local TILES = {
  h = hs.geometry.rect(0, 0, 0.5, 1),
  l = hs.geometry.rect(0.5, 0, 0.5, 1),
  j = hs.geometry.rect(0, 0.5, 1, 0.5),
  k = hs.geometry.rect(0, 0, 1, 0.5),
}

local APPS = {
  ["1"] = "Herdr",
  ["2"] = "Dia",
}

local function tile(unitRect)
  local win = hs.window.focusedWindow()
  if win then
    win:moveToUnit(unitRect)
  end
  leaderModal:exit()
end

for key, rect in pairs(TILES) do
  leaderModal:bind({}, key, function()
    tile(rect)
  end)
end
for key, app in pairs(APPS) do
  leaderModal:bind({}, key, function()
    leaderModal:exit()
    hs.application.launchOrFocus(app)
  end)
end
leaderModal:bind({}, "escape", function()
  leaderModal:exit()
end)

local leaderTimeout = hs.timer.delayed.new(3, function()
  leaderModal:exit()
end)
function leaderModal:entered()
  leaderTimeout:start()
end
function leaderModal:exited()
  leaderTimeout:stop()
end

-- Fuzzy pickers. Enter copies the result; Cmd+Enter also pastes it into the window
-- that was focused before the picker.

local pickerTasks = {} -- retained so running tasks are not garbage-collected

local function runTask(path, args, callback)
  local task
  task = hs.task.new(path, function(code, out, err)
    pickerTasks[task] = nil
    callback(code, out, err)
  end, args)
  if not task then
    callback(1, "", "cannot run " .. path)
    return
  end
  pickerTasks[task] = true
  local env = task:environment()
  env.PATH = "/opt/homebrew/bin:" .. (env.PATH or "/usr/bin:/bin") -- gopass needs gpg
  task:setEnvironment(env)
  if not task:start() then
    pickerTasks[task] = nil
    callback(1, "", "cannot run " .. path)
  end
end

local function alertFailure(command, err)
  hs.alert.show(command .. " failed: " .. (err or ""):sub(1, 200), 3)
end

-- fzf-style scoring (after fzf's v1 algorithm): each query char earns points,
-- more at word boundaries and in consecutive runs; gaps cost points.
local SCORE_MATCH = 16
local SCORE_GAP_START = -3
local SCORE_GAP_EXTENSION = -1
local BONUS_CONSECUTIVE = 4
local BONUS_FIRST_CHAR_MULTIPLIER = 2
local BOUNDARY_BONUS = { ["/"] = 9, ["-"] = 8, ["_"] = 8, ["."] = 8, [" "] = 8, ["@"] = 8, [":"] = 8 }

local function fuzzyScore(text, term)
  local n, m = #text, #term
  local ti, last = 1, nil
  for i = 1, n do
    if text:byte(i) == term:byte(ti) then
      if ti == m then
        last = i
        break
      end
      ti = ti + 1
    end
  end
  if not last then
    return nil
  end

  -- Walk back from the end of the first match to find the tightest window.
  local first = last
  ti = m
  for i = last, 1, -1 do
    if text:byte(i) == term:byte(ti) then
      if ti == 1 then
        first = i
        break
      end
      ti = ti - 1
    end
  end

  local score, chunkBonus, prevMatched, inGap = 0, 0, false, false
  ti = 1
  for i = first, last do
    if ti <= m and text:byte(i) == term:byte(ti) then
      local bonus = i == 1 and BOUNDARY_BONUS["/"] or BOUNDARY_BONUS[text:sub(i - 1, i - 1)] or 0
      chunkBonus = prevMatched and math.max(chunkBonus, bonus, BONUS_CONSECUTIVE) or bonus
      score = score + SCORE_MATCH + (ti == 1 and chunkBonus * BONUS_FIRST_CHAR_MULTIPLIER or chunkBonus)
      ti, prevMatched, inGap = ti + 1, true, false
    else
      score = score + (inGap and SCORE_GAP_EXTENSION or SCORE_GAP_START)
      prevMatched, inGap = false, true
    end
  end
  return score
end

-- Space-separated terms must all match, as in fzf; lowercase queries ignore case.
-- Choices are matched on `search`, or on `text` without one.
local function fuzzyFilter(choices, query)
  local terms = {}
  for term in query:gmatch("%S+") do
    terms[#terms + 1] = term
  end
  if #terms == 0 then
    return choices
  end
  local caseSensitive = query:find("%u") ~= nil

  local matches = {}
  for _, choice in ipairs(choices) do
    local text = choice.search or choice.text
    if not caseSensitive then
      text = text:lower()
    end
    local total = 0
    for _, term in ipairs(terms) do
      local score = fuzzyScore(text, term)
      if not score then
        total = nil
        break
      end
      total = total + score
    end
    if total then
      matches[#matches + 1] = { choice = choice, score = total }
    end
  end

  table.sort(matches, function(a, b)
    if a.score ~= b.score then
      return a.score > b.score
    end
    if #a.choice.text ~= #b.choice.text then
      return #a.choice.text < #b.choice.text
    end
    return a.choice.text < b.choice.text
  end)
  local filtered = {}
  for i, match in ipairs(matches) do
    filtered[i] = match.choice
  end
  return filtered
end

local PASTE_FOCUS_ATTEMPTS = 20
local PASTE_FOCUS_DELAY = 0.05

-- A gpg passphrase prompt can take focus, so only paste once the target has it back.
local function pasteIntoWindow(window, entry, attempt)
  if window and hs.window.focusedWindow() == window then
    hs.eventtap.keyStroke({ "cmd" }, "v")
    hs.alert.show("pasted: " .. entry, 1)
    return
  end
  if not window or attempt >= PASTE_FOCUS_ATTEMPTS then
    hs.alert.show("copied, could not refocus to paste: " .. entry, 2)
    return
  end
  if attempt == 1 then
    window:focus()
  end
  hs.timer.doAfter(PASTE_FOCUS_DELAY, function()
    pasteIntoWindow(window, entry, attempt + 1)
  end)
end

local function announceCopied(session, label)
  if session.paste then
    pasteIntoWindow(session.target, label, 1)
  else
    hs.alert.show("copied: " .. label, 1)
  end
end

local KEY_UP = hs.keycodes.map.up
local KEY_DOWN = hs.keycodes.map.down
local KEY_RETURN = hs.keycodes.map["return"]
local KEY_PAD_ENTER = hs.keycodes.map.padenter

local pickers = {}

local function newPicker()
  local picker = {}
  local session, choicesFor, onChoose
  local visibleCount = 0

  local chooser = hs.chooser.new(function(choice)
    if choice then
      onChoose(choice, session)
    end
  end)

  -- With a query callback set, the chooser skips its own substring filtering.
  local function refresh(query)
    local choices = choicesFor(query or "")
    visibleCount = #choices
    chooser:choices(choices)
    if visibleCount > 0 then
      chooser:selectedRow(1)
    end
  end
  chooser:queryChangedCallback(refresh)

  -- Remembers the window to paste into, so call it before showing anything.
  function picker.begin()
    local target = chooser:isVisible() and session.target or hs.window.focusedWindow()
    session = { target = target, paste = false }
  end

  function picker.show(placeholder, getChoices, callback)
    choicesFor, onChoose = getChoices, callback
    chooser:placeholderText(placeholder)
    chooser:query(nil)
    refresh("")
    chooser:show()
  end

  -- The query field otherwise treats Up/Down as start/end of line once it has text.
  function picker.handleKey(event)
    if not chooser:isVisible() then
      return false
    end
    local keyCode = event:getKeyCode()
    local flags = event:getFlags()
    if (keyCode == KEY_RETURN or keyCode == KEY_PAD_ENTER) and flags:containExactly({ "cmd" }) then
      if visibleCount > 0 then
        session.paste = true
        chooser:select()
      end
      return true
    end
    local step = (keyCode == KEY_UP and -1) or (keyCode == KEY_DOWN and 1)
    if not step or flags.cmd or flags.alt or flags.ctrl or flags.shift then
      return false
    end
    if visibleCount > 0 then
      chooser:selectedRow(math.max(1, math.min(visibleCount, chooser:selectedRow() + step)))
    end
    return true
  end

  pickers[#pickers + 1] = picker
  return picker
end

local function handlePickerKey(event)
  for _, picker in ipairs(pickers) do
    if picker.handleKey(event) then
      return true
    end
  end
  return false
end

-- Option+Shift+Control+p: pick a gopass entry and copy its password.

local GOPASS = "/opt/homebrew/bin/gopass"
local passPicker = newPicker()

local function copyPassword(choice, session)
  runTask(GOPASS, { "show", "-c", choice.text }, function(code, _, err)
    if code ~= 0 then
      alertFailure("gopass", err)
      return
    end
    announceCopied(session, choice.text)
  end)
end

hs.hotkey.bind({ "alt", "shift", "ctrl" }, "p", function()
  passPicker.begin()
  runTask(GOPASS, { "ls", "--flat" }, function(code, out, err)
    if code ~= 0 then
      alertFailure("gopass", err)
      return
    end
    local choices = {}
    for line in out:gmatch("[^\r\n]+") do
      choices[#choices + 1] = { text = line }
    end
    passPicker.show("gopass", function(query)
      return fuzzyFilter(choices, query)
    end, copyPassword)
  end)
end)

-- Option+Shift+Control+;: pick a snippet, fill its tabstops, and copy the result.

local SNIPPETS = HOME .. "/.dotfiles/repos/public/dist/snippets"
local snippetPicker = newPicker()

local function valueChoice(value, hint)
  return { text = value == "" and "(empty)" or value, subText = hint, value = value }
end

-- Offers the matching choices, or the placeholder, followed by the typed text as is.
local function tabstopChoices(tabstop, query)
  local choices = {}
  if tabstop.choices then
    for i, value in ipairs(tabstop.choices) do
      choices[i] = valueChoice(value)
    end
    choices = fuzzyFilter(choices, query)
  elseif query == "" and tabstop.default ~= "" then
    choices[1] = valueChoice(tabstop.default, "Default")
  end
  choices[#choices + 1] = valueChoice(query, "Use the typed text")
  return choices
end

local function copySnippet(snippet, values, session)
  local args = { "print", "--", snippet.name }
  for _, value in ipairs(values) do
    args[#args + 1] = value
  end
  runTask(SNIPPETS, args, function(code, out, err)
    if code ~= 0 then
      alertFailure("snippets", err)
      return
    end
    hs.pasteboard.setContents(out)
    announceCopied(session, snippet.name)
  end)
end

local function fillTabstops(snippet, values, session)
  local tabstop = snippet.tabstops[#values + 1]
  if not tabstop or tabstop.number == 0 then
    copySnippet(snippet, values, session)
    return
  end
  snippetPicker.show(string.format("$%d in %s", tabstop.number, snippet.name), function(query)
    return tabstopChoices(tabstop, query)
  end, function(choice)
    values[#values + 1] = choice.value
    -- The chooser is still closing here, so let it finish before it reopens.
    hs.timer.doAfter(0, function()
      fillTabstops(snippet, values, session)
    end)
  end)
end

hs.hotkey.bind({ "alt", "shift", "ctrl" }, ";", function()
  snippetPicker.begin()
  runTask(SNIPPETS, { "list", "--json" }, function(code, out, err)
    if code ~= 0 then
      alertFailure("snippets", err)
      return
    end
    local snippets = hs.json.decode(out)
    local choices = {}
    for i, snippet in ipairs(snippets) do
      local prefixes = table.concat(snippet.prefixes, ", ")
      local details = {}
      for _, detail in ipairs({ prefixes, (snippet.preview:gsub("%s+", " ")) }) do
        if detail ~= "" then
          details[#details + 1] = detail
        end
      end
      choices[i] = {
        text = snippet.name,
        subText = table.concat(details, " · "),
        search = prefixes .. " " .. snippet.name,
        index = i,
      }
    end
    snippetPicker.show("snippets", function(query)
      return fuzzyFilter(choices, query)
    end, function(choice, session)
      hs.timer.doAfter(0, function()
        fillTabstops(snippets[choice.index], {}, session)
      end)
    end)
  end)
end)

-- Option+\: dismiss the notification banners currently on screen.
-- Banners hide their close button from the accessibility tree and only offer it
-- as a parameterized action, so the action name has to be passed verbatim.

local NOTIFICATION_CENTER_BUNDLE = "com.apple.notificationcenterui"
local BANNER_SUBROLE_PREFIX = "AXNotificationCenter"

local function notificationBanners()
  local app = hs.application.applicationsForBundleID(NOTIFICATION_CENTER_BUNDLE)[1]
  if not app then
    return {}
  end

  local banners = {}
  local function walk(element, depth)
    if depth > 8 then
      return
    end
    local subrole = element:attributeValue("AXSubrole")
    if subrole and subrole:sub(1, #BANNER_SUBROLE_PREFIX) == BANNER_SUBROLE_PREFIX then
      banners[#banners + 1] = element
      return
    end
    for _, child in ipairs(element:attributeValue("AXChildren") or {}) do
      walk(child, depth + 1)
    end
  end
  walk(hs.axuielement.applicationElement(app), 0)
  return banners
end

local function closeAction(element)
  for _, action in ipairs(element:actionNames() or {}) do
    if action:match("^Name:Close") or action:match("^Name:Clear All") then
      return action
    end
  end
end

-- A banner that is still animating in replaces its element, leaving the one just
-- acted on detached, so re-scan a couple of times instead of trusting one pass.
local CLOSE_ATTEMPTS = 3
local CLOSE_RETRY_DELAY = 0.25

local function closeBanners(attempt)
  if attempt > CLOSE_ATTEMPTS then
    return
  end
  local banners = notificationBanners()
  if #banners == 0 then
    return
  end
  for _, banner in ipairs(banners) do
    local action = closeAction(banner)
    if action then
      banner:performAction(action)
    end
  end
  hs.timer.doAfter(CLOSE_RETRY_DELAY, function()
    closeBanners(attempt + 1)
  end)
end

hs.hotkey.bind({ "alt" }, "\\", function()
  closeBanners(1)
end)

local EVENT_TYPES = hs.eventtap.event.types

local function handle(event)
  local eventType = event:getType()
  if eventType == EVENT_TYPES.flagsChanged then
    if event:getKeyCode() == LEFT_ALT_KEYCODE then
      leftAltDown = event:getFlags().alt
    end
    return onFlagsChanged(event)
  end
  if eventType == EVENT_TYPES.keyDown and leftAltDown and event:getKeyCode() == M_KEYCODE then
    local flags = event:getFlags()
    if not (flags.cmd or flags.ctrl or flags.shift) then
      leaderModal:enter()
      hs.alert.show("tile: h/l/j/k | 1: Herdr | 2: Dia", 0.5)
      return true
    end
  end
  if eventType == EVENT_TYPES.keyDown and handlePickerKey(event) then
    return true
  end
  return markModifierUse()
end

-- Menu bar agent-berth status, mirroring waybar's custom/agent-berth widget.

local AGENT_BERTH_SCRIPT = HOME .. "/.config/waybar/agent-berth.sh"
local AGENT_BERTH_INTERVAL = 5
local AGENT_BERTH_FONT = { name = "CartographCFNF", size = 14 } -- Nerd Font for the status glyphs
local AGENT_BERTH_COLORS = { -- Catppuccin Macchiato, as in waybar/style.css
  running = { hex = "#a6da95" },
  waiting = { hex = "#eed49f" },
  idle = { hex = "#b7b9c6" },
  done = { hex = "#8aadf4" },
}

local function openInTerminal(command)
  hs.osascript.applescript(string.format('tell application "Terminal"\nactivate\ndo script %q\nend tell', command))
end

AgentBerthMenu = hs.menubar.new()
local agentBerthTask
local agentBerthTooltip = ""

local function refreshAgentBerth()
  if agentBerthTask and agentBerthTask:isRunning() then
    return
  end
  agentBerthTask = hs.task.new(AGENT_BERTH_SCRIPT, function(code, out)
    local ok, status = pcall(hs.json.decode, out)
    if code ~= 0 or not ok or type(status) ~= "table" then
      AgentBerthMenu:removeFromMenuBar()
      return
    end
    agentBerthTooltip = status.tooltip or ""
    AgentBerthMenu:returnToMenuBar()
    AgentBerthMenu:setTitle(hs.styledtext.new(status.text or "", {
      font = AGENT_BERTH_FONT,
      color = AGENT_BERTH_COLORS[status.class],
    }))
    AgentBerthMenu:setTooltip(agentBerthTooltip)
  end)
  local env = agentBerthTask:environment()
  env.PATH = HOME .. "/.local/bin:/opt/homebrew/bin:" .. (env.PATH or "/usr/bin:/bin")
  agentBerthTask:setEnvironment(env)
  agentBerthTask:start()
end

AgentBerthMenu:setMenu(function()
  local items = {}
  for line in agentBerthTooltip:gmatch("[^\n]+") do
    items[#items + 1] = { title = line, disabled = true }
  end
  items[#items + 1] = { title = "-" }
  items[#items + 1] = {
    title = "Agent Berth",
    fn = function()
      openInTerminal("agent-berth tui")
    end,
  }
  items[#items + 1] = {
    title = "AI Usage",
    fn = function()
      openInTerminal("aiusage")
    end,
  }
  return items
end)

refreshAgentBerth()
AgentBerthTimer = hs.timer.doEvery(AGENT_BERTH_INTERVAL, refreshAgentBerth)

-- Kept in a variable: a collected eventtap stops delivering events.
CtrlEscapeTap = hs.eventtap
  .new({
    EVENT_TYPES.flagsChanged,
    EVENT_TYPES.keyDown,
    EVENT_TYPES.leftMouseDown,
    EVENT_TYPES.rightMouseDown,
    EVENT_TYPES.otherMouseDown,
  }, handle)
  :start()

local scrollProps = hs.eventtap.event.properties
local SCROLL_MARK = 424242 -- tags re-posted events so this tap lets them through

-- Classic wheel mice send non-continuous scroll events; trackpads and the
-- Magic Mouse do not. Rewriting the deltas in place leaves the direction
-- unchanged, so the event is swallowed and re-posted negated.
local function reverseWheelMouse(event)
  if event:getProperty(scrollProps.eventSourceUserData) == SCROLL_MARK then
    return false
  end
  if event:getProperty(scrollProps.scrollWheelEventIsContinuous) ~= 0 then
    return false
  end
  local horizontal = event:getProperty(scrollProps.scrollWheelEventPointDeltaAxis2) or 0
  local vertical = event:getProperty(scrollProps.scrollWheelEventPointDeltaAxis1) or 0
  local reversed = hs.eventtap.event.newScrollEvent({ -horizontal, -vertical }, {}, "pixel")
  reversed:setFlags(event:getFlags()) -- keep Cmd/Shift/Alt+wheel behaviour
  reversed:setProperty(scrollProps.eventSourceUserData, SCROLL_MARK)
  reversed:post()
  return true
end

ScrollReverseTap = hs.eventtap.new({ EVENT_TYPES.scrollWheel }, reverseWheelMouse):start()
