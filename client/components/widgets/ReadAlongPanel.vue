<template>
  <div v-if="isVisible" class="w-full my-2">
    <div class="w-full bg-primary px-4 md:px-6 py-2 flex items-center">
      <p class="pr-2 md:pr-4">{{ $strings.HeaderReadAlong }}</p>
      <p class="text-sm text-gray-300 truncate">{{ statusText }}</p>
      <div class="grow" />
      <ui-btn v-if="status.canUndo" small class="ml-2" :loading="processing" @click="undo">{{ $strings.ButtonReadAlongUndo }}</ui-btn>
      <template v-if="userIsAdminOrUp && link">
        <ui-btn v-if="canRealign" small class="ml-2" :loading="processing" @click="realign">{{ $strings.ButtonReadAlongRealign }}</ui-btn>
        <ui-btn small color="bg-error" class="ml-2" :loading="processing" @click="unlink">{{ $strings.ButtonReadAlongUnlink }}</ui-btn>
      </template>
      <ui-btn v-else-if="userIsAdminOrUp && !showPicker" small class="ml-2" @click="openPicker">{{ linkButtonText }}</ui-btn>
    </div>

    <div v-if="link && status.partner" class="px-4 md:px-6 py-2 text-sm text-gray-300">
      {{ $strings.LabelReadAlongLinkedWith }}
      <nuxt-link v-if="status.partner.id !== libraryItemId" :to="`/item/${status.partner.id}`" class="underline hover:text-white">{{ status.partner.title }}</nuxt-link>
      <span v-else>{{ $strings.LabelReadAlongSameItem }}</span>
      <span v-if="status.partner.authorName"> · {{ status.partner.authorName }}</span>
    </div>

    <div v-if="showPicker" class="px-4 md:px-6 py-3">
      <form class="flex items-center" @submit.prevent="search">
        <input v-model="query" type="text" :placeholder="$strings.LabelReadAlongSearch" class="rounded-sm bg-primary text-gray-200 focus:bg-bg focus:outline-hidden border border-gray-600 px-3 py-1 text-sm grow" />
        <ui-btn small type="submit" class="ml-2" :loading="searching">{{ $strings.ButtonSearch }}</ui-btn>
        <ui-btn small color="bg-gray-600" class="ml-2" type="button" @click="showPicker = false">{{ $strings.ButtonCancel }}</ui-btn>
      </form>
      <ul class="mt-2 text-sm">
        <li v-if="canLinkSelf" class="flex items-center py-1">
          <span class="grow">{{ $strings.ButtonReadAlongLinkSelf }}</span>
          <ui-btn small :loading="processing" @click="linkTo(libraryItemId)">{{ $strings.ButtonReadAlongLink }}</ui-btn>
        </li>
        <li v-for="result in results" :key="result.id" class="flex items-center py-1 border-t border-white/5">
          <span class="grow truncate">
            {{ result.title }}<span v-if="result.authorName" class="text-gray-400"> · {{ result.authorName }}</span>
          </span>
          <ui-btn small :loading="processing" @click="linkTo(result.id)">{{ $strings.ButtonReadAlongLink }}</ui-btn>
        </li>
        <li v-if="searched && !results.length" class="py-1 text-gray-400">{{ $strings.LabelReadAlongNoResults }}</li>
      </ul>
    </div>
  </div>
</template>

<script>
export default {
  props: {
    libraryItem: {
      type: Object,
      default: () => {}
    }
  },
  data() {
    return {
      status: {},
      showPicker: false,
      query: '',
      results: [],
      searched: false,
      searching: false,
      processing: false
    }
  },
  computed: {
    libraryItemId() {
      return this.libraryItem.id
    },
    userIsAdminOrUp() {
      return this.$store.getters['user/getIsAdminOrUp']
    },
    link() {
      return this.status.link || null
    },
    isVisible() {
      if (this.link) return true
      return this.userIsAdminOrUp && (this.status.hasAudio || this.status.hasEpub)
    },
    canLinkSelf() {
      return this.status.hasAudio && this.status.hasEpub
    },
    canRealign() {
      return ['ready', 'failed', 'stale'].includes(this.link?.status)
    },
    linkButtonText() {
      return this.status.hasAudio ? this.$strings.ButtonReadAlongLinkEbook : this.$strings.ButtonReadAlongLinkAudiobook
    },
    statusText() {
      const link = this.link
      if (!link) return this.$strings.LabelReadAlongNotLinked
      switch (link.status) {
        case 'queued':
          return this.$strings.LabelReadAlongQueued
        case 'aligning':
          return this.$getString('LabelReadAlongAligning', [Math.round((link.progress || 0) * 100)])
        case 'ready':
          return this.$getString('LabelReadAlongReady', [Math.round((link.coverage || 0) * 100)])
        case 'stale':
          return this.$strings.LabelReadAlongStale
        default:
          return this.$getString('LabelReadAlongFailed', [link.error || ''])
      }
    }
  },
  methods: {
    async load() {
      try {
        this.status = await this.$axios.$get(`/api/items/${this.libraryItemId}/readalong`)
      } catch (error) {
        console.error('Failed to load read-along status', error)
        this.status = {}
      }
    },
    openPicker() {
      this.showPicker = true
      this.query = this.libraryItem.media?.metadata?.title || ''
      this.search()
    },
    async search() {
      this.searching = true
      try {
        const { results } = await this.$axios.$get(`/api/items/${this.libraryItemId}/readalong/suggestions`, { params: { q: this.query } })
        this.results = results
      } catch (error) {
        console.error('Read-along search failed', error)
        this.results = []
      }
      this.searched = true
      this.searching = false
    },
    async request(fn) {
      this.processing = true
      try {
        await fn()
        await this.load()
      } catch (error) {
        this.$toast.error(error.response?.data || error.message)
      }
      this.processing = false
    },
    linkTo(targetItemId) {
      this.request(async () => {
        await this.$axios.$post(`/api/items/${this.libraryItemId}/readalong`, { targetItemId })
        this.showPicker = false
      })
    },
    realign() {
      this.request(() => this.$axios.$post(`/api/items/${this.libraryItemId}/readalong/realign`))
    },
    unlink() {
      if (!confirm(this.$strings.MessageConfirmReadAlongUnlink)) return
      this.request(() => this.$axios.$delete(`/api/items/${this.libraryItemId}/readalong`))
    },
    undo() {
      this.request(async () => {
        await this.$axios.$post(`/api/items/${this.libraryItemId}/readalong/undo`)
        this.$toast.success(this.$strings.ToastReadAlongUndone)
      })
    },
    readAlongUpdated(data) {
      if (data.audioLibraryItemId !== this.libraryItemId && data.ebookLibraryItemId !== this.libraryItemId) return
      this.load()
    },
    progressUpdated(payload) {
      // A sync jump on this book makes "undo" available
      if (payload?.data?.libraryItemId === this.libraryItemId) this.load()
    }
  },
  watch: {
    libraryItemId() {
      this.showPicker = false
      this.load()
    }
  },
  mounted() {
    this.load()
    this.$root.socket.on('readalong_updated', this.readAlongUpdated)
    this.$root.socket.on('user_item_progress_updated', this.progressUpdated)
  },
  beforeDestroy() {
    this.$root.socket.off('readalong_updated', this.readAlongUpdated)
    this.$root.socket.off('user_item_progress_updated', this.progressUpdated)
  }
}
</script>
