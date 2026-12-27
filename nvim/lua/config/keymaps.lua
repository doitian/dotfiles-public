-- Keymaps are automatically loaded on the VeryLazy event
-- Default keymaps that are always set: https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/config/keymaps.lua
-- Add any additional keymaps here
-- vim: foldmethod=marker

local map = vim.keymap.set
-- a default that LazyVim no longer defines must not stop the rest of this file
local function unmap(modes, lhs)
  for _, mode in ipairs(type(modes) == "table" and modes or { modes }) do
    pcall(vim.keymap.del, mode, lhs)
  end
end

-- editor {{{1
map("n", "<Leader>v", "`[v`]", { desc = "Select yanked/pasted" })
map({ "n", "x" }, "<Leader>d", [["_d]], { desc = "Delete without yanking" })
map({ "n", "x" }, "<Leader>D", [["_D]], { desc = "Delete without yanking" })
map({ "n", "x" }, "<Leader>p", [["0p]], { desc = "Paste from yanked" })
map({ "n", "x" }, "<Leader>P", [["0P]], { desc = "Paste from yanked above" })
map("n", "<Leader>y", function()
  vim.fn.setreg("+", vim.fn.getreg('"'))
end, { desc = "Duplicate yanked into system clipboard" })
map("x", "<Leader>y", [["+y]], { desc = "Yank into system clipboard" })
map({ "n", "x" }, "<Leader>Y", [["+Y]], { desc = "Yank into system clipboard" })
map(
  "n",
  "<Leader>cy",
  [[<Cmd>let @" = '@'.substitute(fnamemodify(expand('%'), ':.'), '\\', '/', 'g')<CR>]],
  { desc = "Yank AI file reference" }
)
map(
  "n",
  "<Leader>cY",
  [[<Cmd>let @" = '@'.substitute(fnamemodify(expand('%'), ':.'), '\\', '/', 'g').'#L'.line('.')<CR>]],
  { desc = "Yank AI file reference" }
)
map(
  "n",
  "<Leader>ct",
  [[<Cmd>call iy#tmux#SendKeysAndGo('-l', '@'.substitute(fnamemodify(expand('%'), ':.'), '\\', '/', 'g'))<CR>]],
  { desc = "Send AI file reference to Tmux" }
)
map(
  "n",
  "<Leader>cT",
  [[<Cmd>call iy#tmux#SendKeysAndGo('-l', '@'.substitute(fnamemodify(expand('%'), ':.'), '\\', '/', 'g').'#L'.line('.'))<CR>]],
  { desc = "Send AI file reference to Tmux" }
)
map(
  "x",
  "<Leader>cy",
  [[<Esc><Cmd>let @" = '@'.substitute(fnamemodify(expand('%'), ':.'), '\\', '/', 'g').'#L'.line("'<").'-L'.line("'>")<CR>]],
  { desc = "Yank AI file reference" }
)
map(
  "x",
  "<Leader>ct",
  [[<Esc><Cmd>call iy#tmux#SendKeysAndGo('-l', '@'.substitute(fnamemodify(expand('%'), ':.'), '\\', '/', 'g').'#L'.line("'<").'-L'.line("'>"))<CR>]],
  { desc = "Send AI file reference to Tmux" }
)
map("n", ">p", "<Cmd>exec 'put '.v:register.\"<Bar>keepjump norm '[\"<CR>", { desc = "Paste below" })
map("n", "<p", "<Cmd>exec 'put! '.v:register.\"<Bar>keepjump norm '[\"<CR>", { desc = "Paste above" })
map("n", ">gp", "<Cmd>exec 'put '.v:register<CR>j", { desc = "Paste below" })
map("n", "<gp", "<Cmd>exec 'put! '.v:register<CR>j", { desc = "Paste above" })
map("x", "&", ":&&<CR>", { desc = "Repeat substitution on selected lines" })
unmap("s", ">")
unmap("s", "<")

map("i", "<C-M-BS>", "<C-u>")

map({ "n", "x" }, "<A-v>", "<C-v>", { desc = "Toggle visual block mode" })

if vim.tbl_contains(vim.v.argv, "--embed") and vim.fn.has("win32") == 1 then
  map({ "n", "x" }, "<C-S-V>", [["+p]], { desc = "Paste from system clipboard" })
  map("i", "<C-S-V>", "<C-R>+", { desc = "Paste from system clipboard" })
end

unmap("i", "<A-j>")
unmap("i", "<A-k>")

map("n", "<Leader><C-l>", function()
  vim.cmd("noh")
  local mc_ns = vim.api.nvim_create_namespace("nvim.multicursor")
  vim.api.nvim_buf_clear_namespace(0, mc_ns, 0, -1)
end, { desc = "Clear hlsearch and multicursor" })

-- windows {{{1
map("n", "<Leader>wk", "<Cmd>Close<CR>", { desc = "Close disturbing windows" })

-- navigation {{{1
unmap({ "n", "x" }, "j")
unmap({ "n", "x" }, "k")
unmap({ "n", "o", "x" }, "n")
unmap({ "n", "o", "x" }, "N")
map(
  "n",
  "<S-H>",
  "v:count == 0 ? '<Cmd>BufferLineCyclePrev<CR>' : '<S-H>'",
  { expr = true, replace_keycodes = false, silent = true, desc = "Prev buffer" }
)
map(
  "n",
  "<S-L>",
  "v:count == 0 ? '<Cmd>BufferLineCycleNext<CR>' : '<S-L>'",
  { expr = true, replace_keycodes = false, silent = true, desc = "Next buffer" }
)

map("n", "<Leader>ws", "<C-W>s", { desc = "Split window below", remap = true })
map("n", "<Leader>wv", "<C-W>v", { desc = "Split window right", remap = true })

map("n", "<Leader>fj", "<Cmd>drop `jrnl -p`<CR>", { desc = "Edit journal" })
map("n", "<Leader>fy", function()
  Snacks.terminal.toggle("yazi", { win = { style = "lazygit" } })
end, { desc = "Yazi" })
map("n", "<Leader>gr", function()
  Snacks.terminal.toggle("tuicr", { win = { style = "lazygit" } })
end, { desc = "Tuicr" })

-- coding {{{1
map("n", "<Leader>cw", "<Cmd>ru macros/buffer/whitespace.vim<CR>", { desc = "Fix whitespace issues" })
