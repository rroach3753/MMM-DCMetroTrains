# Changelog

All notable changes to this project are documented in this file.

The format is based on Keep a Changelog.

## [Unreleased]

## [5.0.0] - 2026-11-30

### Breaking Changes

- When `showFirstLastTrains` is enabled, scheduled departures are now shown per
  configured station code, line, and direction instead of combining linked
  platforms. Configure each linked station code separately to see all platforms.
- Global and station-level line filters now apply to first/last schedules.

### Changed

- Calculate scheduled first and last departures using WMATA's rail GTFS feed,
  including service-date exceptions and after-midnight departures. The existing
  WMATA API key needs GTFS access, and `npm install` is required after updating.
- Destination filters do not affect scheduled departures. A direction's last
  train may not reach its displayed terminal.

## [4.1.0] - 2026-11-30

### Added

- Optional station-wide scheduled first and last departures, including linked
  platforms and overnight service. Enable with `showFirstLastTrains: true`
  globally or per station; it is disabled by default.
- Schedule caching and separate partial, stale, and unavailable indicators.
  Times are scheduled, not live, and the last departure may not serve every
  destination.

## [4.0.0] - 2026-10-18

### Breaking Changes

- Require `WMATA_API_KEY` in the MagicMirror process environment. Remove `apiKey`
  from renderer configuration and restart MagicMirror after updating its
  service/PM2 environment; renderer API keys are ignored.
- Limit MetroBus configuration to 20 valid, non-empty stops.

### Changed

- Enable recommended ESLint checks with separate browser and Node.js environments
  and add lint/test CI on Node.js 20, 22, and 24.
- Remove unused backend grouping helpers and obsolete weather/first-last-train
  styles. Rename the prediction refresh routine, retaining its legacy alias.
- Add frontend arrival-rendering regression coverage.
- Updated README configuration examples to be directly pasteable into the MagicMirror modules array.
- Updated ESLint to 10.10.0.

### Fixed

- Ignored the runtime snapshot cache so module updaters do not treat generated data as a local source change.
- Harden refresh lifecycle and concurrency and bound timer delays.

### Security

- Updated the `brace-expansion` override to 5.0.9 to address a denial-of-service vulnerability.
- Updated the `smol-toml` override to 1.8.0 to address a development-tool denial-of-service vulnerability.
- Required the server-only `WMATA_API_KEY` environment variable and removed the renderer API-key fallback and socket exposure.
- Reject malformed socket configuration without replacing an active valid
  configuration and bound MetroBus request concurrency.

## [3.0.1] - 2026-07-14

### Fixed

- Flattened CARS column row-separator rendering by adjusting car badge vertical sizing, eliminating the curved/uneven underline artifact in compact/grouped tables.

## [3.0.0] - 2026-05-22

### Upgrade Notes

- This release formalizes breaking configuration removals introduced during the late 1.x cleanup cycle.
- Remove deprecated weather options from existing configs: `showWeather`, `weatherLatitude`, `weatherLongitude`.
- Remove deprecated first/last-train options from existing configs: `showFirstLastTrains`, `firstLastTrainMode`.
- No direct replacement settings are required for those removed options.

### Added

- Added a lightweight Node test harness (`npm test`) with baseline fixture validation for WMATA stations, predictions, incidents, and MetroBus payload shapes.
- Added fixture files under `tests/fixtures` to support repeatable regression checks.
- Added targeted helper regression coverage for shared-cache pruning and persisted snapshot timestamp restoration.
- Added profile-based display controls (`activeProfile`, `profiles`, `profileSchedule`) with automatic workday/weekend/event profile resolution in frontend rendering.
- Added summary planning chips for crowding signal and departure guidance (`walkBufferMinutes`, `leaveNowWindowMinutes`).
- Added MetroBus parity upgrades: route badges, stop-level incident overlays, and optional stop rotation (`metroBusRotateStops`, `metroBusStopRotationInterval`).
- Added a troubleshooting matrix to README for common runtime and API-state symptoms.

### Changed

- Reworked retry behavior from fixed-delay retries to capped exponential backoff using `retryDelay` as the base delay.
- Added degraded-mode state tracking and metadata flow from `node_helper` to frontend socket payloads.
- Optimized summary ticker updates to refresh live countdown/freshness text nodes without forcing a full module DOM redraw every second.
- Updated README option constraints and testing instructions to match runtime behavior.
- Added helper-side shared request cache with endpoint-aware TTLs (`enableSharedApiCache`) to reduce duplicate WMATA requests.
- Improved incident ranking by scoring configured-line overlap and configured-station text matches (`impactLabel` / `impactScore`).
- Added optional terminal-style direction labeling (`directionMode: "terminal"`).

### Removed

- Removed the optional weather feature from both frontend rendering and backend fetch logic.
- Removed weather-related configuration options (`showWeather`, `weatherLatitude`, `weatherLongitude`) and corresponding README documentation.

### Security

- Added instance-scoped socket payload handling (`instanceId`) to reduce cross-instance data bleed in multi-instance MagicMirror deployments.

### Fixed

- Added explicit WMATA request timeout handling in the shared JSON helper to avoid indefinite hangs on stalled upstream calls.
- Expanded startup validation to cover additional numeric bounds (`stationRotationInterval`, `staleAfterSeconds`, `summaryCount`, `maxIncidentRows`, `incidentScrollSpeed`, `incidentScrollSpeedMin`, `fontScale`, `commuteMaxRows`, `animationSpeed`, `updateJitterMs`, `metroBusStopRotationInterval`, `walkBufferMinutes`, and `leaveNowWindowMinutes`) plus mode checks for `directionMode`.
- Prevented transient API failures from blanking the module when previous data is available by preserving and rendering last-known-good in-memory data while retries are in progress.
- Added persistent snapshot fallback on disk (`.cache/dcmetro-last-good.json`) to restore last-known-good data across helper restarts during upstream outages.

## [1.0.8] - 2026-05-08

### Fixed

- Enforced startup config validation before initialization and surfaced clear runtime error messaging for invalid configuration.
- Hardened incident/condition processing with additional null-safe guards (`incidents`, `predictions`, and `lineCodes`).
- Corrected incident filtering logic in the browser module to avoid reassignment of immutable locals.
- Removed duplicate/dead helper definitions and streamlined retry timer helper ownership.
- Added explicit `node_helper` stop lifecycle cleanup for timers/retry handles to align with MagicMirror module lifecycle expectations.
- Enforced and documented minimum bounds for `incidentsRefreshInterval` and `retryDelay` to prevent runaway scheduling.

### Changed

- **Optimization Release (Passes 1-18)**: Comprehensive multi-pass code optimization and consolidation:
  - **Pass 1-4**: Safety fixes and dead code removal, removed unused error handlers and payload cleanup.
  - **Pass 5-7**: Advanced caching patterns, filter efficiency improvements, and array operation optimizations.
  - **Pass 8-9**: Introduced helper function infrastructure with 30+ reusable utility functions.
  - **Pass 10**: Removed first and last train of the day display feature (`showFirstLastTrains`, `firstLastTrainMode` config options) and related WMATA station service time caching.
  - **Pass 11-12**: High-impact pattern consolidation across prediction filtering, status classification, and incident grouping.
  - **Pass 13**: Free function extraction and comprehensive deduplication of utility methods.
  - **Pass 14**: Unified all configuration access methods via centralized `getConfigString`, `getConfigNumber`, `getConfigBool`, and `getConfigValue` helpers.
  - **Pass 15**: Applied isEmpty/isNotEmpty helpers to array checks, consolidated NA_LINE constant usage, cached freshness state via `extractFreshness` method, and added element creation helpers (makeDiv, makeSpan, makeEl).
  - **Pass 16**: Introduced CSS class building helpers (getStaleClass, getStatusClassName, getClassForSeverity, getRowAlertClass) to eliminate repeated template literal patterns; standardized all array safeguards with ensureArray; consolidated data fetch filtering with filterPredictionsByLineAndDest helper.
  - **Pass 17**: Extracted table cell rendering helpers (buildEtaCell, buildCarsCell, buildStatusCell, buildDirectionCell, buildDestinationCell, buildTableCell); consolidated forecast chip rendering with buildForecastChip; refactored incident rendering for consistency with helper naming; extracted status threshold helper (getStatusThresholds) in node_helper to eliminate threshold extraction duplication.
  - **Pass 18**: Introduced array limiting helper (limitArray) for consistent slice(0, Math.max(1, limit)) patterns; added scroll duration helper (getScrollDuration) for CSS duration formatting; refactored buildAlertBanner, buildForecastSummary, buildArrivals, and buildIncidents to use new helpers; consolidated MetroBus stop prediction limiting in node_helper.
- **Code Quality**: Comprehensive refactoring focused on DRY principles, maintainability, and consistency across codebase. 44+ helper functions enable easy pattern updates, reduce cognitive load for maintenance, and facilitate testing of individual concerns.
- **Performance**: Improved caching patterns, unified API call scheduling with jitter, and optimized array/object iteration patterns throughout the codebase.
- **Architecture**: Enhanced helper infrastructure with comprehensive abstraction covering array operations, CSS class building, config access, data filtering, element creation patterns, table cell rendering, forecast display, status classification, and scroll duration formatting.
- README now matches runtime behavior for validation constraints and includes `incidentScrollSpeedMin` in examples/options.

## [1.0.7] - 2026-04-28

### Removed

- Removed track column and `showTrack` configuration option. WMATA prediction API does not expose track information.

## [1.0.6] - 2026-04-28

### Changed

- Cleanup release to align the module and release notes with the current 1.0.6 codebase.

## [1.0.5] - 2026-04-25

### Fixed

- Resolved MagicMirror lint issues by removing a duplicate `socketNotificationReceived` key and clearing unused catch variables.

### Changed

- Updated ESLint config to use `defineConfig` and aligned package metadata (`type`, `author`, and lint script style) with repository checks.

## [1.0.4] - 2026-04-24

### Changed

- Bumped the development dependency on ESLint to 10.2.1 and refreshed the lockfile.

## [Pre-Release] - 2026-04-18 to 2026-04-20

### Day 1 AM - Initial Build and Core Feature Foundation

- Started from a clean module request and scaffolded the full MagicMirror module structure:
  frontend module, node helper, stylesheet, README, package metadata, and ignore file.
- Implemented core WMATA rail functionality:
  station-based predictions, line/destination filtering, grouped display, sorting, status tags, and refresh scheduling.
- Expanded README to document all configuration options with required/optional status and defaults.

### Day 1 Midday - Advanced UX and Config Expansion

- Added advanced display and commute features in iterative passes:
  next-train summary strip, quiet hours, commute compact logic, stale/freshness indicators, debug overlay, custom line order, fallback messaging, update jitter, and styling controls.
- Added incident enhancements:
  severity classification/filtering, custom alert keyword matching, incident row caps, and optional ticker-style scroll mode.
- Added car visualization enhancements:
  multiple car color modes, WMATA-oriented badge styling, and later compatibility behavior for users preferring the previous highlight style.

### Day 2 (PM) - UI Toggles, Integrations, and Stabilization

- Added key visual toggles after user testing feedback:
  `showFreshnessChip`, `showBorders`, and `showBackground`.
- Refined borderless/backgroundless behavior with stronger CSS and runtime class handling to ensure truly chrome-free rendering.
- Added optional weather support (Open-Meteo) integrated into conditions/summary output.
- Added optional MetroBus support end-to-end (disabled by default):
  helper-side prediction fetch, stop-level route filters, per-stop row limits, section rendering, and full documentation.
- Added incident advisory date-range display support when WMATA provides date fields.
- Repeatedly validated JS/CSS/README diagnostics after each major patch.
- Fixed a major data-shape/rendering regression that caused `UNDEFINED` output by repairing malformed helper/render flow.
- Corrected WMATA car color mapping for 6-car trains to use the medium amber/yellow band.
- Confirmed user-reported UI issues were resolved through iterative test/fix cycles before tagging the release.

## [1.0.1] - 2026-04-21

### Changed

- Improved README structure and clarity for installation and configuration.
- Added MMPM installation instructions.
- Expanded screenshot/documentation coverage for easier setup and verification.

## [1.0.0] - 2026-04-20

### Added

- Initial public release of MMM-DCMetroTrains.
- Live WMATA rail predictions for one or more configured stations.
- Multi-station rotation support.
- Per-station overrides via object entries in `stationCodes` (name, filters, row caps, grouping, compact mode, incident visibility, alerts, priority).
- Line filtering, destination filtering, custom line order, and grouped-by-line display.
- Next-train summary strip and conditions row.
- Incident panel with severity classification/filtering, row caps, and optional ticker-style scroll mode.
- Freshness indicators and relative last-updated status.
- Quiet-hours and commute-aware compact behavior.
- Optional weather summary integration.
- Optional MetroBus section with per-stop route filters and row limits (disabled by default).
- Incident advisory date-range chip support when date fields are available from WMATA.
- Extensive display toggles for columns, chips, headers, and module chrome.
- Border/background controls (`showBorders`, `showBackground`) and freshness chip control (`showFreshnessChip`).
- Car badge modes and compatibility toggle (`carsColorMode`, `showCarHighlights`).
- Advanced configuration guide and full option reference in README.

### Fixed

- Corrected a rendering/data-flow issue that could display `UNDEFINED` instead of arrival data.
- Hardened borderless/backgroundless rendering behavior for true chrome-free layouts.
- Updated WMATA car color mapping so 6-car trains use the appropriate medium (amber/yellow) color band.
