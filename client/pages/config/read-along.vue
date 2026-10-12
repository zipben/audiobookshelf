<template>
  <div>
    <app-settings-content :header-text="$strings.HeaderReadAlongMatching" :description="$strings.MessageReadAlongMatchingDescription">
      <template #header-items>
        <div class="grow" />
        <ui-btn small :loading="loading" @click="load">{{ $strings.ButtonRefresh }}</ui-btn>
      </template>

      <div class="mb-6 border border-white/10 rounded-md">
        <div class="flex items-center px-3 py-1.5 bg-primary/40 border-b border-white/10 rounded-t-md">
          <p class="text-sm font-semibold text-gray-100">{{ $strings.HeaderReadAlongQueue }}</p>
          <span class="text-xs pl-2" :class="queueFull ? 'text-warning' : 'text-gray-400'">{{ queue.length }} / {{ queueLimit }}</span>
          <div class="grow" />
          <ui-btn v-if="alignerPaused !== null" small :loading="pausing" :color="alignerPaused ? 'bg-success' : 'bg-primary'" @click="togglePaused">{{ alignerPaused ? $strings.ButtonReadAlongResume : $strings.ButtonReadAlongPause }}</ui-btn>
        </div>
        <p v-if="!queue.length" class="text-sm text-gray-400 px-3 py-2">{{ $strings.MessageReadAlongQueueEmpty }}</p>
        <div v-for="link in queue" :key="link.id" class="flex items-center px-3 py-1.5 border-b border-white/5 last:border-b-0 text-sm">
          <nuxt-link :to="`/item/${link.audioLibraryItemId}`" class="text-gray-100 hover:underline truncate">{{ link.title }}</nuxt-link>
          <span v-if="link.authorName" class="text-gray-400 truncate pl-2">· {{ link.authorName }}</span>
          <div class="grow" />
          <span class="text-xs text-gray-300 pl-3 shrink-0">{{ link.status === 'aligning' ? $getString(alignerPaused ? 'LabelReadAlongPaused' : 'LabelReadAlongAligning', [Math.round((link.progress || 0) * 100)]) : $strings.LabelReadAlongQueued }}</span>
        </div>
      </div>

      <div class="flex items-center mb-4">
        <ui-text-input v-model="search" :placeholder="$strings.PlaceholderSearch" clearable class="w-full max-w-md text-sm h-8" />
        <p class="text-xs text-gray-400 pl-3 shrink-0">{{ filteredResults.length }} / {{ results.length }}</p>
      </div>

      <div class="relative" style="min-height: 160px">
        <p v-if="!loading && !filteredResults.length" class="text-center text-base text-gray-300 py-8">{{ search ? $strings.MessageNoItemsFound : $strings.MessageReadAlongNoMatches }}</p>

        <table v-if="filteredResults.length" class="w-full text-xs">
          <tr v-for="result in filteredResults" :key="result.id" class="border-b border-white/5 hover:bg-white/5">
            <td class="py-1.5 pl-1" style="width: 48px; min-width: 48px">
              <img :src="coverSrc(result.id)" class="block object-cover rounded-xs bg-primary" :style="{ width: '44px', minWidth: '44px', height: 44 * bookCoverAspectRatio + 'px' }" @error="$event.target.src = $store.getters['globals/getPlaceholderCoverSrc']" />
            </td>
            <td class="px-2 py-1.5 w-1/2 max-w-0">
              <nuxt-link :to="`/item/${result.id}`" class="block text-sm text-gray-100 hover:underline truncate">{{ result.title }}</nuxt-link>
              <p class="text-gray-400 truncate">{{ result.authorName }}</p>
            </td>
            <td class="px-2 py-1.5 w-1/2 max-w-0">
              <select v-if="result.matches.length > 1" v-model="selectedMatch[result.id]" class="w-full rounded-sm bg-primary text-gray-200 border border-gray-600 px-2 py-1 text-xs">
                <option v-for="match in result.matches" :key="match.id" :value="match.id">{{ matchLabel(match) }}</option>
              </select>
              <template v-else>
                <nuxt-link :to="`/item/${result.matches[0].id}`" class="block text-sm text-gray-100 hover:underline truncate">{{ result.matches[0].sameItem ? $strings.LabelReadAlongSameItemEpub : result.matches[0].title }}</nuxt-link>
                <p class="text-gray-400 truncate">{{ result.matches[0].authorName }} · {{ $getString('LabelReadAlongMatchScore', [Math.round(result.matches[0].score * 100)]) }}</p>
              </template>
            </td>
            <td class="w-px pr-2 py-1.5">
              <ui-btn small :loading="linkingId === result.id" :disabled="queueFull || !!linkingId" @click="link(result)">{{ $strings.ButtonReadAlongLink }}</ui-btn>
            </td>
          </tr>
        </table>

        <div v-if="loading" class="absolute top-0 left-0 w-full h-full bg-black/25 flex items-center justify-center">
          <ui-loading-indicator />
        </div>
      </div>
    </app-settings-content>
  </div>
</template>

<script>
export default {
  asyncData({ store, redirect }) {
    if (!store.getters['user/getIsAdminOrUp']) {
      redirect('/')
    }
  },
  data() {
    return {
      loading: false,
      results: [],
      queue: [],
      queueLimit: 5,
      // null when the aligner cannot be reached, which hides the pause button
      alignerPaused: null,
      pausing: false,
      selectedMatch: {},
      linkingId: null,
      search: ''
    }
  },
  computed: {
    queueFull() {
      return this.queue.length >= this.queueLimit
    },
    filteredResults() {
      const query = (this.search || '').trim().toLocaleLowerCase()
      if (!query) return this.results
      const matches = (value) => !!value && String(value).toLocaleLowerCase().includes(query)
      return this.results.filter((r) => matches(r.title) || matches(r.authorName) || r.matches.some((m) => matches(m.title)))
    },
    bookCoverAspectRatio() {
      return this.$store.getters['libraries/getBookCoverAspectRatio']
    }
  },
  methods: {
    coverSrc(libraryItemId) {
      return this.$store.getters['globals/getLibraryItemCoverSrcById'](libraryItemId)
    },
    matchLabel(match) {
      const title = match.sameItem ? this.$strings.LabelReadAlongSameItemEpub : match.title
      return `${title}${match.authorName ? ` · ${match.authorName}` : ''} (${Math.round(match.score * 100)}%)`
    },
    setQueue(data) {
      this.queue = data.queue
      this.queueLimit = data.queueLimit
      this.alignerPaused = data.alignerPaused ?? null
    },
    async togglePaused() {
      this.pausing = true
      try {
        this.setQueue(await this.$axios.$post(this.alignerPaused ? '/api/readalong/resume' : '/api/readalong/pause'))
      } catch (error) {
        this.$toast.error(error.response?.data || error.message)
      }
      this.pausing = false
    },
    readAlongPaused(data) {
      this.alignerPaused = data.paused
    },
    async load() {
      this.loading = true
      try {
        const data = await this.$axios.$get('/api/readalong/matches')
        this.results = data.results
        this.selectedMatch = Object.fromEntries(data.results.map((r) => [r.id, r.matches[0].id]))
        this.setQueue(data)
      } catch (error) {
        console.error('Failed to load read-along matches', error)
        this.$toast.error(error.response?.data || error.message)
      }
      this.loading = false
    },
    async loadQueue() {
      try {
        this.setQueue(await this.$axios.$get('/api/readalong/queue'))
      } catch (error) {
        console.error('Failed to load read-along queue', error)
      }
    },
    async link(result) {
      this.linkingId = result.id
      try {
        const data = await this.$axios.$post('/api/readalong/link', { audioLibraryItemId: result.id, ebookLibraryItemId: this.selectedMatch[result.id] })
        this.setQueue(data)
        // Both books are linked now, so drop every row that used either of them
        const ebookId = this.selectedMatch[result.id]
        this.results = this.results
          .filter((r) => r.id !== result.id && r.id !== ebookId)
          .map((r) => ({ ...r, matches: r.matches.filter((m) => m.id !== ebookId) }))
          .filter((r) => r.matches.length)
        this.results.forEach((r) => {
          if (!r.matches.some((m) => m.id === this.selectedMatch[r.id])) this.selectedMatch[r.id] = r.matches[0].id
        })
      } catch (error) {
        this.$toast.error(error.response?.data || error.message)
        this.loadQueue()
      }
      this.linkingId = null
    }
  },
  mounted() {
    this.load()
    this.$root.socket.on('readalong_updated', this.loadQueue)
    this.$root.socket.on('readalong_paused', this.readAlongPaused)
  },
  beforeDestroy() {
    this.$root.socket.off('readalong_updated', this.loadQueue)
    this.$root.socket.off('readalong_paused', this.readAlongPaused)
  }
}
</script>
