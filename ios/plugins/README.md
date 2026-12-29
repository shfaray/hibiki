# iOS native plugins

Local Swift plugins are npm packages in this directory, installed with a `file:` dependency in
the root `package.json`. Capacitor discovers them through the `capacitor.ios.src` field, writes
them into `ios/App/CapApp-SPM/Package.swift` and scans `@objc(...)` to add the class to
`App/App/capacitor.config.json`.

```
ios/plugins/<name>/
  package.json          name, main/module/types, capacitor.ios.src
  Package.swift         package/product named after Capacitor's derived name
  ios/Sources/...       Swift implementation
  dist/esm/index.js     registerPlugin("<jsName>")
  dist/esm/web.js       optional browser fallback for local UI checks
  dist/esm/definitions.d.ts
```

The `dist/` files are checked in by hand: the plugin has no build step, and the root `dist/`
ignore rule is negated for this directory in `.gitignore`. Keep them in sync with the Swift
method list.

The TypeScript port of the feature still belongs in `src/platform/ios/`; the plugin package is
only the native transport, not a second platform layer.

Current plugins:

- `hibiki-downloads` (`HibikiDownloads`) — the production `DownloadTransferPort`: URLSession
  streams a response to disk, appends HLS segments, reports progress and resolves the app's
  `/hibiki/...` paths to Documents.
- `hibiki-probe` (`HibikiProbe`) — the P0 device lab in Settings → Diagnostics. It is not a
  production feature; remove it once W5/W8/W9 no longer need it.
