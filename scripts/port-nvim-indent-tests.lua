-- Runs one nvim-treesitter tests/indent/<lang>_spec.lua with a stub runner and prints its cases as JSON.
-- Usage: lua scripts/port-nvim-indent-tests.lua <spec file>. scripts/port-nvim-indent-tests.mjs drives it.

local XFAIL = { xfail = true }
local out = { whole_file = {}, new_line = {} }

local Runner = {}
Runner.__index = Runner

function Runner:new(_, base_dir, buf_opts)
  out.base_dir = base_dir
  out.buf_opts = buf_opts
  return setmetatable({}, self)
end

function Runner:whole_file(dirs, opts)
  dirs = type(dirs) == 'table' and dirs or { dirs }
  table.insert(out.whole_file, { dirs = dirs, expected_failures = (opts or {}).expected_failures or {} })
end

function Runner:new_line(file, spec, _, xfail)
  table.insert(out.new_line, {
    file = file,
    on_line = spec.on_line,
    text = spec.text,
    indent = spec.indent,
    xfail = xfail == XFAIL,
  })
end

package.preload['tests.indent.common'] = function()
  return { Runner = Runner, XFAIL = XFAIL }
end
describe = function(_, fn) fn() end
it = function() end

local function encode(v)
  local t = type(v)
  if t == 'nil' then return 'null' end
  if t == 'boolean' or t == 'number' then return tostring(v) end
  if t == 'string' then
    return '"' .. v:gsub('[%c"\\]', function(c)
      local named = { ['"'] = '\\"', ['\\'] = '\\\\', ['\n'] = '\\n', ['\t'] = '\\t', ['\r'] = '\\r' }
      return named[c] or string.format('\\u%04x', c:byte())
    end) .. '"'
  end
  local keys = {}
  for k in pairs(v) do table.insert(keys, k) end
  if #keys == #v then
    local items = {}
    for _, item in ipairs(v) do table.insert(items, encode(item)) end
    return '[' .. table.concat(items, ',') .. ']'
  end
  table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
  local items = {}
  for _, k in ipairs(keys) do table.insert(items, encode(tostring(k)) .. ':' .. encode(v[k])) end
  return '{' .. table.concat(items, ',') .. '}'
end

dofile(arg[1])
print(encode(out))
