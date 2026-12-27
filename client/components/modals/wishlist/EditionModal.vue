<template>
  <modals-modal v-model="show" name="wishlist-edition" :processing="saving" :width="760" :height="'unset'">
    <template #outer>
      <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
        <p class="text-3xl text-white truncate">Choose edition</p>
      </div>
    </template>

    <div class="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden p-4" style="max-height: 80vh">
      <form class="flex items-end -mx-1" @submit.prevent="search">
        <ui-text-input-with-label v-model.trim="title" label="Title or ASIN" class="px-1 flex-grow" :disabled="searching" />
        <ui-text-input-with-label v-model.trim="author" label="Author" class="px-1 w-1/3" :disabled="searching" />
        <div class="px-1">
          <ui-btn type="submit" small :loading="searching" :disabled="!title">Search Audible</ui-btn>
        </div>
      </form>

      <p v-if="error" class="text-sm text-error mt-4">{{ error }}</p>
      <p v-else-if="searched && !editions.length" class="text-sm text-white/60 mt-4">No Audible editions found. Try a shorter title or leave out the author.</p>

      <div v-for="edition in editions" :key="edition.asin" class="flex items-start py-3 border-b border-white/10 last:border-b-0">
        <img :src="edition.cover || '/default-book-cover.jpg'" class="w-14 h-14 object-cover rounded shrink-0" />
        <div class="flex-grow min-w-0 px-3">
          <p class="text-sm font-semibold truncate" :title="edition.title">{{ edition.title }}<span v-if="edition.subtitle" class="font-normal text-white/60">: {{ edition.subtitle }}</span></p>
          <p class="text-xs text-white/70 truncate">{{ edition.author }}<span v-if="edition.narrator"> &middot; Narrated by {{ edition.narrator }}</span></p>
          <p class="text-xs text-white/50 truncate">
            {{ runtime(edition.duration) }}<span v-if="edition.abridged"> &middot; Abridged</span><span v-if="edition.publisher"> &middot; {{ edition.publisher }}</span><span v-if="edition.publishedYear"> &middot; {{ edition.publishedYear }}</span><span v-if="seriesText(edition)"> &middot; {{ seriesText(edition) }}</span>
          </p>
        </div>
        <div class="shrink-0 flex flex-col items-end space-y-1">
          <ui-btn small :color="edition.guessedEditionType === 'reading' ? 'bg-success' : 'bg-primary'" :disabled="saving" @click="choose(edition, 'reading')">Reading</ui-btn>
          <ui-btn small :color="edition.guessedEditionType === 'drama' ? 'bg-success' : 'bg-primary'" :disabled="saving" @click="choose(edition, 'drama')">Audio Drama</ui-btn>
        </div>
      </div>
    </div>
  </modals-modal>
</template>

<script>
export default {
  props: {
    value: Boolean,
    /** { title, author } to prefill the search */
    book: Object,
    /** library to create the wish list item in (when wishlistItemId is not given) */
    libraryId: String,
    /** existing wish list item to set the edition on */
    wishlistItemId: String
  },
  data() {
    return {
      title: '',
      author: '',
      editions: [],
      searching: false,
      searched: false,
      saving: false,
      error: ''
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
    }
  },
  watch: {
    value(val) {
      if (!val) return
      this.title = this.book?.title || ''
      this.author = (this.book?.author || '').split(',')[0].trim()
      this.editions = []
      this.searched = false
      this.error = ''
      if (this.title) this.search()
    }
  },
  methods: {
    runtime(min) {
      if (!min) return 'Runtime unknown'
      const h = Math.floor(min / 60)
      return h ? `${h}h ${min % 60}m` : `${min}m`
    },
    seriesText(edition) {
      const s = edition.series?.[0]
      if (!s) return ''
      return s.sequence ? `${s.series} #${s.sequence}` : s.series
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
    async choose(edition, editionType) {
      this.saving = true
      try {
        const { guessedEditionType, ...cleanEdition } = edition
        const data = await this.$axios.$post('/api/audiobook-fetch/requests', {
          wishlistItemId: this.wishlistItemId || undefined,
          libraryId: this.libraryId || undefined,
          edition: cleanEdition,
          editionType
        })
        this.$emit('chosen', data)
        this.$toast.success(`"${edition.title}" (${editionType === 'drama' ? 'Audio Drama' : 'Reading'}) is on your wish list`)
        this.show = false
      } catch (error) {
        this.$toast.error(error.response?.data?.error || 'Could not save the edition')
      } finally {
        this.saving = false
      }
    }
  }
}
</script>
