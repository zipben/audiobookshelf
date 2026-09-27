<template>
  <modals-modal v-model="show" name="merge-duplicates" :processing="processing" :width="modalWidth" :height="'unset'">
    <template #outer>
      <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
        <p class="text-3xl text-white truncate">{{ $strings.HeaderMergeDuplicates }}</p>
      </div>
    </template>

    <div class="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-auto" style="max-height: 80vh">
      <div v-if="show && items.length" class="w-full py-4">
        <p class="text-sm px-6 pb-4 text-gray-300">{{ $strings.MessageMergeDuplicatesDescription }}</p>

        <div class="px-6">
          <table class="w-full text-xs table-fixed">
            <colgroup>
              <col style="width: 110px" />
              <col v-for="item in items" :key="item.id" />
              <col style="width: 64px" />
            </colgroup>
            <tr class="border-b border-white/10">
              <th />
              <th v-for="(item, index) in items" :key="item.id" class="text-left font-normal px-1.5 pb-2 align-bottom">
                <p class="text-sm font-semibold text-gray-100">{{ columnLetter(index) }} &middot; {{ item.libraryName }}</p>
                <p class="text-gray-400 truncate" :title="item.path">{{ item.relPath }}</p>
              </th>
              <th />
            </tr>
            <tr v-for="field in fields" :key="field.key" class="border-b border-white/5">
              <td class="py-1.5 pr-2 text-gray-300 align-top">{{ field.label }}</td>
              <td v-for="(item, index) in items" :key="item.id" class="p-1 align-top">
                <button v-if="isSelectable(field, item)" type="button" class="w-full text-left rounded-sm border px-1.5 py-1 break-words" :class="choices[field.key] === item.id ? 'border-success bg-success/15 text-white' : 'border-white/10 text-gray-300 hover:bg-white/5'" :aria-pressed="choices[field.key] === item.id" @click="choose(field.key, item.id)">
                  <img v-if="field.key === 'cover'" :src="coverSrc(item)" class="object-cover rounded-xs" :style="{ width: '48px', height: 48 * bookCoverAspectRatio + 'px' }" />
                  <p v-else :class="field.key === 'description' ? 'line-clamp-4' : 'line-clamp-3'">{{ displayValue(field, item) || '—' }}</p>
                  <span class="sr-only">{{ columnLetter(index) }}</span>
                </button>
                <p v-else class="px-1.5 py-1 text-gray-500">—</p>
              </td>
              <td class="p-1 align-top">
                <button v-if="field.allowNone" type="button" class="w-full text-left rounded-sm border px-1.5 py-1" :class="choices[field.key] === null ? 'border-success bg-success/15 text-white' : 'border-white/10 text-gray-400 hover:bg-white/5'" :aria-pressed="choices[field.key] === null" @click="choose(field.key, null)">
                  {{ $strings.LabelNone }}
                </button>
              </td>
            </tr>
          </table>
        </div>

        <div class="flex flex-wrap -mx-1 px-6 pt-4">
          <div class="w-full md:w-1/2 px-1 mb-2">
            <ui-dropdown :label="$strings.LabelTargetLibrary" v-model="targetLibraryId" :items="targetLibraryItems" :disabled="processing" small @input="targetLibraryChanged" />
          </div>
          <div v-if="targetFolderItems.length > 1" class="w-full md:w-1/2 px-1 mb-2">
            <ui-dropdown :label="$strings.LabelTargetFolder" v-model="targetFolderId" :items="targetFolderItems" :disabled="processing" small />
          </div>
        </div>
        <p v-if="!hasMedia" class="text-sm px-6 text-warning">{{ $strings.MessageMergeNeedsMedia }}</p>

        <div class="mt-4 pt-4 text-white/80 border-t border-white/5">
          <div class="flex items-center px-4">
            <ui-btn type="button" :disabled="processing" @click="show = false">{{ $strings.ButtonCancel }}</ui-btn>
            <div class="grow" />
            <ui-btn color="bg-success" :disabled="!canMerge" :loading="processing" @click="merge">{{ $strings.ButtonMerge }}</ui-btn>
          </div>
        </div>
      </div>
    </div>
  </modals-modal>
</template>

<script>
const TEXT_FIELDS = ['title', 'subtitle', 'description', 'publisher', 'publishedYear', 'isbn', 'asin', 'language']
const ARRAY_FIELDS = ['authors', 'narrators', 'genres', 'tags', 'series']

export default {
  props: {
    value: Boolean,
    items: {
      type: Array,
      default: () => []
    }
  },
  data() {
    return {
      processing: false,
      choices: {},
      targetLibraryId: null,
      targetFolderId: null
    }
  },
  watch: {
    value(newVal) {
      if (newVal) this.init()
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
    modalWidth() {
      if (typeof window === 'undefined') return 900
      return Math.min(window.innerWidth * 0.95, 180 + this.items.length * 240)
    },
    bookCoverAspectRatio() {
      return this.$store.getters['libraries/getBookCoverAspectRatio']
    },
    fields() {
      return [
        { key: 'cover', label: this.$strings.LabelCover, allowNone: false },
        { key: 'title', label: this.$strings.LabelTitle },
        { key: 'subtitle', label: this.$strings.LabelSubtitle },
        { key: 'authors', label: this.$strings.LabelAuthors },
        { key: 'narrators', label: this.$strings.LabelNarrators },
        { key: 'series', label: this.$strings.LabelSeries },
        { key: 'description', label: this.$strings.LabelDescription },
        { key: 'publisher', label: this.$strings.LabelPublisher },
        { key: 'publishedYear', label: this.$strings.LabelPublishYear },
        { key: 'isbn', label: 'ISBN' },
        { key: 'asin', label: 'ASIN' },
        { key: 'language', label: this.$strings.LabelLanguage },
        { key: 'genres', label: this.$strings.LabelGenres },
        { key: 'tags', label: this.$strings.LabelTags },
        { key: 'audio', label: this.$strings.LabelAudio, allowNone: true },
        { key: 'ebook', label: this.$strings.LabelEbook, allowNone: true }
      ]
    },
    bookLibraries() {
      return this.$store.state.libraries.libraries.filter((lib) => lib.mediaType === 'book')
    },
    targetLibraryItems() {
      return this.bookLibraries.map((lib) => ({ text: lib.name, value: lib.id }))
    },
    targetLibrary() {
      return this.bookLibraries.find((lib) => lib.id === this.targetLibraryId)
    },
    targetFolderItems() {
      if (!this.targetLibrary) return []
      return (this.targetLibrary.folders || []).map((f) => ({ text: f.fullPath, value: f.id }))
    },
    baseItem() {
      const baseId = this.choices.audio || this.choices.ebook
      return this.items.find((item) => item.id === baseId) || null
    },
    hasMedia() {
      return !!(this.choices.audio || this.choices.ebook)
    },
    canMerge() {
      return !this.processing && this.hasMedia && !!this.targetLibraryId && !!this.valueFor('title')
    }
  },
  methods: {
    columnLetter(index) {
      return String.fromCharCode(65 + index)
    },
    itemById(id) {
      return this.items.find((item) => item.id === id)
    },
    hasValue(fieldKey, item) {
      if (fieldKey === 'cover') return item.media.hasCover
      if (fieldKey === 'audio') return item.media.numAudioFiles > 0
      if (fieldKey === 'ebook') return !!item.media.ebookFormat
      const value = item.media[fieldKey]
      return Array.isArray(value) ? value.length > 0 : !!value
    },
    isSelectable(field, item) {
      // Media and cover can only come from an item that has them; metadata can be taken even when blank
      if (['cover', 'audio', 'ebook'].includes(field.key)) return this.hasValue(field.key, item)
      return true
    },
    displayValue(field, item) {
      const media = item.media
      if (field.key === 'audio') return `${media.numAudioFiles} file${media.numAudioFiles === 1 ? '' : 's'} · ${this.$elapsedPretty(media.duration)}`
      if (field.key === 'ebook') return `${media.ebookFormat.toUpperCase()} · ${media.ebookFilename}`
      if (field.key === 'series') return media.series.map((se) => (se.sequence ? `${se.name} #${se.sequence}` : se.name)).join(', ')
      if (field.key === 'description') return (media.description || '').replace(/<[^>]+>/g, ' ')
      if (ARRAY_FIELDS.includes(field.key)) return media[field.key].join(', ')
      return media[field.key]
    },
    coverSrc(item) {
      return this.$store.getters['globals/getLibraryItemCoverSrcById'](item.id, item.updatedAt)
    },
    choose(fieldKey, itemId) {
      this.choices = { ...this.choices, [fieldKey]: itemId }
      if (fieldKey === 'audio' || fieldKey === 'ebook') this.defaultTarget()
    },
    valueFor(fieldKey) {
      const item = this.itemById(this.choices[fieldKey])
      return item ? item.media[fieldKey] : null
    },
    init() {
      const choices = {}
      for (const field of this.fields) {
        const withValue = this.items.find((item) => this.hasValue(field.key, item))
        choices[field.key] = withValue ? withValue.id : field.allowNone || field.key === 'cover' ? null : this.items[0].id
      }
      // Longest audio and an epub (when there is one) are the most likely keepers
      const audioItems = this.items.filter((item) => item.media.numAudioFiles > 0).sort((a, b) => b.media.duration - a.media.duration)
      if (audioItems.length) choices.audio = audioItems[0].id
      const epubItem = this.items.find((item) => item.media.ebookFormat === 'epub')
      if (epubItem) choices.ebook = epubItem.id
      const baseId = choices.audio || choices.ebook
      if (baseId && this.hasValue('cover', this.itemById(baseId))) choices.cover = baseId
      this.choices = choices
      this.defaultTarget()
    },
    defaultTarget() {
      if (!this.baseItem) return
      this.targetLibraryId = this.baseItem.libraryId
      this.targetLibraryChanged()
    },
    targetLibraryChanged() {
      const baseFolder = this.baseItem && this.targetFolderItems.find((f) => f.value === this.baseItem.libraryFolderId)
      this.targetFolderId = baseFolder ? baseFolder.value : this.targetFolderItems.length ? this.targetFolderItems[0].value : null
    },
    async merge() {
      if (!this.canMerge) return

      const metadata = {}
      TEXT_FIELDS.forEach((key) => (metadata[key] = this.valueFor(key) || null))
      ARRAY_FIELDS.forEach((key) => (metadata[key] = this.valueFor(key) || []))

      const payload = {
        libraryItemIds: this.items.map((item) => item.id),
        audioItemId: this.choices.audio,
        ebookItemId: this.choices.ebook,
        coverItemId: this.choices.cover,
        metadata,
        libraryId: this.targetLibraryId
      }
      if (this.targetFolderId) payload.libraryFolderId = this.targetFolderId

      this.processing = true
      try {
        await this.$axios.$post('/api/duplicates/merge', payload)
        this.$toast.success(this.$getString('ToastMergeSuccess', [this.items.length]))
        this.show = false
        this.$emit('merged')
      } catch (error) {
        console.error('Failed to merge duplicates', error)
        const errorMsg = error.response?.data
        this.$toast.error(typeof errorMsg === 'string' && errorMsg ? errorMsg : this.$strings.ToastFailedToUpdate)
        // A partial failure can still have changed things on the server
        this.$emit('merged')
      } finally {
        this.processing = false
      }
    }
  }
}
</script>
