# Benchdog: the polish of the app

This folder has the approved design and the plan of the work. It comes from the design audit of 2026-12-26. The owner approved the artboards. The plan of the four apps is the tab "App changes" of the Ember Workbench unslop plan.

This branch (`design/app-polish`) is for reading. Do not merge it, and do not base work on it.

The app is `apps/dashboard`.

## Steps

| Step | Branch | Closes | What |
| --- | --- | --- | --- |
| 1 | `polish/1-status-colours` | 1, 6, 10 | Red for an open issue, amber for a regressed one, grey for a resolved one. Green stays with "on". Log messages in the text colour. Seconds from 1,000 ms, a unit on each number, an 8 px gap after the service dot. |
| 2 | `polish/2-phone` | 2, 8 | On a phone, the time range of Traces has its own row and nothing hides under the search. Tables have two-line rows. The keyboard hints do not show for a coarse pointer. |
| 3 | `polish/3-flag-serving` | 3 | One control on the flag page: Off, Targeted, Everyone. Off asks for the reason, as the kill switch does now. Keep the audit record, the approvals and the permission checks of today. |
| 4 | `polish/4-flag-list` | 4, 5 | One Serving column (the peg and plain words) in place of State and Rollout. Filters All and Targeted, so that the counts add up. |
| 5 | `polish/5-toolbar` | 7, 9 | One 52 px toolbar with a 16 px title on each page. Labels in sentence case, 12 px. |

## Notes

- `apps/dashboard/dist` or a copy of it goes into the Python and Ruby packages. Look in CONTRIBUTING.md for how, and do not commit a build that the release makes.
- Step 3 changes only the interface. The admin API and the evaluation do not change. If the interface cannot do a state that the API has, show that state in words and keep the detailed controls that change it.
- Draft #164 (log search) and #219 (versions) are open. Do not change them.
- The guide has 7 dashboard pictures in `docs-app/public/observe`. Take again the ones that a step makes wrong, in the same size and theme.

## Rules for each pull request

1. **Match the artboard.** The `.proposed.png` pictures show the target. The `.dc.html` file beside each picture has the exact sizes, colours and words: read the numbers from it. Use the tokens and the components of the repo. Do not paste the HTML.
2. **An icon goes beside its text.** In a tile, a row, an empty state or a card, the icon is at the left of the title and the description, and it spans the two lines. Never put the icon above the text. The owner gave this rule.
3. **Test first.** Write a test that fails for the finding, then write the code. Each High finding needs a test that measures it in a browser (a box, a computed colour, a count of controls in the window), not only a check of the markup. Do not weaken a test to make it pass. If a test expects an old name or an old size, correct the test and say why in the commit.
4. **Phone.** Check each changed screen at 390 x 844 CSS px. No control is cut, `document.documentElement.scrollWidth` is not more than 390, and each control is 44 px or more.
5. **Light and dark.** Check each changed screen in the two themes. Text has a contrast of 4.5:1 or more.
6. **The gate.** Run the full gate of the repo and the health gate (`npx -y @skillsaw/cli@0.26.0 quality gate`, after `pipx install lizard==1.26.2`). Do not lower a minimum of `.skillsaw/config.json`.
7. **Guide text.** When a change makes a sentence or a screenshot of the guide wrong, correct it in the same pull request. Do not change the landing page (`docs/site/index.html`, `docs/site/site.css`), the bar, the footer or the theme of the guide: a different session builds the new marketing sites (direction B).
8. **Changesets.** Add one for each published package that changes.
9. **Draft pull requests only.** Do not merge, release, publish, tag, close a pull request, or force-push a branch that you did not create. A merge to `main` deploys the live site.
10. **Stack.** One branch for each step, `polish/<n>-<short-name>`. The base of each pull request is the branch of the step before it; the first one is based on `main`. Title: what changes for the user. Body: the findings that it closes, before and after pictures (commit no pictures to the branch only for the body: describe them if you cannot attach them), the tests, the results of the gate with counts, and what is not checked.
11. All text is in ASD-STE100 Simplified Technical English.

## The findings

### `console`

| # | Priority | Finding | Change |
| --- | --- | --- | --- |
| 1 | High | An open issue wears the same green as a flag that is on. issue-list.gts:84 | Red dot for open, amber for regressed, grey for resolved. Green stays with “on”. |
| 2 | High | On a phone, Traces hides its time range and “Search the logs” under the search bar. The toolbar wraps but stays 52px tall. | Stop the toolbar shrinking (flex: none) and give the range its own full-width row. |
| 3 | High | The flag page has three controls for one state: a header switch, “On for everyone” and Kill switch. A flag at 25% reads “On”. | One control: Off, Targeted, Everyone. Choosing Off asks for the reason. |
| 4 | Medium | Six flags, but the filters account for four. bulk-import and search-v2 match none of them. | Add All and Targeted, so the counts add up. |
| 5 | Medium | An empty rollout bar means both “off” and “targeted by a rule”. search-v2 is live and looks dead. | Merge State and Rollout into Serving: the peg plus plain words. |
| 6 | Medium | Every log message is a green link, while ERROR and INFO share one ink. | Messages in text colour. Colour only ERROR and WARN. |
| 7 | Medium | Two page headers: a 13px toolbar title on lists, a 28px centred heading on Migrations and Health. | One 52px toolbar with a 16px title on every page. |
| 8 | Medium | Phone tables keep their desktop columns and run off the edge. The J, K and Esc hints also show on a phone. | Two-line rows on a phone. Hide key hints when the pointer is coarse. |
| 9 | Low | 11px uppercase labels head every table and nav group (14 rules in app.css). | 12px, sentence case, same grey. |
| 10 | Low | “1460.0 ms” sits beside “3.37 s”, lift reads “+5.10” with no unit, and service dots touch the service name. | Switch to seconds from 1,000 ms, print the unit, add an 8px gap. |
