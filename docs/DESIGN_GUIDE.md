# TallyIt design guide

Read this whenever you add a game or touch shared chrome. Every number here comes from the live v28 code on `main` at `f8268cb` (`v3/v28_sweep.css`, `v3/v262_controls.css`, `v3/v28_sweep.js`, `v3/v28_hooks.js`, `v3/dock_undo.js`, `v3/v21_controller.js`, `v3/build.py`). Each number was also measured on a local copy of that build (mock Supabase, safe-area insets emulated the way the device harness does it). Rand's picks are logged in `docs/DECISIONS.md`. If this guide and the code disagree, the code wins: fix the guide in the same PR.

**The core rule:** every element needs a reason to exist and a reason for where it sits. A game's personality (official art, its own palette) is a valid reason.

Contents: [1 Shared components](#1-shared-components) · [2 Safe area](#2-safe-area-and-the-112px-line) · [3 Global bans](#3-global-bans) · [4 Themes](#4-what-a-theme-may-and-may-not-change) · [5 Anti-slop checklist](#5-anti-slop-checklist-20-rules) · [6 Device sweep](#6-device-sweep) · [7 Adding a game](#7-adding-a-new-game-checklist) · [8 Known issues](#8-known-issues)

---

## 1. Shared components

Every game uses these components as they are. A theme may reskin them (section 4). It may not rebuild, move, or resize them.

### 1.1 Dock: Undo | Leave | Log | Delete

<img src="design-guide/iphone-402-catan-score.svg" width="300" alt="Catan score screen on iPhone 402: blur line, dock, nav">

| Spec | Value (source) |
| --- | --- |
| Markup | `#v262-ctl` > `.v262-ctl-in` > 4 × `.v262-btn` (`v3/v262_controls_markup.html`), `role="toolbar"` |
| Slot order | **Undo, Leave, Log, Delete**, left to right, on every game, including Custom and Spoons. Undo is the leftmost slot. |
| Tray | `width: min(calc(100% - 24px), 400px)`, height 56px, padding 4px, gap 2px, 2px frame, radius 16px. Centred. Measured: 378px wide on iPhone 402, 400px from iPad up. |
| Buttons | height 44px, radius 12px, `font: 600 15px/1` system stack. Undo, Leave and Delete are `flex: 1`; Log is `flex: 1.15` and filled with the accent. Measured on iPhone 402: 87 / 87 / 98 / 87 px. |
| Icons | 16px, 24-unit viewBox, 1.75px stroke, round caps |
| Position | Bottom edge 6px above the nav: `--v262-dock-stack: calc(var(--tt-nav-h) + var(--tt-sab))` |
| Undo | The only Undo on the screen. The 12 old per-game Undo ids are gone. The button is `disabled` (opacity .42) until `TallyDockUndo.canUndo(gameKey)` returns true. |
| Content | `.v262-ctl-body` pads the page bottom so the last control clears the dock. `scroll-padding-bottom` does the same for focus and `scrollIntoView`. |

**Undo contract (Scoring owns `v3/dock_undo.js`; UI calls it only through `v3/v28_hooks.js`):**

- `window.TallyDockUndo.canUndo(gameKey)` returns a boolean. `undo(gameKey)` returns true and re-renders. An unknown key returns false.
- `register(gameKey, { canUndo, undo })` is how a game plugs in. Each change dispatches the document event **`tally:undo-change`** with `detail: { game, canUndo }`.
- `gameKey` is `game.type`: `catan`, `flip7`, `carcassonne`, `nertz`, `rummikub`, `7wonders`, `hearts`, `ohhell`, `qwirkle`, `spoons`, and `other` for Custom.

### 1.2 Bottom nav: one structure, skinned per game

| Spec | Value |
| --- | --- |
| Tabs | **Play / Tracker / Friends / History**, always in that order. No fifth tab, no renames. |
| Bar | `position: fixed`, full width, height `calc(64px + var(--tt-sab))` (`--tt-nav-h: 64px`). Solid `--tt-nav-bg`, 1px top rule, no shadow, no radius, no blur. Tabs sit in a centred band at most 400px wide (`padding: 8px max(4px, calc(50% - 200px))`). |
| Tab | `flex: 1`, max 100px wide, 48px tall, 22px icon at 1.75px stroke, label `600 12px/1`, no uppercase |
| Active | `inset 0 -3px 0 currentColor` underline plus weight 700 |
| Dot | 7px circle at `top: 3px; left: calc(50% + 7px)` in `--tt-nav-dot`. It shows real pending state only. |
| Skin | Only `--tt-nav-bg`, `--tt-nav-fg`, `--tt-nav-line`, `--tt-nav-dot` and `--tt-nav-font` change, under `body.theme-<game> .bottom-nav` |

### 1.3 Score column: 560px (Column A)

- `:root { --tt-col: 560px; }`. Every score shell (`#catan-board`, `#flip7-board`, `#carc-board`, `#generic-board`, `#sw-shell`, `#oh-shell`, `#ht-shell`, `#nz-shell`, `#rk-shell`, `#qw-shell`, `#sp-shell`) and Setup (`#setup-screen`) is `max-width: var(--tt-col); width: 100%`, centred.
- Measured: 560px on iPad portrait, iPad landscape and 1440 desktop for all 11 games. On iPhone 402 the column is the screen minus the theme's own side padding (366–402px).
- Flip 7, Carcassonne, Nertz, Rummikub and 7 Wonders keep their own side padding outside the 560px (`box-sizing: content-box`). A new game must not add a `max-width` cap of its own.

### 1.4 Tap targets: 44px minimum

- One global floor in `v28_sweep.css`: every `button`, `select`, `summary`, `[role=button]`, `[role=tab]` and `.chip-remove` gets `min-height: 44px; min-width: 44px`. Text inputs get `min-height: 44px`. The only opt-out is `.tt-44-exempt`, and it needs a written reason in the PR.
- Header icon buttons, sheet close and back buttons, and the Friends Copy button are exactly 44 × 44. Compact visuals stay compact: grow the padding, not the type.
- Inputs use at least 16px text so iOS does not zoom.

### 1.5 Sheets hide the dock and the nav

- A sheet is anything that matches `[role="dialog"][aria-modal="true"], #f7-sheet, #v27-cb-sheet, #v26-hist-sheet, .v27-hl-sheet, #tt-dlg`, plus the Admin drill-down (`v28_sweep.js`, `SHEETS`).
- While one is visible, `html.tt-sheet-open` sets `.bottom-nav` and `#v262-ctl` (and every descendant) to `visibility: hidden`. Both also get `inert`. This applies at **every** size, not only on phones (Rand's Catan sheet A). Verified on the Catan and Hearts Log sheet at all four sizes.
- A new sheet either uses `role="dialog" aria-modal="true"` or is added to `SHEETS`.
- Native `alert`, `confirm` and `prompt` are replaced by the themed `#tt-dlg`: an obsidian card, max 420px, with the game's accent on the primary button. Do not call the native dialogs.

### 1.6 Log sheet: Log game, Log and post, Keep playing

<img src="design-guide/iphone-402-log-sheet.svg" width="300" alt="Log sheet on iPhone 402: dock and nav hidden">

- `#v21-end-game-modal`. Title: **"Log &lt;Game&gt; to History?"**. Subline: the player count.
- Exactly three actions:
  - **Log game**, the primary button and the default. It logs the game privately (players only). It calls `window.TallyLogSheet.logGame()`.
  - **Log and post**, the secondary button, the same height, to the left of Log game in one row of two equal halves. It logs the game and posts it to friends: friends of every player in the game can see it. It calls `window.TallyLogSheet.logGame({ posted: true })`. Below the row, one hint line: "Posted: friends see date, players, scores, note and photo." It is hidden when the user is signed out (or v30 is not live), and Log game then fills the row.
  - **Keep playing**, 44px tall and full width. It calls `window.TallyLogSheet.keepPlaying()` and changes no state.
- The header also has the standard 44px close (X). It is an extra way to close the sheet, the same as Keep playing, not an action. Do not add another action (no "End without recording", no Share).
- The sheet also holds the optional note and one photo (88px square beside the note). They are fields, not actions.
- Photos are re-encoded in the browser (EXIF dropped, longest edge 1600px, under 1 MB) as WebP; where the browser cannot encode WebP (iPhone Safari answers null or a PNG) the photo and its 176px thumbnail are JPEG instead (`.jpg`, `image/jpeg`). The thumbnail has its own file name and type; if it cannot be stored the photo and note still save, and the app shows the photo itself.
- The note is capped at **500 characters**, counted as code points like the server (an emoji counts 1). From 450 a right-aligned "N left" counter (12px) shows under the field; a paste past the cap is cut to 500. The field grows from 88px to 200px, then scrolls inside. The Edit note sheet uses the same field. If the server still rejects the note (`note_too_long`), the existing failure line says the note was not saved (Edit note: "Couldn’t save. Notes can be up to 500 characters."; after logging: "Logged and posted, but the note wasn’t saved…"); the game stays logged.
- Qwirkle's finish sheet calls the same functions.

### 1.6a Friends tab: Feed | Friends | Groups

- The Friends tab's segmented control has three segments: **Feed**, **Friends**, **Groups** (the old Friends | Groups control plus one segment). The active segment is a solid `--accent` fill, no gradient. The bottom nav does not change (§1.2).
- The profile card (name, friend code, My QR, Scan QR) lives in the Friends segment, after Incoming Requests.
- The tab opens on **Friends** when friend requests are waiting, otherwise on **Feed**.
- The Feed is one 560px column, centred on iPad and desktop. Each card is the History card (`.v27-hl-card`, the game's own palette) plus: a poster line ("**Audrey** posted 2h ago"; "**Dee** posted Sunday, 8:15 PM · with Zach" when the poster is not a friend; a quiet **"You posted"** in 14px regular, in place of the name, on the viewer's own cards — no new chip or slab), a 2-line excerpt of the note (notes run up to 500 characters; the full note is in the detail) with a 64px thumbnail on the right, and "You played in this game" in History's footer style when true (omitted on your own posts, which already say "You posted"). No posted / note / photo marks in the Feed: the content is shown. The whole card is the only tap target. It opens the read-only detail, or your own History entry if you played or posted it.
- **Own posted games appear in the Feed**, attributed **"You posted"** (they also stay in History). A game still shows if a friend recorded it or played in it; the viewer having played is not enough on its own (a game you sat in with no friend involved, and that you did not record, stays in History only). Unposting from History removes the card from the Feed at once; re-posting brings it back on the next refresh. No new-post dot.
- Controls: Refresh (12px / 600, 12px radius; the shared Friends Refresh pill is reused) with an "Updated h:mm" line, auto-refresh when the data is 60s old, and **Show more games** (10 per page). No pull-to-refresh, no infinite scroll.
- States: loading ("Loading posted games…" plus 3 static skeleton cards), no friends and no own posts ("Posted games show up here" + Add a friend), no posts ("No posted games yet" + Start a game; copy mentions you or a friend), error ("Could not load posted games…" + Retry), load-more error ("Could not load more games." + Retry), offline (the last first page, Refresh and Show more disabled, camera placeholders; the cache is cleared on sign-out or account switch and after 24 hours), and end of list ("That's every posted game."). An own post with no friends still shows the card, not the empty state.
- The Feed exists only when v30 and `list_feed_games` are live and the user is signed in. Otherwise the Friends tab is Friends | Groups with the profile card on top.

### 1.7 Setup: Ready to play bar

<img src="design-guide/iphone-402-setup-ready-bar.svg" width="300" alt="Setup on iPhone 402: Ready bar at card width above the nav">

- `#v21-sticky-cta`. Width `var(--tt-cta-w, min(calc(100% - 24px), var(--tt-col)))`, max 560px. The script sets `--tt-cta-w` to the card's width.
- Radius 12px. Centred. The bottom sits 8px above the nav: `calc(var(--tt-nav-h) + var(--tt-sab) + 8px)`.
- The surface is fully opaque, `--st-sticky-bg` per `#setup-screen.setup-theme-<key>`. No alpha.
- Measured: 365px on iPhone 402 (card width) and 560px on iPad and desktop, 65px tall, radius 12px.

### 1.8 Play grid: 6 columns on desktop

<img src="design-guide/desktop-1440-play-grid.svg" width="560" alt="Desktop 1440 Play grid, 6 columns">

- `@media (min-width: 1200px) { #v26-all-grid { grid-template-columns: repeat(6, minmax(0, 1fr)); } }`
- So **All games** has 6 columns at 1200px and up (6 at 1440) and **5 on iPad landscape (1180px)**, which is under the breakpoint. Below 1200px the grid is `repeat(auto-fill, minmax(120px, 1fr))`, gap 0.7rem. Measured: 2 columns on iPhone 402, 5 on iPad portrait.
- **Favorites** (`#v26-fav-grid`) always uses auto-fill (`repeat(auto-fill, minmax(120px, 1fr))`) at every size. The 6-column rule does not apply to it.
- Play, landing and login are game-agnostic (dark navy and cyan). Tiles use official or approved box art, and each has a 44px favourite heart.

### 1.9 Shared scale

- **Radius:** 12px for controls and 16px for surfaces on Play, Friends and History. The dock tray is 16px and its buttons 12px. Inside its own screens a theme may keep its own radii.
- **Type scale (v30 screens: Log sheet note and photo, History Note and Friends cards, Friends Feed):** four sizes, **12 / 14 / 16 / 18px**, and three weights, 400 / 600 / 700. **12px is the smallest text anywhere** (the same as the nav tab label): sheet subtitle, the posting hint, the "N left" counter, "Posted by", the Feed end line, the full-screen viewer's section labels. **14px** is secondary text and small buttons: error and status lines, the poster line in the Feed, "You played in this game", Replace and Remove, empty-state copy. **16px** is body text and inputs: the note, card text, names, sheet buttons (inputs are never under 16px so iOS does not zoom). **18px** is titles. No half sizes and no rem values in v30 CSS. Dock buttons (15px) and nav tabs (12px) keep their own sizes.
- **Radius (v30):** only 12px and 16px, as above; no 6px or 11px (skeleton bars and art use 12px).
- **Icon sizes:** 16px (dock), 18px (`.tt-gi` in controls), 20px (icon buttons), 22px (nav). Every stroked icon is 1.75px.
- **Control type (v36):** write size and weight as longhands, `font-size` and `font-weight`. `font: 600 14px inherit` is invalid (`inherit` is a CSS-wide keyword, not a family), so the browser drops the whole declaration and the control falls back to 13.33px / 400. Dice sheet: Roll Dice 16px / 700, number buttons 14px / 700, foot buttons 14px / 600. Friends Retry 12px / 600. Themed dialog input 16px / 500. The History detail sheet uses the app font for its title, game name, winner and scores in every theme (no serif fallback).
- **Controls** inherit the screen's typeface: `:where(button, input, select, textarea) { font-family: inherit; }`.
- **Motion:** the page transition is a 280ms fade that paints the destination colour first. Micro-interactions run 150–300ms. Under `prefers-reduced-motion` everything drops to 1ms, and nothing loops. The Refresh icon (Friends and Feed) does not spin: while loading it dims to 45%, the button turns dashed and grey, `aria-busy` is set and the Feed status reads "Updating…".

### 1.10 Build stamp in the header menu

- The last row of the three-dot header menu reads `Build <BUILD>`, for example `Build v35-feed-own-posts-2026-12-02`. It is `#tt-build-stamp.v20-hmenu-stamp` in `v3/shell.html`; the build script fills `__BUILD__` from `BUILD` in `v3/build.py`, which must equal `CACHE_NAME` in `sw.js`.
- It is plain text, not a control: `role="note"`, `aria-label="App build"`, not a tap target, selectable so it can be copied into a bug report. 12px, muted text colour, a 1px top divider, `overflow-wrap: anywhere` so a long build name wraps instead of widening the menu (no sideways scroll at 402).
- While a newer build is waiting, `v3/auto_update.js` sets the text to `Build <BUILD>. Update ready: applies when you are idle.` and `data-update="ready"`. It never adds a banner, toast or badge (§5 rule 19).
- It is the only place the build is shown in the UI. Release & QA checks it at every sweep size after a deploy: it must equal the live `CACHE_NAME`.

---

## 2. Safe area and the 112px line

<img src="design-guide/iphone-402-carcassonne-top.svg" width="300" alt="Carcassonne on iPhone 402: art runs through the status bar, banner at y=168">

- **One source.** `--tt-sat` and `--tt-sab` (`v3/v262_controls.css`) are the only status-bar and home-indicator values. `build.py` rewrites every `env(safe-area-inset-*)` in shipped CSS to them, so never write a one-off `env()`.
- **Edge to edge.** The game's background (art, felt, wood, sky) runs through the status bar and home-indicator zones. There is **no solid status-bar band** on any screen, with no exceptions: no fixed or sticky opaque element that touches the top edge and spans at least 80% of the width (the harness `band()` check). Spoons follows it too (v36): `.sp-topbar` is not sticky and has no fill, border or shadow, so the gingham shows through the status bar, and the row still reserves 12px + `--tt-sat-c` (112px on iPhone) above the first control.
- **The ~112px blur line.** iOS 26/27 blurs the top ~112px of a black-translucent Home Screen app. On a phone (top inset over 30px), `--tt-sat-c` becomes 100px. With the screen's own ~12px base offset, content therefore starts at ~112px. On iPad (inset 24) and desktop (inset 0) the offset stays at the real inset.
- **Rule:** on iPhone, every interactive control sits **at or below 112px** (inclusive: a control whose top is exactly 112px passes). Measured topmost control on iPhone 402, all passing:
  - Flip 7: 112 (exactly on the line: passes)
  - Rummikub: 116
  - Play, Friends, History and every Setup: 118
  - Qwirkle: 120
  - 7 Wonders: 141
  - Catan: 215
  - Oh Hell: 217
  - Nertz: 230
  - Hearts: 324
  - Carcassonne: 358
  - Spoons: 359

  Sheets start their first control at the same line (`.v27-cb-head`, `#dice-modal`).
- **Carcassonne's top stays as it is.** `.cc-banner`: `max-width: 444px; margin-top: 54px` (the 54px replaces the removed Undo row, so the banner did not move). Measured banner y: **168** on iPhone 402, **92** on iPad portrait and landscape, **68** at 1440. Width: 366px on iPhone 402, 444px elsewhere. Any change that moves these numbers needs Rand's approval.
- **Bottom.** The nav includes `--tt-sab`. The dock and Ready bar stack above the nav, never under the home indicator.

---

## 3. Global bans

| Ban | How it is enforced |
| --- | --- |
| No emoji, anywhere in the UI | `build.py` fails on code points `U+1F300–1FAFF`, `U+2600–27BF` and `U+1F000–1F2FF` in v20, v21, v22, v23 and v28 sources. Icons are inline SVG: 24-unit viewBox, `fill="none"`, 1.75px stroke, round caps and joins. |
| No blur behind text or controls | No live `backdrop-filter` exists in the built `game_tracker.html` (every occurrence is `none`). `build.py` fails on any `backdrop-filter` in `v28_sweep.css`. Bars are opaque (`#v21-sticky-cta` `opacity: 1`, opaque `--st-sticky-bg`). No `background-attachment: fixed`. |
| No decorative chips, pills, eyebrows, glows or stripes | A badge must report something true (for example, "Edited"). The Setup eyebrow, the sign-in eyebrow and the Friends tab badge were removed in v28 for this reason. |
| No sideways page scroll | `document.documentElement.scrollWidth === innerWidth` at every size (measured on all 11 score screens). Inner strips may scroll on purpose: the History game strip scrolls with an edge fade on phones and wraps from 700px up. |
| No full-width slabs that don't blend | Bars and panels are either the shared component above or sit inside the 560px column in the game's own surface. No edge-to-edge flat colour band that ignores the theme's art. |

---

## 4. What a theme may and may not change

**Scope.** Every rule in `v3/<key>.css` starts with `body.theme-<key>`, and `build.py` (`check_scope`) fails the build otherwise. Setup themes live in `v3/v23_setup_themes.css` under `#setup-screen.setup-theme-<key>`. Shared files (`social.css`, `friends_qr.css`, `v20_features.css`, `v21_flow.css`, `v22_features.css`, `home_redesign.css`) must stay theme-neutral, and the build enforces that. Watch the key quirks:

- 7 Wonders: `body.theme-seven-wonders`, but `setup-theme-7wonders` and game key `7wonders`.
- Custom: `body.theme-custom`, but `setup-theme-other` and game key `other`.

| A theme MAY change | A theme MAY NOT change |
| --- | --- |
| Colour: surfaces, ink, rules, accent and danger, through the component variables (`--v262-surf`, `--v262-fg`, `--v262-frame`, `--v262-acc`, `--v262-acc-ink`, `--v262-acc-frame`, `--v262-danger`; `--tt-nav-bg`, `--tt-nav-fg`, `--tt-nav-line`, `--tt-nav-dot`; `--tt-dlg-acc`, `--tt-dlg-acc-ink`; `--st-sticky-bg`) | Layout: the 560px column, the dock and nav position, the Ready bar width and offset, the Setup structure |
| Type: the game's own typeface for its screens and for `--tt-nav-font` | Component structure: dock slots, nav tabs, sheet actions, the Log sheet's actions (Log and post | Log game, Keep playing) |
| Art: official or approved box art, backgrounds running edge to edge | Tap sizes: the 44px floor, the 56px dock and 44px slots, the 48px nav tabs |
| Texture: a material behind a surface if text stays at 4.5:1. Today only Catan uses one: wood under a 92% wash, via `--v262-mat`. | Order and labels: Undo / Leave / Log / Delete; Play / Tracker / Friends / History; "Log and post" / "Log game" / "Keep playing" |
| Its own radii and spacing *inside* its score card | Actions: no added, removed or renamed dock or Log-sheet actions |
| | Safe-area behaviour: `--tt-sat`, `--tt-sab`, `--tt-sat-c`, the 112px line, edge-to-edge backgrounds, no status-bar band |
| | Blur, emoji, decorative chips, sideways scroll (section 3) |
| | Accent text below 4.5:1. Use an `--tt-acc-ink` override, as Flip 7 and Qwirkle do. |

---

## 5. Anti-slop checklist (20 rules)

Source: `docs/research/ai_slop_ui.md` §4. A rule fails if you cannot point to evidence on that screen. Every review and report gives pass or fail for each rule, per screen group.

1. **Every visible element must have a job you can say in one sentence** (complete a task, show status, create hierarchy, or express a named part of the product's personality). No element stays only because it made the screen look more complete.
2. **No decorative effect unless it marks real state or sits over content that needs it.** No gradient, glow, coloured shadow, left-border stripe, pill badge, chip, sparkle, or frosted glass "for polish." A badge is allowed when it reports something true (for example, a saved game that was edited). A stripe is allowed when it means error, selected, or active.
3. **No blur or translucency that softens text or controls**, especially in sticky headers, tab bars, and toolbars on an iPhone. Use a solid surface unless something meaningful is actually visible behind the bar.
4. **Every game must offer the same way out and the same way to save.** Leave, Log, Save, Delete, and Back must be present when they apply, labelled the same way, and sit in the same region of the screen from game to game. A missing Leave or Log on one title is a fail.
5. **Shared components must come from one system.** Headers, buttons, tabs, cards, type sizes, font weights, greys, radii, icon sizes, and spacing must repeat from a short scale. No one-off grey, no type sizes one or two pixels apart, no new corner radius for a single screen.
6. **One thing on each screen must lead.** If you squint or blur the screenshot, the primary information and the primary action still stand out. Equal-weight cards, equal padding on every block, or several accent colours fighting for attention is a fail.
7. **No card inside a card unless the inner object is distinct** (selectable, tappable as a unit, or a record of its own). Prefer spacing or a single divider to a second box.
8. **Copy must be specific to this game or this task.** If a label, heading, empty-state sentence, or button title could be pasted onto a different product without changing a word, rewrite it. No "supercharge," "unlock," "seamless," "elevate," "all-in-one," or similar filler. If removing a line changes nothing, delete it. Buttons are verbs with objects ("Log game," "Delete game"), not "Get started" or "Learn more."
9. **Icons and tile art must be chosen, consistent, and specific.** Official box art or one consistent custom set. No emoji standing in for icons. No generic rocket, sparkle, or lightning bolt. An icon tile must not be more prominent than the thing it introduces.
10. **Empty, loading, error, permission, and validation states must exist and sound like a person**, with a next step. "Something went wrong. Please try again." is a fail if it is the only error the screen has.
11. **Nothing looks interactive unless it is.** Hover, press, and focus treatments belong only on real controls. A row, card, or icon that enlarges or outlines on press must go somewhere or do something.
12. **Motion must have a job.** Use it to orient, confirm, or explain (for example, a slightly slower transition that paints the destination first). Keep micro-interactions short; Agent Design's range of 150–300ms is a sensible default. Honour `prefers-reduced-motion`. Nothing loops forever. Content must not stay invisible waiting on an animation or on JavaScript.
13. **Text must meet WCAG AA contrast** (at least 4.5:1 for regular text, 3:1 for large text). Hierarchy comes from size and weight, not from pale grey. The smallest text on the screen must be readable at arm's length in daylight.
14. **Spacing must come from a short scale, and groups must be tighter inside than between.** The same padding on every section is a fail, because it makes everything equally important.
15. **No fake proof and no unused chrome.** No invented stats, placeholder testimonials, or decorative "New" labels. No control, tab, or setting that is visible but does nothing. If a feature cannot be justified for the person on this screen, it does not ship.
16. **Alignment is a decision, not a default.** Body copy, lists, and score rows are left-aligned unless a short title or a single number is being featured on purpose. "Everything centered" is a fail.
17. **Typefaces are named on purpose.** If a default sans is used, that is a documented choice, not an accident, and it still needs a short, consistent scale. Headings, body, and labels should not each invent their own size.
18. **Accent colour is scarce, and it means something.** Use it for primary actions and real status, not as a wash on backgrounds, buttons, headings, and cards at once. Theme colours that belong to a specific game (Hearts, Catan, and so on) are a valid accent when they stay in that game's screens.
19. **Toasts, banners, alerts, and modals only for important, ideally actionable information.** Do not interrupt scoring to confirm something obvious. If a message is easy to ignore, it should not have been an interruption.
20. **Game personality is allowed, defaults in costume are not.** Official art, a game's own palette, and scoring chrome that could only belong to that title are good reasons. A pattern that could be swapped onto a different product (a generic three-card row, a purple glow, a sparkle badge) is not personality.

---

## 6. Device sweep

Use the device harness (`pwtest/device262.js` or the newest `deviceNN.js`, via `lib262.js`). It emulates safe-area insets over CDP, so do not just resize a window. Full matrix: `docs/TEAM.md` → Device sweep. The tallyit-ui-qa skill lists the same sizes.

| Name | Size | Scale | Safe area (top, bottom) | Required |
| --- | --- | --- | --- | --- |
| **phone402** | **402 × 874** | **3x** | **62, 34** | **Yes: primary iPhone Home Screen** |
| ipadP | 820 × 1180 | 2x | 24, 20 | Yes |
| ipadL | 1180 × 820 | 2x | 24, 20 | Yes |
| desk | 1440 × 900 | 1x | 0, 0 | Yes |
| phone (390 × 844, 3x, 59/34), phone440 (440 × 956, 3x, 62/34) | | | | When the harness includes them |

**Every size must pass:**

- `scrollWidth === innerWidth`
- 3x sharpness (screenshot width = viewport × scale)
- no status-bar band and no blur
- every control at least 44px
- the dock reads Undo | Leave | Log | Delete, with Undo disabled at start and no second Undo on screen
- the nav reads Play / Tracker / Friends / History
- on iPhone, every control at or below 112px (inclusive)
- with a sheet open, the dock and nav are hidden

**Walk the flows,** not just the default screen:

- Play tile
- Setup, including the Ready bar
- scoring, Undo, Leave, Log sheet, Delete confirm
- History list and detail
- empty, loading, error, validation and permission states

---

## 7. Adding a new game: checklist

Use with the tallyit-add-game skill and `docs/TEAM.md` → *Adding a game*.

- [ ] Choose the game key once. Use it as `game.type`, as `body.theme-<key>` and as `setup-theme-<key>`, and register it with `TallyDockUndo` (§1.1).
- [ ] `v3/<key>.css`: every selector starts with `body.theme-<key>`. Add a `check_scope` line in `build.py` (§4).
- [ ] Score shell id added to the 560px column list. No own `max-width` (§1.3).
- [ ] The game's own Leave, Finish and Undo buttons are not shown. The dock provides all four actions (§1.1). Log goes through `TallyLogSheet`, with no extra actions (§1.6).
- [ ] Skin values only: `body.theme-<key> #v262-ctl`, `.bottom-nav`, `.tt-dlg-card` and `#setup-screen.setup-theme-<key> { --st-sticky-bg }` (opaque) (§4).
- [ ] The background runs edge to edge. No status-bar band. On iPhone 402, the first control is at or below 112px, inclusive (§2).
- [ ] Every control is at least 44px, inputs use 16px text, icons are 1.75px-stroke SVG, and there is no emoji (§1.4, §3).
- [ ] Any new sheet has `role="dialog" aria-modal="true"` or is added to `SHEETS`. Native dialogs are replaced by `#tt-dlg` (§1.5).
- [ ] The Play tile uses official or approved art. The 6-column desktop grid still holds (§1.8).
- [ ] Accent text is at least 4.5:1 in Setup and scoring (rule 13).
- [ ] Device sweep at all four sizes (§6). Anti-slop pass or fail for each rule (§5). Screenshots attached to the report.
- [ ] Rand approves the look before release. Only Release & QA merges, bumps `BUILD` and `CACHE_NAME`, and deploys.

---

## 8. Known issues

These are bugs to fix, not exceptions to the rules above.

None open. (v36 fixed the last one: the Spoons status-bar band.)

If a new bug breaks a rule above, add a row here (screen, issue, rule broken, status) and remove it when the fix ships.

---

*Screenshots in `docs/design-guide/` come from a local build of `f8268cb` with mock data (iPhone 402 at 3x, downscaled; desktop 1440 cropped). They are SVG files wrapping a JPEG because the bot that pushed them can only commit text files. Magenta marks are annotations, not UI.*
