<template>
  <div id="page-wrapper" class="page p-6 overflow-y-auto relative" :class="streamLibraryItem ? 'streaming' : ''">
    <div class="w-full max-w-5xl mx-auto">
      <div class="flex items-center mb-6">
        <h1 class="text-2xl">{{ $strings.HeaderToReadList }}</h1>
        <p v-if="toReadItems.length" class="text-sm text-gray-300 ml-3">{{ toReadItems.length }}</p>
      </div>

      <div v-if="loading" class="flex justify-center py-12">
        <ui-loading-indicator />
      </div>

      <p v-else-if="!toReadItems.length" class="text-gray-300 py-8">{{ $strings.MessageNoToReadItems }}</p>

      <div v-else class="flex flex-wrap -mx-2">
        <div v-for="toReadItem in toReadItems" :key="toReadItem.id" class="px-2 pb-8 w-1/2 sm:w-1/3 md:w-1/4 lg:w-1/5">
          <div class="relative group">
            <nuxt-link :to="`/item/${toReadItem.libraryItemId}`">
              <covers-book-cover :library-item="toReadItem.libraryItem" :width="coverWidth" :book-cover-aspect-ratio="bookCoverAspectRatio" />
            </nuxt-link>
            <button
              type="button"
              class="absolute top-1 right-1 w-7 h-7 rounded-full bg-black/70 text-gray-200 hover:text-white hover:bg-black flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
              :aria-label="$strings.LabelToReadListRemove"
              :title="$strings.LabelToReadListRemove"
              @click="removeItem(toReadItem)"
            >
              <span class="material-symbols text-lg">close</span>
            </button>
          </div>
          <nuxt-link :to="`/item/${toReadItem.libraryItemId}`" class="block mt-2">
            <p class="text-sm truncate" :title="toReadItem.libraryItem.media.metadata.title">{{ toReadItem.libraryItem.media.metadata.title }}</p>
          </nuxt-link>
          <p v-if="toReadItem.libraryItem.media.metadata.authorName" class="text-xs text-gray-300 truncate" :title="toReadItem.libraryItem.media.metadata.authorName">
            {{ toReadItem.libraryItem.media.metadata.authorName }}
          </p>
          <p v-if="libraryName(toReadItem.libraryItem.libraryId)" class="text-xs text-gray-400 truncate mt-0.5">{{ libraryName(toReadItem.libraryItem.libraryId) }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
export default {
  data() {
    return {
      loading: true,
      toReadItems: []
    }
  },
  computed: {
    streamLibraryItem() {
      return this.$store.state.streamLibraryItem
    },
    bookCoverAspectRatio() {
      return this.$store.getters['libraries/getBookCoverAspectRatio']
    },
    coverWidth() {
      return 140
    },
    libraries() {
      return this.$store.state.libraries.libraries || []
    }
  },
  methods: {
    // The list spans libraries, so each book says which one it came from
    libraryName(libraryId) {
      return this.libraries.find((library) => library.id === libraryId)?.name || ''
    },
    async loadToReadItems() {
      this.loading = true
      try {
        const data = await this.$axios.$get('/api/to-read')
        this.toReadItems = data.toReadItems || []
      } catch (error) {
        console.error('Failed to load to-read list', error)
        this.$toast.error(this.$strings.ToastFailedToLoadData)
      }
      this.loading = false
    },
    removeItem(toReadItem) {
      const index = this.toReadItems.findIndex((tri) => tri.id === toReadItem.id)
      this.toReadItems = this.toReadItems.filter((tri) => tri.id !== toReadItem.id)

      this.$store
        .dispatch('toRead/remove', toReadItem.libraryItemId)
        .then(() => {
          this.$toast.success(this.$strings.ToastToReadListRemoveSuccess)
        })
        .catch((error) => {
          console.error('Failed to remove from to-read list', error)
          this.$toast.error(this.$strings.ToastToReadListRemoveFailed)
          // Put it back where it was so the page still matches the server
          if (index >= 0) this.toReadItems.splice(index, 0, toReadItem)
        })
    }
  },
  mounted() {
    this.loadToReadItems()
  }
}
</script>
