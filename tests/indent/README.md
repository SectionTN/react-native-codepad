# Indent fixtures

The files in the folders here and the cases in each `<spec>.json` come from nvim-treesitter's `tests/indent`
at commit `e289100ff98969e118c702199d88b764ce9e7fdf`, the commit the language packages take their queries from.
They are licensed under the Apache License 2.0, a copy of which is in `LICENSE`. The fixture files are unchanged.

Each JSON lists the spec's buffer options as `tabSize` and `insertSpaces`, the files it re-indents whole
(`wholeFile`) and the lines it opens and types (`newLine`, with nvim's 1-based `line`). The indent fixture tests
on the JVM, in the Swift package and in jest read them.

Regenerate after moving the queries pin (needs `gh` signed in and `lua`):

```sh
node scripts/port-nvim-indent-tests.mjs
```
