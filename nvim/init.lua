-- vim +TermHl
-- defined before the fallback because vimpager runs it without 24-bit colors too
vim.api.nvim_create_user_command("TermHl", function()
  local lc = vim.api.nvim_buf_line_count(0)
  vim.api.nvim_open_term(0, {})
  local pipe_data = vim.env.KITTY_PIPE_DATA
  if pipe_data then
    local cursor_x = pipe_data:match("^%d+:(%d+),%d+:%d+,%d+$")
    local cx = tonumber(cursor_x) or 0
    vim.defer_fn(function()
      vim.api.nvim_win_set_cursor(0, { vim.fn.prevnonblank(lc), cx })
    end, 100)
  end
  vim.keymap.set("n", "q", "<Cmd>q<CR>", { buffer = true })
end, { desc = "Highlights ANSI termcodes in curbuf" })

if vim.env.HC_TERMINAL_ID and vim.tbl_contains(vim.v.argv, "--embed") then
  require("config.herdr")
end

-- no 24-bit colors
local lazy = vim.env.LAZY
  or vim.tbl_contains({ "truecolor", "24bit" }, vim.env.COLORTERM)
  or vim.tbl_contains(vim.v.argv, "--embed")
if not lazy or lazy == "0" then
  -- Use fallback vimrc. I don't add ~/.vim to rtp here.
  vim.cmd.source("~/.vimrc")
  return
end

-- vim +Viper
vim.api.nvim_create_user_command("Viper", function(_)
  vim.opt_local.bin = true
  vim.opt_local.eol = false
  vim.opt_local.swapfile = false
  vim.opt_local.filetype = "markdown"
  vim.opt_local.buftype = "nofile"
  vim.cmd.file({ "__viper__", mods = { silent = true } })
end, {})

-- bootstrap lazy.nvim, LazyVim and your plugins
require("config.lazy")
