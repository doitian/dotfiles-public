-- Passive Herdr.app viewers on other machines still emit Ghostty mode 2048
-- in-band resize replies (`CSI 48 ; rows ; cols ; ... t`) via AUTOMATIC_INPUT
-- when Neovim enables DECSET 2048, clobbering `tui->width`/`tui->height` while
-- the kernel PTY (`TIOCGWINSZ` on stderr) keeps the active viewer's true size.
-- Re-injecting `CSI 48` through herdr-core (instead of `nvim_ui_try_resize`
-- alone) updates both the parent TUI client (`_final_column_wrap`, scroll
-- margins) and the embedded server.

local terminal_id = vim.env.HC_TERMINAL_ID
if not terminal_id or vim.uv.guess_handle(2) ~= "tty" then
  return
end

local tty = vim.uv.new_tty(2, false)
if not tty then
  return
end

local function is_tui()
  for _, ui in ipairs(vim.api.nvim_list_uis()) do
    if ui.stdout_tty then
      return true
    end
  end
  return false
end

local function request(method, params)
  return vim.json.encode({ jsonrpc = "2.0", id = 1, method = method, params = params })
end

local function u32(n)
  return string.char(n % 256, bit.rshift(n, 8) % 256, bit.rshift(n, 16) % 256, bit.rshift(n, 24) % 256)
end

local function frame(channel, kind, bytes)
  return u32(channel) .. string.char(kind) .. u32(#bytes) .. bytes
end

local active_pipe

local function send_inband_resize(cols, rows, on_done)
  local attach = request("terminal.attach", {
    terminal = terminal_id,
    cols = cols,
    rows = rows,
    resumed = true,
  })
  local seq = ("\27[48;%d;%d;0;0t"):format(rows, cols)
  local buffer, framed, done = "", false, false

  local function parse_chunk(data, write_fn, finish_fn)
    if done or not data then
      return
    end
    buffer = buffer .. data
    if not framed then
      local nl = buffer:find("\n", 1, true)
      if not nl then
        return
      end
      framed = true
      buffer = buffer:sub(nl + 1)
      write_fn(frame(0, 0, attach))
    end
    while #buffer >= 9 do
      local c1, c2, c3, c4, kind, l1, l2, l3, l4 = buffer:byte(1, 9)
      local ch = c1 + 256 * (c2 + 256 * (c3 + 256 * c4))
      local len = l1 + 256 * (l2 + 256 * (l3 + 256 * l4))
      if #buffer < 9 + len then
        return
      end
      local payload = buffer:sub(10, 9 + len)
      buffer = buffer:sub(10 + len)
      if ch == 0 and kind == 0 then
        local ok, reply = pcall(vim.json.decode, payload, { luanil = { object = true } })
        local term_ch = ok and reply and reply.result and reply.result.channel
        finish_fn(term_ch and (frame(term_ch, 6, seq) .. frame(term_ch, 2, "")) or nil)
        return
      end
    end
  end

  local socket = vim.env.HC_TERMINAL_SOCKET
  if socket and socket ~= "" then
    local pipe = vim.uv.new_pipe(false)
    if pipe then
      active_pipe = pipe
      local timer = vim.uv.new_timer()

      local function finish(final_bytes)
        if done then
          return
        end
        done = true
        if timer and not timer:is_closing() then
          timer:stop()
          timer:close()
        end
        pipe:read_stop()
        local function close_pipe()
          if active_pipe == pipe then
            active_pipe = nil
          end
          if not pipe:is_closing() then
            pipe:close()
          end
          on_done()
        end
        if final_bytes then
          pipe:write(final_bytes, function()
            pipe:shutdown(close_pipe)
          end)
        else
          close_pipe()
        end
      end

      if timer then
        timer:start(1000, 0, function()
          finish()
        end)
      end

      pipe:connect(socket, function(err)
        if err then
          finish()
          return
        end
        pipe:read_start(function(rerr, data)
          if rerr or not data then
            finish()
            return
          end
          parse_chunk(data, function(bytes)
            pipe:write(bytes)
          end, finish)
        end)
        pipe:write(request("hello", { framed = true }) .. "\n")
      end)
      return
    end
  end

  local proc
  local function finish(final_bytes)
    if done then
      return
    end
    done = true
    if final_bytes then
      proc:write(final_bytes)
    end
    proc:write(nil)
  end
  proc = vim.system({ "hc", "connect" }, {
    env = { HC_TERMINAL_ID = false },
    stdin = true,
    stdout = function(err, data)
      if err or not data then
        finish()
        return
      end
      parse_chunk(data, function(bytes)
        proc:write(bytes)
      end, finish)
    end,
  }, function()
    on_done()
  end)
  proc:write(request("hello", { framed = true }) .. "\n")
end

local inflight, pending = false, false
local last_key, attempts, last_ms = nil, 0, 0

local function sync_size()
  if not is_tui() then
    return
  end
  local cols, rows = tty:get_winsize()
  if not cols or not rows or cols < 12 or rows < 3 then
    return
  end
  if vim.o.columns == cols and vim.o.lines == rows then
    attempts = 0
    return
  end
  if inflight then
    pending = true
    return
  end
  local now = vim.uv.hrtime() / 1e6
  local key = cols .. "x" .. rows
  if key ~= last_key or (now - last_ms) > 1000 then
    last_key, attempts = key, 0
  end
  if attempts >= 4 then
    return
  end
  attempts = attempts + 1
  last_ms = now
  inflight, pending = true, false
  send_inband_resize(
    cols,
    rows,
    vim.schedule_wrap(function()
      inflight = false
      if pending then
        sync_size()
      else
        vim.defer_fn(sync_size, 50)
      end
    end)
  )
end

local group = vim.api.nvim_create_augroup("herdr_tui_size", { clear = true })

vim.api.nvim_create_autocmd({ "UIEnter", "VimResume" }, {
  group = group,
  callback = function()
    sync_size()
    vim.defer_fn(sync_size, 80)
    vim.defer_fn(sync_size, 250)
  end,
})

vim.api.nvim_create_autocmd({ "VimEnter", "VimResized", "FocusGained" }, {
  group = group,
  callback = sync_size,
})

vim.api.nvim_create_autocmd("VimLeavePre", {
  group = group,
  callback = function()
    if active_pipe and not active_pipe:is_closing() then
      active_pipe:close()
      active_pipe = nil
    end
  end,
})

if is_tui() then
  sync_size()
end
