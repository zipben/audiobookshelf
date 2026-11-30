<template>
  <modals-modal v-model="show" name="article-feeds" :processing="processing" :width="900" :height="'unset'">
    <template #outer>
      <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
        <p class="text-3xl text-white truncate">{{ $strings.HeaderArticleFeeds }}</p>
      </div>
    </template>

    <div class="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden p-4" style="max-height: 80vh">
      <form class="flex items-end" @submit.prevent="addFeed">
        <ui-text-input-with-label v-model.trim="newUrl" :label="$strings.LabelFeedUrl" placeholder="https://example.com/feed" class="grow" :disabled="processing" />
        <ui-btn type="submit" color="bg-success" small class="ml-2 mb-0.5" :disabled="!newUrl || processing">{{ $strings.ButtonSubscribe }}</ui-btn>
      </form>
      <p class="text-xs text-white/50 mt-1">{{ $strings.MessageArticleFeedsHelp }}</p>
      <p v-if="error" class="text-sm text-error mt-2">{{ error }}</p>
      <p v-if="message" class="text-sm text-success mt-2">{{ message }}</p>

      <table v-if="feeds.length" class="w-full text-sm mt-4">
        <tr class="text-left text-white/60">
          <th class="py-1 pr-2">{{ $strings.LabelTitle }}</th>
          <th class="py-1 px-2 w-16">{{ $strings.LabelArticles }}</th>
          <th class="py-1 px-2 w-40">{{ $strings.LabelLastChecked }}</th>
          <th class="py-1 px-2 w-16">{{ $strings.LabelEnabled }}</th>
          <th class="py-1 pl-2 w-44"></th>
        </tr>
        <tr v-for="feed in feeds" :key="feed.id" class="border-t border-white/10 align-top">
          <td class="py-1.5 pr-2">
            <p class="truncate max-w-xs" :title="feed.url">{{ feed.title || feed.url }}</p>
            <p class="text-xs text-white/40 truncate max-w-xs">{{ feed.url }}</p>
            <p v-if="feed.lastError" class="text-xs text-warning">{{ feed.lastError }}</p>
          </td>
          <td class="py-1.5 px-2">{{ feed.articleCount }}</td>
          <td class="py-1.5 px-2 text-xs">{{ feed.lastCheck ? $formatDatetime(feed.lastCheck, dateFormat, timeFormat) : '-' }}</td>
          <td class="py-1.5 px-2"><ui-toggle-switch :value="feed.enabled" size="sm" :disabled="processing" @input="(v) => setEnabled(feed, v)" /></td>
          <td class="py-1.5 pl-2 whitespace-nowrap text-right">
            <ui-btn small :loading="checkingId === feed.id" :disabled="processing" @click="checkFeed(feed)">{{ $strings.ButtonCheckNow }}</ui-btn>
            <ui-btn small color="bg-error" class="ml-1" :disabled="processing" @click="removeFeed(feed)">{{ $strings.ButtonRemove }}</ui-btn>
          </td>
        </tr>
      </table>
      <p v-else-if="loaded" class="text-sm text-white/60 mt-4">{{ $strings.MessageNoArticleFeeds }}</p>
    </div>
  </modals-modal>
</template>

<script>
export default {
  props: {
    value: Boolean,
    libraryId: String
  },
  data() {
    return {
      processing: false,
      loaded: false,
      feeds: [],
      newUrl: '',
      error: '',
      message: '',
      checkingId: null
    }
  },
  computed: {
    show: {
      get() {
        return this.value
      },
      set(val) {
        this.$emit('input', val)
      }
    },
    dateFormat() {
      return this.$store.getters['getServerSetting']('dateFormat')
    },
    timeFormat() {
      return this.$store.getters['getServerSetting']('timeFormat')
    }
  },
  watch: {
    value(newVal) {
      if (newVal) {
        this.error = ''
        this.message = ''
        this.load()
      }
    }
  },
  methods: {
    errorText(error) {
      return (typeof error.response?.data === 'string' && error.response.data) || error.message
    },
    async load() {
      try {
        const data = await this.$axios.$get(`/api/libraries/${this.libraryId}/article-feeds`)
        this.feeds = data.feeds || []
      } catch (error) {
        this.error = this.errorText(error)
      }
      this.loaded = true
    },
    async addFeed() {
      this.processing = true
      this.error = ''
      this.message = ''
      try {
        const feed = await this.$axios.$post(`/api/libraries/${this.libraryId}/article-feeds`, { url: this.newUrl }, { timeout: 60000 })
        this.message = this.$getString('MessageSubscribedToFeed', [feed.title || feed.url])
        this.newUrl = ''
        await this.load()
      } catch (error) {
        this.error = this.errorText(error)
      }
      this.processing = false
    },
    async setEnabled(feed, enabled) {
      try {
        Object.assign(feed, await this.$axios.$patch(`/api/article-feeds/${feed.id}`, { enabled }))
      } catch (error) {
        this.error = this.errorText(error)
      }
    },
    async checkFeed(feed) {
      this.processing = true
      this.checkingId = feed.id
      this.error = ''
      this.message = ''
      try {
        const res = await this.$axios.$post(`/api/article-feeds/${feed.id}/check`, null, { timeout: 15 * 60000 })
        this.message = this.$getString('MessageFeedChecked', [feed.title || feed.url, res.captured, res.failed])
      } catch (error) {
        this.error = this.errorText(error)
      }
      this.checkingId = null
      this.processing = false
      await this.load()
    },
    async removeFeed(feed) {
      if (!confirm(this.$getString('MessageConfirmRemoveArticleFeed', [feed.title || feed.url]))) return
      try {
        await this.$axios.$delete(`/api/article-feeds/${feed.id}`)
        await this.load()
      } catch (error) {
        this.error = this.errorText(error)
      }
    }
  }
}
</script>
