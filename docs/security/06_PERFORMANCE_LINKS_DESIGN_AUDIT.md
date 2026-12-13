# 6. Slow loading, broken links and buttons, outdated design: audit

Method (2026-12-07): every screen (landing, sign-in, sign-up, overview, trips, one trip with its tabs, discover with results, requests, attention, clients, team, support desk, review sheet) was opened in a real Chromium browser at phone width. For each: console errors, failed requests, broken images, links, unnamed buttons, tap-target sizes, duplicate ids, unlabeled inputs, sideways scrolling, speed (LCP, layout shift, long tasks) and bundle sizes.

## Found and fixed

| # | Finding | Why it mattered | Fix |
|---|---|---|---|
| 1 | **Logo and favicon returned 404 for every visitor.** The build copied only `index.html`, and pages asked for `/tapi-mark.svg` from the site root while the server only serves the app under `/app/`. | Broken image on the landing page, sign-in and sidebar; console errors on every page | build now copies `public/*` into `dist`; paths are relative |
| 2 | Initial JavaScript was 348 KB (about 100 KB compressed) for everyone, even on the landing page | slow first load on mobile data | views load on demand: first bundle is now **209 KB (66 KB compressed)**; the largest view (trip page, 49 KB) loads only when opened |
| 3 | Files were not versioned, so browsers either re-downloaded everything or kept stale code after a deploy | slow repeat visits or broken updates | hashed file names; the server sends "cache for a year" for hashed files and "always check" for `index.html` and the logo |
| 4 | Many buttons and tabs were 36 to 39 px tall, and "View all" 23 px | hard to tap; mistaps on phones | every control is at least 44 px on phones; **0 undersized targets** after the fix |
| 5 | The floating tab bar drew on top of open sheets and hid their bottom buttons | users could not reach "Approve" style actions | fixed the stacking order; sheets now cover the bar |
| 6 | Info banners used a warning triangle | alarming for neutral notes | info icon for info, check for success, triangle for warnings |
| 7 | Raw system labels (`trip_created`) in the activity feed | looks unfinished | unknown event names are now turned into readable text |
| 8 | Offer cards truncated "Add to an existing trip…" and had a faint primary action | confusing on phones | the selector and the button now run full width; disabled buttons look disabled |
| 9 | One stylesheet rule produced duplicate-key warnings in the build | noise hiding real warnings | removed |

## Result after the fixes

All 12 screens: **0** console errors, **0** failed requests, **0** broken images, **0** unnamed buttons, **0** undersized tap targets, **0** duplicate ids, **0** unlabeled inputs, no sideways scrolling, one `h1` per page, layout shift at most 0.02 (good is under 0.1). On a local server the largest content appears in roughly 120 to 430 ms; **real-world numbers will be slower** and depend on hosting, network and compression.

## Not covered or still open

- **Compression** (gzip or brotli) is not applied by the Node server; turn it on at the host or CDN (most do by default). This is the biggest remaining speed lever.
- Real-device and slow-network testing (a mid-range Android on 3G speeds), and a formal Lighthouse run on the deployed site.
- Links to outside sites and emailed links (verify, reset, invite) were not exercised, since they need real email and a real domain.
- A screen reader pass and colour-contrast measurement across all states, dark mode screenshots, and Safari/Firefox rendering.
- Buttons were checked for names and size and the main flows were clicked through; the browser end-to-end suite is still out of date with the approval flow, so not every button's outcome is covered by automation.
- Pages not yet restyled to the premium look: the compare panel, the checkout card and some of the traveller-facing payment screens were not reached with realistic data.
