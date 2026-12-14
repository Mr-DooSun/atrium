# Team goal images: isolated verification

Initial real-provider verification tested integration commit `2d73797`; keyboard and screenshot rechecks tested merged integration commit `8f2406f`, using isolated loopback daemons and Chrome through playwright-core, Korean locale. The initial UI and keyboard run used synthetic ACP providers; the image-understanding run used the existing Claude profile with Haiku 4.5.

| Check | Result | Evidence / procedure |
| --- | --- | --- |
| Desktop and mobile | Pass | Attach two PNGs; 1440×1000 and 375×1000 captures. |
| Size limit | Pass | Select a 6 MiB PNG; 5 MB limit notice appears, existing two images remain. |
| Saved list | Pass | Reopen the real-provider proposal: both saved filenames and sizes appear in the review screenshot. |
| Attach keyboard | Pass | On 10 fresh pages, registered `page.on("filechooser")` immediately after page creation, then used Tab to focus Attach and pressed Enter: 10/10 events. The hidden input was never reached during the observed Tab traversals (0 hits). A comparison with concurrent `waitForEvent` and Enter succeeded 5/5 on the fixed build. The earlier 4/5 result on `2d73797` did not ensure the browser interception was active before Enter; timing of Playwright interception is a plausible measurement race, but these runs do not independently prove the cause of that earlier miss. |
| Remove keyboard and reselect | Pass | Initial run: Tab to each remove button; Enter removes the first image and Space removes the second. Recheck on `8f2406f`: remove a PNG and select the same file again; it returns to the list. |
| Planner image understanding | Pass | With both PNGs attached and a goal that did not spell out either code, the actual planner responded: “사진에서 코드명을 읽었습니다: BLUE-PELICAN-42; ORANGE-OTTER-73.” Its saved proposal also included both codes. |
| Planner prompt | Pass | Saved planner launch prompt says “The attached images are part of the goal. Open each image directly using its absolute path.” and contains both paths. |
| Lead and member paths | Pass | Manually supplied a fixture composition, approved it, and requested a fixture reviewer; both launch prompts contained both absolute paths. Member excerpt: “The attached images are part of the goal. Open each image directly using its absolute path.” followed by `1-blue-pelican.png` and `2-orange-otter.png` in the isolated team folder. |
| Member image understanding | Pass | Before starting, replaced the proposed instructions containing codes with a request to read the images; neither code was present in the member launch prompt. Actual member `Read` tool calls opened both absolute attachment paths; its message reported “BLUE-PELICAN-42 (1-blue-pelican.png)” and “ORANGE-OTTER-73 (2-orange-otter.png)”. |
| Store | Pass | Team record had name, MIME, path and byte count for each image; checked first image base64 was absent from the store JSON. |
| Permanent deletion | Pass | Complete and close the real-provider test team. Its disposable worktree had an unmerged commit; fast-forwarded only the disposable fixture repository, cleaned the now-safe worktree, and deleted the record. The attachment directory existed before deletion and was absent afterward. |
| Account email | Pass | Visually inspected all four screenshots: no account email visible. The review capture masks the bottom-left usage widget. A recursive email-pattern search of the evidence directory returned no match. |

The earlier attachment-button 4/5 observation was reported to the lead; the fixed build passed the pre-registered recheck above. The real-provider run retained the actual user HOME while using a temporary PASEO_HOME and an unused loopback port. The existing provider definition and login location were referenced; no credential files were copied and the actual Paseo config was not changed. The real Claude profile may retain this test conversation. All test agents were archived, the isolated daemon stopped, and its temporary home removed. An earlier attempt with a temporary HOME failed login and its planner was cancelled and archived.

The desktop screenshot includes the filled goal; the desktop, mobile and limit screenshots use the fixed contain thumbnails and show the entire image text. review.png shows the earlier actual proposal and persisted image list. To limit cost and prevent answer leakage during member verification, the lead and sole member were switched to Haiku 4.5 and their instructions were edited to ask only for image reading. The actual planner initially proposed a more expensive lead and included the two codes in its proposal; those code-bearing instructions were removed before launching the member.

## Follow-up: large images are scaled down (lead, `97e2b5b`)

Isolated `--hold-ui` daemon on `97e2b5b`, playwright-core with installed Chrome, Korean locale.

| Check | Result | Evidence / procedure |
| --- | --- | --- |
| Paste into the goal field | Pass | Real PNG on the clipboard, Cmd+V in the goal field: the image is attached and the goal text is unchanged. With "Attach images" focused it is attached too; a text paste goes into the goal. With nothing focused, a paste is not taken (paste is handled inside the attachment area only). |
| Large image picked | Pass | Two 5120×2880 PNGs (31.7 MB, and 25.4 MB with transparency) picked through the file chooser: added as `big-screen.webp` 503 KB and `big-alpha.webp` 475 KB, each with the notice "…png은(는) 커서 줄여서 넣었어요." (`shrink-desktop.png`). |
| Large image pasted | Pass | The same 31.7 MB PNG pasted from the clipboard: added as `image.webp` 503 KB. |
| Mobile 375 | Pass | Three tiles wrap; `scrollWidth` 375 (`shrink-mobile.png`). |

