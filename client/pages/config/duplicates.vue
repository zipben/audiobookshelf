<template>
  <div>
    <app-settings-content :header-text="$strings.HeaderDuplicates" :description="$strings.MessageDuplicatesDescription">
      <template #header-items>
        <div class="grow" />
        <ui-btn small :loading="loading" @click="loadDuplicates">{{ $strings.ButtonRefresh }}</ui-btn>
      </template>

      <div class="flex items-center mb-4">
        <ui-text-input v-model="search" :placeholder="$strings.PlaceholderSearch" clearable class="w-full max-w-md text-sm h-8" />
        <p v-if="search" class="text-xs text-gray-400 pl-3 shrink-0">{{ filteredGroups.length }} / {{ groups.length }}</p>
        <ui-checkbox v-model="includeAuthor" :disabled="loading" small :label="$strings.LabelDuplicatesIncludeAuthor" checkbox-bg="primary" class="ml-4 shrink-0" @input="includeAuthorChanged" />
      </div>

      <div class="relative pr-6" style="min-height: 160px">
        <div v-if="!loading && !filteredGroups.length" class="text-center py-8">
          <p class="text-base text-gray-300">{{ search ? $strings.MessageNoItemsFound : $strings.MessageNoDuplicatesFound }}</p>
        </div>

        <div v-for="group in filteredGroups" :key="group.key" :ref="`group-${group.key}`" class="mb-4 border border-white/10 rounded-md">
          <div class="flex items-center pl-3 pr-1 py-1 bg-primary/40 border-b border-white/10 rounded-t-md">
            <p class="text-sm font-semibold text-gray-100 truncate">{{ group.items[0].media.title }}</p>
            <span class="text-xs text-gray-400 pl-2 shrink-0">({{ group.items.length }})</span>
            <span class="text-xs text-gray-400 pl-2 shrink-0">{{ group.kind === 'audiobook' ? $strings.LabelAudio : $strings.LabelEbook }}</span>
            <p v-if="numSelected(group)" class="text-xs text-gray-300 pl-3 shrink-0">{{ $getString('MessageItemsSelected', [numSelected(group)]) }}</p>
            <div class="grow" />
            <ui-context-menu-dropdown :items="groupMenuItems(group)" :menu-width="160" @action="({ action }) => groupMenuAction(group, action)" />
          </div>

          <table class="w-full text-xs">
            <tr v-for="item in group.items" :key="item.id" class="border-b border-white/5 last:border-b-0 hover:bg-white/5">
              <td class="w-8 pl-3 py-1.5">
                <ui-checkbox v-model="selected[item.id]" small checkbox-bg="primary" @input="itemToggled" />
              </td>
              <td class="py-1.5" style="width: 48px; min-width: 48px">
                <img :src="coverSrc(item)" class="block object-cover rounded-xs bg-primary" :style="{ width: '44px', minWidth: '44px', height: 44 * bookCoverAspectRatio + 'px' }" @error="$event.target.src = $store.getters['globals/getPlaceholderCoverSrc']" />
              </td>
              <td class="px-2 py-1.5 min-w-0" style="min-width: 200px">
                <nuxt-link :to="`/item/${item.id}`" class="text-sm text-gray-100 hover:underline">{{ item.media.title }}</nuxt-link>
                <p class="text-gray-400 truncate">{{ item.media.authors.join(', ') }}</p>
                <p v-if="matchStatus[item.id]" class="text-xs" :class="matchStatus[item.id].ok ? 'text-success' : 'text-warning'">{{ matchStatus[item.id].text }}</p>
              </td>
              <td class="px-2 py-1.5 text-gray-300 whitespace-nowrap">{{ item.libraryName }}</td>
              <td class="px-2 py-1.5 text-gray-300 whitespace-nowrap">{{ formatSummary(item) }}</td>
              <td class="px-2 py-1.5 text-gray-400 whitespace-nowrap hidden md:table-cell">{{ $bytesPretty(item.size) }}</td>
              <td class="px-2 py-1.5 text-gray-500 hidden lg:table-cell max-w-0 w-1/3">
                <p class="truncate" :title="item.path">{{ item.relPath }}</p>
              </td>
              <td class="w-px pr-2 py-1.5 whitespace-nowrap">
                <div class="flex items-center">
                  <ui-tooltip :text="$strings.ButtonMatch" direction="top">
                    <ui-icon-btn icon="manage_search" outlined :size="8" icon-font-size="1.25rem" class="mx-0.5" :aria-label="$strings.ButtonMatch" :loading="!!matchingIds[item.id]" :disabled="!!keepingItemId" @click="matchItem(item)" />
                  </ui-tooltip>
                  <ui-tooltip :text="$strings.ButtonKeepThisOne" direction="top">
                    <ui-icon-btn icon="check_circle" outlined :size="8" icon-font-size="1.25rem" class="mx-0.5 text-success" :aria-label="$strings.ButtonKeepThisOne" :loading="keepingItemId === item.id" :disabled="!!keepingItemId || !!matchingIds[item.id]" @click="keepItem(group, item)" />
                  </ui-tooltip>
                </div>
              </td>
            </tr>
          </table>
        </div>

        <div v-if="loading" class="absolute top-0 left-0 w-full h-full bg-black/25 flex items-center justify-center">
          <ui-loading-indicator />
        </div>
      </div>
    </app-settings-content>

    <div v-if="showAlphabetRail" class="fixed z-40 flex flex-col items-center justify-between py-1 w-5 rounded-full bg-black/30 select-none" :style="{ top: railTop + 'px', right: railRight + 'px', height: railHeight + 'px' }">
      <button v-for="(letter, rank) in alphabetLetters" :key="letter" type="button" class="w-full flex-1 flex items-center justify-center font-mono leading-none hover:text-yellow-300" :class="rank === currentLetterRank ? 'text-yellow-300 font-bold' : lettersPresent[rank] ? 'text-gray-300' : 'text-gray-600'" style="font-size: 0.7rem" :aria-label="`Jump to ${letter}`" @click="jumpToLetter(rank)">{{ letter }}</button>
    </div>

    <modals-merge-duplicates-modal v-model="showMergeModal" :items="mergeItems" @merged="loadDuplicates" />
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
      groups: [],
      selected: {},
      showMergeModal: false,
      keepingItemId: null,
      matchingIds: {},
      search: '',
      includeAuthor: false,
      alphabetLetters: ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
      currentLetterRank: -1,
      railTop: 0,
      railRight: 0,
      railHeight: 0,
      scrollFrame: null,
      matchStatus: {},
      mergeItems: []
    }
  },
  watch: {
    search() {
      this.$nextTick(this.updateCurrentLetter)
    }
  },
  computed: {
    filteredGroups() {
      const query = (this.search || '').trim().toLocaleLowerCase()
      if (!query) return this.groups
      const matches = (value) => !!value && String(value).toLocaleLowerCase().includes(query)
      return this.groups.filter((group) => matches(group.title) || group.items.some((item) => matches(item.media.title) || item.media.authors.some(matches) || matches(item.relPath) || matches(item.libraryName)))
    },
    lettersPresent() {
      const present = this.alphabetLetters.map(() => false)
      this.filteredGroups.forEach((group) => (present[this.letterRank(group)] = true))
      return present
    },
    showAlphabetRail() {
      // Only worth showing when the list is longer than a few screens
      return this.filteredGroups.length > 20 && this.railHeight > 200
    },
    bookCoverAspectRatio() {
      return this.$store.getters['libraries/getBookCoverAspectRatio']
    }
  },
  methods: {
    // Force reactivity recompute (checkbox v-model on object keys)
    itemToggled() {
      this.selected = { ...this.selected }
    },
    selectedItems(group) {
      return group.items.filter((item) => this.selected[item.id])
    },
    numSelected(group) {
      return this.selectedItems(group).length
    },
    groupMenuItems(group) {
      const numSelected = this.numSelected(group)
      return [
        { text: this.$strings.LabelSelectAll, action: 'select-all', disabled: numSelected === group.items.length },
        { text: this.$strings.ButtonClearSelection, action: 'clear-selection', disabled: !numSelected },
        { text: `${this.$strings.ButtonMergeSelected}${numSelected ? ` (${numSelected})` : ''}`, action: 'merge-selected', disabled: numSelected < 2 },
        { text: this.$strings.ButtonMergeAll, action: 'merge-all' },
        { text: this.$strings.ButtonDeleteAllCopies, action: 'delete-all' }
      ]
    },
    groupMenuAction(group, action) {
      if (action === 'select-all' || action === 'clear-selection') {
        const selected = { ...this.selected }
        group.items.forEach((item) => (selected[item.id] = action === 'select-all'))
        this.selected = selected
      } else if (action === 'merge-selected') {
        this.openMerge(this.selectedItems(group))
      } else if (action === 'merge-all') {
        this.openMerge(group.items)
      } else if (action === 'delete-all') {
        this.$store.commit('globals/setConfirmPrompt', {
          message: this.$getString('MessageConfirmDeleteAllCopies', [group.items.length, group.items[0].media.title]),
          callback: (confirmed) => {
            if (confirmed) this.deleteAllCopies(group)
          },
          type: 'yesNo'
        })
      }
    },
    openMerge(items) {
      if (items.length < 2) return
      this.mergeItems = items
      this.showMergeModal = true
    },
    coverSrc(item) {
      if (!item.media.hasCover) return this.$store.getters['globals/getPlaceholderCoverSrc']
      return this.$store.getters['globals/getLibraryItemCoverSrcById'](item.id, item.updatedAt)
    },
    formatSummary(item) {
      const parts = []
      if (item.media.numAudioFiles) parts.push(`${this.$strings.LabelAudio} ${this.$elapsedPretty(item.media.duration)}`)
      if (item.media.ebookFormat) parts.push(item.media.ebookFormat.toUpperCase())
      return parts.join(' + ') || '—'
    },
    async matchItem(item) {
      if (this.matchingIds[item.id]) return
      const provider = this.$store.getters['libraries/getLibraryProvider'](item.libraryId) || 'google'
      this.matchingIds = { ...this.matchingIds, [item.id]: true }
      try {
        const data = await this.$axios.$post(`/api/items/${item.id}/match`, { provider, overrideCover: true, overrideDetails: true })
        if (data.warning) {
          this.setMatchStatus(item.id, false, data.warning)
        } else if (!data.updated) {
          this.setMatchStatus(item.id, true, `${provider}: ${this.$strings.ToastNoUpdatesNecessary}`)
        } else {
          this.applyMatchedItem(item, data.libraryItem)
          this.setMatchStatus(item.id, true, `${this.$strings.LabelMatched} (${provider})`)
        }
      } catch (error) {
        console.error('Failed to match item', error)
        this.setMatchStatus(item.id, false, this.$strings.ToastFailedToUpdate)
      } finally {
        const matchingIds = { ...this.matchingIds }
        delete matchingIds[item.id]
        this.matchingIds = matchingIds
      }
    },
    setMatchStatus(itemId, ok, text) {
      this.matchStatus = { ...this.matchStatus, [itemId]: { ok, text } }
    },
    // Copy the matched details from the item JSON returned by the match endpoint onto the row
    applyMatchedItem(item, libraryItem) {
      const media = libraryItem.media
      const metadata = media.metadata
      item.updatedAt = libraryItem.updatedAt || Date.now()
      Object.assign(item.media, {
        title: metadata.title,
        subtitle: metadata.subtitle,
        authors: (metadata.authors || []).map((au) => au.name),
        narrators: metadata.narrators || [],
        series: (metadata.series || []).map((se) => ({ name: se.name, sequence: se.sequence || null })),
        description: metadata.description,
        publisher: metadata.publisher,
        publishedYear: metadata.publishedYear,
        isbn: metadata.isbn,
        asin: metadata.asin,
        language: metadata.language,
        genres: metadata.genres || [],
        tags: media.tags || [],
        hasCover: !!media.coverPath
      })
    },
    async deleteAllCopies(group) {
      this.loading = true
      try {
        const data = await this.$axios.$post('/api/duplicates/delete', {
          libraryItemIds: group.items.map((i) => i.id)
        })
        this.$toast.success(this.$getString('ToastKeptDuplicate', [data.deletedCount]))
        this.groups = this.groups.filter((g) => g !== group)
      } catch (error) {
        console.error('Failed to delete duplicates', error)
        const errorMsg = error.response?.data
        this.$toast.error(typeof errorMsg === 'string' && errorMsg ? errorMsg : this.$strings.ToastFailedToUpdate)
        // A partial failure can still have changed things on the server
        this.loadDuplicates()
      } finally {
        this.loading = false
      }
    },
    async keepItem(group, item) {
      if (this.keepingItemId) return
      this.keepingItemId = item.id
      try {
        await this.$axios.$post('/api/duplicates/keep', {
          keepItemId: item.id,
          libraryItemIds: group.items.map((i) => i.id)
        })
        this.$toast.success(this.$getString('ToastKeptDuplicate', [group.items.length - 1]))
        this.groups = this.groups.filter((g) => g !== group)
      } catch (error) {
        console.error('Failed to keep duplicate', error)
        const errorMsg = error.response?.data
        this.$toast.error(typeof errorMsg === 'string' && errorMsg ? errorMsg : this.$strings.ToastFailedToUpdate)
        // A partial failure can still have changed things on the server
        this.loadDuplicates()
      } finally {
        this.keepingItemId = null
      }
    },
    letterRank(group) {
      // 0 = '#', 1-26 = A-Z; accented initials count as their base letter, matching the title sort
      const char = (group.title || '').charAt(0).normalize('NFD').charAt(0).toUpperCase()
      if (char >= 'A' && char <= 'Z') return char.charCodeAt(0) - 64
      return 0
    },
    groupElement(group) {
      const ref = this.$refs[`group-${group.key}`]
      return Array.isArray(ref) ? ref[0] : ref
    },
    jumpToLetter(rank) {
      // First group at this letter, or the next letter that has groups
      const group = this.filteredGroups.find((g) => this.letterRank(g) >= rank) || this.filteredGroups[this.filteredGroups.length - 1]
      const el = group && this.groupElement(group)
      const wrapper = document.getElementById('page-wrapper')
      // Scroll only the settings pane; scrollIntoView would also scroll the app shell out of place
      if (el && wrapper) wrapper.scrollTop += el.getBoundingClientRect().top - wrapper.getBoundingClientRect().top - 8
    },
    updateCurrentLetter() {
      const wrapper = document.getElementById('page-wrapper')
      if (!wrapper) return
      const top = wrapper.getBoundingClientRect().top
      const group = this.filteredGroups.find((g) => {
        const el = this.groupElement(g)
        return el && el.getBoundingClientRect().bottom > top + 8
      })
      this.currentLetterRank = group ? this.letterRank(group) : -1
    },
    onScroll() {
      if (this.scrollFrame) return
      this.scrollFrame = requestAnimationFrame(() => {
        this.scrollFrame = null
        this.updateCurrentLetter()
      })
    },
    updateRailPosition() {
      const wrapper = document.getElementById('page-wrapper')
      if (!wrapper) return
      const rect = wrapper.getBoundingClientRect()
      const scrollbarWidth = wrapper.offsetWidth - wrapper.clientWidth
      this.railTop = rect.top + 8
      this.railRight = window.innerWidth - rect.right + scrollbarWidth + 4
      this.railHeight = rect.height - 16
    },
    includeAuthorChanged() {
      try {
        localStorage.setItem('duplicatesIncludeAuthor', this.includeAuthor ? '1' : '0')
      } catch (error) {
        // Remembering the choice is only a convenience
      }
      this.loadDuplicates()
    },
    async loadDuplicates() {
      this.loading = true
      try {
        const data = await this.$axios.$get(`/api/duplicates${this.includeAuthor ? '?includeAuthor=1' : ''}`)
        this.groups = data.groups || []
        this.selected = {}
      } catch (error) {
        console.error('Failed to load duplicates', error)
        this.$toast.error(this.$strings.ToastFailedToLoadData)
      } finally {
        this.loading = false
      }
    }
  },
  mounted() {
    try {
      this.includeAuthor = localStorage.getItem('duplicatesIncludeAuthor') === '1'
    } catch (error) {
      // Storage can be unavailable (private window etc.)
    }
    this.loadDuplicates().then(() => this.$nextTick(this.updateCurrentLetter))
    this.updateRailPosition()
    window.addEventListener('resize', this.updateRailPosition)
    const wrapper = document.getElementById('page-wrapper')
    if (wrapper) wrapper.addEventListener('scroll', this.onScroll, { passive: true })
  },
  beforeDestroy() {
    window.removeEventListener('resize', this.updateRailPosition)
    const wrapper = document.getElementById('page-wrapper')
    if (wrapper) wrapper.removeEventListener('scroll', this.onScroll)
    if (this.scrollFrame) cancelAnimationFrame(this.scrollFrame)
  }
}
</script>
