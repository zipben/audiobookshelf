<template>
  <modals-modal v-model="show" name="wishlist-releases" :processing="!!grabbingKey" :width="1000" :height="'unset'">
    <template #outer>
      <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
        <p class="text-3xl text-white truncate">Find releases</p>
      </div>
    </template>

    <div class="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden p-4" style="max-height: 80vh">
      <div v-if="edition" class="flex items-center pb-3 mb-2 border-b border-white/10">
        <img :src="edition.cover || '/default-book-cover.jpg'" class="w-12 h-12 object-cover rounded shrink-0" />
        <div class="px-3 min-w-0">
          <p class="text-sm font-semibold truncate">
            {{ edition.title }}
            <span class="ml-1 px-1.5 py-0.5 rounded text-xs font-normal" :class="request.editionType === 'drama' ? 'bg-purple-600/40 text-purple-200' : 'bg-white/10 text-white/70'">{{ request.editionType === 'drama' ? 'Audio Drama' : 'Reading' }}</span>
          </p>
          <p class="text-xs text-white/60 truncate">{{ edition.author }}<span v-if="edition.narrator"> &middot; {{ edition.narrator }}</span><span v-if="edition.duration"> &middot; {{ runtime(edition.duration) }}</span></p>
        </div>
        <div class="flex-grow" />
        <ui-btn small :loading="searching" @click="search">Search again</ui-btn>
      </div>

      <div v-if="searching" class="text-center py-8 text-white/60 text-sm">Searching indexers... (AudioBook Bay can take a while)</div>
      <template v-else>
        <p v-if="error" class="text-sm text-error my-2">{{ error }}</p>
        <p v-for="e in indexerErrors" :key="e" class="text-xs text-warning my-1">{{ e }}</p>
        <p v-if="searched && !good.length" class="text-sm text-white/70 my-4">No good matches. {{ poor.length ? 'Poor matches are listed below if you want to look anyway.' : 'Nothing came back from the indexers.' }}</p>

        <modals-wishlist-release-row v-for="r in good" :key="r.key" :release="r" :grabbing="grabbingKey === r.key" :disabled="!!grabbingKey" @grab="grab(r)" />

        <div v-if="poor.length" class="mt-3">
          <button class="text-xs text-white/60 hover:text-white flex items-center" @click="showPoor = !showPoor">
            <span class="material-symbols text-base">{{ showPoor ? 'expand_less' : 'expand_more' }}</span>
            {{ showPoor ? 'Hide' : 'Show' }} {{ poor.length }} poor match{{ poor.length === 1 ? '' : 'es' }}
          </button>
          <div v-if="showPoor" class="opacity-70">
            <modals-wishlist-release-row v-for="r in poor" :key="r.key" :release="r" :grabbing="grabbingKey === r.key" :disabled="!!grabbingKey" @grab="grab(r)" />
          </div>
        </div>
      </template>
    </div>
  </modals-modal>
</template>

<script>
export default {
  props: {
    value: Boolean,
    request: Object
  },
  data() {
    return {
      searching: false,
      searched: false,
      results: [],
      indexerErrors: [],
      error: '',
      showPoor: false,
      grabbingKey: null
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
    edition() {
      return this.request?.edition || null
    },
    good() {
      return this.results.filter((r) => !r.rejected)
    },
    poor() {
      return this.results.filter((r) => r.rejected)
    }
  },
  watch: {
    value(val) {
      if (val && this.request) {
        this.results = []
        this.searched = false
        this.showPoor = false
        this.search()
      }
    }
  },
  methods: {
    runtime(min) {
      const h = Math.floor(min / 60)
      return h ? `${h}h ${min % 60}m` : `${min}m`
    },
    async search() {
      this.searching = true
      this.error = ''
      this.indexerErrors = []
      try {
        const data = await this.$axios.$post(`/api/audiobook-fetch/requests/${this.request.id}/search`, {}, { timeout: 180000 })
        this.results = data.results || []
        this.indexerErrors = data.errors || []
      } catch (error) {
        this.error = error.response?.data?.error || 'Search failed'
      } finally {
        this.searching = false
        this.searched = true
      }
    },
    async grab(release) {
      this.grabbingKey = release.key
      try {
        const data = await this.$axios.$post(`/api/audiobook-fetch/requests/${this.request.id}/grab`, { key: release.key })
        this.$emit('updated', data.request)
        this.$toast.success('Sent to the seedbox')
        this.show = false
      } catch (error) {
        this.$toast.error(error.response?.data?.error || 'Grab failed')
      } finally {
        this.grabbingKey = null
      }
    }
  }
}
</script>
