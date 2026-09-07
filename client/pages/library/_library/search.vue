<template>
  <div class="page" :class="streamLibraryItem ? 'streaming' : ''">
    <app-book-shelf-toolbar is-home page="search" :search-query="query" @select-all-items="selectAllItems" />
    <app-book-shelf-categorized v-if="hasResults" ref="bookshelf" search :results="results" />
    <div v-else class="w-full py-16">
      <p class="text-xl text-center">{{ $getString('MessageNoSearchResultsFor', [query]) }}</p>
    </div>
  </div>
</template>

<script>
export default {
  async asyncData({ store, params, redirect, query, app }) {
    if (!query.q) {
      return redirect(`/library/${params.library}`)
    }
    const libraryId = params.library
    const library = await store.dispatch('libraries/fetch', libraryId)
    if (!library) {
      return redirect(`/oops?message=Library "${libraryId}" not found`)
    }
    const searchAllLibraries = query.all === '1'
    const endpoint = searchAllLibraries ? `/api/search/libraries` : `/api/libraries/${libraryId}/search`
    let results = await app.$axios.$get(`${endpoint}?q=${encodeURIComponent(query.q)}`).catch((error) => {
      console.error('Failed to search library', error)
      return null
    })
    results = {
      podcasts: results?.podcast || [],
      episodes: results?.episodes || [],
      books: results?.book || [],
      authors: results?.authors || [],
      series: results?.series || [],
      tags: results?.tags || [],
      narrators: results?.narrators || []
    }
    return {
      libraryId,
      results,
      query: query.q,
      searchAllLibraries
    }
  },
  data() {
    return {}
  },
  watch: {
    '$route.query'(newVal, oldVal) {
      const allChanged = (newVal?.all === '1') !== this.searchAllLibraries
      if (newVal && newVal.q && (newVal.q !== this.query || allChanged)) {
        this.query = newVal.q
        this.searchAllLibraries = newVal.all === '1'
        this.search()
      }
    }
  },
  computed: {
    streamLibraryItem() {
      return this.$store.state.streamLibraryItem
    },
    hasResults() {
      return Object.values(this.results).find((r) => !!r && r.length)
    }
  },
  methods: {
    async search() {
      const endpoint = this.searchAllLibraries ? `/api/search/libraries` : `/api/libraries/${this.libraryId}/search`
      const results = await this.$axios.$get(`${endpoint}?q=${encodeURIComponent(this.query)}`).catch((error) => {
        console.error('Failed to search library', error)
        return null
      })
      this.results = {
        podcasts: results?.podcast || [],
        episodes: results?.episodes || [],
        books: results?.book || [],
        authors: results?.authors || [],
        series: results?.series || [],
        tags: results?.tags || [],
        narrators: results?.narrators || []
      }
      this.$nextTick(() => {
        if (this.$refs.bookshelf) {
          this.$refs.bookshelf.setShelvesFromSearch()
        }
      })
    },
    selectAllItems() {
      if (this.$refs.bookshelf) {
        this.$refs.bookshelf.selectAllItems()
      } else {
      }
    }
  },
  mounted() {},
  beforeDestroy() {}
}
</script>
