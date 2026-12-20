-- vim: foldmethod=marker
local format = function()
  local lazy_format = require("lazyvim.util.format")
  if vim.b.autoformat == false or not lazy_format.enabled() then
    lazy_format.format({ force = true })
    vim.cmd.update()
  else
    vim.cmd.write()
  end
end

---@diagnostic disable-next-line: duplicate-set-field
function LazyVim.root.bufpath(buf)
  local name = LazyVim.norm(vim.api.nvim_buf_get_name(assert(buf)))
  local path = name and name:match("^term:/(.+/%d+):") or name
  -- fix duplicated driver letters for Windows
  if vim.fn.has("win32") == 1 and path and path:find(":/.*:/") then
    path = path:gsub("^.-%:/", "", 1)
  end
  return LazyVim.root.realpath(path)
end

-- TypeScript 7's native language server. Prefer Bun's installation, then
-- Mason's; without either, fall back to LazyVim's vtsls.
local typescript_native_cmd
for _, path in ipairs({ "~/.bun/bin/tsc", "~/.local/share/nvim/mason/bin/tsc" }) do
  path = vim.fn.expand(path)
  if vim.fn.executable(path) == 1 then
    typescript_native_cmd = path
    break
  end
end

local function native_snippet_key(key)
  return function()
    if vim.fn.pumvisible() == 0 or not vim.snippet.active() then
      return
    end
    if key == "<CR>" then
      local selected = vim.fn.complete_info({ "selected" }).selected
      return vim.keycode(selected == -1 and "<C-n><C-y>" or "<C-y>")
    end
    return vim.keycode(key)
  end
end

local function blink_menu_key(command)
  return function(cmp)
    if cmp.is_menu_visible() then
      return cmp[command]()
    end
  end
end

return {
  -- ui {{{1
  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/ui.lua

  {
    "folke/noice.nvim",
    optional = true,
    opts = function(_, opts)
      return vim.tbl_deep_extend("force", opts, {
        views = {
          mini = { position = { row = -2 } },
        },
        routes = vim.list_extend({
          {
            filter = {
              event = "msg_show",
              kind = "",
              find = "nvim%-dap",
            },
            opts = { skip = true },
          },
          {
            filter = {
              event = "lsp",
              kind = "progress",
              any = {
                { find = "Validate documents" },
                { find = "Publish Diagnostics" },
              },
            },
            opts = { skip = true },
          },
        }, opts.routes or {}),
      })
    end,
  },

  {
    "nvim-lualine/lualine.nvim",
    optional = true,
    opts = function(_, opts)
      table.insert(opts.sections.lualine_x, 2, {
        function()
          return "󰚻 "
        end,
        cond = function()
          return vim.env.http_proxy ~= nil
        end,
      })
      table.insert(opts.sections.lualine_x, 2, {
        function()
          return "𝔐 "
        end,
        cond = function()
          return vim.env.__MISE_SESSION ~= nil
        end,
      })
      opts.sections.lualine_z = {}
    end,
  },

  {
    "akinsho/bufferline.nvim",
    optional = true,
    opts = {
      options = {
        numbers = function(opts)
          return opts.ordinal
        end,
        show_buffer_close_icons = false,
        tab_size = 8,
      },
    },
    keys = function(_, keys)
      local sort_by_none = function()
        require("bufferline").sort_by("none")
      end
      local go_to = function()
        local bufferline = require("bufferline")
        if vim.v.count == 0 then
          bufferline.pick()
        else
          bufferline.go_to(vim.v.count, true)
        end
      end
      local toggle_pin = function()
        require("bufferline.groups").toggle_pin()
        vim.schedule(sort_by_none)
      end
      local move_to = function()
        require("bufferline").move_to(vim.v.count1)
      end
      local nth = function(n)
        return function()
          require("bufferline").go_to(n)
        end
      end
      local move_to_nth = function(n)
        return function()
          require("bufferline").move_to(n)
        end
      end
      return vim.list_extend(
        vim.tbl_filter(function(item)
          return item[1] ~= "<leader>bp"
        end, keys),
        {
          { "<Leader>bp", toggle_pin, desc = "Toggle pin" },
          { "<leader>bj", go_to, desc = "Go to buffer" },
          { "<leader>j", go_to, desc = "Go to buffer" },
          { "<Leader>b.", move_to, desc = "Move buffer" },
          { "<Leader>bs", "<Cmd>BufferLinePick<CR>", desc = "Pick buffer" },
          { "<Leader>bx", "<Cmd>BufferLinePickClose<CR>", desc = "Pick buffer to close" },
          { "<Leader>bnn", sort_by_none, desc = "Renumber buffers" },
          { "<Leader>bnd", "<Cmd>BufferLineSortByDirectory<CR>", desc = "Sort buffers by directory" },
          { "<Leader>bne", "<Cmd>BufferLineSortByExtension<CR>", desc = "Sort buffers by extension" },
          { "<Leader>bnr", "<Cmd>BufferLineSortByRelativeDirectory<CR>", desc = "Sort buffers by relative directory" },
          { "<Leader>bnt", "<Cmd>BufferLineSortByTabs<CR>", desc = "Sort buffers by tags" },
          { "<Leader>1", nth(1) },
          { "<Leader>2", nth(2) },
          { "<Leader>3", nth(3) },
          { "<Leader>4", nth(4) },
          { "<Leader>5", nth(5) },
          { "<Leader>6", nth(6) },
          { "<Leader>7", nth(7) },
          { "<Leader>8", nth(8) },
          { "<Leader>9", nth(9) },
          { "<Leader>0", nth(-1) },
          { "<Leader>!", move_to_nth(1) },
          { "<Leader>@", move_to_nth(2) },
          { "<Leader>#", move_to_nth(3) },
          { "<Leader>$", move_to_nth(4) },
          { "<Leader>%", move_to_nth(5) },
          { "<Leader>^", move_to_nth(6) },
          { "<Leader>&", move_to_nth(7) },
          { "<Leader>*", move_to_nth(8) },
          { "<Leader>(", move_to_nth(9) },
          { "<Leader>)", move_to_nth(-1) },
        }
      )
    end,
  },

  -- editor {{{1
  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/editor.lua

  -- Use `<Space>sk` instead
  { "folke/which-key.nvim", enabled = false, optional = true },

  {
    "folke/todo-comments.nvim",
    opts = {
      highlight = {
        pattern = [[.*<(KEYWORDS)(\([^)]+\))?:]],
      },
      search = {
        pattern = [[\b(KEYWORDS)(\([^)]+\))?:]],
      },
    },
  },

  -- compatible mappings with surround
  {
    "folke/flash.nvim",
    optional = true,
    keys = {
      -- Use `z` because `s` is used by surround
      {
        "z",
        function()
          require("flash").jump()
        end,
        mode = { "o" },
        desc = "Flash",
      },
      { "ys", "gsa", desc = "Add surrounding", remap = true },
      { "S", "gsa", desc = "Add surrounding", mode = "x", remap = true },
      { "ds", "gsd", desc = "Delete surrounding", remap = true },
      { "cs", "gsr", desc = "Replace surrounding", remap = true },
    },
  },

  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/extras/editor/fzf.lua
  {
    "ibhagwan/fzf-lua",
    optional = true,
    keys = {
      { "<Leader>fh", LazyVim.pick("files", { cwd = "%:h" }), desc = "Find Files Here" },
      { "<Leader>s/", "<Cmd>FzfLua search_history<CR>", desc = "Search History" },
    },
    opts = {
      files = {
        git_icons = false,
        fd_opts = [[--color=never --type f --hidden --follow --exclude .git --path-separator /]],
      },
    },
  },

  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/extras/editor/snacks_picker.lua
  {
    "folke/snacks.nvim",
    optional = true,
    keys = {
      {
        "<Leader>fh",
        function()
          LazyVim.pick.open("files", { cwd = vim.fn.expand("%:h") })
        end,
        desc = "Find Files Here",
      },
      {
        "<Leader>.",
        function()
          Snacks.scratch({ ft = "markdown" })
        end,
        desc = "Toggle Markdown Scratch Buffer",
      },
      {
        "<Leader>>",
        function()
          Snacks.scratch()
        end,
        desc = "Toggle Scratch Buffer",
      },
    },
    opts = function(_, opts)
      local new_opts = {
        dashboard = { enabled = false },
        picker = {
          sources = {
            files = {
              hidden = true,
              args = { "--path-separator", "/" },
            },
          },
        },
        styles = {
          terminal = {
            border = true,
            keys = {
              ["="] = function(win)
                win.opts.position = "float"
                win.opts.height = 0
                win.opts.width = 0
                win:hide()
                win:show()
              end,
              ["\\"] = function(win)
                local count = vim.v.count
                win.opts.position = "right"
                win.opts.height = 0
                win.opts.width = count == 0 and 0.4 or (count / 10)
                win:hide()
                win:show()
              end,
              ["-"] = function(win)
                local count = vim.v.count
                win.opts.position = "bottom"
                win.opts.height = count == 0 and 0.4 or (count / 10)
                win.opts.width = 0
                win:hide()
                win:show()
              end,
            },
          },
          lazygit = {
            backdrop = false,
            position = "float",
            height = 0,
            width = 0,
            border = false,
          },
        },
      }
      if vim.fn.has("win32") == 1 then
        new_opts.picker.sources.explorer = { git_status = false }
        new_opts.lazygit = {
          config = {
            os = {
              editPreset = "",
              edit = [[nvim-remote-lg {{filename}}]],
              editAtLine = [[nvim-remote-lg {{filename}} {{line}}]],
              editAtLineAndWait = [[nvim +{{line}} -- {{filename}}]],
              openDirInEditor = [[nvim-remote-lg {{dir}}]],
              editInTerminal = false,
            },
          },
        }
      end
      return vim.tbl_deep_extend("force", opts, new_opts)
    end,
  },

  -- coding {{{1
  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/coding.lua

  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/extras/coding/blink.lua
  {
    "rafamadriz/friendly-snippets",
    enabled = false,
  },
  {
    "saghen/blink.cmp",
    optional = true,
    opts = {
      completion = {
        menu = {
          auto_show = false,
        },
        ghost_text = {
          enabled = false,
        },
      },
      sources = {
        providers = {
          snippets = {
            opts = {
              friendly_snippets = false,
              search_paths = {
                vim.fn.stdpath("config") .. "/snippets",
                vim.fn.expand("~/.dotfiles/repos/private/nvim/snippets"),
              },
            },
          },
        },
      },
      keymap = {
        preset = "enter",
        ["<CR>"] = { native_snippet_key("<CR>"), "accept", "fallback" },
        ["<C-n>"] = { native_snippet_key("<C-n>"), "select_next", "fallback_to_mappings" },
        ["<C-p>"] = { native_snippet_key("<C-p>"), "select_prev", "fallback_to_mappings" },
        ["<Tab>"] = { native_snippet_key("<C-n>"), blink_menu_key("select_next"), "snippet_forward", "fallback" },
        ["<S-Tab>"] = { native_snippet_key("<C-p>"), blink_menu_key("select_prev"), "snippet_backward", "fallback" },
        ["<C-L>"] = {
          function(cmp)
            cmp.show_and_insert_or_accept_single({
              providers = { "snippets" },
            })
          end,
        },
      },
    },
  },
  {
    "saghen/blink.cmp",
    optional = true,
    opts = function()
      local blink_user_au = vim.api.nvim_create_augroup("blink_user_au", { clear = true })
      vim.api.nvim_create_autocmd("CursorHoldI", {
        group = blink_user_au,
        pattern = "*",
        callback = function()
          local cmp = require("blink.cmp")
          if not cmp.is_visible() then
            cmp.show()
          end
        end,
      })
    end,
  },

  -- ai {{{1
  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/extras/ai/sidekick.lua
  {
    "folke/sidekick.nvim",
    opts = function(_, opts)
      if vim.fn.has("win32") == 1 then
        local Procs = require("sidekick.cli.procs")
        if not Procs._psmux_patched then
          -- Sidekick disables `ps` on Windows; use CIM to discover AI tools in psmux panes.
          local Util = require("sidekick.util")
          local new = Procs.new
          local shells = { ["cmd.exe"] = true, ["powershell.exe"] = true, ["pwsh.exe"] = true }
          Procs.new = function()
            local self = new()
            local shell = vim.fn.executable("pwsh") == 1 and "pwsh" or "powershell"
            if vim.fn.executable(shell) ~= 1 then
              return self
            end
            local lines = Util.exec({
              shell,
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              [[Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine | ConvertTo-Json -Compress]],
            }, { notify = false })
            local ok, processes = pcall(vim.json.decode, table.concat(lines or {}, "\n"))
            if not ok then
              return self
            end
            if processes[1] == nil then
              processes = { processes }
            end
            for _, proc in ipairs(processes) do
              local pid = tonumber(proc.ProcessId)
              local ppid = tonumber(proc.ParentProcessId)
              local name = type(proc.Name) == "string" and proc.Name or ""
              local cmd = proc.CommandLine
              -- psmux's PowerShell bootstrap mentions Claude, so match shells by executable name only.
              if type(cmd) ~= "string" or cmd == "" or shells[name:lower()] then
                cmd = name
              end
              if pid and ppid and cmd ~= "" then
                self._procs[pid] = { pid = pid, ppid = ppid, cmd = cmd }
                self._children[ppid] = self._children[ppid] or {}
                table.insert(self._children[ppid], pid)
              end
            end
            return self
          end
          Procs._psmux_patched = true
        end
      end
      local backend = (vim.env.HC_TERMINAL_ID or "") ~= "" and "herdr" or "tmux"
      return vim.tbl_deep_extend("force", opts, {
        cli = {
          mux = { enabled = true, backend = backend, create = "split" },
          win = { layout = "right" },
          tools = {
            omp = {
              cmd = { "omp" },
              is_proc = [[\<omp\>\%(\.exe\)\?\%(\s\|$\)]],
              url = "https://github.com/can1357/oh-my-pi",
            },
          },
        },
      })
    end,
    config = function(_, opts)
      require("sidekick").setup(opts)
      if opts.cli.mux.backend == "herdr" then
        require("config.sidekick_herdr")
      end
    end,
  },

  -- lsp {{{1
  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/lsp/init.lua

  {
    "neovim/nvim-lspconfig",
    optional = true,
    opts = {
      servers = {
        lua_ls = {
          on_init = function(client)
            -- Only add Neovim runtime for dotfiles nvim config
            if client.workspace_folders then
              local path = (client.workspace_folders[1].name or ""):gsub("\\", "/")
              local dotfiles = (vim.fn.expand("~/.dotfiles") or ""):gsub("\\", "/")
              if path:find(dotfiles, 1, true) and path:find("/nvim", 1, true) then
                client.settings.Lua = vim.tbl_deep_extend("force", client.settings.Lua or {}, {
                  workspace = { library = { vim.env.VIMRUNTIME } },
                })
              end
            end
          end,
        },
        vtsls = { enabled = typescript_native_cmd == nil },
        typescript_native = {
          enabled = typescript_native_cmd ~= nil,
          cmd = { typescript_native_cmd, "--lsp", "--stdio" },
          filetypes = {
            "javascript",
            "javascriptreact",
            "typescript",
            "typescriptreact",
          },
          root_markers = {
            "tsconfig.json",
            "jsconfig.json",
            "package.json",
            ".git",
          },
        },
        harper_ls = {
          -- Enable when `.harper-dictionary.txt` is found in the cwd
          root_dir = function(_, on_dir)
            local dir = vim.fn.getcwd()
            if vim.uv.fs_stat(vim.fs.joinpath(dir, ".harper-dictionary.txt")) then
              on_dir(dir)
            end
          end,
          settings = {
            ["harper-ls"] = {
              linters = {
                ToDoHyphen = false,
              },
            },
          },
        },
      },
    },
    keys = {
      { "f<CR>", format, desc = "Format and save" },
    },
  },

  {
    "mason-org/mason.nvim",
    optional = true,
    opts = {
      ensure_installed = {
        "markdownlint-cli2",
      },
    },
  },

  -- formatting {{{1
  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/formatting.lua
  {
    "stevearc/conform.nvim",
    optional = true,
    opts = {
      -- use .lazy.lua for project local formatters
      formatters_by_ft = {
        ["markdown"] = { "markdownlint-cli2" },
        ["toml"] = { "taplo" },
        ["haskell"] = { "ormolu" },
        ["clojure"] = { "cljfmt" },
      },
    },
  },

  -- linting {{{1
  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/linting.lua
  {
    "mfussenegger/nvim-lint",
    optional = true,
    opts = {
      -- use .lazy.lua for project local linters
      linters_by_ft = {
        ["*"] = { "typos" },
      },
    },
  },

  -- treesitter {{{1
  -- https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/plugins/treesitter.lua
  {
    "nvim-treesitter/nvim-treesitter",
    optional = true,
    opts = {
      ensure_installed = {
        "cpp",
      },
    },
  },
  -- }}}1
}
