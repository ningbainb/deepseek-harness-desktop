# Release plugin adapter
English | [中文](README.zh.md)

Plugin settings navigation, Dafeiyu visibility, the Whale Island field guide and wardrobe, an insect-catching game and a 3D studio.

## What it does

- Opens the original Prompt Pilot and shared browser settings through Desktop's existing plugin-options directory.
- Shows full-body Dafeiyu by default when no display preference is saved, preserving an explicit off choice; pauses the original pet widget and polling while visible, retaining its settings and data.
- Exposes prerequisite shapes at `/api/desktop-release-plugins` for support tools. This route performs no model, browser, credential or session operation.

## Whale Island on Desktop

Open the companion menu or use Tools at the top of the window. Enter `/whale` to open the guide. Tools and the command remain available when the companion is hidden.

- **Guide and wardrobe** load only illustrations for six insects and thumbnails for seven outfits. Select an unlocked outfit and choose Wear outfit to apply it to the companion and game. Unlocks use cumulative stardust. Equipping an outfit costs nothing.
- **3D studio** supports rotating the camera, inspecting the skeleton and wireframe, scrubbing animations, adjusting expressions and recoloring an outfit. Export a transparent PNG or a tinted GLB. Wear on island applies the unlocked outfit. Custom colors and poses stay in the studio for this visit.
- **Whale Island** uses WASD or the arrow keys to move. Drag to turn, then press E when an insect’s name appears. Press T for a timed run, G for the contact station or Esc to pause. The station shows local task status and the latest UTC day with usage. Preview and confirm a request to append it to your draft. You decide when to send.
- Return to the workbench from the top left. Leaving a scene ends the current challenge and retains completed catches. The guide and wardrobe remain available if 3D fails to start.

### DSH companion

- The top-left corner shows session activity in the current workspace. When a chat needs review, click the paper plane or press R and choose the conversation. You can also press G and select View sessions, or use the companion control at the top. The game cannot approve a request.
- Choose Take to island in task details or select a task at the contact station. Backlog, to-do and running tasks in this workspace are eligible. Choose an insect to mark its region on the map. You can record a next step at any time or wait for a reminder after a catch. Saving a next step appends a note without changing task status.
- Save to-do at the station opens an editable task preview. Confirming creates one unscheduled to-do in the current workspace. All six guide entries offer editable work prompts even before a catch. You still choose when to send a chat draft.
- Local activity events contain the state, counts and target species index. Each workspace has its own unfinished handoff and contact station draft in this window. Switch back to resume editing. Closing the window clears these drafts. The game never receives task titles, handoff notes or conversation content.
- Use Draft with previous note to include the last saved step as background for a follow-up. New tasks made with this option keep the task board's export review.

After navigating to a chat from the island or adding a request to a draft, choose Back to island in that chat. This one-use shortcut restores the position and camera in the current window. It does not resume timed challenges. Leaving the game releases the scene. If a task changes during the trip, review its latest state before saving. Your unsaved text is kept. You can record a final note on an existing trip after its task finishes, without starting another run.

### Saves and recovery

Desktop stores progress in `DSH_HOME/state/whale-island/save.v1.json`. Use Manage save at the top right to export a complete JSON backup or import an original full `dsh.whale-island.v1` record. Review the progress and confirm replacement. Desktop keeps the previous file alongside it as `before-import.json`. The same menu lets you preview and restore the last valid backup. A `.dshapp` export is a collection snapshot for private apps.

When another window saves first, export this window’s progress before reloading. Corrupt or unknown versions are preserved on startup.

## Install

The integrating Desktop owns dependency installation and profile composition. Mount this package's `cordis.patch.yml` alongside the original three vendor patches. Preserve the identities `@local/dsh-prompt-pilot@1.2.3`, `dsh-dafeiyu-pet@0.2.0` and `dsh-builtin-browser@0.4.14`. Keep all existing pet, AionUI and official browser rows.

The original plugin-options directory must map the three package owners to sections `prompt-pilot`, `dsh-builtin-browser` and `release-plugin-adapter`. Navigation prefers the Dock document's existing events, then the `selectDockSetting` preload or the public `@ningbainb/dsh-desktop-client` contract `openDesktopSurface('extensions', { setting: 'plugin-options', plugin: owner })` for native settings pages.

## Config

The browser-origin preference `dsh-release-plugin-adapter.dafeiyu-visible` defaults on when absent; stored `true` enables it and `false` disables it. Invalid values or unreadable storage keep the companion hidden. Reading the default does not write a preference. Cross-window storage changes synchronize visibility; hiding does not disable the vendor host.

Prompt Pilot defaults auto-prediction on through its original client. A saved disable, model selection and context budget remain unchanged. The official default skin is independent of both features.

A compact Tab guide appears below the composer with the current session's grey suggestion. It disappears when the suggestion is accepted, dismissed, disabled, or replaced by typing. Tab fills a draft; the user reviews it and sends separately.

## Building the scenes

Run `pnpm --filter @ningbainb/dsh-release-plugin-adapter build` at the repository root. The shared tsdown preset builds the plugin. Then `scripts/build-whale-island.mjs` emits two separate scenes and the allowlisted assets. Three.js and GLBs load on demand. Returning to the workbench or guide releases the scene. A direct studio-to-game transition can reuse the bytes of one model.

## Security model

Each local scene runs in an iframe with only `allow-scripts`. Desktop checks the source window, active panel and a per-visit random token. Assets and saves use the existing owner-authenticated Connection. The scene receives no session identity, itemized ledger, workspace path or host handle. Closing the station stops its summary subscription.

The support route uses the existing authenticated Connection carrier and returns only fixed plugin identifiers, missing method names and status. It never returns paths, tokens, credentials or conversation data. All vendor archives retain their reviewed bytes and package identities.

The Desktop-owned browser bootstrap validates the installed vendor identity and version, exact host entry, marker, 48-character hexadecimal spawn token and TCP port before importing the vendor host. Browser children bypass Desktop initialization. The vendor retains its sandbox and RPC authentication. Managed launch environment is revalidated across relaunch; user Electron overrides remain supported.

## Known limitations

Visibility is scoped to the browser origin. Desktop navigation requires the existing plugin-options mappings. The support route checks service contracts, without establishing browser window readiness. Packaged window startup and end-to-end plugin behavior require Desktop integration acceptance; this package's unit tests do not establish that acceptance.

Independent Dock settings documents keep the shared display preference editable while suppressing the floating widget. Main conversation windows continue to follow that preference.

Turning the full-body companion off restores the original pet according to its saved enabled setting. Temporary renderer priority never writes the original pet configuration; its settings entry remains available.
