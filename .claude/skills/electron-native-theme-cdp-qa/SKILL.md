---
name: electron-native-theme-cdp-qa
description: Avoid a false native-theme failure when attaching Playwright CDP to an Electron window.
version: 0.1.0
---

Playwright's CDP context can emulate a light color scheme. Before testing Electron's native theme bridge, clear that test override with `await page.emulateMedia({ colorScheme: null })`.

Otherwise the app can visibly use dark colors and persist `{"theme":"dark"}` correctly while `matchMedia('(prefers-color-scheme: dark)').matches` misleadingly remains false.

Verify both directions using the visible Appearance controls, the resulting media-query value, and the app's persisted appearance mode. Do not classify the emulated-media mismatch as a product bug.

## Devin Secrets Needed

None. Use an isolated application profile.
