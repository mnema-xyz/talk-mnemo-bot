# Changelog

All notable changes to Mnemo. Versions follow
[Semantic Versioning](https://semver.org); from 0.1.2 on, this file is
written by release-please from the commit titles. Container images:
`ghcr.io/mnema-xyz/mnemo`.

Mnemo is licensed under the MIT License from the release after 0.1.3. Earlier
releases (up to and including 0.1.3) stay AGPL-3.0-only.

## [0.1.30](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.29...v0.1.30) (2026-12-25)


### Bug Fixes

* answer a deleted question no more and an edited one in its new words ([#92](https://github.com/mnema-xyz/talk-mnemo-bot/issues/92)) ([bafb955](https://github.com/mnema-xyz/talk-mnemo-bot/commit/bafb955c2cfd75a1907d2a6b31448e01bf9cfe8e))

## [0.1.29](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.28...v0.1.29) (2026-12-23)


### Bug Fixes

* **privacy:** keep follow-ups private and forget deleted messages ([#89](https://github.com/mnema-xyz/talk-mnemo-bot/issues/89)) ([3d9151d](https://github.com/mnema-xyz/talk-mnemo-bot/commit/3d9151d6dea7204ca250c31624151c66d98094c0))

## [0.1.28](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.27...v0.1.28) (2026-12-23)


### Bug Fixes

* **attachments:** read only PNG, JPEG, WebP and GIF, one image at a time ([#87](https://github.com/mnema-xyz/talk-mnemo-bot/issues/87)) ([e0bb9bc](https://github.com/mnema-xyz/talk-mnemo-bot/commit/e0bb9bcb8ba9376b30ea1276dd150da2f1874317))

## [0.1.27](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.26...v0.1.27) (2026-12-22)


### Bug Fixes

* **deps:** bump the npm group across 1 directory with 5 updates ([#79](https://github.com/mnema-xyz/talk-mnemo-bot/issues/79)) ([93c3d7f](https://github.com/mnema-xyz/talk-mnemo-bot/commit/93c3d7f2464723a9c989dc579df9989f52450f7d))
* **deps:** use @mnema-xyz/bot-sdk 3.6.5; failed provider calls book nothing for 4xx except 408 and for 500, 502, 503, 529, the worst case for 408, 504, 522, 524 and timeouts ([#86](https://github.com/mnema-xyz/talk-mnemo-bot/issues/86)) ([0d9dcf3](https://github.com/mnema-xyz/talk-mnemo-bot/commit/0d9dcf331627c8d68a7d72dbcfd609c38b373cb6))
* HTTP errors book no budget, drain on shutdown, keep the answer on a failed regenerate (SS-10, SS-11, SS-12) ([#81](https://github.com/mnema-xyz/talk-mnemo-bot/issues/81)) ([2c5ce2a](https://github.com/mnema-xyz/talk-mnemo-bot/commit/2c5ce2a49d0a1a717c1479d18f87b3d06b7f5025))
* **tools:** tool and attachment edge cases (SM2-01..10) and no emoji split by a hard cut (CL-02) ([#85](https://github.com/mnema-xyz/talk-mnemo-bot/issues/85)) ([14f7ef8](https://github.com/mnema-xyz/talk-mnemo-bot/commit/14f7ef8256dd8ad3edee88f7fabef875fda2873c))

## [0.1.26](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.25...v0.1.26) (2026-12-22)


### Bug Fixes

* **engine:** make splitMessage always terminate on a fence followed by a long token ([#80](https://github.com/mnema-xyz/talk-mnemo-bot/issues/80)) ([240348d](https://github.com/mnema-xyz/talk-mnemo-bot/commit/240348de93b82ac15a23cb44a303bd5145290362))

## [0.1.25](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.24...v0.1.25) (2026-12-18)


### Bug Fixes

* **deps:** ship @mnema-xyz/bot-sdk 3.6.3 and release SDK bumps ([#77](https://github.com/mnema-xyz/talk-mnemo-bot/issues/77)) ([4143be4](https://github.com/mnema-xyz/talk-mnemo-bot/commit/4143be407156afd2c78b047fb1888e7d1aaeb96b))

## [0.1.24](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.23...v0.1.24) (2026-12-18)


### Bug Fixes

* **engine:** charge worst case when usage is missing and size PDFs for the budget (R10-13, R10-14) ([#73](https://github.com/mnema-xyz/talk-mnemo-bot/issues/73)) ([847c7f4](https://github.com/mnema-xyz/talk-mnemo-bot/commit/847c7f432333aaf1ec2ff89882a6e46c08e955f2))

## [0.1.23](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.22...v0.1.23) (2026-12-18)


### Bug Fixes

* **release:** run dependency code outside the signing job (R9-12) ([#71](https://github.com/mnema-xyz/talk-mnemo-bot/issues/71)) ([75024ca](https://github.com/mnema-xyz/talk-mnemo-bot/commit/75024cab4ed4b668233db5a11fd9b599d707b8c6))

## [0.1.22](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.21...v0.1.22) (2026-12-18)


### Documentation

* **compose:** document running Mnemo under a dedicated uid (R3-01) ([#68](https://github.com/mnema-xyz/talk-mnemo-bot/issues/68)) ([1a652c6](https://github.com/mnema-xyz/talk-mnemo-bot/commit/1a652c6421d88e4b782ef598c5cf2d645f60a65d))
* stop recommending uid 10001 (Mnema Talk's uid) for Mnemo (R4-13) ([#70](https://github.com/mnema-xyz/talk-mnemo-bot/issues/70)) ([0c291fb](https://github.com/mnema-xyz/talk-mnemo-bot/commit/0c291fb5cc2b684702fdd0d7099bf9b7f8cabe62))

## [0.1.21](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.20...v0.1.21) (2026-12-17)


### Bug Fixes

* **attachments:** bound PDF text extraction in time and stream count (R2-05) ([#66](https://github.com/mnema-xyz/talk-mnemo-bot/issues/66)) ([c601bd6](https://github.com/mnema-xyz/talk-mnemo-bot/commit/c601bd6524d7c854484e7c0e38e11be636df321d))

## [0.1.20](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.19...v0.1.20) (2026-12-17)


### Bug Fixes

* **sdk:** bump bot-sdk to 3.6.0 and pass allowInsecure for private http; parse scheme case-insensitively (L22, L23, NL1) ([#64](https://github.com/mnema-xyz/talk-mnemo-bot/issues/64)) ([7db694f](https://github.com/mnema-xyz/talk-mnemo-bot/commit/7db694f748aa33754ac6ba55cebafb14dddc70e6))

## [0.1.19](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.18...v0.1.19) (2026-12-17)


### Bug Fixes

* **config:** allow http:// to private-network Talk servers without the opt-in ([#62](https://github.com/mnema-xyz/talk-mnemo-bot/issues/62)) ([facbf8e](https://github.com/mnema-xyz/talk-mnemo-bot/commit/facbf8eff90c01656860426bd982ca909f9b20fd))

## [0.1.18](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.17...v0.1.18) (2026-12-17)


### Bug Fixes

* security audit remediation (L23, L25, L26, NL54) ([#59](https://github.com/mnema-xyz/talk-mnemo-bot/issues/59)) ([df1702d](https://github.com/mnema-xyz/talk-mnemo-bot/commit/df1702d9d9866d62d45c5dbaf0c6c3e9eae5682d))

## [0.1.17](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.16...v0.1.17) (2026-12-14)


### Documentation

* Mnema Talk has no AI features apart from noise suppression in calls ([#54](https://github.com/mnema-xyz/talk-mnemo-bot/issues/54)) ([991308f](https://github.com/mnema-xyz/talk-mnemo-bot/commit/991308f2a56d50292c02f8575beaeaae29599f15))
* point changelog links at mnema-xyz/talk-mnemo-bot, the repository's current name ([#53](https://github.com/mnema-xyz/talk-mnemo-bot/issues/53)) ([ce05907](https://github.com/mnema-xyz/talk-mnemo-bot/commit/ce05907c05353f0bf56021e2840b23dad810bed8))

## [0.1.16](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.15...v0.1.16) (2026-12-02)


### Bug Fixes

* **deps:** bump cross-spawn to resolve npm audit advisory ([#48](https://github.com/mnema-xyz/talk-mnemo-bot/issues/48)) ([8364e3f](https://github.com/mnema-xyz/talk-mnemo-bot/commit/8364e3f33e7d3afeeaa806bd91456e302cb30173))

## [0.1.15](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.14...v0.1.15) (2026-11-22)


### Documentation

* correct stale and wrong claims found in the docs audit ([#42](https://github.com/mnema-xyz/talk-mnemo-bot/issues/42)) ([d7758ca](https://github.com/mnema-xyz/talk-mnemo-bot/commit/d7758cae29d684a3db167d75d3e360a9a178233f))
* install on Unraid ([#40](https://github.com/mnema-xyz/talk-mnemo-bot/issues/40)) ([acc0c71](https://github.com/mnema-xyz/talk-mnemo-bot/commit/acc0c719080f3348e0f87d9ecdd3f44bac70fac0))

## [0.1.14](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.13...v0.1.14) (2026-11-19)


### Features

* **bot:** the consent prompt names the file and its owner, and says when it expired ([#37](https://github.com/mnema-xyz/talk-mnemo-bot/issues/37)) ([c0f1baf](https://github.com/mnema-xyz/talk-mnemo-bot/commit/c0f1baf45d3b31f9c1189049886966fe03464014))


### Bug Fixes

* **bot:** bound attachment reading and keep files out of thread memory ([#39](https://github.com/mnema-xyz/talk-mnemo-bot/issues/39)) ([740bce6](https://github.com/mnema-xyz/talk-mnemo-bot/commit/740bce665c23e542dae1925093d66859b6e99779))

## [0.1.13](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.12...v0.1.13) (2026-11-19)


### Bug Fixes

* **bot:** name the configured attachment limit in the refusals ([#33](https://github.com/mnema-xyz/talk-mnemo-bot/issues/33)) ([eeac947](https://github.com/mnema-xyz/talk-mnemo-bot/commit/eeac94770477fcb6cec0f8378a49c45c7ef56e41))


### Code Refactoring

* enforce the code limits and split the bot ([#31](https://github.com/mnema-xyz/talk-mnemo-bot/issues/31)) ([7cfafd7](https://github.com/mnema-xyz/talk-mnemo-bot/commit/7cfafd7ef936bc98901b0751adf15060cbbe0354))

## [0.1.12](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.11...v0.1.12) (2026-11-19)


### Bug Fixes

* **bot:** admit attachment questions against the rate limits and budget ([#29](https://github.com/mnema-xyz/talk-mnemo-bot/issues/29)) ([695841a](https://github.com/mnema-xyz/talk-mnemo-bot/commit/695841a275acc8e92c48edca47c85315ae3f5a5d))

## [0.1.11](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.10...v0.1.11) (2026-11-17)


### Bug Fixes

* **security:** sanitize html tags repeatedly and check exact hostname in test ([#27](https://github.com/mnema-xyz/talk-mnemo-bot/issues/27)) ([a30d547](https://github.com/mnema-xyz/talk-mnemo-bot/commit/a30d547da43d45321161e751dee2692a476d9e8e))

## [0.1.10](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.9...v0.1.10) (2026-11-15)


### Documentation

* headless setup through POST /api/admin/bots/install ([#11](https://github.com/mnema-xyz/talk-mnemo-bot/issues/11)) ([cd5d575](https://github.com/mnema-xyz/talk-mnemo-bot/commit/cd5d57552572807cff5fc586cb74c8a69a63bb52))

## [0.1.9](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.8...v0.1.9) (2026-11-15)


### Features

* optional admin user ids with command and interaction permissions ([#24](https://github.com/mnema-xyz/talk-mnemo-bot/issues/24)) ([cca378f](https://github.com/mnema-xyz/talk-mnemo-bot/commit/cca378f9aa88386b4575931509fa6e32af3915a5))

## [0.1.8](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.7...v0.1.8) (2026-11-15)


### Features

* read image and file attachments with consent prompt ([#22](https://github.com/mnema-xyz/talk-mnemo-bot/issues/22)) ([8044cff](https://github.com/mnema-xyz/talk-mnemo-bot/commit/8044cff070491675bc882613ffa2598af6d9146a))

## [0.1.7](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.6...v0.1.7) (2026-11-13)


### Bug Fixes

* the repository is now mnema-xyz/talk-mnemo-bot ([#20](https://github.com/mnema-xyz/talk-mnemo-bot/issues/20)) ([d25aa84](https://github.com/mnema-xyz/talk-mnemo-bot/commit/d25aa84ef3422fbe1a31433a33bd6cefd1c1aeb6))

## [0.1.6](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.5...v0.1.6) (2026-11-13)


### Bug Fixes

* take the SDK 3.1.3 (MIT), and say which name an admin's regeneration sends ([#18](https://github.com/mnema-xyz/talk-mnemo-bot/issues/18)) ([96100ef](https://github.com/mnema-xyz/talk-mnemo-bot/commit/96100ef91e67a84f812ca2522b5fbe3d1ca793aa))

## [0.1.5](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.4...v0.1.5) (2026-11-13)


### Features

* Mnemo's answer details are for admins only, and Regenerate is limited ([#16](https://github.com/mnema-xyz/talk-mnemo-bot/issues/16)) ([6e664f4](https://github.com/mnema-xyz/talk-mnemo-bot/commit/6e664f468eaa4f2f964918c13a3a41d13d93ce90))

## [0.1.4](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.3...v0.1.4) (2026-11-13)


### Bug Fixes

* relicense Mnemo under MIT ([#9](https://github.com/mnema-xyz/talk-mnemo-bot/issues/9)) ([0971d63](https://github.com/mnema-xyz/talk-mnemo-bot/commit/0971d637eb31032f87ff180425a6af14552db40e))
* the release verifies the image signature right after signing it ([#14](https://github.com/mnema-xyz/talk-mnemo-bot/issues/14)) ([6d0d680](https://github.com/mnema-xyz/talk-mnemo-bot/commit/6d0d6802a6257accab6e349aaf47bee7061c09c2))

## [0.1.3](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.2...v0.1.3) (2026-11-13)


### Bug Fixes

* sign the published image with cosign (keyless) and document how to verify it ([#10](https://github.com/mnema-xyz/talk-mnemo-bot/issues/10)) ([53b7b21](https://github.com/mnema-xyz/talk-mnemo-bot/commit/53b7b21c05f9f9ae8441b5dc900360d15dc2ac95))

## [0.1.2](https://github.com/mnema-xyz/talk-mnemo-bot/compare/v0.1.1...v0.1.2) (2026-11-13)


### Features

* publish the Mnemo image to GHCR, with release automation and a Dockerfile check ([#7](https://github.com/mnema-xyz/talk-mnemo-bot/issues/7)) ([8546187](https://github.com/mnema-xyz/talk-mnemo-bot/commit/8546187fae63e78ccfa57d8e9aef51b6972f60a8))


### Documentation

* explain prompt caching, its settings and how to check it ([#6](https://github.com/mnema-xyz/talk-mnemo-bot/issues/6)) ([b494002](https://github.com/mnema-xyz/talk-mnemo-bot/commit/b49400236fd3fa756a4d503133d001a401d27f27))

## [0.1.1] - 2026-11-13

### Changed

- Cheaper answers on Anthropic: Mnemo now uses prompt caching, so the tool
  descriptions and the system prompt, which every call repeats, are billed
  at a tenth of the input price after the first call within 5 minutes. It
  is on by default and needs no setting. Answers are unchanged.
- To make that possible the system prompt no longer contains the time or the
  asker's name; both arrive as a short note in front of the question. If you
  use a custom persona (`MNEMO_SYSTEM_PROMPT`), keep it free of dates and
  IDs, or it cannot be cached.
- The daily cost budget (`MNEMO_DAILY_COST_BUDGET_USD`) now prices cached
  tokens correctly: reads at 0.1 times and writes at 1.25 times the input
  price. The token budget still counts every token. Today's usage is kept
  across the update.
- With `MNEMO_LOG_LEVEL=debug`, each Anthropic call logs `anthropic_cache`
  with how many tokens were read from and written to the cache, so you can
  check that caching works.
- The OpenAI providers behave as before.

## [0.1.0] - 2026-11-13

First release. Requires Mnema Talk 3.1.0 or newer and takes the SDK from
that release.

### Added

- Mnemo answers mentions in a thread under the question, keeps the
  thread's context (bounded), and answers `/ask`, publicly or privately.
- Buttons under answers: Regenerate (for the asker), Details (tools,
  model, tokens, what was sent) and Follow up (a modal, under `/ask`
  answers).
- Providers: Anthropic (default `claude-haiku-5-5`), OpenAI, and any
  OpenAI-compatible server (Ollama, OpenRouter, LM Studio, vLLM), plus a
  fake provider for dry runs and tests.
- Tools: weather and forecast (Open-Meteo), calculator (own parser, no
  `eval`), date and time with time zones, unit conversion, Wikipedia, and
  optional web search (Brave or Tavily).
- Guards: per-member and per-channel rate limits, a daily token or cost
  budget that survives restarts, tool-call and model-call limits, timeouts.
- Configuration from environment variables and an optional JSON file with a
  schema, checked at start; secrets only from the environment or `*_FILE`.
- Manifest with avatar, add link script, Dockerfile (non-root, pinned base
  image), Compose example, health endpoint, JSON logs, graceful shutdown.
- The `openai` provider uses OpenAI's Responses API (nothing stored between
  calls); OpenAI-compatible servers use Chat Completions.
- A hard daily budget: every model call reserves its worst case and settles
  it with the reported usage; failed calls count at their worst case.
- Rate-limit refusals once per member and window for mentions, and privately
  for `/ask` and the buttons.
- A fatal gateway close ends Mnemo with exit code 1, so Docker restarts it.
- Mnemo follows only the threads it starts.
- No answer notifies anyone (`allowed_mentions` with an empty `parse` list).
- An integration test against a real Mnema Talk, and a release check for tags.

[0.1.1]: https://github.com/mnema-xyz/talk-mnemo-bot/releases/tag/v0.1.1
[0.1.0]: https://github.com/mnema-xyz/talk-mnemo-bot/releases/tag/v0.1.0
