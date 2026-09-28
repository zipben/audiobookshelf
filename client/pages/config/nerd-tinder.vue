<template>
  <div>
    <app-settings-content :header-text="$strings.HeaderNerdTinder" :description="$strings.MessageNerdTinderDescription">
      <div class="flex flex-wrap items-end -mx-1 mb-4">
        <div class="w-full sm:w-72 px-1 mb-2 sm:mb-0">
          <ui-dropdown :label="$strings.LabelLibrary" v-model="libraryId" :items="libraryItems" :disabled="deleting" small @input="libraryChanged" />
        </div>
        <div class="grow" />
        <p class="text-sm text-gray-300 px-1">
          {{ $getString('LabelNerdTinderKept', [keptIds.length]) }} &middot; <span :class="toDelete.length ? 'text-error' : ''">{{ $getString('LabelNerdTinderToDelete', [toDelete.length]) }}</span>
          <template v-if="remaining !== null"> &middot; {{ $getString('LabelNerdTinderRemaining', [remaining]) }}</template>
        </p>
      </div>

      <!-- Swiping -->
      <div v-if="mode === 'swipe'">
        <div class="relative flex justify-center" style="min-height: 420px">
          <transition :name="leaveDirection === 'left' ? 'swipe-left' : 'swipe-right'" mode="out-in">
            <div v-if="current" :key="current.id" class="relative w-full max-w-sm bg-primary/40 border border-white/10 rounded-lg p-4 flex flex-col items-center text-center">
              <div v-if="matchingId === current.id" class="absolute inset-0 z-10 bg-black/50 rounded-lg flex items-center justify-center">
                <ui-loading-indicator />
              </div>
              <!-- Natural aspect ratio so the whole cover shows, whatever the library's cover shape setting -->
              <img :src="coverSrc(current)" class="block rounded-sm shrink-0" style="width: auto; height: auto; max-width: 240px; max-height: 320px" @error="$event.target.src = placeholderCover" />
              <nuxt-link :to="`/item/${current.id}`" class="text-xl font-semibold text-gray-100 hover:underline break-words pt-3">{{ current.media.title }}</nuxt-link>
              <p v-if="current.media.subtitle" class="text-sm text-gray-300">{{ current.media.subtitle }}</p>
              <p class="text-base text-gray-200 pt-1">{{ current.media.authors.join(', ') || $strings.LabelUnknown }}</p>
              <p v-if="current.media.series.length" class="text-sm text-gray-400">{{ current.media.series.join(', ') }}</p>
              <p class="text-xs text-gray-400 pt-1">
                {{ current.libraryName }}<span v-if="formatSummary(current)"> &middot; {{ formatSummary(current) }}</span><span v-if="current.media.publishedYear"> &middot; {{ current.media.publishedYear }}</span>
              </p>
              <p v-if="matchStatus[current.id]" class="text-xs pt-1" :class="matchStatus[current.id].ok ? 'text-success' : 'text-warning'">{{ matchStatus[current.id].text }}</p>
              <div v-if="current.media.description" class="default-style less-spacing w-full text-left text-sm text-gray-200 whitespace-pre-line mt-3 pt-3 border-t border-white/10 overflow-y-auto pr-1" style="max-height: 200px" v-html="current.media.description" />
              <p v-else class="w-full text-sm text-gray-500 italic mt-3 pt-3 border-t border-white/10">{{ $strings.MessageNerdTinderNoDescription }}</p>
            </div>
          </transition>

          <div v-if="!current && !loading" class="text-center py-16">
            <p class="text-base text-gray-300">{{ $strings.MessageNerdTinderAllSeen }}</p>
          </div>
          <div v-if="loading && !current" class="absolute inset-0 flex items-center justify-center">
            <ui-loading-indicator />
          </div>
        </div>

        <div class="flex items-center justify-center pt-4">
          <ui-tooltip :text="`${$strings.ButtonDelete} (←)`" direction="top">
            <button type="button" class="h-14 w-14 rounded-full border-2 border-error text-error hover:bg-error/20 flex items-center justify-center disabled:opacity-40" :disabled="!current" :aria-label="$strings.ButtonDelete" @click="decide('delete')">
              <span class="material-symbols text-3xl">close</span>
            </button>
          </ui-tooltip>
          <ui-tooltip :text="`${$strings.ButtonUndo} (Backspace)`" direction="top">
            <button type="button" class="h-10 w-10 ml-6 mr-2 rounded-full border border-gray-500 text-gray-300 hover:bg-white/10 flex items-center justify-center disabled:opacity-40" :disabled="!history.length" :aria-label="$strings.ButtonUndo" @click="undo">
              <span class="material-symbols text-xl">undo</span>
            </button>
          </ui-tooltip>
          <ui-tooltip :text="`${$strings.ButtonNerdTinderRevertMatch} (↓)`" direction="top">
            <button type="button" class="h-10 w-10 mx-2 rounded-full border border-gray-500 text-gray-300 hover:bg-white/10 flex items-center justify-center disabled:opacity-40" :disabled="!current || !!matchingId || matchIndex[current.id] === undefined" :aria-label="$strings.ButtonNerdTinderRevertMatch" @click="revertCurrent">
              <span class="material-symbols text-xl">settings_backup_restore</span>
            </button>
          </ui-tooltip>
          <ui-tooltip :text="`${matchIndex[current && current.id] >= 0 ? $strings.ButtonNerdTinderNextMatch : $strings.ButtonMatch} (↑)`" direction="top">
            <button type="button" class="h-10 w-10 ml-2 mr-6 rounded-full border border-gray-500 text-gray-300 hover:bg-white/10 flex items-center justify-center disabled:opacity-40" :disabled="!current || !!matchingId" :aria-label="$strings.ButtonMatch" @click="matchCurrent">
              <span class="material-symbols text-xl">manage_search</span>
            </button>
          </ui-tooltip>
          <ui-tooltip :text="`${$strings.ButtonKeep} (→)`" direction="top">
            <button type="button" class="h-14 w-14 rounded-full border-2 border-success text-success hover:bg-success/20 flex items-center justify-center disabled:opacity-40" :disabled="!current" :aria-label="$strings.ButtonKeep" @click="decide('keep')">
              <span class="material-symbols fill text-3xl">favorite</span>
            </button>
          </ui-tooltip>
        </div>

        <div class="flex items-center justify-center pt-6">
          <ui-btn small class="mx-1" :disabled="!sessionStarted" @click="startOver">{{ $strings.ButtonStartOver }}</ui-btn>
          <ui-btn small color="bg-success" class="mx-1" :disabled="!sessionStarted" @click="mode = 'review'">{{ $strings.ButtonFinishSession }}</ui-btn>
        </div>
        <p v-if="flaggedCount" class="text-xs text-gray-400 text-center pt-4">
          {{ $getString('LabelNerdTinderFlaggedCount', [flaggedCount]) }} &middot;
          <button type="button" class="underline hover:text-gray-200" @click.stop="clearFlags">{{ $strings.ButtonNerdTinderClearFlags }}</button>
        </p>
      </div>

      <!-- Review -->
      <div v-else>
        <p class="text-sm text-gray-300 mb-3">{{ toDelete.length ? $strings.MessageNerdTinderReview : $strings.MessageNerdTinderNothingToDelete }}</p>
        <p v-if="keptToFlag.length" class="text-sm text-gray-300 mb-3">{{ $getString('MessageNerdTinderKeptWillBeFlagged', [keptToFlag.length]) }}</p>
        <div v-if="seriesAddedCount" class="flex items-start bg-warning/15 border border-warning/60 text-warning rounded-md px-3 py-2 mb-3">
          <span class="material-symbols text-xl mr-2">warning</span>
          <p class="text-sm">{{ $getString('MessageNerdTinderSeriesWarning', [seriesAddedCount]) }}</p>
        </div>
        <ul v-if="toDelete.length" class="divide-y divide-white/5 border border-white/10 rounded-md mb-4">
          <li v-for="item in toDelete" :key="item.id" class="flex items-center px-2 py-1.5 hover:bg-white/5">
            <img :src="coverSrc(item)" class="object-cover rounded-xs bg-primary shrink-0" :style="{ width: '36px', height: 36 * bookCoverAspectRatio + 'px' }" @error="$event.target.src = placeholderCover" />
            <div class="pl-3 grow min-w-0">
              <p class="text-sm text-gray-100 truncate">{{ item.media.title }}</p>
              <p class="text-xs text-gray-400 truncate">{{ item.media.authors.join(', ') }} &middot; {{ item.libraryName }}</p>
              <p v-if="item.seriesAdded" class="text-xs text-warning truncate">{{ $getString('LabelNerdTinderAddedWithSeries', [item.seriesAdded.series, item.seriesAdded.viaTitle]) }}</p>
            </div>
            <ui-tooltip :text="$strings.ButtonNerdTinderUnmark" direction="left">
              <ui-icon-btn icon="undo" outlined :size="8" icon-font-size="1.25rem" :aria-label="$strings.ButtonNerdTinderUnmark" :disabled="deleting" @click="unmark(item)" />
            </ui-tooltip>
          </li>
        </ul>
        <div class="flex flex-wrap items-center">
          <ui-btn small class="mr-2 mb-2" :disabled="deleting" @click="mode = 'swipe'">{{ $strings.ButtonNerdTinderBackToSwiping }}</ui-btn>
          <ui-btn small class="mr-2 mb-2" :disabled="deleting" @click="startOver">{{ $strings.ButtonStartOver }}</ui-btn>
          <div class="grow" />
          <ui-btn v-if="toDelete.length" small color="bg-error" class="mb-2" :loading="deleting" @click="deleteMarked">{{ $getString('ButtonNerdTinderDeleteBooks', [toDelete.length]) }}</ui-btn>
          <ui-btn v-else small color="bg-success" class="mb-2" :loading="deleting" :disabled="!keptToFlag.length" @click="completeSession">{{ $strings.ButtonNerdTinderCompleteSession }}</ui-btn>
        </div>
      </div>
    </app-settings-content>
  </div>
</template>

<script>
const STORAGE_KEY = 'nerdTinderSession'
const BATCH_SIZE = 10

export default {
  asyncData({ store, redirect }) {
    if (!store.getters['user/getIsAdminOrUp']) {
      redirect('/')
    }
  },
  data() {
    return {
      mode: 'swipe',
      libraryId: '',
      current: null,
      queue: [],
      keptIds: [],
      toDelete: [],
      history: [],
      remaining: null,
      loading: false,
      exhausted: false,
      deleting: false,
      leaveDirection: 'left',
      matchingId: null,
      flaggedCount: 0,
      matchStatus: {},
      // Search result index applied to each book matched this session (-1 once reverted to its original details)
      matchIndex: {}
    }
  },
  computed: {
    bookCoverAspectRatio() {
      return this.$store.getters['libraries/getBookCoverAspectRatio']
    },
    placeholderCover() {
      return this.$store.getters['globals/getPlaceholderCoverSrc']
    },
    libraryItems() {
      const bookLibraries = this.$store.state.libraries.libraries.filter((lib) => lib.mediaType === 'book')
      return [{ text: this.$strings.LabelSearchAllLibraries, value: '' }, ...bookLibraries.map((lib) => ({ text: lib.name, value: lib.id }))]
    },
    keptToFlag() {
      // A kept book later pulled in by a series mark is being deleted, not kept
      const deleting = new Set(this.toDelete.map((i) => i.id))
      return [...new Set(this.keptIds)].filter((id) => !deleting.has(id))
    },
    seriesAddedCount() {
      return this.toDelete.filter((i) => i.seriesAdded).length
    },
    sessionStarted() {
      return this.keptIds.length > 0 || this.toDelete.length > 0
    }
  },
  methods: {
    coverSrc(item) {
      if (!item.media.hasCover) return this.placeholderCover
      return this.$store.getters['globals/getLibraryItemCoverSrcById'](item.id, item.updatedAt)
    },
    formatSummary(item) {
      const parts = []
      if (item.media.numAudioFiles) parts.push(`${this.$strings.LabelAudio} ${this.$elapsedPretty(item.media.duration)}`)
      if (item.media.ebookFormat) parts.push(item.media.ebookFormat.toUpperCase())
      return parts.join(' + ')
    },
    saveSession() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ libraryId: this.libraryId, keptIds: this.keptIds, toDelete: this.toDelete, matchIndex: this.matchIndex }))
      } catch (error) {
        // Remembering the session across reloads is only a convenience
      }
    },
    loadSession() {
      try {
        const session = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
        if (!session) return
        this.libraryId = session.libraryId || ''
        this.keptIds = Array.isArray(session.keptIds) ? session.keptIds : []
        this.toDelete = Array.isArray(session.toDelete) ? session.toDelete : []
        this.matchIndex = session.matchIndex && typeof session.matchIndex === 'object' ? session.matchIndex : {}
      } catch (error) {
        // Ignore unreadable or unavailable storage
      }
    },
    seenIds() {
      const ids = [...this.keptIds, ...this.toDelete.map((i) => i.id), ...this.queue.map((i) => i.id)]
      if (this.current) ids.push(this.current.id)
      return ids
    },
    async fetchMore() {
      if (this.loading || this.exhausted) return
      this.loading = true
      try {
        const data = await this.$axios.$post('/api/nerd-tinder/random', {
          libraryId: this.libraryId || undefined,
          excludeIds: this.seenIds(),
          count: BATCH_SIZE
        })
        const seen = new Set(this.seenIds())
        this.queue.push(...data.items.filter((item) => !seen.has(item.id)))
        this.remaining = data.remaining + this.queue.length + (this.current ? 1 : 0) - data.items.length
        if (!data.items.length) this.exhausted = true
      } catch (error) {
        console.error('Failed to load books', error)
        this.$toast.error(this.$strings.ToastFailedToLoadData)
      } finally {
        this.loading = false
      }
      if (!this.current) this.advance()
    },
    advance() {
      this.current = this.queue.shift() || null
      if (this.queue.length < 3) this.fetchMore()
    },
    decide(decision) {
      if (!this.current || this.mode !== 'swipe') return
      const item = this.current
      if (decision === 'keep') this.keptIds.push(item.id)
      else this.toDelete.push(item)
      this.history.push({ item, decision })
      if (decision === 'delete' && item.media.series.length) this.addSeriesBooks(item)
      if (this.remaining !== null) this.remaining = Math.max(0, this.remaining - 1)
      this.leaveDirection = decision === 'keep' ? 'right' : 'left'
      this.saveSession()
      this.advance()
    },
    async addSeriesBooks(item) {
      let data
      try {
        data = await this.$axios.$get(`/api/nerd-tinder/series-books/${item.id}`)
      } catch (error) {
        console.error('Failed to load series books', error)
        this.$toast.error(this.$strings.ToastFailedToLoadData)
        return
      }
      // The mark may have been undone while the series was loading
      if (!this.toDelete.some((i) => i.id === item.id)) return

      const alreadyMarked = new Set(this.toDelete.map((i) => i.id))
      const added = data.items.filter((sibling) => !alreadyMarked.has(sibling.id))
      if (!added.length) return
      const addedIds = new Set(added.map((i) => i.id))
      const unseenCount = added.filter((i) => !this.keptIds.includes(i.id)).length

      this.toDelete.push(...added.map((sibling) => ({ ...sibling, seriesAdded: { series: data.series.join(', '), viaId: item.id, viaTitle: item.media.title } })))
      // Series books are decided now, so they shouldn't come up for swiping
      this.queue = this.queue.filter((i) => !addedIds.has(i.id))
      if (this.remaining !== null) this.remaining = Math.max(0, this.remaining - unseenCount)
      this.saveSession()
      if (this.current && addedIds.has(this.current.id)) this.advance()
    },
    // First press matches the book; each press after that moves on to the next search result
    async matchCurrent() {
      if (!this.current || this.matchingId || this.mode !== 'swipe') return
      const item = this.current
      const provider = this.$store.getters['libraries/getLibraryProvider'](item.libraryId) || 'google'
      const fresh = this.matchIndex[item.id] === undefined
      const index = fresh ? 0 : this.matchIndex[item.id] + 1
      this.matchingId = item.id
      try {
        const data = await this.$axios.$post(`/api/nerd-tinder/items/${item.id}/match`, { provider, index, fresh })
        if (fresh) this.matchIndex = { ...this.matchIndex, [item.id]: -1 }
        if (!data.item) {
          this.setMatchStatus(item.id, false, data.warning)
        } else {
          this.applyTinderItem(item, data.item)
          this.matchIndex = { ...this.matchIndex, [item.id]: data.index }
          const text = `${this.$strings.LabelMatched} (${provider}) ${this.$getString('LabelNerdTinderMatchOf', [data.index + 1, data.matchCount])}`
          this.setMatchStatus(item.id, !data.warning, data.warning ? `${text}: ${data.warning}` : text)
        }
        this.saveSession()
      } catch (error) {
        console.error('Failed to match item', error)
        this.setMatchStatus(item.id, false, this.$strings.ToastFailedToUpdate)
      } finally {
        this.matchingId = null
      }
    },
    async revertCurrent() {
      if (!this.current || this.matchingId || this.mode !== 'swipe') return
      const item = this.current
      if (this.matchIndex[item.id] === undefined) return
      this.matchingId = item.id
      try {
        const data = await this.$axios.$post(`/api/nerd-tinder/items/${item.id}/revert`)
        this.applyTinderItem(item, data.item)
        this.matchIndex = { ...this.matchIndex, [item.id]: -1 }
        this.setMatchStatus(item.id, true, this.$strings.MessageNerdTinderRevertedMatch)
        this.saveSession()
      } catch (error) {
        console.error('Failed to revert match', error)
        this.setMatchStatus(item.id, false, this.$strings.ToastFailedToUpdate)
      } finally {
        this.matchingId = null
      }
    },
    setMatchStatus(itemId, ok, text) {
      this.matchStatus = { ...this.matchStatus, [itemId]: { ok, text } }
    },
    // Copy the book's updated details onto the card
    applyTinderItem(item, updated) {
      item.updatedAt = updated.updatedAt || Date.now()
      Object.assign(item.media, updated.media)
    },
    undo() {
      const last = this.history.pop()
      if (!last) return
      if (last.decision === 'keep') {
        this.keptIds = this.keptIds.filter((id) => id !== last.item.id)
      } else {
        // Also drop the series books this mark pulled in
        const pulledIn = this.toDelete.filter((i) => i.seriesAdded?.viaId === last.item.id)
        this.toDelete = this.toDelete.filter((i) => i.id !== last.item.id && i.seriesAdded?.viaId !== last.item.id)
        if (this.remaining !== null) this.remaining += pulledIn.filter((i) => !this.keptIds.includes(i.id)).length
      }
      if (this.current) this.queue.unshift(this.current)
      this.current = last.item
      if (this.remaining !== null) this.remaining++
      this.saveSession()
    },
    unmark(item) {
      // Treat it as kept so it doesn't come round again this session
      this.toDelete = this.toDelete.filter((i) => i.id !== item.id)
      this.keptIds.push(item.id)
      this.history = this.history.filter((h) => h.item.id !== item.id)
      this.saveSession()
    },
    resetBrowsing() {
      this.current = null
      this.queue = []
      this.remaining = null
      this.exhausted = false
      this.fetchMore()
    },
    libraryChanged() {
      // Decisions so far are kept; only the pile of upcoming books changes
      this.saveSession()
      this.resetBrowsing()
    },
    startOver() {
      this.keptIds = []
      this.toDelete = []
      this.history = []
      this.matchIndex = {}
      this.mode = 'swipe'
      this.saveSession()
      this.resetBrowsing()
    },
    async flagKept() {
      const data = await this.$axios.$post('/api/nerd-tinder/complete', { keptIds: this.keptToFlag })
      this.flaggedCount = data.flaggedCount
      return data.flagged
    },
    async completeSession() {
      this.deleting = true
      try {
        const flagged = await this.flagKept()
        this.$toast.success(this.$getString('ToastNerdTinderSessionComplete', [flagged]))
        this.startOver()
      } catch (error) {
        console.error('Failed to complete session', error)
        this.$toast.error(this.$strings.ToastFailedToUpdate)
      } finally {
        this.deleting = false
      }
    },
    async loadFlaggedCount() {
      try {
        const data = await this.$axios.$get('/api/nerd-tinder/kept')
        this.flaggedCount = data.flaggedCount
      } catch (error) {
        console.error('Failed to load kept flag count', error)
      }
    },
    clearFlags() {
      this.$store.commit('globals/setConfirmPrompt', {
        message: this.$getString('MessageNerdTinderConfirmClearFlags', [this.flaggedCount]),
        callback: async (confirmed) => {
          if (!confirmed) return
          try {
            await this.$axios.$delete('/api/nerd-tinder/kept')
            this.flaggedCount = 0
            this.resetBrowsing()
          } catch (error) {
            console.error('Failed to clear kept flags', error)
            this.$toast.error(this.$strings.ToastFailedToUpdate)
          }
        },
        type: 'yesNo'
      })
    },
    async deleteMarked() {
      if (!this.toDelete.length) return
      this.deleting = true
      try {
        const data = await this.$axios.$post('/api/nerd-tinder/delete', { libraryItemIds: this.toDelete.map((i) => i.id) })
        this.$toast.success(this.$getString('ToastNerdTinderDeleted', [data.deletedCount]))
        try {
          const flagged = await this.flagKept()
          this.$toast.success(this.$getString('ToastNerdTinderSessionComplete', [flagged]))
        } catch (error) {
          console.error('Failed to flag kept books', error)
          this.$toast.error(this.$strings.ToastFailedToUpdate)
        }
        this.startOver()
      } catch (error) {
        console.error('Failed to delete books', error)
        const errorMsg = error.response?.data
        this.$toast.error(typeof errorMsg === 'string' && errorMsg ? errorMsg : this.$strings.ToastFailedToUpdate)
      } finally {
        this.deleting = false
      }
    },
    keydown(event) {
      if (this.mode !== 'swipe' || event.ctrlKey || event.metaKey || event.altKey) return
      const tag = (event.target?.tagName || '').toLowerCase()
      if (['input', 'textarea', 'select'].includes(tag) || event.target?.isContentEditable) return
      if (event.key === 'ArrowLeft') this.decide('delete')
      else if (event.key === 'ArrowRight') this.decide('keep')
      else if (event.key === 'Backspace') this.undo()
      else if (event.key === 'ArrowUp') this.matchCurrent()
      else if (event.key === 'ArrowDown') this.revertCurrent()
      else return
      event.preventDefault()
    }
  },
  mounted() {
    this.loadSession()
    this.fetchMore()
    this.loadFlaggedCount()
    window.addEventListener('keydown', this.keydown)
  },
  beforeDestroy() {
    window.removeEventListener('keydown', this.keydown)
  }
}
</script>

<style scoped>
.swipe-left-leave-active,
.swipe-right-leave-active {
  transition: transform 0.18s ease-in, opacity 0.18s ease-in;
}
.swipe-left-leave-to {
  transform: translateX(-120px) rotate(-6deg);
  opacity: 0;
}
.swipe-right-leave-to {
  transform: translateX(120px) rotate(6deg);
  opacity: 0;
}
.swipe-left-enter-active,
.swipe-right-enter-active {
  transition: opacity 0.15s ease-out;
}
.swipe-left-enter,
.swipe-right-enter {
  opacity: 0;
}
</style>
