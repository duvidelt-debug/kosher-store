# kosher-store

`manifest.json` is the approved app list and store-update pointer read by the Kosher Store on each phone. To add an app, add `{packageName, displayName}` (optional `apkUrl`, `pinnedVersion`, `pinnedVersionCode`, `maxVersionCode`, `iconUrl`) to `apps`. Host each logo as `icons/<packageName>.png`. To push a store update, upload `KosherStore.apk` and bump `storeVersionCode`, `storeVersionName` and `sha256`. Phones pick up remote changes only when someone taps **Refresh store**.
