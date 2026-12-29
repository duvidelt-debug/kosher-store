# kosher-store

`manifest.json` is the approved app list and store-update pointer read by the Kosher Store on each phone. To add an app, add `{packageName, displayName}` (optional `apkUrl`, `pinnedVersion`, `pinnedVersionCode`, `maxVersionCode`) to `apps`. To push a store update, upload `KosherStore.apk` and bump `storeVersionCode`, `storeVersionName` and `sha256`.
