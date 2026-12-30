# SlopMiles for iOS and iPadOS

A native SwiftUI companion app for a self-hosted SlopMiles server, for iPhone and iPad. It talks to the same `/api` routes as the web app with a bearer token, following the contract in [`MOBILE_API.md`](../MOBILE_API.md).

## Features

The app mirrors the web app's layout and look: the same five tabs and bottom navigation (with a sync warning at the top of Training, only after a sync fails, instead of a header), and the same theme colors, mascots, light and dark palettes, and workout and phase colors.

**On iPad**, the tabs become a sidebar with your next race and sync status, like the web app's on desktop; it collapses to a tab bar at the top, or at the bottom in a narrow window. The layout follows the window's width and text size, not the device, so a phone held sideways gets the wide layouts too:

- Training and Roadmap show the open day or phase beside its list, and the weekly review beside the coach's questions.
- Chat shows the open conversation beside the list of conversations.
- Races shows upcoming races beside results, and the trends in two columns.
- Settings lists its pages under it in the sidebar while it's open, and in tabs above the page when the sidebar is collapsed.

With a keyboard, ⌘1–⌘5 switch tabs, ⌘R syncs runs, and ⌘Return sends a chat message. The app can be open in several windows. Apple Watch workouts are sent from the iPhone the watch is paired with, so that setting isn't offered on iPad.

- **Training**: the week picker, the week's totals and progress against the plan, and a day-by-day list that merges planned workouts with the runs you logged. Each day has a bar on the week's shared time scale: pale for the plan, solid for what you did. Open a day for its workout details, scheduled time, strength add-on, your notes, and each run's stats, route map and elevation graph, splits, and run notes. Runs and strength complete when a matching workout syncs from Apple Health or Garmin; cross-training is checked off by hand. The **⋯** menu beside a workout's main button changes its time, previews its watch steps, and checks strength off by hand or unchecks it. Below the days: the coach's weekly review with follow-up questions, and a 12-week volume chart. Copy the plan or export it to Calendar (`.ics`). Delete a review together with its plan, and revert a coach's correction of a run to the synced data.
- **Roadmap**: the macrocycle's progress, totals, and phases, each with a bar for its planned and logged minutes, and a target-versus-logged volume chart. Each cycle's assessment is shown below its roadmap, and the initial assessment is its own entry in the cycle picker, so it stays readable when there's no roadmap. Ask the coach in Chat to revise the current roadmap.
- **Onboarding**: on a fresh server, a guided setup asks for your name, units, goal, weekly schedule, injuries, coaching style (with tap-to-add ideas) and strength routine, then where your runs come from (turning on Apple Health right there), which AI CLI coaches you and the weekly review time zone, and finishes by building your first plan. Each step saves to the server, so the web app's matching setup picks up where you left off. **Guided Setup** in Settings → Profile runs it again.
- **Getting started**: with no plan yet, Training and Roadmap offer **Run Initial Assessment & First Plan**. The coach assesses your recent runs (uploading Apple Health first when this device is the source) and builds your first roadmap and weekly plan; you can leave the app while it works.
- **Chat**: talk to your AI coach across conversations; apply or discard the plan, race, and roadmap changes it proposes. While it works, see what it is looking at and its reply as it is written, or stop it (⌘. with a keyboard) and get your message back. Rename, archive or delete conversations from the Sessions list. Pick the chat model (and effort) from the toolbar.
- **Races**: your VDOT (set, edit, clear, history) with the race times it predicts; upcoming races with their countdown and predicted time against the goal; results, which you can fill in from the matching run and use to update your VDOT; and fitness trends from Apple Health (fitness and fatigue, easy versus hard running, endurance, VO2max). **Add Race** opens a sheet. Swipe a race right to edit it or left to remove it, or touch and hold it for both (on iOS 26, each race has buttons instead).
- **Settings**: edit your training profile (with strength & stability) and default workout times per weekday; your shoe rotation, where the coach fills in what you leave blank from each shoe's photo and you can set its accent color, and where you hold and drag a shoe to reorder it, swipe it right to edit it, and swipe it left to retire or delete it (on iOS 26, there are buttons instead); your 400 m tracks and measured courses, whose points you type in or take from where you stand (this asks for your location, and the points go only to your server); theme color and light/dark mode; the weekly auto-review schedule with **Run Now**; the AI provider and its review model and effort; coach memories (add, edit, forget); Apple Health; signed-in devices (revoke one or all others); **Delete All Data**; and sign-out (which revokes the token on the server). Everything saves to the server, so the web app follows.
- **Apple Health**: turn on **Upload from This iPhone** in Settings → Connection so your Apple Watch runs reach your coach. Only one device uploads at a time, since two would overwrite each other's daily metrics: turning it on elsewhere asks first, then turns it off on the device that uploaded before. The app uploads two years of workouts (with heart rate, distance, pace, power, running form and altitude series, laps, effort and weather) and a year of daily metrics (sleep stages, HRV, resting and walking HR, respiratory rate, wrist temperature, VO2max, steps, energy, weight), then only what changed. New workouts and sleep wake the app in the background; opening the app, or pulling to refresh on Training also syncs, and Training's sync warning retries a failed sync. Runs show their heart-rate zones, form metrics and laps. Outdoor runs also show their GPS route on an Apple Maps map, colored by pace, heart rate or elevation, with an elevation graph in the same colors below it (slide along it to follow the run on the map with its elevation, pace and heart rate). Tap the map for full screen, where you pick what the colors show, see mile or kilometer markers, switch to satellite images, and replay the run: the map follows the runner along the route in 3D, or stays put with Reduce Motion on and for small routes such as track laps. Tapping a segment, lap or split highlights that part of both, and tapping it again clears it. Maps don't need uploads to be on: on a device that doesn't upload, such as an iPad beside your iPhone, the app asks to read routes the first time you open an outdoor run. Routes reach the iPad when Health is on in iCloud settings on both devices. The app reads the route from Health on the device when you open the run and never uploads it, so the web app has no map, and Apple only gets the usual map requests for the area shown. See [MOBILE_API.md](../MOBILE_API.md#5-apple-health) for the upload format.

- **Siri and Shortcuts**: say "Hey Siri, link my Pegasus to my run in SlopMiles" (or "Link a shoe to my run in SlopMiles", and Siri asks which). Pairs of the same model go by color, like "my black Nikes" or "blue Pegasus", taken from each shoe's accent color and notes; a name that fits several pairs makes it ask which. It uploads new Apple Health workouts first when this phone does that, then links your latest run and says which one it was. It asks before replacing another shoe, or when the latest synced run isn't from today, as happens when the phone is locked and Health can't be read. The **Link Shoe to Run** action in Shortcuts can also take an earlier run. Remove a shoe from a run in Training.

- **Garmin Connect**: connect Garmin with a Personal API key right from Onboarding or Settings → Connection, sync runs and daily health metrics, or switch between Garmin and Apple Health while keeping the same training history.
- **Apple Watch**: turn on **Send Workouts to Apple Watch** in Settings → Connection to put the plan's upcoming runs and structured strength workouts (including post-run or rest-day strength add-ons) in Apple's Workout app on the watch (iOS delivers them through WorkoutKit). This is apart from the SlopMiles watch app below, which gets its runs and strength workouts without it; Apple's app is a fallback for both. Runs with steps become custom workouts with their warmup, repeats, recoveries and cooldown, each step named after its target: a rep's total time, a pace or a heart rate, or else how it should feel. Optional reps are left out, since Apple's app can't offer them. Only heart rate targets set off alerts, on steps of at least 3 minutes or 800 m: pace alerts get in the way of what's left of a rep. Structured treadmill runs are indoor custom workouts by time, each step named after its belt speed, incline and heart rate target (with an alert for heart rate on longer steps). Steady runs become ordinary goal workouts—an indoor time-goal run on the treadmill, or an outdoor time- or distance-goal run outside so it keeps its mile or kilometer splits. Structured strength workouts become indoor custom workouts (`traditional`, `functional`, or `core`) with timed holds/rests and open-ended rep sets named after the exercise and reps; **Preview Watch Steps** in a workout's **⋯** menu on Training opens WorkoutKit's native preview. Changed, moved and missed workouts are replaced or removed, and workouts recorded another way are marked complete. The watch is updated whenever the app loads the plan, returns to the foreground, and, with Apple Health on, when a new workout or sleep wakes the app in the background. The permission is in the iPhone's Watch app, under Workout. The iOS Simulator can't show the permission prompt and always refuses, so try scheduling on a real iPhone.

- **SlopMiles on Apple Watch**: a watch app that records runs and strength workouts and leads you through the plan. The iPhone app sends it the next two weeks of both whenever plans change, so a workout needs neither the phone nor the server. It never shows live pace.
  - **Start screen**: today's runs and strength workouts, with those already done checked off, and under **Coming Up** the next two weeks, to do one early. A run counts as done once at least half of it is saved, and a strength workout once at least half of its sets are.
  - **Getting ready**: choosing a run doesn't start it. The watch first shows your heart rate and whether GPS is ready, and records nothing until you tap **Start** or press the Action button (Apple Watch Ultra). You can start before either is found. The X goes back, and so does the watch after 15 minutes.
  - **Starting from the iPhone**: today's run and strength each have **Start on Apple Watch** on Training, when the watch app is installed and the workout has steps it can follow. It opens the watch app and gets the workout ready there, on the track, course or treadmill it's planned for, and the iPhone shows the watch's heart rate and GPS. **Start** on either device begins it, and **Cancel** on either goes back with nothing recorded. The watch still does the recording, so wear it, unlocked and near the iPhone; after 30 seconds without an answer the iPhone says so.
  - **Action button** (Apple Watch Ultra): on the watch, in Settings → Action Button, choose Workout, then SlopMiles and **Today's Workout**. The first press gets today's next run or strength workout ready (an easy run when there's none left to do), the second starts it, and later ones mark splits or finish sets.
  - **Easy and long runs** show time, distance and heart rate.
  - **Warm-ups** count down, buzz at zero and then count up ("+25"). The first rep, or a race, only starts when you press the Action button or the side buttons.
  - **Cooldowns** last for what's left of the day's planned minutes, so a long warm-up makes the cooldown shorter. With less than a minute left, the cooldown has no end, and you stop when you like.
  - **Reps and threshold by distance** show the time of the rep and of the split being run, big and with their targets, then the last 200 or 400 m split against its target, heart rate and what's left. Splits and targets come from the coach's total time for the rep. Splits, and reps up to 1 km, are timed to the tenth. Times under 100 seconds are in seconds ("99.6"), and longer ones in minutes and seconds, without hours ("102:05"). Marathon-pace sections and races get a split every mile or km, from the watch alone.
  - **Timed reps** (fartlek) show time left, heart rate and the coach's cue, with pace as a guide only.
  - **Rest** counts down with the current heart rate beside it, and keeps the last rep's time and average and highest heart rate up until it ends, with the times of earlier reps where there's room; swipe left at any time to see them all with their splits. A rest can also go by distance, as in 200 on, 200 off: it counts down the planned time and then up ("+12"), taps the wrist in the last three seconds before the line, and the buttons or a saved track's line start the next rep. When the coach planned an optional rep, the last rest offers it (ten seconds in, while the buttons can still move the end of the rep), and doing nothing leaves it out.
  - **Treadmill** runs show the belt's speed and incline, time, distance and heart rate, and ten seconds before they change, the next ones (a warm-up waits for the button there too). Turn the crown when the belt isn't at the planned speed. When every step has a speed, distance comes from the belt instead of the watch's guess.
  - **Strength**: strength days, and strength added to a run or rest day, when the coach gave them steps (older plans may not have any). It runs like a circuit, with quick transitions and no buttons on the screen until the plan is done. A set by reps shows the exercise, how many and what's next, until you press the Action button or the side buttons. Holds, rests and the cooldown count down, tap the wrist in the last three seconds and move on by themselves; a rest shows the next exercise big, so you can get into position. The first set waits for a press after the warm-up, like a run's first rep, and a press cuts a rest short, except in its first three seconds, so a double press doesn't end it too. Swipe left for every exercise with its sets done, and right for the controls: **Next Step** does what the buttons do, and **Go Back** takes back the last set you finished, rest you cut short or step you skipped, until a step ends by itself. It's saved to Health as traditional, functional or core strength training without GPS, and once it's synced it completes the day's strength when it took at least three minutes. Sets, reps and weights aren't uploaded.
  - **Vibrations**: once for a split on target, twice for too fast, three times for too slow. If the watch stops recording, as when another app starts a workout, it buzzes and asks to save what there is.
  - **Tracks**: the iPhone sends the tracks you saved in Settings → Profile. When a plan is on a track or has splits, each line of a saved one you run over sets the distance right. You don't have to start there: warm up from home, and the watch switches to the track once you're within 50 m of one of its lines (unless you picked **Road** on the run's page). Pick your lane before you start, since outer lanes are longer.
  - **Measured courses**: when the coach planned a run on one of your courses, the watch already has its marks. Start at any of them, and each mark you run past sets the distance right and gives the split, lap after lap on a loop or there and back on any other course. To run it somewhere else, pick **Road** on the run's page.
  - **Hardware buttons (no on-screen buttons during runs or sets)**: press the Action button (Apple Watch Ultra) or the Digital Crown and Side Button together to mark a split on the line (overriding the watch, even for a split it called a moment ago), start the first rep once the warm-up is over, start the next rep at the end of a rest by distance, advance an open-ended step, or add/leave out an offered optional rep. A split can only be marked close to its line (30 m for 200s, 50 m for 400s), and never in marathon-pace sections or races. When there's nothing to mark, the Digital Crown and Side Button pause, and the Action button only buzzes; while paused, both resume.
  - **Controls** (swipe right, as the dots show): pause, end, split or next step, add or leave out an offered optional rep, skip a step and take that back, 30 seconds more rest, and lock the screen.
  - **On the iPhone too**: while a run goes on, the iPhone shows it live, for a phone propped up on a treadmill: the belt's speed and incline, the time left in the step, heart rate, distance and what's next, with ten seconds' notice before the belt changes. Outside, it shows the rep and its splits. The screen opens by itself when SlopMiles is open, turns sideways, and keeps the phone awake. The arrow closes it to a bar above the tabs. With the app closed, a Live Activity shows the run on the Lock Screen and in the Dynamic Island, and tapping it opens the live screen (iOS asks once whether to allow them; turn them off in Settings → Apps → SlopMiles). Its buttons pause and resume, skip a step and take that back, start the first rep after a warm-up, add 30 seconds of rest, add or leave out an optional rep, and set the belt's speed when it isn't at the planned one (hold to repeat). The watch does what they ask and answers with the run as it is then, so a tap that arrives after the step has changed does nothing. End the run and mark splits on the watch, which records everything and needs no phone. When the two lose touch for 20 seconds, the iPhone says so, hides the buttons and counts on by the plan.
    A strength workout shows there too, with the exercise, reps or time left, sets done and what's next, and buttons to finish a set, go back, skip, and add rest.
  - Runs are saved to Health with their route and each step, and reach the server like any other watch run. If the app stops during a workout, it carries on where it was.

- **Notifications**: Settings → Notifications turns on native iOS notifications for workout reminders, weekly reviews, assessments and coach replies that arrive after you leave the chat, sets the alert preferences and lead time (shared with the web app), sends a test, and lists and removes every device that receives notifications, browsers included. Tapping a notification opens the matching day on Training, the latest review, the roadmap with the assessment it announced, or the chat with the reply. The Training, Roadmap and Chat tabs show a dot while a review, assessment or reply is unread. The server needs an APNs key for this (see [DEPLOY.md](../DEPLOY.md#native-ios-app-push-notifications-apns)); until it has one, the page hides the controls for this device.

- **Widgets**: the **Training Week** widget shows this week's logged minutes against the plan's target and your next workout (home screen small and medium, lock screen circular, rectangular and inline). The app writes a snapshot of the current and next week to a shared App Group whenever plans, runs or settings change, including after background Apple Health syncs. The widget never calls the server itself; it moves on to the next day's workout at midnight on its own, and catches up on runs synced from the web the next time the app opens.

  The **Fitness** widget shows the Races tab's fitness, fatigue and form with a six-week chart (home screen small and medium, lock screen circular, rectangular and inline); medium adds VDOT and VO2max. Without two weeks of watch runs (Apple Health or Garmin) with heart rate it shows your VDOT alone. It updates whenever the app refreshes and after background Apple Health syncs, and shows the date its numbers are from once they're no longer today's. Tapping it opens Races.

AI CLI binary paths stay in the web app.

### Fonts

The web app uses Fredoka, Plus Jakarta Sans, and JetBrains Mono. The app uses their system fallbacks instead (SF Pro Rounded, SF Pro, and SF Mono), so no font files are bundled.

## Requirements

- Xcode 27.2 or later (Swift 6.4, iOS 27 SDK)
- iOS or iPadOS 26.0 or later, and watchOS 26.0 or later for the watch app
- A SlopMiles server with `API_VERSION` 3

## Build and run

For device builds, copy `ios/Local.xcconfig.example` to `ios/Local.xcconfig` (gitignored) and set your Apple Developer Team ID (`DEVELOPMENT_TEAM`). If `app.slopmiles.ios` is unavailable for your team, also set `SLOPMILES_BUNDLE_ID` there—that updates the app, widget (`$(SLOPMILES_BUNDLE_ID).widget`), watch app (`$(SLOPMILES_BUNDLE_ID).watchkitapp`), tests, and App Group (`group.$(SLOPMILES_BUNDLE_ID)`) automatically without modifying the tracked project file.

Open `ios/SlopMiles.xcodeproj` in Xcode, pick a simulator or your device, and run. The app uses the HealthKit capability with background delivery (`SlopMiles/SlopMiles.entitlements`), so your team's provisioning profile needs HealthKit. It also uses Push Notifications (`aps-environment`), which needs a paid developer account. With automatic signing, Xcode adds both capabilities to your App ID. `aps-environment` is `development` in the entitlements file, and Xcode switches it to `production` when you archive for TestFlight or the App Store.

From the command line:

```bash
cd ios
xcodebuild -project SlopMiles.xcodeproj -scheme SlopMiles -destination 'platform=iOS Simulator,name=iPhone 17 Pro' build
xcodebuild -project SlopMiles.xcodeproj -scheme SlopMiles -destination 'platform=iOS Simulator,name=iPhone 17 Pro' test
```

The `SlopMiles` scheme builds the watch app into the iPhone app, so the Watch app on a paired iPhone can install it. To run the watch app by itself, pick the `SlopMilesWatch` scheme and a watch. In debug builds, launching it with `-demo rep` (or `start`, `searching`, `long`, `warmup`, `ready`, `beltready`, `short`, `jog`, `late`, `rest`, `offer`, `marathon`, `fartlek`, `treadmill`, `belt`, `belteasy`, `cooldown`, `stopped`, `summary`, `unsaved`, `done`, or for strength `strengthstart`, `strengthwarmup`, `strengthready`, `set`, `longset`, `setrest`, `hold`, `strengthdone`, `strengthsummary`) shows that screen (add `-page controls` or `-page reps` for the pages beside it), and `-demo auto -seconds 60` or `-demo autostrength` records a short run or strength workout without a tap (allow Health access first). With a paired iPhone simulator that has SlopMiles open, these also show on its live screen (reopen the iPhone app between them: it ignores a run that started before the last). Use an iOS 27.2 pair: in the 27.3 simulator the watch says the iPhone app isn't installed. Simulators can't start the iPhone app through HealthKit's mirroring, so check a Live Activity with the app closed on real devices. Starting from the iPhone works there, even with the watch app closed, but check that with your wrist down on a real watch. The simulator makes up heart rate and distance, and has no vibrations, so check GPS, splits and vibrations on a real watch.

The project uses folder-synchronized groups, so new files under `SlopMiles/`, `SlopMilesWidget/`, `SlopMilesWatch/`, `SlopMilesRun/`, `SlopMilesShared/` and `SlopMilesTests/` are picked up without editing the project file.

## TestFlight

**Once:** in [App Store Connect](https://appstoreconnect.apple.com/apps), create an app (iOS) with your bundle ID, and sign in to Xcode (Settings → Apple Accounts) with an account that can upload builds and use cloud-managed distribution certificates (Account Holder or Admin).

**Each build:**

```bash
cd ios
xcodebuild -project SlopMiles.xcodeproj -scheme SlopMiles -destination 'generic/platform=iOS' -archivePath build/SlopMiles.xcarchive archive
xcodebuild -exportArchive -archivePath build/SlopMiles.xcarchive -exportOptionsPlist ExportOptions.plist -exportPath build/export -allowProvisioningUpdates
```

The second command signs the archive for distribution and uploads it. `ExportOptions.plist` has App Store Connect assign the next build number, so only `MARKETING_VERSION` (app, widget and watch app alike) needs changing, for a new version. In Xcode, **Product → Archive → Distribute App** does the same.

Then add the build to an internal testing group in the app's TestFlight tab. Internal testers (people on your App Store Connect team) need no review. External testers need Beta App Review, and the reviewer needs a server they can reach and a pairing code. Builds expire after 90 days.

`PrivacyInfo.xcprivacy` (one each for the app, the widget and the watch app) declares the APIs Apple wants a reason for, and that the developer collects no data. Update them if the app starts using another [required-reason API](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api) or sends data anywhere but the user's server.

## Pairing

**With a QR code (fastest):**

1. In the SlopMiles web app, open **Settings → Connection → Pair Mobile App** (or run `npm run auth:link` on the server, which prints a QR code when a LAN/Tailscale URL is known).
2. Tap **Scan QR Code** in the iOS app — or point the iOS Camera app directly at the QR code and tap the **Open in SlopMiles** banner (`slopmiles://pair?...`). The app verifies `GET /api/meta`, redeems the one-time code, and stores the bearer token in the Keychain.

**Manually:**

1. On the server, create a one-time code:

   ```bash
   npm run auth:link -- --label "iPhone app"
   ```

   In Docker: `docker compose exec slopmiles npm run auth:link -- --label "iPhone app"`.

2. In the app, enter the server address (for example `192.168.1.50:3001`; `http://` is assumed) and tap **Connect**. The app checks `GET /api/meta` to confirm the server's API version.
3. Enter the **Manual Code**, or paste the whole login link, and tap **Sign In**. The bearer token is stored in the Keychain.

If the token is revoked (in the web app's **Settings → Connection** or with `npm run auth:link -- --revoke-all`), the app returns to the pairing screen.

### Plain HTTP

`Info.plist` sets `NSAllowsLocalNetworking`, which allows plain `http://` to IP addresses, `.local` names, and unqualified hostnames, plus an exception for Tailscale `*.ts.net` names. Other hostnames need `https://` (for example with `tailscale serve`), or an extra `NSExceptionDomains` entry in `SlopMiles/Info.plist`.

## Code layout

| Folder | Contents |
| --- | --- |
| `SlopMiles/App` | App entry and `AppDelegate` (APNs token, notification taps), `AppModel` (discovery, pairing, sign-out), `AppSession` (signed-in data), `MainTabView` and `AppSidebar` (tabs, and iPad's sidebar and menu bar commands), `CoachStore` (chat), `PushStore` (this server's notifications), `WidgetSync` (publishes the widget snapshots) |
| `SlopMiles/Notifications` | `PushRegistrar` (permission, device token, tapped-notification routes) and APNs environment detection |
| `SlopMiles/Networking` | `APIClient` (one method per endpoint), `APIError`, Keychain storage |
| `SlopMiles/Models` | `Codable` mirrors of the types in `shared/types.ts` that the app uses |
| `SlopMiles/Features` | SwiftUI screens per tab |
| `SlopMiles/Health` | `HealthKitReader` (reads HealthKit into upload payloads), `RunRoute` (a run's GPS route, for its map only), `HealthSyncController` (batched uploads, anchors, background delivery), `WatchWorkoutBuilder` (planned runs and structured strength workouts to WorkoutKit workouts), `WatchWorkoutController` (keeps them scheduled on Apple Watch), `WatchLink` (hands runs and strength workouts to the watch app, and takes in the live one), `LiveWorkoutStore` (the workout going on on the watch, and its Live Activity), `WatchStarter` (gets a workout ready on the watch and starts it) |
| `SlopMiles/Shared` | Theme tokens (`Theme.swift`, from `src/lib/themes.ts`), nav icons, formatting, Markdown rendering, shared components, and the wide layouts (`SplitList.swift`: `measuresSplit`, `SplitRow`, `readableWidth`) |
| `SlopMilesWidget` | The WidgetKit extension: each widget's timeline provider and views, the Live Activity (`LiveWorkoutWidget`), and the pieces they share (`WidgetComponents`) |
| `SlopMilesShared` | Code compiled into both the app and the widget: `WidgetSnapshot`, `FitnessSnapshot` and their App Group store (Foundation only), and `LiveWorkoutAttributes` (what the Live Activity shows) |
| `SlopMilesRun` | Code compiled into both the iPhone and the watch app (Foundation only, but for `StrengthHealth`): a run's steps and targets, unit formatting, `RunPlan` (what the iPhone sends the watch), `RunEngine` (follows a run through its plan: splits, steps, optional reps, belt, cues), `StrengthPlan`, `StrengthEngine` and `StrengthFormat` (the same for strength), `RunClock`, `LiveWorkout` (what the watch sends the iPhone during a workout; another kind of workout is another case of its `Activity`), `LiveCommand` (a button pressed on the iPhone, for the watch), `StartCommand` and `StartAnswer` (starting a workout from the iPhone), `RunFormat`, `Track` (saved lines and when they're passed) and `Course` (a measured course's marks) |
| `SlopMilesWatch` | The watch app: `RunSession` (HealthKit recording, saving and crash recovery), `RunJournal` (what recovery needs), `LocationFeed`, `PhoneLink`, `PhoneMirror` (shows the run on the iPhone), `TrackStore`, `Haptics`, the Action button intents and the screens |
| `SlopMilesTests` | Swift Testing unit tests (decoding, version checks, formatting, Markdown, web parity) |

Conventions:

- Swift 6 language mode, with `MainActor` default isolation and approachable concurrency. Models and `APIClient` are `nonisolated` and `Sendable`, and requests and decoding run off the main actor (`@concurrent`).
- State lives in `@Observable` classes injected with `.environment`.
- Colors come from the `\.slop` environment value (`SlopTheme`) and the Tailwind-style `Hue` presets, not system colors, so screens match the web. When the web's theme tokens or layouts change, update `Shared/Theme.swift` and the matching screen. Some web logic is ported directly: `TrainingWeekBuilder` mirrors `buildTrainingWeeks`, and `RoadmapCycle` mirrors `buildMacrocycles`.
- Enums decoded from the server (`WorkoutType`, `ThemeColorID`, …) fall back to a default case for values they don't know. The server can add values without breaking older builds, in line with the rule that additive API changes don't bump `API_VERSION`.
- When the app starts depending on a new endpoint or field, mirror it in `Models/` and `APIClient`. If the server bumps `API_VERSION`, update `APIClient.apiVersion`.
