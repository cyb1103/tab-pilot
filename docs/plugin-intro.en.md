# LogicTab — Plugin Overview

LogicTab (Chinese name: 罗集) is a local tab manager for Firefox, Chrome, and Edge. Shared URL rules group and color tabs, mark pages, and rewrite titles. Settings stay on your device by default. You can manually sync them through your browser account.

## Features

- Auto-grouping: match URLs in rule order, set group names and colors. Automatic creation thresholds count only unpinned, ungrouped tabs in the same window whose first match is this rule; existing same-name groups accept tabs directly. Tabs moved by the extension expand their target group.
- Rule management: a visual two-column settings page with per-rule toggles, duplication, drag-and-drop priority, and rule drafts generated from groups in the current window.
- In-page markers: optional colored borders and group nameplates to distinguish development, test, and production environments, with built-in themes and multiple custom themes that can be copied, named, and saved.
- Title rewriting: generate a complete new title from the first matching rule, with combined title and URL captures, global-priority rules, quick renaming, saved title/URL test cases, and retries when titles or URLs change.
- Toolbar popup: show an action menu by default for regrouping, collapsing groups, finding duplicates, and renaming tabs, or run a configured action directly. Show its result for 3 seconds before fading and closing, and provide a settings shortcut.
- Groups first: enabled by default, move groups to the front and ungrouped tabs to the back while preserving membership and relative order. Defer ordering during manual naming to avoid interrupting it.
- Learn from manual grouping: ask to append an editable website pattern when a tab is moved into a group with an existing rule; unmanaged groups stay silent.
- Per-group strict mode: independently enable a rule to ungroup a tab when it navigates to an HTTP/HTTPS URL outside its current enabled rule.
- AI assistance: generate prompts for full configurations or title rules, use an AI of your choice, then import or merge the JSON. Configuration prompts can include saved settings and reference tabs; title-rule prompts offer a choice of tab scope. Prompts are editable, and the extension does not call AI services directly.
- Config portability: JSON export, full replacement import, or append-only import that keeps current global settings and resolves name/id conflicts.
- Chinese and English: settings and popup follow the browser language by default, with a manual override.

## Rules and settings

Each rule group can contain multiple URL patterns; any pattern can match, and the first enabled matching rule owns the page. Browser grouping, in-page markers, and group-level renaming are controlled separately. Markers and renaming still apply when browser grouping is off or the creation threshold is unmet. Shorthand such as localhost is expanded automatically. Duplicated and generated rules remain drafts until “Save & apply”; append import saves and applies after confirmation.

Global settings provide language, toolbar behavior, feature switches, color themes, and configuration management. Manual-group rule prompts and action results are enabled by default; groups-first ordering is on by default. Strict mode is controlled per rule in the Tab groups section and defaults to off. Each rule group can be disabled independently.

Automatic grouping preserves existing group membership so you can organize tabs manually. After changing or importing rules, use “Regroup tabs by rules” to move tabs between groups and remove unmatched pages from rule-specified groups; unmatched tabs in other manual groups remain unchanged. Built-in and custom color themes affect only page markers and settings previews, not native group colors.

## Permissions and privacy

HTTP/HTTPS content scripts provide page markers and title rewriting. Firefox users grant/revoke site access from settings; Chrome/Edge users manage it from the extension details page. The toolbar popup needs neither page injection nor system notifications. Firefox uses the menus permission for toolbar Options and tab-context renaming; Chrome/Edge use contextMenus for tab-context renaming in supported versions. Browser-internal pages and extension stores block page injection, so markers and title changes are unavailable there; HTTP/HTTPS store tabs can still be grouped by URL rules.

Automatically opening a popup after grouping requires Firefox 149+ / Chromium 127+. Older versions or failed attempts use a badge so users can click the icon to respond. Core features support Firefox 140+ / Chromium 116+.

LogicTab sends no data directly to external services and has no analytics or telemetry. Only after you confirm an upload can the browser sync saved settings, themes and rules. These can contain URLs, notes and test data. Windows, tab lists, workspace snapshots and pending confirmations are excluded. You can redact sensitive information before sharing prompts with an AI. Logs remain in memory and the console. See the [PRD](PRD.md) for current source features and browser validation. This overview does not indicate store release status.
