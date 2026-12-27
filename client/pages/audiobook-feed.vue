<template>
  <div id="page-wrapper" class="page p-6 overflow-y-auto relative" :class="streamLibraryItem ? 'streaming' : ''">
    <div class="w-full max-w-4xl mx-auto">
      <div class="flex items-center justify-between flex-wrap gap-2">
        <h1 class="text-2xl">New Audiobooks</h1>
        <div class="flex items-center space-x-3 text-xs text-gray-400">
          <span v-if="checking">Checking feeds...</span>
          <span v-else-if="feedCheckedAt">Checked {{ ago(feedCheckedAt) }}</span>
          <ui-btn small :loading="checking" @click="checkNow">Check now</ui-btn>
        </div>
      </div>

      <div class="flex items-center flex-wrap gap-x-4 gap-y-2 my-4">
        <div class="flex-grow min-w-48">
          <ui-text-input v-model="query" placeholder="Filter..." @input="queueLoad" />
        </div>
        <ui-checkbox v-model="showOwned" label="Books I own" checkbox-bg="bg" small @input="load" />
        <ui-checkbox v-model="showForeign" label="Non-English" checkbox-bg="bg" small @input="load" />
        <ui-checkbox v-model="showDismissed" label="Dismissed" checkbox-bg="bg" small @input="load" />
      </div>

      <div v-if="genreCounts.length" class="flex flex-wrap gap-1.5 mb-3">
        <button class="px-2 py-0.5 rounded-full text-xs border" :class="!activeGenres ? 'bg-white/20 border-white/40 text-white' : 'border-white/10 text-gray-400 hover:text-white'" @click="setGenres([])">All {{ items.length }}</button>
        <button v-for="g in genreCounts" :key="g.name" class="px-2 py-0.5 rounded-full text-xs border" :class="genreClass(g)" @click="toggleGenre(g.name)">{{ g.name }} {{ g.count }}</button>
      </div>

      <p v-if="!loading && hiddenOwned && !showOwned" class="text-xs text-gray-500 mb-2">{{ hiddenOwned }} upload{{ hiddenOwned === 1 ? '' : 's' }} of books you already own hidden.</p>

      <div v-if="shownItems.length" class="bg-primary/20 rounded-lg overflow-hidden">
        <div v-for="item in shownItems" :key="item.id" class="flex items-start px-3 py-3 border-b border-gray-600/50 last:border-b-0" :class="{ 'opacity-50': item.dismissed }">
          <div class="w-16 h-16 shrink-0 mr-3 rounded overflow-hidden bg-white/5 flex items-center justify-center">
            <img v-if="item.info && item.info.cover" :src="item.info.cover" class="w-full h-full object-cover" loading="lazy" />
            <span v-else class="material-symbols text-3xl text-white/20">headphones</span>
          </div>
          <div class="flex-grow min-w-0">
            <div class="flex items-center min-w-0">
              <p class="text-sm font-medium text-white truncate" :title="item.name">{{ item.bookTitle }}</p>
              <span v-if="isNew(item)" class="ml-2 shrink-0 px-1 rounded text-xxs bg-yellow-400/30 text-yellow-200">NEW</span>
              <nuxt-link v-if="item.libraryMatches && item.libraryMatches.length" :to="`/item/${item.libraryMatches[0].libraryItemId}`" class="ml-1 shrink-0 flex items-center text-success hover:text-white" :title="'In library: ' + item.libraryMatches.map((m) => m.libraryName).join(', ')">
                <span class="material-symbols text-base">check_circle</span>
              </nuxt-link>
            </div>
            <p class="text-xs text-gray-300 truncate">{{ displayAuthor(item) }}<span v-if="item.info && item.info.narrator" class="text-gray-400">{{ displayAuthor(item) ? ' · ' : '' }}Narrated by {{ item.info.narrator }}</span><span v-if="item.info && item.info.duration" class="text-gray-400"> · {{ runtime(item.info.duration) }}</span></p>
            <p class="text-xs text-gray-500 truncate" :title="item.name">
              <span class="px-1 rounded mr-1" :class="item.lastResort ? 'bg-orange-600/40 text-orange-200' : 'bg-white/10 text-gray-300'">{{ item.indexerName }}{{ item.lastResort ? ' · last resort' : '' }}</span>
              <span v-if="item.format">{{ item.format }}<span v-if="item.bitrate"> {{ item.bitrate }}</span> · </span>{{ size(item.size) }} · {{ item.seeders }} seeders · {{ ago(item.publishedAt) }}
              <span v-if="item.language !== 'en'"> · non-English?</span>
            </p>
            <p v-if="rowGenres(item).length" class="text-xs text-gray-400 truncate">{{ rowGenres(item).join(' · ') }}</p>
            <p v-if="item.info && item.info.description" class="text-xs text-gray-400 mt-1 cursor-pointer" :style="expanded[item.id] ? '' : clampStyle" :title="expanded[item.id] ? '' : 'Click to read more'" @click="$set(expanded, item.id, !expanded[item.id])">{{ item.info.description }}</p>
          </div>
          <div class="shrink-0 flex items-center space-x-2 pl-3">
            <nuxt-link v-if="item.requestId" to="/wishlist" class="text-xs text-green-400 hover:underline">Grabbed</nuxt-link>
            <ui-btn v-else small :color="item.lastResort ? 'bg-primary' : 'bg-success'" @click="startGrab(item)">Grab this</ui-btn>
            <button class="text-gray-400 hover:text-white p-1" :title="item.dismissed ? 'Restore' : 'Dismiss'" @click="dismiss(item)">
              <span class="material-symbols text-base">{{ item.dismissed ? 'undo' : 'close' }}</span>
            </button>
          </div>
        </div>
      </div>
      <div v-else-if="!loading" class="text-center py-8 text-gray-400">
        <span class="material-symbols text-5xl">inbox</span>
        <p class="mt-2">Nothing here{{ feedCheckedAt ? '' : ' yet — the feeds are checked every 30 minutes' }}.</p>
      </div>
    </div>

    <modals-wishlist-edition-modal v-model="editionModal.show" :book="editionModal.book" :libraries="fetchLibraries" :fetch-library-ids="fetchLibraryIds" @chosen="onEditionChosen" />
  </div>
</template>

<script>
export default {
  data() {
    return {
      loading: false,
      items: [],
      hiddenOwned: 0,
      query: '',
      showOwned: false,
      showForeign: false,
      showDismissed: false,
      feedCheckedAt: null,
      seenAtOnOpen: null,
      checking: false,
      loadTimeout: null,
      fetchLibraryIds: [],
      libraries: [],
      editionModal: { show: false, book: null },
      expanded: {},
      clampStyle: 'display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;',
      grabbingItem: null,
      selectedGenres: []
    }
  },
  computed: {
    streamLibraryItem() {
      return this.$store.state.streamLibraryItem
    },
    userIsAdminOrUp() {
      return this.$store.getters['user/getIsAdminOrUp']
    },
    lastResortGenres() {
      return new Set(this.items.filter((i) => i.lastResort).map((i) => i.indexerName))
    },
    genreCounts() {
      const counts = {}
      for (const item of this.items) for (const g of item.genres || []) counts[g] = (counts[g] || 0) + 1
      // Biggest first; last-resort indexers (TorrentDay) at the end
      return Object.entries(counts)
        .map(([name, count]) => ({ name, count, lastResort: this.lastResortGenres.has(name) }))
        .sort((a, b) => a.lastResort - b.lastResort || b.count - a.count || a.name.localeCompare(b.name))
    },
    activeGenres() {
      return this.selectedGenres.some((g) => this.genreCounts.some((c) => c.name === g))
    },
    shownItems() {
      const present = new Set(this.genreCounts.map((g) => g.name))
      const wanted = new Set(this.selectedGenres.filter((g) => present.has(g)))
      if (!wanted.size) return this.items
      return this.items.filter((i) => (i.genres || []).some((g) => wanted.has(g)))
    },
    fetchLibraries() {
      return this.libraries.filter((l) => this.fetchLibraryIds.includes(l.id))
    }
  },
  methods: {
    genreClass(g) {
      const on = this.selectedGenres.includes(g.name)
      if (g.lastResort) return on ? 'bg-orange-600/50 border-orange-400 text-orange-100' : 'border-orange-600/50 text-orange-300 hover:text-orange-100'
      return on ? 'bg-white/20 border-white/40 text-white' : 'border-white/10 text-gray-400 hover:text-white'
    },
    toggleGenre(name) {
      const set = new Set(this.selectedGenres)
      set.has(name) ? set.delete(name) : set.add(name)
      this.setGenres([...set])
    },
    setGenres(list) {
      this.selectedGenres = list
      localStorage.setItem('audiobookFeedGenres', JSON.stringify(list))
    },
    rowGenres(item) {
      return (item.genres || []).filter((g) => g !== item.indexerName)
    },
    size(bytes) {
      if (!bytes) return '?'
      const gb = bytes / 1024 ** 3
      return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`
    },
    displayAuthor(item) {
      return item.author || item.info?.author || ''
    },
    runtime(min) {
      const h = Math.floor(min / 60)
      return h ? `${h}h ${min % 60}m` : `${min}m`
    },
    ago(date) {
      const min = Math.round((Date.now() - new Date(date).getTime()) / 60000)
      if (min < 60) return `${Math.max(min, 1)}m ago`
      if (min < 48 * 60) return `${Math.round(min / 60)}h ago`
      return `${Math.round(min / 1440)}d ago`
    },
    isNew(item) {
      return this.seenAtOnOpen && new Date(item.createdAt) > new Date(this.seenAtOnOpen)
    },
    queueLoad() {
      clearTimeout(this.loadTimeout)
      this.loadTimeout = setTimeout(() => this.load(), 300)
    },
    async load() {
      this.loading = true
      try {
        const params = { q: this.query || undefined, showOwned: this.showOwned ? 1 : undefined, showForeign: this.showForeign ? 1 : undefined, showDismissed: this.showDismissed ? 1 : undefined }
        const data = await this.$axios.$get('/api/audiobook-fetch/feed', { params })
        this.items = data.items || []
        this.hiddenOwned = data.hiddenOwned || 0
        this.feedCheckedAt = data.feedCheckedAt
        this.checking = data.checking
        if (this.seenAtOnOpen === null) this.seenAtOnOpen = data.feedSeenAt || ''
      } catch (error) {
        this.$toast.error(error.response?.data?.error || 'Could not load the feed')
      } finally {
        this.loading = false
      }
    },
    async checkNow() {
      this.checking = true
      await this.$axios.$post('/api/audiobook-fetch/feed/check').catch(() => {})
      this.$toast.info('Checking feeds - AudioBook Bay can take a minute')
    },
    onFeedUpdated() {
      this.checking = false
      this.load()
    },
    async dismiss(item) {
      try {
        const data = await this.$axios.$post(`/api/audiobook-fetch/feed/${item.id}/dismiss`, { dismissed: !item.dismissed })
        if (data.item.dismissed && !this.showDismissed) this.items = this.items.filter((i) => i.id !== item.id)
        else Object.assign(item, { dismissed: data.item.dismissed })
      } catch (error) {
        this.$toast.error('Could not dismiss')
      }
    },
    startGrab(item) {
      this.grabbingItem = item
      // The Audible match (when there is one) makes a cleaner edition search than the release name
      const title = item.info?.title || item.bookTitle
      this.editionModal = { show: true, book: { title, author: this.displayAuthor(item) } }
    },
    async onEditionChosen({ request }) {
      const item = this.grabbingItem
      if (!item || !request) {
        this.$toast.error('Choose a library with automatic fetching to grab')
        return
      }
      try {
        const data = await this.$axios.$post(`/api/audiobook-fetch/feed/${item.id}/grab`, { requestId: request.id })
        Object.assign(item, { requestId: data.item.requestId })
        this.$toast.success(`Sent "${item.bookTitle}" to the seedbox`)
      } catch (error) {
        this.$toast.error(error.response?.data?.error || 'Grab failed')
      }
    }
  },
  async mounted() {
    if (!this.userIsAdminOrUp) return this.$router.replace('/')
    try {
      this.selectedGenres = JSON.parse(localStorage.getItem('audiobookFeedGenres') || '[]')
    } catch (error) {
      this.selectedGenres = []
    }
    const [config, libs] = await Promise.all([this.$axios.$get('/api/audiobook-fetch/config').catch(() => ({})), this.$axios.$get('/api/libraries').catch(() => ({}))])
    this.fetchLibraryIds = config.libraryIds || []
    this.libraries = libs.libraries || []
    await this.load()
    // Opening the page counts as seeing what's in it (the NEW tags stay for this visit)
    await this.$axios.$post('/api/audiobook-fetch/feed/seen').catch(() => {})
    this.$root.socket?.on('audiobook_feed_updated', this.onFeedUpdated)
    this.$eventBus?.$emit('audiobook-feed-seen')
  },
  beforeDestroy() {
    this.$root.socket?.off('audiobook_feed_updated', this.onFeedUpdated)
    clearTimeout(this.loadTimeout)
  }
}
</script>
