# Architecture

One Vue client and one Express process share TypeScript domain types. SQLite is the authority for every score, attempt, progress counter, session and game order. The frontend uses a small Vue reactive store rather than Pinia because only one team snapshot is shared. It does not perform grading or persist authoritative game data locally.

## Main files

| Location | Responsibility |
| --- | --- |
| `shared/domain.ts` | Public Team, QuestionProgress, GameState and TeamState types |
| `server/index.ts` | Environment configuration, question loading, server startup |
| `server/db.ts` | SQLite tables, transaction helper, API error |
| `server/competition.ts` | Shared start time, 60-minute duration and server-side play gate |
| `shared/scoring.ts` | Retry tiers used for UI previews and server-side awards |
| `src/competition.ts` | Shared server-synchronised countdown, independent of the device clock |
| `server/questions.ts` | Strict question schema, loading, private grading, public projection |
| `server/app.ts` | Authentication, team/admin API, atomic question actions, static hosting |
| `shared/territory.ts` | Land Grab: pure grid paper.io rules (spawn, step, trail, capture by flood fill, cut, income), used by the server and, to show moves at once, the client |
| `server/settings.ts` | Organiser settings (round length, freeze, skips, Land Grab values, booklet links): defaults, validation, saved JSON in `config` |
| `src/components/AdminSettings.vue` | The admin Settings form (saved only while waiting) |
| `server/game/territory.ts` | Game tables, lazy tick scoring, paid moves, history, recent capture/cut events and public projection |
| `src/i18n.ts` | English/Czech UI strings and browser-local language preference |
| `src/components/LanguageSwitcher.vue` | Compact shared language selector |
| `src/state.ts` | Shared snapshot and stale-poll protection |
| `src/views/ParticipantView.vue` | Header (team, timer, language, Research, leave), waiting/finished screens, polling |
| `src/views/QuestionsView.vue` | The play screen: a grid of the question pane (subject switching, answers, feedback, skips) and Land Grab, sized to fit one computer screen |
| `src/components/TerritoryGame.vue` | Land Grab, shown under the questions: the board with score, land, steps and leaderboard in a column beside it (laid out for computer screens only), clicks and arrow keys/WASD that extend the route, announcements, leaderboard |
| `src/board.ts` | Draws the board with PixiJS (WebGL, canvas fallback): solid land with a darker outline on sides facing another owner (your own team in full colour with a thicker edge, stronger trail and a white halo behind your head; rivals faded), trail ribbons drawn along each trail's recorded path (`paths`), so they join home only where they left it, one-cell square heads (mascot inside, name below) that glide and hop, captured cells popping in, particle bursts, screen shake, your planned route as dots, a highlight on the cell under the pointer, and zoom steps (redrawn at the new cell size so they stay sharp) with a camera that follows your head. Draws only; taps go back to the component |
| `server/game/standings.ts` | Lazy catch-up (due ticks and the five-minute snapshot, in order), live rankings and the persisted snapshot |
| `src/views/AdminView.vue` | Team management, progress table, reset confirmation |
| `questions/*.json` | Editable content; see `questions/README.md` |

## Database

Tables are created on startup with foreign keys and WAL enabled.

- **teams**: UUID, display name, age category, unique case-insensitive code, Research balance (may be negative), net question score including penalties, global skips used, identifying colour.
- **progress**: one row per team/subject, completed count and current-question failed-attempt count. Completed includes skipped questions. The count indexes the team's age-specific track.
- **sessions**: SHA-256 hash of a cryptographically random token, team ID (null for admin), role, seven-day expiry. Expired rows are cleaned during login.
- **territory_match**: at most one row: the tick reached and the board as JSON (seed, size, each cell's owner and trail, each trail's path in order from the land cell it left, each team's head, a respawn counter, and each team's planned route). Created when the match starts and replaced by a fresh board a third and two thirds of the way through.
- **territory_teams**: one row per team: `score`, a whole number of cells × ticks of land held. Points are worked out on read (`liveScores()`): `teams.earned` + cells × ticks × `tickSeconds` / 60 × `landPointsPerMinute`, rounded down.
- **territory_log**: the match history: every move (tick, team, direction, cells captured, teams cut). Captures and cuts also feed the in-game announcements.
- **config**: persistent start timestamp (`started_at`), last reset timestamp optional JSON `standings_snapshot`, and the saved organiser `settings` (JSON over the defaults in `server/settings.ts`). The end time is start + the round length from settings. Operational secrets remain in the environment.

Deleting teams cascades to progress, sessions and game scores; the deleted team's land, trail and head disappear, and a team added mid-match gets a home and the starting Research. Start creates a fresh board sized for the roster at that moment. Competition reset removes the match and its log, and clears scores. Admin reset preserves the roster and sessions and removes the start timestamp, returning teams to waiting. Opening the database gives existing teams progress rows for subjects added since they were created. The SQLite file, question files and environment configuration together define a deployment. No external database service or seed step is necessary.

## Sessions and boundaries

Team code login issues a random token in a persistent HttpOnly, SameSite=Strict cookie. Admin uses a separate cookie after checking the environment password. Session hashes are persisted so server restarts do not log devices out. Multiple logins for the same team create independent sessions. Logout revokes only the current browser session. Codes are visible only through the protected admin endpoint.

All mutations require a custom request header; CORS is not enabled, so cross-origin pages cannot submit these requests. Team login and admin login each allow 60 failed attempts per minute per IP (separate counters, so wrong team codes cannot lock out the admin); successful logins are not counted, so a class behind one school IP is never locked out. Request payloads use Zod validation; prepared statements handle SQL values. API responses use `Cache-Control: no-store`. Correct answers are projected out of all participant responses, and question files are not served as static assets. Do not mount the whole repository as a public static directory.

## API

All endpoints below are prefixed by `/api`. POST/PUT/DELETE requests send JSON and `X-Competition-Client: 1`. Errors have `{ "error": "message" }` with appropriate 400/401/403/404/409/429/500 status codes.

| Method and path | Description |
| --- | --- |
| `GET /health` | Startup/readiness check |
| `GET /competition` | Public status, server time, start/end timestamps, duration and booklet URLs |
| `POST /admin/start` | Atomically start a waiting competition; a second start returns 409 |
| `POST /team/login` | `{code}` → team snapshot + cookie |
| `POST /team/logout` | Revoke this device's session |
| `GET /team/state` | Team, all subject progress/current public questions, shared game and live/frozen standings |
| `POST /team/answer` | `{subject, questionId, answer}` → correctness, reward, fresh snapshot |
| `POST /team/skip` | `{subject, questionId}` → skip result and fresh snapshot |
| `POST /team/game/order` | `{to: {x, y}}` → extend the team's route to a cell, or `{stop: true}` → clear it (409 off the board, or across your own trail); fresh snapshot |
| `POST /admin/login` | `{password}` → admin cookie |
| `POST /admin/logout` | Revoke admin session |
| `GET /admin/teams` | Roster, codes, balances, net question scores, game score and land, progress |
| `GET /admin/history` | Game configuration, the board, and every move (JSON download) |
| `GET /admin/settings` | Current settings and the defaults |
| `PUT /admin/settings` | Full settings object → validated and saved; 409 unless the competition is waiting |
| `POST /admin/teams` | `{name, age, code?}` → generated team ID |
| `PUT /admin/teams/:id` | Update name/age/code; missing code generates a new one |
| `DELETE /admin/teams/:id` | Remove a team and related data |
| `POST /admin/reset` | `{confirmation:"RESET"}` → clear competition play state and return to waiting |

## Questions and language

Each subject JSON file contains all three ordered age tracks. English fields remain at the top of each question; a required `cs` object carries the Czech prompt and, for multiple choice, choices in the same order. Text questions define separate explicit `acceptedAnswers` arrays in each language. Numerical values/tolerances, IDs and rewards are shared. `server/questions.ts` validates the entire bank before startup and uses an explicit whitelist to expose only both languages' prompts and choices, plus ID/type/reward.

The browser chooses which public prompt/choices to display; it never grades answers. There is no language parameter on answer submissions: multiple choice sends a stable index, text is checked against both explicit accepted-answer lists, and numbers accept a decimal point or comma. Changing the language cannot create a new question or reset attempts. Case and whitespace are normalized; accents are preserved unless an explicit accentless variant is listed.

`src/i18n.ts` stores only a device's UI preference (`science-language`) in localStorage, updates the document language, and translates UI labels and routine errors. The language selector is shared by login, participant and admin headers. Answer drafts are keyed to question ID, so language switching retains selected choices and typed text. Teammates can independently select languages while sharing the same authoritative progress and scores. No translation service or extra package is required. See `questions/README.md` for the editable format.

## Concurrency and synchronisation

The server uses short synchronous `BEGIN IMMEDIATE` SQLite transactions, with no asynchronous work inside them. Every play transaction first checks that the competition is running. An answer action reads current progress, verifies the supplied question ID, grades privately, applies the retry-dependent reward/penalty and increments the subject only if correct. Incorrect third-and-later multiple-choice submissions also deduct 5. Research and net score may become negative; game spending still requires sufficient Research. Attempts and awards commit together. Two different-subject submissions preserve both increments. Two correct submissions for the same displayed question produce one success and one 409; the browser reloads its snapshot. Attempts and the five-skip allowance are shared across devices. `TEAM_SKIP_LIMIT` in `shared/domain.ts` is used by the server, fresh database schema and UI. There is no new migration for older three-skip databases.

All question, skip and game actions are rejected before start and at/after the 60-minute deadline. Team snapshots withhold question content outside play. Clients submit only a cell to walk to; the server plans the way, walks it one cell a tick with the shared rules, and charges for each. No client-supplied position or score is trusted.

Game ticks are scheduled at start + n × 3 seconds (1,200 per match) and run lazily. Every request that reads or changes play state goes through `read()` or `change()` in `app.ts`, which bring the game up to date exactly once, as of one moment, and the response is built as of that moment, so it never mixes state from before and after a tick. A change plays each due tick, in order, inside its own `BEGIN IMMEDIATE` transaction before applying itself. A read first makes one small query without a lock and takes the write lock only when a tick or the standings snapshot is due, checking again once it holds it. On each tick land pays its owners, then every head with a route and a step to spend walks one cell. Routes, Research and the roster change only in requests that catch up first, so the ticks in between can be played late with the same outcome. While nobody is walking, any number of ticks on one board is one multiplication per team. The stored tick count only moves forward, so repeated or concurrent catch-up is harmless; outcomes are identical whether or not anyone was connected at the scheduled moment, and a server that was down catches up the missed ticks on its first request. Snapshots are plain reads, run synchronously on the same connection.

Start needs no catch-up, since only a waiting competition can start. Reset deliberately skips it: it discards the match anyway, so it still works when a tick cannot run (corrupt stored data, a bug) and every other play request fails, and it does not replay a finished match only to delete it. Roster edits do catch up first and fail with it, rather than freeze wrong standings or leave overdue ticks to run against a roster they were not scheduled with. So does the admin roster read, but with a 500 rather than a 401, and the admin screen treats any answer but 401 as signed in, so its reset stays reachable after a reload or from another device.

Participant state and public competition state poll every 1.5 seconds; admin teams every 2 seconds. Standings are included in the team snapshot and therefore use the existing poll. The countdown advances locally using monotonic elapsed time since the last server timestamp, so device wall-clock differences do not affect it. Newer server timestamps replace older ones. Start/expiry/reset automatically switch participants between waiting, play and finished screens; hidden play views are unmounted. The finished screen only says “Competition over.”; scores remain visible in admin for the organizer to announce winners. A client polls again only after the prior poll finishes. Successful actions replace the snapshot immediately. A generation counter prevents an older pending poll from overwriting a newer action response or logout. Errors leave the screen usable, show connection feedback, and retry automatically. Requests time out after eight seconds. A timed-out mutation may have committed; clients refresh before retrying, and question IDs guard against ordinary duplicate submissions. Orders are not idempotent (each extends the route), so a failed one is not retried: a toast shows the error. Orders from one device run one after another, and responses for a session that has since changed are dropped. The client estimates the current tick from the server clock for the new-board countdown; scores are always the server's.

The participant router keeps play views mounted in KeepAlive. Subject selection and draft inputs survive refreshes of the team state; question advancement clears obsolete inputs. Sessions are cookies, not localStorage secrets. Polling is intentionally sufficient for a classroom event; it can later be replaced with SSE/WebSockets around the same state/action boundary.

## Standings freeze

With five minutes left, public standings are saved in `config.standings_snapshot`. Every competition mutation checks the cutoff within its transaction **before** changing scores or the roster. Reads also capture a due snapshot. Catch-up plays ticks scheduled up to the cutoff, takes the snapshot, then plays later ones, so the snapshot holds exactly the scores at the cutoff even if the first request comes minutes later; no background scheduler is needed. The snapshot includes names, colours and scores, and remains stable across reconnects, restarts and later admin roster edits. Reset deletes it.

Participant game data includes the whole board (land and trails as indices into the player list, about 20 KB for 20 teams on 48 × 32 cells, plus heads and trail paths), recent captures and cuts, and every team's name, colour, mascot and land, but only the authenticated team's own score and route. Opponents' scores reach clients only through the live/frozen standings, which also feed the in-game leaderboard. The freeze hides the leaderboard, not the board, so a team could estimate scores from land sizes during the final five minutes. Admin always reads actual scores, and the end screen still only says “Competition over.”

## Land Grab

`shared/territory.ts` holds pure functions over a plain `MatchState` (seed, tick, size, cells, heads, routes): `newMatch()` sizes the board and gives each team a 3 × 3 home, `planRoute()` extends a team's route, `walk()` moves every head one cell along its route for one tick, `move()` plays one step (trail, cut, or closing a loop: the trail becomes land and a flood fill from the board edge finds the areas it cut off from the edge; an area already surrounded by that team's land keeps its biggest part, so owning the whole border does not let a two-step loop take everything inside), and `income()` counts each team's cells for a tick. Respawns draw randomness from the seed and a counter, so the server is reproducible; the client only uses the board clock and `threatsTo()`, which picks the trails worth warning about. `server/settings.ts` holds every balancing value. `server/game/territory.ts` maps the state to SQLite, plays ticks, takes orders, logs history and projects the public `GameState`.

Keep team sessions, age tracks, question grading and Research earning intact. Game actions receive an authenticated team ID and are validated against authoritative state in one transaction.

## Operational limits

Designed for one small event and one server process. There is no question editor UI, detailed answer history or student identity. The only leaderboard is the Land Grab score. Question order is file-based, so freeze the bank while an event runs. Reset/age-change actions should be performed between rounds while students are not submitting answers. Larger deployments may need migrations, durable action IDs, push synchronisation, stronger admin identity and more formal audit logging.
