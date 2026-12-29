<template>
  <app-settings-content header-text="New Books Email" description="Emails people a list of the books added recently, limited to the libraries they can access. Turn it on for each person in their user settings.">
    <form v-if="form" @submit.prevent="save">
      <div class="flex items-center py-2">
        <ui-toggle-switch labeledBy="new-books-enabled" v-model="form.enabled" :disabled="saving" />
        <p id="new-books-enabled" class="pl-4">Send automatically</p>
      </div>

      <div class="flex flex-wrap -mx-1 mb-2">
        <div class="w-full md:w-1/3 px-1 py-1">
          <ui-text-input-with-label v-model="form.intervalDays" type="number" min="1" :disabled="saving" label="Send every (days)" />
        </div>
        <div class="w-1/2 md:w-1/3 px-1 py-1">
          <ui-text-input-with-label v-model="form.nextSendDate" type="date" :disabled="saving" label="Next email" style="color-scheme: dark" />
        </div>
        <div class="w-1/2 md:w-1/3 px-1 py-1">
          <ui-text-input-with-label v-model="form.sendTime" type="time" :disabled="saving" label="Time" style="color-scheme: dark" />
        </div>
      </div>
      <p class="px-1 mb-3 text-sm text-gray-300">Each email covers the books added since the last one. Time zone: {{ form.timeZone }}</p>

      <div class="mb-3">
        <ui-text-input-with-label v-model="form.publicUrl" :disabled="saving" label="Public address" placeholder="https://books.example.com" />
      </div>

      <p class="px-1 text-sm font-semibold">Libraries to include</p>
      <div class="flex flex-wrap px-1 py-2">
        <label v-for="library in bookLibraries" :key="library.id" class="flex items-center mr-6 mb-2 cursor-pointer">
          <input type="checkbox" :checked="!form.excludedLibraryIds.includes(library.id)" :disabled="saving" class="mr-2" @change="toggleLibrary(library.id)" />
          <span class="text-sm">{{ library.name }}</span>
        </label>
      </div>

      <div class="flex justify-end">
        <ui-btn type="submit" :loading="saving" :disabled="!hasUpdates">{{ $strings.ButtonSave }}</ui-btn>
      </div>

      <div class="w-full h-px bg-white/10 my-4" />

      <p class="px-1 text-sm">
        <span class="font-semibold">Going to: </span>
        <span v-if="recipients.length">{{ recipients.map((r) => r.username).join(', ') }}</span>
        <span v-else class="text-gray-300">no one yet</span>
      </p>
      <p v-if="lastSentAt" class="px-1 pt-1 text-sm text-gray-300">Last sent {{ $formatDatetime(lastSentAt, dateFormat, timeFormat) }}</p>

      <div class="flex flex-wrap items-end pt-4 -mx-1">
        <div class="w-full sm:w-64 px-1 py-1">
          <ui-dropdown v-model="previewUserId" :items="userItems" label="Show the email for" />
        </div>
        <div class="px-1 py-1"><ui-btn type="button" :loading="previewing" :disabled="!canPreview" @click="loadPreview">Preview</ui-btn></div>
        <div class="px-1 py-1"><ui-btn type="button" :loading="testing" :disabled="!canPreview" @click="sendTest">Send test to me</ui-btn></div>
        <div class="grow" />
        <div class="px-1 py-1"><ui-btn type="button" :loading="sending" :disabled="hasUpdates || !recipients.length" @click="sendNowClick">Send now</ui-btn></div>
      </div>
      <p v-if="hasUpdates" class="px-1 pt-1 text-sm text-gray-300">Save your changes to preview or send.</p>

      <div v-if="preview" class="mt-4">
        <p class="px-1 pb-2 text-sm"><span class="font-semibold">Subject: </span>{{ preview.subject }}</p>
        <p v-if="!preview.bookCount" class="px-1 pb-2 text-sm text-warning">Nothing new for this person, so no email would be sent.</p>
        <iframe :srcdoc="previewHtml" sandbox="allow-popups" title="Email preview" class="w-full rounded-sm bg-white" style="height: 600px" />
      </div>
    </form>
  </app-settings-content>
</template>

<script>
export default {
  data() {
    return {
      settings: null,
      form: null,
      recipients: [],
      lastSentAt: null,
      users: [],
      previewUserId: null,
      preview: null,
      saving: false,
      previewing: false,
      testing: false,
      sending: false
    }
  },
  watch: {
    previewUserId() {
      this.preview = null
    }
  },
  computed: {
    dateFormat() {
      return this.$store.getters['getServerSetting']('dateFormat')
    },
    timeFormat() {
      return this.$store.getters['getServerSetting']('timeFormat')
    },
    bookLibraries() {
      return this.$store.state.libraries.libraries.filter((l) => l.mediaType === 'book')
    },
    userItems() {
      return this.users.map((u) => ({ text: u.username, value: u.id }))
    },
    hasUpdates() {
      return JSON.stringify({ ...this.form, intervalDays: Number(this.form.intervalDays) }) !== JSON.stringify(this.settings)
    },
    canPreview() {
      return !this.hasUpdates && !!this.settings.publicUrl && !!this.previewUserId
    },
    previewHtml() {
      return this.preview.html.replace('<head>', '<head><base target="_blank">')
    }
  },
  methods: {
    showError(error, fallback) {
      console.error(fallback, error)
      const message = error.response?.data
      this.$toast.error(typeof message === 'string' && message ? message : fallback)
    },
    setSettings(settings) {
      this.settings = settings
      this.form = { ...settings, excludedLibraryIds: [...settings.excludedLibraryIds] }
    },
    toggleLibrary(id) {
      const excluded = this.form.excludedLibraryIds
      this.form.excludedLibraryIds = excluded.includes(id) ? excluded.filter((e) => e !== id) : [...excluded, id]
    },
    async save() {
      this.saving = true
      try {
        const payload = { ...this.form }
        // Allow saving other settings before these are filled in
        if (!payload.nextSendDate) delete payload.nextSendDate
        if (!payload.publicUrl) delete payload.publicUrl
        const data = await this.$axios.$patch('/api/emails/new-books', payload)
        this.setSettings(data.settings)
        this.preview = null
        this.$toast.success('New books email settings saved')
      } catch (error) {
        this.showError(error, 'Failed to save settings')
      } finally {
        this.saving = false
      }
    },
    async loadPreview() {
      this.previewing = true
      try {
        this.preview = await this.$axios.$get(`/api/emails/new-books/preview?user=${this.previewUserId}`)
      } catch (error) {
        this.showError(error, 'Failed to load preview')
      } finally {
        this.previewing = false
      }
    },
    async sendTest() {
      this.testing = true
      try {
        const { to } = await this.$axios.$post('/api/emails/new-books/test', { user: this.previewUserId })
        this.$toast.success(`Test sent to ${to}`)
      } catch (error) {
        this.showError(error, 'Failed to send test')
      } finally {
        this.testing = false
      }
    },
    sendNowClick() {
      const people = this.recipients.length === 1 ? '1 person' : `${this.recipients.length} people`
      this.$store.commit('globals/setConfirmPrompt', {
        message: `Send the new books email to ${people} now? The next automatic email will only cover books added after this.`,
        callback: (confirmed) => {
          if (confirmed) this.sendNow()
        },
        type: 'yesNo'
      })
    },
    async sendNow() {
      this.sending = true
      try {
        const { sent, skipped, failed } = await this.$axios.$post('/api/emails/new-books/send')
        const message = [`${sent} sent`, skipped && `${skipped} had nothing new`, failed && `${failed} failed, retrying in an hour`].filter(Boolean).join(', ')
        this.$toast[failed ? 'error' : 'success'](message)
        await this.load()
      } catch (error) {
        this.showError(error, 'Failed to send emails')
      } finally {
        this.sending = false
      }
    },
    async load() {
      try {
        const data = await this.$axios.$get('/api/emails/new-books')
        this.setSettings(data.settings)
        this.recipients = data.recipients
        this.lastSentAt = data.lastSentAt
      } catch (error) {
        this.showError(error, 'Failed to load new books email settings')
      }
    }
  },
  async mounted() {
    this.load()
    this.$store.dispatch('libraries/load')
    try {
      const { users } = await this.$axios.$get('/api/users')
      this.users = users
      this.previewUserId = this.$store.state.user.user.id
    } catch (error) {
      this.showError(error, 'Failed to load users')
    }
  }
}
</script>
