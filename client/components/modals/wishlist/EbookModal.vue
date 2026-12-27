<template>
  <modals-modal v-model="show" name="wishlist-ebook" :processing="saving" :width="700" :height="'unset'">
    <template #outer>
      <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
        <p class="text-3xl text-white truncate">Add ebook</p>
      </div>
    </template>

    <div class="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden p-4" style="max-height: 80vh">
      <!-- Step 1: find the book -->
      <template v-if="!selected">
        <form class="flex items-end -mx-1" @submit.prevent="search">
          <ui-text-input-with-label ref="queryInput" v-model.trim="query" label="Title, author or ISBN" class="px-1 flex-grow" :disabled="searching" />
          <div class="px-1">
            <ui-btn type="submit" small :loading="searching" :disabled="!query">Search</ui-btn>
          </div>
        </form>

        <p v-if="error" class="text-sm text-error mt-4">{{ error }}</p>
        <p v-else-if="searched && !results.length" class="text-sm text-white/60 mt-4">No books found.</p>

        <div v-for="book in results" :key="book.id" class="flex items-center py-3 border-b border-white/10 last:border-b-0">
          <img :src="book.coverPath || '/default-book-cover.jpg'" class="w-10 h-14 object-cover rounded shrink-0" @error="imageError" />
          <div class="flex-grow min-w-0 px-3">
            <p class="text-sm font-semibold truncate" :title="book.title">{{ book.title }}</p>
            <p class="text-xs text-white/70 truncate">{{ book.authors }}</p>
            <p v-if="book.publishedDate" class="text-xs text-white/50">{{ book.publishedDate.split('-')[0] }}</p>
          </div>
          <ui-btn small class="shrink-0" @click="select(book)">Select</ui-btn>
        </div>
      </template>

      <!-- Step 2: library -->
      <template v-else>
        <div class="flex items-center pb-4 border-b border-white/10">
          <img :src="selected.coverPath || '/default-book-cover.jpg'" class="w-14 h-20 object-cover rounded shrink-0" @error="imageError" />
          <div class="min-w-0 px-3">
            <p class="font-semibold truncate">{{ selected.title }}</p>
            <p class="text-sm text-white/70 truncate">{{ selected.authors }}</p>
            <p v-if="selected.publishedDate" class="text-xs text-white/50">{{ selected.publishedDate.split('-')[0] }}</p>
          </div>
        </div>

        <p class="text-sm font-semibold mt-4 mb-1">Library</p>
        <div class="flex flex-wrap -m-1">
          <button v-for="library in libraries" :key="library.id" type="button" class="m-1 px-3 py-1.5 rounded border text-sm flex items-center" :class="libraryId === library.id ? 'border-yellow-400 bg-yellow-400/20 text-white' : 'border-white/20 text-white/70 hover:border-white/50'" @click="libraryId = library.id">
            <ui-library-icon :icon="library.icon" :size="4" class="mr-1" />{{ library.name }}
          </button>
        </div>

        <div class="flex justify-between mt-6">
          <ui-btn small :disabled="saving" @click="selected = null">Back</ui-btn>
          <ui-btn small color="bg-success" :loading="saving" :disabled="!libraryId" @click="save">Add to wish list</ui-btn>
        </div>
      </template>
    </div>
  </modals-modal>
</template>

<script>
export default {
  props: {
    value: Boolean,
    libraries: { type: Array, default: () => [] }
  },
  data() {
    return {
      query: '',
      results: [],
      searching: false,
      searched: false,
      selected: null,
      libraryId: null,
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
      this.query = ''
      this.results = []
      this.searched = false
      this.selected = null
      this.error = ''
      this.$nextTick(() => this.$refs.queryInput?.focus?.())
    }
  },
  methods: {
    imageError(event) {
      event.target.src = '/default-book-cover.jpg'
    },
    async search() {
      this.searching = true
      this.error = ''
      try {
        // Proxied through the server so the Google Books API key stays server-side
        const data = await this.$axios.$get('/api/wishlist/search', { params: { q: this.query, maxResults: 12 } })
        this.results = data.results || []
      } catch (error) {
        this.error = error.response?.data?.error || 'Error searching Google Books. Please try again.'
        this.results = []
      } finally {
        this.searching = false
        this.searched = true
      }
    },
    select(book) {
      this.selected = book
      if (!this.libraries.some((l) => l.id === this.libraryId)) this.libraryId = this.libraries.length === 1 ? this.libraries[0].id : null
    },
    async save() {
      this.saving = true
      const book = this.selected
      try {
        const response = await this.$axios.$post('/api/wishlist', {
          title: book.title,
          author: book.authors,
          notes: '',
          coverPath: book.coverPath,
          publishedDate: book.publishedDate,
          description: book.description,
          isbn: book.isbn,
          pageCount: book.pageCount,
          categories: book.categories,
          libraries: [this.libraryId]
        })
        this.$emit('added', response.wishlistItems || [])
        this.$toast.success(`"${book.title}" added to your wish list`)
        this.show = false
      } catch (error) {
        this.$toast.error(error.response?.data?.error || 'Failed to add book to wish list')
      } finally {
        this.saving = false
      }
    }
  }
}
</script>
