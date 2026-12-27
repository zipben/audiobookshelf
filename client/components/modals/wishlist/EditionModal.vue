<template>
  <modals-modal v-model="show" name="wishlist-edition" :processing="saving" :width="760" :height="'unset'">
    <template #outer>
      <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
        <p class="text-3xl text-white truncate">{{ wishlistItemId ? 'Change edition' : 'Add audiobook' }}</p>
      </div>
    </template>

    <div class="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden p-4" style="max-height: 80vh">
      <!-- Step 1: find the edition -->
      <template v-if="!selected">
        <form class="flex items-end -mx-1" @submit.prevent="search">
          <ui-text-input-with-label ref="titleInput" v-model.trim="title" label="Title or ASIN" class="px-1 flex-grow" :disabled="searching" />
          <ui-text-input-with-label v-model.trim="author" label="Author" class="px-1 w-1/3" :disabled="searching" />
          <div class="px-1">
            <ui-btn type="submit" small :loading="searching" :disabled="!title">Search Audible</ui-btn>
          </div>
        </form>

        <p v-if="error" class="text-sm text-error mt-4">{{ error }}</p>
        <p v-else-if="searched && !editions.length" class="text-sm text-white/60 mt-4">No Audible editions found. Try a shorter title or leave out the author.</p>

        <div v-for="edition in editions" :key="edition.asin" class="flex items-center py-3 border-b border-white/10 last:border-b-0">
          <img :src="edition.cover || '/default-book-cover.jpg'" class="w-14 h-14 object-cover rounded shrink-0" />
          <div class="flex-grow min-w-0 px-3">
            <p class="text-sm font-semibold truncate" :title="edition.title">{{ edition.title }}<span v-if="edition.subtitle" class="font-normal text-white/60">: {{ edition.subtitle }}</span></p>
            <p class="text-xs text-white/70 truncate">{{ edition.author }}<span v-if="edition.narrator"> &middot; Narrated by {{ edition.narrator }}</span></p>
            <p class="text-xs text-white/50 truncate">{{ details(edition) }}</p>
          </div>
          <ui-btn small class="shrink-0" @click="select(edition)">Select</ui-btn>
        </div>
      </template>

      <!-- Step 2: type and library -->
      <template v-else>
        <div class="flex items-center pb-4 border-b border-white/10">
          <img :src="selected.cover || '/default-book-cover.jpg'" class="w-20 h-20 object-cover rounded shrink-0" />
          <div class="min-w-0 px-3">
            <p class="font-semibold truncate">{{ selected.title }}<span v-if="selected.subtitle" class="font-normal text-white/60">: {{ selected.subtitle }}</span></p>
            <p class="text-sm text-white/70 truncate">{{ selected.author }}<span v-if="selected.narrator"> &middot; Narrated by {{ selected.narrator }}</span></p>
            <p class="text-xs text-white/50 truncate">{{ details(selected) }}</p>
          </div>
        </div>

        <p class="text-sm font-semibold mt-4 mb-1">Edition</p>
        <div class="flex space-x-2">
          <button v-for="opt in typeOptions" :key="opt.value" type="button" class="px-3 py-1.5 rounded border text-sm" :class="editionType === opt.value ? 'border-yellow-400 bg-yellow-400/20 text-white' : 'border-white/20 text-white/70 hover:border-white/50'" @click="editionType = opt.value">{{ opt.text }}</button>
        </div>

        <template v-if="!wishlistItemId">
          <p class="text-sm font-semibold mt-4 mb-1">Library</p>
          <div class="flex flex-wrap -m-1">
            <button v-for="library in libraries" :key="library.id" type="button" class="m-1 px-3 py-1.5 rounded border text-sm flex items-center" :class="libraryId === library.id ? 'border-yellow-400 bg-yellow-400/20 text-white' : 'border-white/20 text-white/70 hover:border-white/50'" @click="libraryId = library.id">
              <ui-library-icon :icon="library.icon" :size="4" class="mr-1" />{{ library.name }}
            </button>
          </div>
          <p v-if="libraryId && !fetchLibraryIds.includes(libraryId)" class="text-xs text-white/50 mt-2">Automatic fetching is only set up for {{ fetchLibraryNames }}. In this library the book is just a wish list entry.</p>
        </template>

        <div class="flex justify-between mt-6">
          <ui-btn small :disabled="saving" @click="selected = null">Back</ui-btn>
          <ui-btn small color="bg-success" :loading="saving" :disabled="!wishlistItemId && !libraryId" @click="save">{{ wishlistItemId ? 'Save' : 'Add to wish list' }}</ui-btn>
        </div>
      </template>
    </div>
  </modals-modal>
</template>

<script>
export default {
  props: {
    value: Boolean,
    /** { title, author } to prefill the search (changing an edition) */
    book: Object,
    /** existing wish list item to set the edition on; no library step then */
    wishlistItemId: String,
    /** libraries the user can add to */
    libraries: { type: Array, default: () => [] },
    /** libraries with automatic fetching; the first is preselected */
    fetchLibraryIds: { type: Array, default: () => [] }
  },
  data() {
    return {
      title: '',
      author: '',
      editions: [],
      searching: false,
      searched: false,
      selected: null,
      editionType: 'reading',
      libraryId: null,
      saving: false,
      error: '',
      typeOptions: [
        { value: 'reading', text: 'Reading' },
        { value: 'drama', text: 'Audio Drama' }
      ]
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
    fetchLibraryNames() {
      return this.libraries
        .filter((l) => this.fetchLibraryIds.includes(l.id))
        .map((l) => l.name)
        .join(', ')
    }
  },
  watch: {
    value(val) {
      if (!val) return
      this.title = this.book?.title || ''
      this.author = (this.book?.author || '').split(',')[0].trim()
      this.editions = []
      this.searched = false
      this.selected = null
      this.error = ''
      if (this.title) this.search()
      else this.$nextTick(() => this.$refs.titleInput?.focus?.())
    }
  },
  methods: {
    details(edition) {
      const parts = []
      if (edition.duration) {
        const h = Math.floor(edition.duration / 60)
        parts.push(h ? `${h}h ${edition.duration % 60}m` : `${edition.duration}m`)
      }
      if (edition.abridged) parts.push('Abridged')
      if (edition.publisher) parts.push(edition.publisher)
      if (edition.publishedYear) parts.push(edition.publishedYear)
      const s = edition.series?.[0]
      if (s) parts.push(s.sequence ? `${s.series} #${s.sequence}` : s.series)
      return parts.join(' · ')
    },
    async search() {
      this.searching = true
      this.error = ''
      try {
        const data = await this.$axios.$get('/api/audiobook-fetch/editions', { params: { title: this.title, author: this.author } })
        this.editions = data.editions || []
      } catch (error) {
        this.error = error.response?.data?.error || 'Audible search failed'
        this.editions = []
      } finally {
        this.searching = false
        this.searched = true
      }
    },
    select(edition) {
      this.selected = edition
      this.editionType = edition.guessedEditionType || 'reading'
      const preferred = this.fetchLibraryIds.find((id) => this.libraries.some((l) => l.id === id))
      if (!this.libraryId || !this.libraries.some((l) => l.id === this.libraryId)) this.libraryId = preferred || (this.libraries.length === 1 ? this.libraries[0].id : null)
    },
    async save() {
      this.saving = true
      try {
        const { guessedEditionType, ...edition } = this.selected
        const data = await this.$axios.$post('/api/audiobook-fetch/requests', {
          wishlistItemId: this.wishlistItemId || undefined,
          libraryId: this.wishlistItemId ? undefined : this.libraryId,
          edition,
          editionType: this.editionType
        })
        this.$emit('chosen', data)
        this.$toast.success(this.wishlistItemId ? 'Edition updated' : `"${edition.title}" added to your wish list`)
        this.show = false
      } catch (error) {
        this.$toast.error(error.response?.data?.error || 'Could not save')
      } finally {
        this.saving = false
      }
    }
  }
}
</script>
