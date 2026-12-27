# Photo Quest — Capacitor mobile wrapper

Native iOS/Android wrapper for the Photo Quest web app, so the library is
installable without an HTTPS origin or a public domain. The UI is bundled into
the native WebView (served from `http://localhost`), and the app talks straight
to the plain-HTTP Photo Quest server over your local network — LAN IP,
`localhost` (same machine), or a WireGuard address. Media never leaves your
network.

```
Platform      | UI origin        | Connects to
------------- | ---------------- | -------------------------------------------
Android+iOS   | http://localhost | http://<lan-ip|wg-ip|localhost>:<port>
```

## Why Capacitor

A browser PWA needs a trusted HTTPS origin to install and to fetch data, but the
server is plain HTTP on a private network. The Capacitor WebView avoids that:
`androidScheme: "http"` (with `cleartext: true`) lets it load the bundled UI and
call the plain-HTTP server with no TLS, cert, or domain.

## Server discovery

The web client resolves its API base from `/network`, which the server already
populates with every reachable address:

```json
{
  "local": "http://localhost:7837",
  "canonical": "http://192.168.1.50:7837",
  "alternatives": ["http://10.0.0.x:7837"]
}
```

On first launch (no server configured) the app shows a **Connect** screen that
lists saved servers and reachable addresses from `/network`, offers **Scan QR
code** (reads the QR in the desktop sidebar) and manual input. The chosen base
is persisted (`photoquest.apiBase` in localStorage) and used by every API call,
media/stream URL, and SSE connection. QR scanning needs the camera;
`sync` and `copy` add the `CAMERA` permission to the generated Android manifest
and `NSCameraUsageDescription` to the iOS `Info.plist` automatically.

## Receiving shares (Android)

The Android app appears in the system share sheet for images, videos, and
`text/plain` links. `sync` and `copy` patch the generated project with
`ACTION_SEND` / `ACTION_SEND_MULTIPLE` intent filters, a local `ShareTarget`
plugin, and the `MainActivity` wiring that forwards intents into it.

Shared images and videos are uploaded straight from Android's content URI to
`POST /media/upload` (raw binary stream); shared `http(s)` links are fetched by
the app, accepted when they return an image or video, and uploaded the same
way. The server writes them to `UPLOAD_DIR` (default `~/PhotoQuest/Uploads`)
and queues only the new file for import, so the items land in the library and
the normal progress toaster tracks them. Shared files are copied to app cache
and the queue is persisted, so uploads wait while no server is configured and
retry after a transient failure or process restart. Rejected items (unsupported
shares or 4xx responses) are dropped with an error toast.

iOS does not yet have a share extension; receiving shares there needs a
separate Share Extension target.

## Prerequisites

- Blood 0.0.24+ (build `photo-quest-capacitor` from `packages/capacitor/blood`, run it from the repository root)
- Capacitor CLI + assets generator (`@capacitor/cli`, `@capacitor/assets`, external npm tools) and Node 22+ to run them
- For Android: Android Studio, or the Android command-line tools plus JDK 21
  (`compileSdkVersion`/`targetSdkVersion` 35)
- For iOS: macOS + Xcode

## Add the native platforms (once)

Capacitor generates the `android/` and `ios/` native projects from `webDir`.
These are platform-specific and need native tooling, so they are generated
locally and not committed:

```sh
(cd packages/web/blood && blood run photo_quest_web.main)   # from the repository root
cap add android   # from packages/capacitor
cap add ios       # from packages/capacitor
```

Gradle needs JDK 21 as its JDK (`JAVA_HOME`); Android Studio 2026.x bundles
Java 25, which Capacitor's Gradle 8.11 rejects, so set **Gradle JDK** to the
JDK 21 install if you open the generated project in Studio.

## Build / sync

Rebuild the web assets and copy them into the native project:

```sh
./photo-quest-capacitor sync
```

Or copy without a rebuild (build web, then `cap copy` and patch):

```sh
(cd packages/web/blood && blood run photo_quest_web.main)   # from the repository root
(cd packages/capacitor && cap copy)
./photo-quest-capacitor patch
```

## Run

```sh
cap open android  # from packages/capacitor
cap open ios      # from packages/capacitor
```

## Build native packages

```sh
./photo-quest-capacitor sync
cap build android   # or: cap build ios (from packages/capacitor)
```

## Signed release build

Icons and splash come from `packages/capacitor/assets/`: `logo.png`
512×512 and `splash.png` 2732×2732. `logo.png` is named for the generator's
easy mode so it produces the legacy and adaptive launcher icons (with a white
background) as well as the splash drawables, which `splash.png` then replaces
with the custom artwork. The largest generated icon is 432×432 and the largest
splash drawable 1280×720, so neither source is upscaled; if iOS assets are
ever added, the 1024×1024 AppIcon needs a bigger `logo.png`. The signed release
script regenerates the native resources on every build; for debug builds run
it by hand after adding the Android project or changing the artwork:

```sh
capacitor-assets generate --android   # from packages/capacitor
```

Create the signing key once (it is git-ignored; back it up — losing it prevents
installing updates over an existing app). Google Play requires the upload
certificate subject to carry all six of `CN`, `OU`, `O`, `L`, `ST`, `C`:

```sh
keytool -genkeypair -keystore packages/capacitor/release.keystore \
  -alias photoquest -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=Photo Quest, OU=Photo Quest, O=Photo Quest, L=City, ST=State, C=US"
```

Then create `packages/capacitor/keystore.properties` (git-ignored):

```properties
storeFile=release.keystore
storePassword=…
keyAlias=photoquest
keyPassword=…
```

Build a signed package (the script regenerates the icons and splash, rebuilds
the web assets, runs `cap sync`, and spawns the signer without a shell; the
passwords appear in the spawned process arguments while it runs):

```sh
./photo-quest-capacitor release APK
./photo-quest-capacitor release AAB
```

Outputs: `android/app/build/outputs/apk/release/app-release-signed.apk` and
`android/app/build/outputs/bundle/release/app-release-signed.aab`. APKs are
built and signed by `cap build` through `apksigner` (v2/v3, required by target
SDK 30+). Bundles are built with Gradle and signed by the script with
`jarsigner -sigalg SHA256withRSA -digestalg SHA-256`, because `cap build`
would jar-sign them with SHA-1, which Google Play rejects.

### Install and distribute

```sh
adb install -r packages/capacitor/android/app/build/outputs/apk/release/app-release-signed.apk
```

Debug builds are signed with a different key, so a release APK cannot update
an installed debug app — uninstall it first (`adb uninstall com.photoquest.app`).
The Samsung Auto Blocker caveat in the command-line section below applies to
either install. The AAB is not installed directly: upload it to Play Console
as an internal-testing release, and Play re-signs and delivers the split APKs
under the app signing key. Every Play upload must raise the version code, so
bump `package.blood`'s `version` before building: the release script writes
`versionCode` (MAJOR×10000 + MINOR×100 + PATCH) and `versionName` into
`android/app/build.gradle`, since that project is regenerated from template
defaults.

## Android from the command line (no Android Studio)

The debug APK builds with the Android command-line tools alone. Versions used
for the verified build:

| Component | Version |
| --- | --- |
| Capacitor | 7.6.9 |
| Gradle (wrapper) | 8.11.1 |
| JDK | Microsoft OpenJDK 21 |
| Command-line tools | 24.0 |
| `platforms;android-35`, `build-tools;35.0.0` | compile/target SDK 35 |

Install the SDK packages with the current `android` CLI (it supersedes
`sdkmanager`; licence prompts are gone):

```sh
android sdk install platform-tools
android sdk install platforms/android-35
android sdk install build-tools/35.0.0
```

Point `JAVA_HOME` at JDK 21, build, and sideload:

```sh
./photo-quest-capacitor sync
packages/capacitor/android/gradlew.bat -p packages/capacitor/android assembleDebug
adb install -r packages/capacitor/android/app/build/outputs/apk/debug/app-debug.apk
```

Samsung devices on One UI 6.1+ may ship **Auto Blocker**, which rejects the
sideload: turn it off under Settings → Security and privacy before
`adb install`, and back on after.

### Testing without a reachable LAN

`adb reverse` maps the phone's `localhost:<port>` to the server over USB, so the
app and the API can be exercised on a network with client isolation:

```sh
adb reverse tcp:7837 tcp:7837
```

Then connect to `http://localhost:7837` in the app. Remove the mapping with
`adb reverse --remove-all`. This proves the WebView and API wiring, not LAN
reachability — retest over a normal network before calling LAN support verified.

## Updates

The native shell changes rarely; media and the API stay on the LAN server, so
most changes are web assets. Two delivery paths:

- **App releases (current):** every change ships as a new APK/AAB. Rebuild the
  web bundle, run `cap sync`, rebuild and reinstall. Nothing is fetched at
  runtime, so the app keeps working on a network with no internet access.
- **Live Update:** a plugin downloads a new web bundle (not native code) at
  startup. `@capacitor/live-updates` is tied to Ionic Appflow (commercial);
  Capgo provides an open-source, self-hostable alternative. For builds
  distributed through a store, App Store guideline 3.3.2 and Play policy allow
  bundle updates within limits; a sideloaded APK is not bound by those policies
  and needs no listing. The server address and media never move.

Ship app releases until web-only fixes need a faster path: the shell and assets
are small, and releases keep the install offline-capable. If Live Update is
adopted, pin the channel, sign bundles where the plugin supports it, and keep
the last known-good one.

## Why not a private-origin PWA

Outside `localhost`, Chrome offers a PWA install only from a trusted HTTPS
origin, so a private-origin PWA means putting a TLS terminator in front of the
server — Tailscale HTTPS, WireGuard + DNS-01, and similar — and serving the
whole app through it. This project does not run or front TLS for the
plain-HTTP server, so that path is not supported. Desktop stays installable at
`http://localhost` (see the desktop app section in the root README); the wrapper is the
mobile install path.

## Known limitations

- Receiving shares is Android-only; iOS requires adding a Share Extension
  target (the web-side receiver is already platform-neutral).
- First launch in the native shell has no saved servers and only probes
  `localhost:<port>` (reachable via `adb reverse`), so the server's LAN address
  must be scanned from the desktop QR code or entered manually the first time.
- Guest/public Wi-Fi with client isolation drops phone → server TCP; use a
  trusted network or WireGuard.

