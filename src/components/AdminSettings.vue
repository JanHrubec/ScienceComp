<script setup lang="ts">
import { t, subjectLabel } from '../i18n'
import { computed, onMounted, ref, watch } from 'vue'
import { api, errorMessage } from '../api'
import { competitionStatus, refreshCompetition } from '../competition'
import { subjects, type Settings } from '../../shared/domain'
// Settings are saved on the server and apply from the next start; the server refuses changes
// once the round has started, so the form is read-only then.
const form = ref<Settings | null>(null), defaults = ref<Settings | null>(null), busy = ref(false), message = ref(''), failed = ref(false)
const locked = computed(() => competitionStatus.value !== 'waiting')
const copy = (s: Settings): Settings => JSON.parse(JSON.stringify(s))
async function load() {
  try { const r = await api<{ settings: Settings; defaults: Settings }>('/admin/settings'); form.value = copy(r.settings); defaults.value = r.defaults }
  catch (e) { failed.value = true; message.value = errorMessage(e) }
}
onMounted(load)
// "Settings saved" belongs to the round it was saved for.
watch(competitionStatus, () => { if (!failed.value) message.value = '' })
async function save() {
  if (!form.value) return
  busy.value = true; message.value = ''; failed.value = false
  try { const r = await api<{ settings: Settings }>('/admin/settings', form.value, 'PUT'); form.value = copy(r.settings); message.value = 'Settings saved'; await refreshCompetition() }
  catch (e) { failed.value = true; message.value = errorMessage(e) }
  finally { busy.value = false }
}
// Fills the form with the defaults; they apply once saved.
function restore() { if (defaults.value) { form.value = copy(defaults.value); message.value = ''; failed.value = false } }
const numbers = [
  { group: 'durationMinutes', label: 'Round length (minutes)', min: 5, max: 300 },
  { group: 'freezeMinutes', label: 'Leaderboard freezes (minutes before the end)', min: 0, max: 60 },
  { group: 'skipLimit', label: 'Skips per team', min: 0, max: 50 },
] as const
const gameNumbers = [
  { key: 'startingResearch', label: 'Starting steps', min: 0, max: 1000, step: 1 },
  { key: 'tickSeconds', label: 'Seconds per turn (one cell walked)', min: 1, max: 60, step: 1 },
  { key: 'landPointsPerMinute', label: 'Points per cell of land per minute', min: 0.1, max: 100, step: 0.1 },
  { key: 'tilesPerTeam', label: 'Board cells per team', min: 20, max: 400, step: 1 },
] as const
</script>
<template>
  <section class="admin-settings" :aria-label="t('Settings')">
    <h2>{{ t('Settings') }}</h2>
    <p class="hint">{{ t(locked ? 'Settings can be changed only before the start. Reset the competition first.' : 'Changes apply when you start the game.') }}</p>
    <form v-if="form" @submit.prevent="save">
      <fieldset :disabled="locked || busy">
        <legend>{{ t('Competition') }}</legend>
        <label v-for="n in numbers" :key="n.group">{{ t(n.label) }}<input v-model.number="form[n.group]" type="number" :min="n.min" :max="n.max" step="1" required></label>
      </fieldset>
      <fieldset :disabled="locked || busy">
        <legend>{{ t('Land Grab') }}</legend>
        <label v-for="n in gameNumbers" :key="n.key">{{ t(n.label) }}<input v-model.number="form.game[n.key]" type="number" :min="n.min" :max="n.max" :step="n.step" required></label>
      </fieldset>
      <fieldset :disabled="locked || busy" class="booklets">
        <legend>{{ t('Booklet links') }}</legend>
        <label v-for="s in subjects" :key="s">{{ subjectLabel(s) }}<input v-model.trim="form.booklets[s]" type="url" maxlength="500" :placeholder="t('No booklet')"></label>
      </fieldset>
      <div class="settings-actions">
        <button :disabled="locked || busy">{{ t(busy ? 'Saving…' : 'Save settings') }}</button>
        <button type="button" class="text-button" :disabled="locked || busy" @click="restore">{{ t('Restore defaults') }}</button>
        <span class="feedback" :class="{ error: failed }" role="status">{{ t(message) }}</span>
      </div>
    </form>
    <p v-else-if="failed" class="feedback error" role="alert">{{ t(message) }}</p>
  </section>
</template>
