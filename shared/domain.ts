export const subjects = ['physics', 'computer-science', 'biology', 'chemistry', 'ess', 'math'] as const
export type Subject = typeof subjects[number]
export const subjectNames: Record<Subject, string> = { physics: 'Physics', 'computer-science': 'Computer Science', biology: 'Biology', chemistry: 'Chemistry', ess: 'ESS', math: 'Mathematics' }
export const ages = ['11–13', '14–16', '17–18'] as const
export type AgeCategory = typeof ages[number]
export type Language = 'en' | 'cs'
export interface PublicQuestion { cs: { prompt: string; choices?: string[] }; id: string; prompt: string; type: 'multiple-choice' | 'text' | 'numerical'; choices?: string[]; reward: number }
export interface QuestionProgress { completed: number; total: number; attempts: number; question: PublicQuestion | null }
export interface Team { id: string; name: string; age: AgeCategory; research: number; earned: number; skipsUsed: number; color: string }
export interface Tile { x: number; y: number }
// Land Grab: extend your team's route to a cell, or clear it.
export type GameOrder = { to: Tile } | { stop: true }
// Team mascots, given out in roster order (sorted by name).
export const mascots = ['🐸', '🦊', '🐼', '🐙', '🦄', '🐝', '🐧', '🦖', '🐯', '🐨', '🦉', '🐳', '🦀', '🐌', '🦩', '🐷', '🐢', '🦁', '🐰', '🦔', '🐬', '🦜', '🐞', '🐮']
export interface GameState {
  rules: { tickSeconds: number; landPointsPerMinute: number }
  clock: { tick: number; total: number }
  // Row-major cells: `owner` is whose land, `trail` whose trail, each as an index into `players`
  // (-1 for none), which keeps the payload small with 20 teams; `heads` by team id;
  // `paths`: each trail in order, from the land cell it left.
  board: { width: number; height: number; owner: number[]; trail: number[]; heads: Record<string, Tile>; paths: Record<string, number[]> } | null
  // `land`: cells each team owns.
  players: { team: string; name: string; color: string; mascot: string; land: number }[]
  // Recent captures and cuts, oldest first.
  events: { id: number; team: string; captured: number; cut: string[] }[]
  // `route`: the cells your head will walk next; rivals never see it.
  own: { score: number; land: number; route: number[] }
}
export interface StandingsState {
  frozenAt: number | null
  teams: { id: string; name: string; color: string; score: number }[]
}
export interface CompetitionState {
  startedAt: number | null
  endsAt: number | null
  durationSeconds: number
  serverNow: number
  status: 'waiting' | 'running' | 'finished'
  booklets: Record<Subject, string>
  skipLimit: number
}
export interface TeamState { competition: CompetitionState; team: Team; progress: Record<Subject, QuestionProgress>; game: GameState; standings: StandingsState }
export interface AdminTeam extends Team { score: number; land: number; code: string; progress: Record<Subject, { completed: number; total: number }> }
// What organisers can change in the admin panel (server/settings.ts has the defaults).
export interface Settings {
  durationMinutes: number
  freezeMinutes: number
  skipLimit: number
  game: { tickSeconds: number; landPointsPerMinute: number; tilesPerTeam: number; startingResearch: number }
  booklets: Record<Subject, string>
}
