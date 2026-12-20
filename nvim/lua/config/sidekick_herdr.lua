local Config = require("sidekick.config")
local Session = require("sidekick.cli.session")

---@class SidekickHerdr
---@field cwd string
---@field tool { cmd: string[], env?: table<string, string|false> }
---@field pid? integer
local M = { external = true, priority = 10 }
M.__index = M

local function json(cmd, stdin)
  local result = vim.system(cmd, { stdin = stdin }):wait(3000)
  if result.code ~= 0 then
    error(("%s failed: %s"):format(cmd[1], result.stderr ~= "" and result.stderr or result.stdout))
  end
  return vim.json.decode(result.stdout, { luanil = { object = true } })
end

local function request(method, params)
  return vim.json.encode({ jsonrpc = "2.0", id = 1, method = method, params = params })
end

local function identify(tools, terminal)
  local app = terminal.status and terminal.status.app
  local tool = tools[app == "claude-code" and "claude" or app]
  if tool then
    return tool
  end
  -- Don't match agent names in an editor's filenames or another command's arguments.
  local fg = terminal.foreground
  local cmd = vim.fs.basename(fg.argv[1] or fg.name)
  if cmd == "bun" or cmd == "node" or cmd:match("^python") then
    cmd = fg.argv[2] or cmd
  end
  local proc = { pid = fg.pid, cwd = fg.cwd, cmd = cmd }
  for _, candidate in pairs(tools) do
    if candidate:is_proc(proc) then
      return candidate
    end
  end
end

function M.sessions()
  -- Unlike `hc ls`, terminal.list includes the foreground process and its current directory.
  local reply = json({ "hc", "connect" }, request("terminal.list", vim.empty_dict()) .. "\n")
  assert(reply.result, reply.error and reply.error.message)
  local tools, sessions = Config.tools(), {}
  for _, terminal in ipairs(reply.result.terminals) do
    local id, fg = terminal.address, terminal.foreground
    if id ~= vim.env.HC_TERMINAL_ID and fg then
      local tool = identify(tools, terminal)
      if tool then
        sessions[#sessions + 1] = {
          id = "herdr " .. id,
          mux_session = id,
          tool = tool,
          cwd = fg.cwd or terminal.cwd,
          pid = fg.pid,
          pids = not id:find("/") and { fg.pid } or nil,
        }
      end
    end
  end
  return sessions
end

local function editor_pane()
  for _, space in ipairs(json({ "herdr-app", "ls" }).spaces) do
    for _, tab in ipairs(space.tabs) do
      for _, entry in ipairs(tab.terminals) do
        if entry.terminal == vim.env.HC_TERMINAL_ID then
          return entry.pane
        end
      end
    end
  end
  error("Herdr cannot find Neovim's pane for " .. vim.env.HC_TERMINAL_ID)
end

function M:start()
  local direction = Config.cli.mux.split.vertical and "right" or "down"
  local pane = editor_pane()
  local split
  if vim.fn.has("win32") == 1 then
    json({ "herdr-app", "do", "pane.focus", "--pane", pane })
    local opts = { place = direction, folder = self.cwd, argv = self.tool.cmd }
    split = json({ "herdr-app", "do", "terminal.open", vim.json.encode(opts) })
  else
    -- pane.split inherits the pane's folder, which can differ from Neovim's working directory.
    local argv, env = { "env", "-C", self.cwd }, {}
    for name, value in pairs(self.tool.env or {}) do
      if value == false then
        vim.list_extend(argv, { "-u", name })
      else
        env[#env + 1] = name .. "=" .. value
      end
    end
    vim.list_extend(argv, env)
    vim.list_extend(argv, self.tool.cmd)
    local opts = { pane = pane, direction = direction, argv = argv }
    split = json({ "herdr-app", "do", "pane.split", vim.json.encode(opts) })
  end
  self.mux_session = split.terminal
  self.id = "herdr " .. split.terminal
  self.started = true
end

function M:is_running()
  local result = vim.system({ "hc", "get", self.mux_session }):wait(3000)
  if result.code ~= 0 then
    return false
  end
  local terminal = vim.json.decode(result.stdout, { luanil = { object = true } })
  -- An agent launched from a shell can exit without closing its terminal.
  return terminal.state == "live" and (not self.pid or vim.tbl_get(terminal, "foreground", "pid") == self.pid)
end

-- `hc send` always submits. Use the raw attach stream so a Sidekick paste stays a draft.
-- https://github.com/herdrdev/herdr-core/blob/master/schema/README.md#framed-mode
local function u32(n)
  return string.char(n % 256, bit.rshift(n, 8) % 256, bit.rshift(n, 16) % 256, bit.rshift(n, 24))
end

local function frame(channel, kind, bytes)
  return u32(channel) .. string.char(kind) .. u32(#bytes) .. bytes
end

local function input(self, bytes)
  local terminal = json({ "hc", "get", self.mux_session })
  local attach = request("terminal.attach", {
    terminal = self.mux_session,
    caller = vim.env.HC_TERMINAL_ID,
    cols = terminal.cols,
    rows = terminal.rows,
    resumed = true,
  })
  local proc, failure, sent
  local buffer, framed = "", false
  local function receive(err, data)
    if err or not data or sent or failure then
      return
    end
    buffer = buffer .. data
    if not framed then
      if buffer:find("\n", 1, true) then
        framed, buffer = true, ""
        proc:write(frame(0, 0, attach))
      end
      return
    end
    -- The attach reply precedes all terminal output. It may span multiple reads.
    if #buffer < 9 then
      return
    end
    local a, b, c, d = buffer:byte(6, 9)
    local len = a + 256 * (b + 256 * (c + 256 * d))
    if #buffer < 9 + len then
      return
    end
    local reply = vim.json.decode(buffer:sub(10, 9 + len), { luanil = { object = true } })
    if reply.error then
      failure = reply.error.message
    elseif self.pid and vim.tbl_get(reply.result.terminal, "foreground", "pid") ~= self.pid then
      failure = "Herdr foreground process changed"
    else
      local channel = reply.result.channel
      proc:write(frame(channel, 0, bytes) .. frame(channel, 2, ""))
      sent = true
    end
    proc:write(nil)
  end
  proc = vim.system({ "hc", "connect" }, { stdin = true, stdout = receive })
  proc:write(request("hello", { framed = true }) .. "\n")
  local result = proc:wait(3000)
  assert(sent and result.code == 0, failure or (result.stderr ~= "" and result.stderr or "Herdr input failed"))
end

function M:send(text)
  input(self, "\27[200~" .. text .. "\27[201~")
end

function M:submit()
  input(self, "\r")
end

-- Sidekick supports registering sessions but hardcodes the mux option's allowed values.
local validate = Config.validate
Config.validate = function(key, values)
  if key == "cli.mux.backend" then
    table.insert(values, "herdr")
  end
  return validate(key, values)
end
Session.setup()
Session.backends.tmux = nil
Session.register("herdr", M)

return M
