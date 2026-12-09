# EAS release — iConnect+ (App Store / Play / OTA)

EAS project: `29a70c4a-fdf9-4483-b0cf-7ac1716d022d`  
Owner: `rishabhgaurcache`  
Bundle / package: `com.iconnectplusin.employeeportal`  
App Store Connect app id: `6838875125` · Team: `PCN9BRC872`

Two ways to ship native changes. Tell the agent which one you want.

| You say | What runs | Apple/Google review? |
|---------|-----------|----------------------|
| **“Push store update / send to App Store review”** | `npm run release:ios` (and/or `release:android`) = EAS **Build** + **Submit** | **Yes** — new IPA/AAB; ASC/Play review |
| **“Push OTA / Expo update”** | `npm run update:production` = EAS **Update** | **No** — JS/assets only, users pick up on next open |

PWA (`ess.iconnectplus.in`) is separate: Coolify redeploy, not EAS.

---

## One-time credentials (required before non-interactive release)

From `apps/employee-app-by-Rishabh`:

```bash
npx eas-cli@latest login
# account: rishabhgaurcache (or whoever owns the EAS project)

npx eas-cli@latest credentials -p ios
# App Store Connect API key (Issuer ID + Key ID + .p8) linked to EAS
# Distribution cert + provisioning profile (EAS can manage)

npx eas-cli@latest credentials -p android
# Play Console service-account JSON (see PLAY_STORE_SUBMIT.md)
```

Without ASC API key + iOS creds, `release:ios --non-interactive` will fail.

---

## First OTA-capable binary (done / repeat when native changes)

Ship **`1.0.1+`** (or any new `expo.version`) with `expo-updates` via store release below.  
Until users install that store build, OTA will not reach them. After it is live:

1. Optional: set Coolify `ESS_MIN_APP_VERSION=1.0.1` so old `1.0.0` installs must update (see FORCE_UPDATE.md).
2. Later UI-only changes → `npm run update:production` only.

## A) Store release (review) — new binary

Use when: native modules, `app.json` plugins, permissions, splash/icons, or first build that includes `expo-updates`, or you explicitly want a version bump in the stores.

```bash
cd apps/employee-app-by-Rishabh

# iOS → App Store Connect (then finish “Submit for Review” in ASC if not auto)
npm run release:ios

# Android → Play (internal/draft per eas.json)
npm run release:android

# Both
npm run release:store
```

Equivalent:

```bash
npx eas-cli@latest build --profile production --platform ios --auto-submit --non-interactive
```

`eas.json` production profile:

- `channel: production` (OTA channel for later hotfixes)
- `autoIncrement: true` (remote app version / build numbers)
- iOS submit: ASC app `6838875125`
- Android submit: internal track, draft

After the IPA is **Approved** and live (or when you want to cut off old binaries), bump force-update env — see [FORCE_UPDATE.md](./FORCE_UPDATE.md).

**Note:** EAS Submit uploads the build to App Store Connect. “Submit for Review” in ASC may still need one click (or ASC API permissions) depending on account setup. TestFlight processing usually starts automatically after upload.

---

## B) OTA Expo Update — no store review

Use when: UI/JS/asset-only changes on the **same** `version` (`app.json` → `runtimeVersion.policy: appVersion`).  
Users already on a production binary with matching runtime get the new JS on next launch (hook: `useEasUpdates`).

```bash
cd apps/employee-app-by-Rishabh
npm run update:production -- --message "Hub + login keyboard fix"
```

Always publishes **both** `android` and `ios` (`--platform all`) on the `production` channel / runtime. Do **not** pass `--platform ios` alone — that leaves Play installs stuck on the embedded bundle.

Rules:

- **Cannot** change native code / new native modules via OTA.
- If you bump `expo.version` (e.g. `1.0.0` → `1.0.1`), you need a **new store binary** first; OTA only targets that runtime.
- First production build **after** adding `expo-updates` must be a store binary so installed apps include the updates client.
- Android Play binary uses the **same** `useEasUpdates` hook as iOS — UI/JS hotfixes do not need a Play review after users install a `1.0.1+` store build.

---

## Agent cheat sheet

When connect says:

1. **“Store pe bhej do / App Store review”** → run `release:ios` (ask if Android too), report EAS build URL + ASC status.
2. **“OTA / Expo update push”** → run `update:production` with a short `--message`, report update group URL.
3. **Native plugin / permission change** → must be path (1), not OTA.

---

## Channels

| EAS build profile | Update channel |
|-------------------|----------------|
| `development` | `development` |
| `preview` | `preview` |
| `production` | `production` |

---

## Related

- [PLAY_STORE_SUBMIT.md](./PLAY_STORE_SUBMIT.md) — Play listing / service account  
- [FORCE_UPDATE.md](./FORCE_UPDATE.md) — block old installs after a store release  
