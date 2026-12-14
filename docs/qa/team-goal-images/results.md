# Team goal images: isolated verification

Tested integration commit `2d73797`, isolated loopback daemon and synthetic ACP providers, Chrome through playwright-core, Korean locale. Screenshots show synthetic data; the fixture provider is deterministic and does not interpret images.

| Check | Result | Evidence / procedure |
| --- | --- | --- |
| Desktop and mobile | Pass | Attach two PNGs; 1440×1000 and 375×1000 captures. |
| Size limit | Pass | Select a 6 MiB PNG; 5 MB limit notice appears, existing two images remain. |
| Saved list | Pass | Reopen the draft after the planner stops: both saved filenames and sizes appear. Screenshot depicts the no-proposal state of the synthetic planner. |
| Attach keyboard | Fail | Five fresh pages, wait for attachment button, navigate with Tab until it is the active element, press Enter and wait 3 seconds for `filechooser`. Four of five succeeded; fourth had focus but no event. Mouse retry on that occurrence was not tested. |
| Remove keyboard | Pass | Navigate by Tab to each remove button; Enter removes the first image and Space removes the second. |
| Planner image understanding | Not verified | Created a team with PNGs reading BLUE-PELICAN-42 and ORANGE-OTTER-73. The isolated fixture is not a vision model and did not produce an image-aware proposal; real provider was not configured in this isolated home. |
| Planner prompt | Pass | Saved planner launch prompt says “The attached images are part of the goal. Open each image directly using its absolute path.” and contains both paths. |
| Lead and member paths | Pass | Manually supplied a fixture composition, approved it, and requested a fixture reviewer; both launch prompts contained both absolute paths. Member excerpt: “The attached images are part of the goal. Open each image directly using its absolute path.” followed by `1-blue-pelican.png` and `2-orange-otter.png` in the isolated team folder. |
| Member image understanding | Not verified | Fixture agent does not open or interpret images. No actual provider result is claimed. |
| Store | Pass | Team record had name, MIME, path and byte count for each image; checked first image base64 was absent from the store JSON. |
| Permanent deletion | Pass | Complete and close the fixture team, inspect and clean its safe primary worktree, then delete the record. The attachment directory existed before deletion and was absent afterward. |
| Account email | Pass | Visual inspection of all four screenshots found no usage widget or account email. Fixture home has no real provider account. |

The attachment-button failure was reported to the lead for repair. No production daemon, team record, or real provider credentials were used.
