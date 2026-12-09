require("hs.ipc") -- enables the `hs` command line tool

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

-- Left-Option+m prefix, then h/l/j/k tiles the focused window to a screen half.

local LEFT_ALT_KEYCODE = 58
local M_KEYCODE = 46
local leftAltDown = false

local tileModal = hs.hotkey.modal.new()

local TILES = {
  h = hs.geometry.rect(0, 0, 0.5, 1),
  l = hs.geometry.rect(0.5, 0, 0.5, 1),
  j = hs.geometry.rect(0, 0.5, 1, 0.5),
  k = hs.geometry.rect(0, 0, 1, 0.5),
}

local function tile(unitRect)
  local win = hs.window.focusedWindow()
  if win then
    win:moveToUnit(unitRect)
  end
  tileModal:exit()
end

for key, rect in pairs(TILES) do
  tileModal:bind({}, key, function()
    tile(rect)
  end)
end
tileModal:bind({}, "escape", function()
  tileModal:exit()
end)

local tileTimeout = hs.timer.delayed.new(3, function()
  tileModal:exit()
end)
function tileModal:entered()
  tileTimeout:start()
end
function tileModal:exited()
  tileTimeout:stop()
end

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
      tileModal:enter()
      hs.alert.show("tile: h/l/j/k", 0.5)
      return true
    end
  end
  return markModifierUse()
end

-- Option+Shift+Control+p: fuzzy-search gopass entries and copy the password.

local GOPASS = "/opt/homebrew/bin/gopass"

local gopassTasks = {} -- retained so running tasks are not garbage-collected

local function runGopass(args, callback)
  local task
  task = hs.task.new(GOPASS, function(code, out, err)
    gopassTasks[task] = nil
    callback(code, out, err)
  end, args)
  gopassTasks[task] = true
  local env = task:environment()
  env.PATH = "/opt/homebrew/bin:" .. (env.PATH or "/usr/bin:/bin") -- gopass needs gpg
  task:setEnvironment(env)
  task:start()
end

local function alertGopassError(err)
  hs.alert.show("gopass failed: " .. (err or ""):sub(1, 200), 3)
end

local passChooser = hs.chooser.new(function(choice)
  if not choice then
    return
  end
  runGopass({ "show", "-c", choice.text }, function(code, _, err)
    if code == 0 then
      hs.alert.show("copied: " .. choice.text, 1)
    else
      alertGopassError(err)
    end
  end)
end)
passChooser:placeholderText("gopass")

function gopassPicker()
  runGopass({ "ls", "--flat" }, function(code, out, err)
    if code ~= 0 then
      alertGopassError(err)
      return
    end
    local choices = {}
    for line in out:gmatch("[^\r\n]+") do
      choices[#choices + 1] = { text = line }
    end
    passChooser:choices(choices):show()
  end)
end
hs.hotkey.bind({ "alt", "shift", "ctrl" }, "p", gopassPicker)

-- Kept in a variable: a collected eventtap stops delivering events.
ctrlEscapeTap = hs.eventtap
  .new({
    EVENT_TYPES.flagsChanged,
    EVENT_TYPES.keyDown,
    EVENT_TYPES.leftMouseDown,
    EVENT_TYPES.rightMouseDown,
    EVENT_TYPES.otherMouseDown,
    EVENT_TYPES.scrollWheel,
  }, handle)
  :start()