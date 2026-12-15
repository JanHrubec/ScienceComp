# Science Competition

Vue 3 + TypeScript + Vite, with an Express server and SQLite. Includes 360 questions in English and Czech across six subjects (Physics, Computer Science, Biology, Chemistry, ESS and Mathematics), team access codes, admin controls, independent subject progress, Research, five team-wide skips and **Land Grab**, a grid paper.io game shown under the questions, where Research buys moves. No individual student accounts or external services.

## Run locally

Use **Node.js 24 or newer** and npm. Run commands from this directory.

```sh
npm install
cp .env.example .env
# Edit .env and set ADMIN_PASSWORD to a private password.
npm run dev
```

Open **http://localhost:5173**. Admin is **http://localhost:5173/admin**. Use Add team to create teams and distribute their codes. Participants see a waiting screen until you press Start game. A blank code generates an easy-to-type four-character code; manual codes accept 4–8 letters/numbers and are case-insensitive. The server refuses the placeholder password.

For other devices on the same Wi-Fi, use `http://YOUR-COMPUTER-LAN-IP:5173`. Keep the computer awake and permit connections through its firewall. All devices must use the same hostname/IP to share the same browser origin. Internet is not needed after dependencies are installed. Browser sessions on different devices are independent and can all join the same team.

## Production / event use

```sh
npm ci
npm run build
npm start
```

Open **http://localhost:3001**, or `http://YOUR-COMPUTER-LAN-IP:3001` on other devices. One Node process serves both the built frontend and API. Keep `questions/`, `.env` and the `data/` directory alongside the built app; run from the project root. The database directory is created automatically. Use one server process for this small event.

Configuration in `.env`:

| Variable | Purpose |
| --- | --- |
| `ADMIN_PASSWORD` | Required private admin password; no default usable password |
| `PORT` | Server port, default 3001 |
| `DATABASE_PATH` | SQLite file, default `./data/competition.sqlite` |
| `QUESTION_DIR` | Question directory, default `./questions` |
| `COOKIE_SECURE` | `false` for local HTTP; `true` behind HTTPS |
| `TRUST_PROXY` | `1` only behind exactly one trusted reverse proxy; otherwise `0` |

For an internet deployment, terminate HTTPS at a reverse proxy and set secure cookies. This version is designed for a small supervised school event. Team login and admin login each allow 60 failed attempts per minute per IP; successful logins do not count, so a whole class can sign in from one shared school network. Node 24 may print an experimental warning for its built-in SQLite module; no native database package needs compiling.

## Competition rules

- All six subject tracks are independent, ordered and selected by the team's age category.
- The admin starts one shared **60-minute** competition. Until then, questions are withheld and all play actions are blocked. At zero, both questions and game orders stop on the server. The timer appears on login, admin, Questions, Game and Standings screens and survives refreshes/restarts.
- Multiple choice: correct on the first attempt earns **+10 Research**; the second attempt earns **0**. **Every valid submission from the third onward costs 5 Research**, whether correct or incorrect. Incorrect answers on the first two attempts cost nothing. Only a correct answer advances.
- Text and numerical: correct on the first attempt earns the configured reward (default 10), the second earns half, and later attempts earn zero. Incorrect answers earn zero and never advance or reveal the answer. Malformed numerical input is rejected without counting an attempt.
- Attempts are shared by the whole team. Penalties can take Research below zero; teams must earn their way back to at least 1 Research to move. Multiple-choice scoring is fixed; per-question `reward` configures only open answers.
- Five skips per team across all subjects (changeable in admin **Settings**). A skip advances without reward and cannot be reversed.
- The admin sees Research (spendable balance) and Score (game score). Net question score, subject progress and skip usage expand within each row.
- **Land Grab** (rules below) shares the one play screen with the questions; there are no other tabs. Highest score wins when the timer expires. The leaderboard next to the board lists the top 5 teams and your own place. It freezes with **5 minutes remaining** (55 minutes into the 60-minute round), and stays frozen across refreshes, new logins and server restarts. The game continues; your own score and the admin totals stay live. The freeze hides the leaderboard, not the board, so a team could estimate scores from land sizes. The end screen only says “Competition over.”; organizers announce winners using the scores in admin. Score counts points, not spendable Research: walking never lowers it. The board and scores survive server restarts.
- Other devices refresh shared state every 1.5 seconds. Switching tabs is immediate; form state is retained until the question advances. The browser never receives accepted answers.

Admin can rename/delete teams and change codes. Existing sessions remain valid after code changes. Changing a team's age category clears that team's progress, Research, skips and score and empties its tiles, after a UI confirmation. Deleting a team removes its sessions and empties its tiles. **Reset competition** asks for one confirmation, then clears progress, attempts, Research, skips, scores, the board and game history, and returns the timer and all teams to waiting. It keeps the roster, codes and sessions. Start game cannot restart or extend a running/finished round; reset first. To remove the roster, delete teams explicitly.

## Settings

Admin has a **Settings** section under the team table. It holds every value an organiser may change: the round length, when the leaderboard freezes, skips per team, the Land Grab values (starting steps, seconds per turn, points per cell of land per minute, board cells per team) and the subject booklet links (http:// or https:// only; empty hides a subject's Booklet button). **Restore defaults** fills the form with the event's defaults; **Save settings** stores them in the database, so they survive restarts. Settings can be saved only while the competition is waiting (before Start, or after a reset), so a running round never changes under the teams; they apply from the next start. The defaults live in `server/settings.ts`.

## Edit questions

There is **one JSON file per subject**, each containing all age categories:

- `questions/physics.json`
- `questions/computer-science.json`
- `questions/biology.json`
- `questions/chemistry.json`
- `questions/ess.json`

Each has `subject` and `tracks`, with keys `11–13`, `14–16`, `17–18` (en dashes). Array order is competition order. There are 20 questions in each supplied track. More or fewer are supported. Read [questions/README.md](questions/README.md) for the schema and examples.

All 18 tracks aim for a gradual, age-relative ramp from question 1 to 20, with no fixed jump at question 5. Calculations sit alongside predictions, experiments, model comparisons and short answers using familiar words or supplied labels. Younger questions build subject intuition; older questions combine more conditions, evidence and operations. Unfamiliar rules are supplied where useful, and English and Czech provide equivalent information. The bank samples the major IB themes rather than covering an entire course. See [editing guidance](questions/README.md) for the schema. Difficulty is an editorial estimate; rehearsal with students is the best way to check balance across subjects.

Question IDs remain stable even when their position changes; progress follows array order. Start a fresh round after loading this reordered bank.

Use the **English / Čeština** selector in the header to change language. It translates questions, choices and interface controls immediately, preserving the current draft and attempts. The preference is saved on that browser; teammates may choose different languages. Either language’s explicitly listed text answers are accepted, and numerical answers accept a decimal point or comma. UI translations live in `src/i18n.ts`; question translations are the `cs` fields in the subject files. Booklet PDFs use the existing links in either language.

Restart the server after edits. Validation runs before it listens and rejects missing fields, wrong types, missing Czech translations, mismatched translated choices, invalid choice indexes, duplicate IDs, unknown properties and empty tracks. Preserve IDs and ordering during an event: progress is stored as a completed-question count. Prefer content changes between events followed by an admin reset. Subject leads should review their file before the event for local curriculum fit and desired difficulty.

## Development and verification

```sh
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

API tests use temporary SQLite files and verify bilingual schema validation, private answer projection, English/Czech answer normalisation, decimal comma input, all retry tiers and penalties, negative balances, subjects added after teams were created, global skips, concurrent same/different-subject answers, Land Grab moves (bad input, planned routes walked one paid cell a tick however late the server is asked, the board edge, waiting without Research), fresh boards that keep the score, ticks paid exactly once under concurrent reads, game persistence/reset/history, the standings freeze and live admin totals, reset working when catch-up cannot, polls that take no write lock unless a tick or the freeze is due, age tracks, waiting/start/expiry enforcement, admin actions, session/timer persistence and a real server/database restart. Browser tests use an isolated in-memory server on port 3101 (with a test-only clock control to make time pass), exercise separate browser contexts, a move seen by another team, the admin dashboard and its one-click reset staying reachable when the roster cannot load, language switching without draft/attempt loss, Czech text and numerical submissions, independent device preferences, and save desktop/mobile screenshots in `test-results/`. Run `npm run build` before browser tests so the production UI exists.

For a manual event rehearsal:

1. In `/admin`, create two teams with different ages. Note their codes.
2. Use two separate browser profiles/incognito sessions for one team and a third for the other. Check the waiting screens, then press Start game in admin.
3. Answer Physics on one device. Check Physics advances, other subjects do not, and Research appears on the second device.
4. Switch subjects and return; check the next unanswered question is retained.
5. Submit correct answers in different subjects on two devices at once; check both rewards/progress remain.
6. Compare age-category questions. Click cells to plan a loop out of your home and back, then keep answering; check your head walks one cell every 3 seconds, each costs 1 Research, and the trail turns into land on the other team's device. Lead a trail over the other team's land and check they are warned and can cut it. Check your score rises with your land, and by 10 for a first-try answer.
7. Stop and restart the server; reload both sessions and check balances, progress, land and the score. Scores keep growing while the server is down.
8. Switch English/Čeština while an answer is selected or typed. Check the draft remains, the question translates, a teammate’s language stays independent, and the preference survives reload.
9. Check the Booklet link opens a separate tab and ESS has none. Check reset returns everyone to waiting, and test invalid-code/offline feedback before admitting students.

To back up, stop the server and copy `data/competition.sqlite`. While the server is running, SQLite also uses `-wal`/`-shm` files; don't copy only the main database as a live backup. Keep `.env` private and out of version control.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the data model, API and game internals.

Existing SQLite databases migrate automatically to allow negative Research balances, preserving team IDs, sessions, progress and positions. Existing progress is not cleared by the update; use the explicit reset before a fresh event.

Reset also clears the frozen standings for the next round. The freeze interval (five minutes by default) is in admin **Settings**.

## Land Grab

A grid version of paper.io, shown under the questions so teams see both at once. Answering questions is what lets you move.

- **Home.** Each team starts with a 3 × 3 block of land and its mascot (🐸🦊🐼…, given out by team name) in the middle. There are 20 team colours and 24 mascots, so up to 20 teams all look different.
- **Zoom.** The board starts showing all of it. Zoom in with the + button, the + key or the scroll wheel, and the view follows your head; zoom out the same way to see the whole map again. When the whole board already shows cells near full size (a big screen with few teams), the zoom controls are hidden. Team names show for your own team, for a head under the pointer, and for everyone once cells are big enough.
- **Your team stands out.** Your land is in full colour with a thicker edge, your trail is stronger, and your head sits on a faint white halo; rival land and trails are faded towards the paper.
- **Planning.** The game is about planning, not reactions. Click a cell and your team's route is extended to it, straight or with one corner; click corner by corner to draw a loop. The arrow keys and WASD add one cell (not while typing an answer), and **Clear route** drops the plan. Rivals see your trail, never your route.
- **Walking.** Every 3 seconds each team's head walks one cell of its route by itself, so teams can go back to the questions. Each cell costs one **step** (Research, shown as Steps everywhere in the interface); a first-try answer earns 10. With no steps left the head waits where it is and walks on once the team earns more. A 40-cell loop takes two minutes.
- **Trails and capture.** Leaving your land draws a trail. Step back onto your land and the trail becomes land, along with everything it encloses, rival land included. Land that was already surrounded by yours is taken only by looping around it.
- **Cutting.** Step on a rival's trail to cut it: they lose the trail and jump back to their nearest land. Everyone is told when a trail passes 30 cells, and you are told when one runs over your land; it is then drawn boldly, with minutes rather than seconds to send your head across it. So a big loop is a gamble: big land if it closes, every step lost if someone reaches it first. You can't cross your own trail; heads pass each other freely. A team whose head ends up enclosed by a rival's capture jumps back to its nearest land; a team that loses all its land gets a fresh home on empty cells. A team boxed in by its own trail goes home too.
- **Three boards.** The match is split into three equal parts (20 minutes each in a 60-minute round). Each starts on a fresh board with a new 3 × 3 home for everyone; scores and unspent steps carry over. The side panel counts down to the next one.
- **Score.** Each step earned by answering is also 1 point (so 10 for a first-try answer, and penalties count too), and each cell of land pays its owner half a point a minute. Starting steps give no points, and spending steps costs none. Highest score when time runs out wins.
- **Look.** The board is the whole game area, as in .io games: light graph paper, land in solid team colours with a darker outline, trails as translucent ribbons, and each head a one-cell square with the team's mascot inside and its name below. The whole play page fits one computer screen without scrolling: on 16:9, questions on the left, the board in the middle, and score, land, steps, leaderboard and the rules on the right; on 4:3, those sit in a row under the board. It is laid out for 16:9 and 4:3 computer screens, not phones. Each trail is drawn as one ribbon from the point where it left its land to the head.
- **Feedback.** The board is drawn with [PixiJS](https://pixijs.com) (bundled, so no internet is needed). Your planned route shows as dots, ending in a ring. Heads glide and hop, captured cells pop in with a burst of particles, big captures and cuts shake the board, hovering a cell highlights it, your score flashes as it rises, and announcements pop up for captures and cuts. Motion is off for anyone who asks their system for reduced motion.

**Configuration.** Starting steps, seconds per turn (one cell walked), points per cell of land per minute and board cells per team are in admin **Settings** (defaults in `server/settings.ts`). Board size and starting steps apply when the next match starts.

**History.** The match log keeps every move: when, which team, the direction, cells captured and trails cut. Admin can download it as JSON once a match has started (**Match history (JSON)**, or `GET /api/admin/history`).
