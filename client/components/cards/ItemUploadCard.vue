<template>
  <div class="relative w-full py-4 px-6 border border-white/10 shadow-lg rounded-md my-6">
    <div class="absolute -top-3 -left-3 w-8 h-8 bg-bg border border-white/10 flex items-center justify-center rounded-full">
      <p class="text-base text-white/80 font-mono">#{{ item.index }}</p>
    </div>

    <div v-if="!processing && !uploadFailed && !uploadSuccess" class="absolute -top-3 -right-3 w-8 h-8 bg-bg border border-white/10 flex items-center justify-center rounded-full hover:bg-error cursor-pointer" @click="$emit('remove')">
      <span class="text-base text-white/80 font-mono material-symbols">close</span>
    </div>

    <template v-if="!uploadSuccess && !uploadFailed">
      <widgets-alert v-if="error" type="error">
        <p class="text-base">{{ error }}</p>
      </widgets-alert>

      <div class="flex my-2 -mx-2">
        <div class="w-1/2 px-2">
          <ui-text-input-with-label v-model.trim="itemData.title" :disabled="processing" :label="$strings.LabelTitle" @input="titleUpdated" />
        </div>
        <div class="w-1/2 px-2">
          <div v-if="!isPodcast" class="flex items-end">
            <ui-text-input-with-label v-model.trim="itemData.author" :disabled="processing" :label="$strings.LabelAuthor" />
            <ui-tooltip direction="top" :text="$strings.LabelUploaderItemFetchMetadataHelp">
              <button type="button" class="ml-2 mb-1 w-8 h-8 bg-bg border border-white/10 flex items-center justify-center rounded-full hover:bg-primary cursor-pointer" @click="fetchMetadata">
                <span class="text-base text-white/80 font-mono material-symbols">sync</span>
              </button>
            </ui-tooltip>
          </div>
          <div v-else class="w-full">
            <p class="px-1 text-sm font-semibold">
              {{ $strings.LabelDirectory }}
              <em class="font-normal text-xs pl-2">(auto)</em>
            </p>
            <ui-text-input :value="directory" disabled class="w-full font-mono text-xs" />
          </div>
        </div>
      </div>
      <div v-if="!isPodcast" class="flex my-2 -mx-2">
        <div class="w-1/2 px-2">
          <ui-text-input-with-label v-model.trim="itemData.series" :disabled="processing" :label="$strings.LabelSeries" note="(optional)" inputClass="h-10" />
        </div>
        <div class="w-1/2 px-2">
          <div class="w-full">
            <label class="px-1 text-sm font-semibold">
              {{ $strings.LabelDirectory }}
              <em class="font-normal text-xs pl-2">(auto)</em>
            </label>
            <ui-text-input :value="directory" disabled class="w-full font-mono text-xs h-10" />
          </div>
        </div>
      </div>

      <div v-if="matches.length" class="mt-6">
        <div class="flex items-center mb-1 cursor-pointer select-none" @click="showMatches = !showMatches">
          <span class="material-symbols text-lg text-white/70">{{ showMatches ? 'expand_more' : 'chevron_right' }}</span>
          <p class="text-sm font-semibold pl-1">{{ $getString('LabelUploaderMatches', [matches.length]) }}</p>
          <p class="text-xs text-white/50 pl-2">{{ $strings.LabelUploaderMatchesHelp }}</p>
        </div>
        <div v-show="showMatches" class="max-h-96 overflow-y-auto border border-white/10 rounded-sm">
          <div v-for="(match, index) in matches" :key="index" class="relative" :class="index === selectedMatchIndex ? 'bg-success/15 border-l-4 border-success' : 'border-l-4 border-transparent'">
            <cards-book-match-card :book="match" :current-book-duration="audioDuration" :is-podcast="false" @select="selectMatch(index)" />
          </div>
        </div>
      </div>

      <tables-uploaded-files-table :files="item.itemFiles" :title="$strings.HeaderItemFiles" class="mt-8" />
      <tables-uploaded-files-table v-if="item.otherFiles.length" :title="$strings.HeaderOtherFiles" :files="item.otherFiles" />
      <tables-uploaded-files-table v-if="item.ignoredFiles.length" :title="$strings.HeaderIgnoredFiles" :files="item.ignoredFiles" />
    </template>
    <widgets-alert v-if="uploadSuccess" type="success">
      <p class="text-base">"{{ itemData.title }}" {{ $strings.MessageUploaderItemSuccess }}</p>
    </widgets-alert>
    <widgets-alert v-if="uploadFailed" type="error">
      <p class="text-base">"{{ itemData.title }}" {{ $strings.MessageUploaderItemFailed }}</p>
    </widgets-alert>

    <div v-if="isNonInteractable" class="absolute top-0 left-0 w-full h-full bg-black/50 flex items-center justify-center z-20">
      <ui-loading-indicator>
        <div class="mb-4">
          <span class="text-lg font-medium text-white">
            {{ nonInteractionLabel }}
          </span>
        </div>

        <div v-if="isUploading" class="w-64 mx-auto mb-2">
          <div class="flex items-center justify-center mb-2">
            <span class="text-sm font-medium text-white/60 text-center w-full">
              {{ uploadProgressText }}
            </span>
          </div>
          <div class="w-full bg-primary/20 rounded-full h-2.5">
            <div class="bg-green-500 h-2.5 rounded-full transition-all duration-300 ease-out" :style="{ width: uploadProgressPercent + '%' }"></div>
          </div>
        </div>
      </ui-loading-indicator>
    </div>
  </div>
</template>

<script>
import Path from 'path'

export default {
  props: {
    item: {
      type: Object,
      default: () => {}
    },
    mediaType: String,
    processing: Boolean,
    provider: String
  },
  data() {
    return {
      itemData: {
        title: '',
        author: '',
        series: ''
      },
      error: '',
      isUploading: false,
      uploadFailed: false,
      uploadSuccess: false,
      isFetchingMetadata: false,
      matches: [],
      selectedMatchIndex: -1,
      showMatches: true,
      audioDuration: 0,
      uploadProgress: {
        loaded: 0,
        total: 0
      }
    }
  },
  computed: {
    isPodcast() {
      return this.mediaType === 'podcast'
    },
    directory() {
      if (!this.itemData.title) return ''
      if (this.isPodcast) return this.itemData.title

      const outputPathParts = [this.itemData.author, this.itemData.series, this.itemData.title]
      const cleanedOutputPathParts = outputPathParts.filter(Boolean).map((part) => this.$sanitizeFilename(part))

      return Path.join(...cleanedOutputPathParts)
    },
    isNonInteractable() {
      return this.isUploading || this.isFetchingMetadata
    },
    nonInteractionLabel() {
      if (this.isUploading) {
        return this.$strings.MessageUploading
      } else if (this.isFetchingMetadata) {
        return this.$strings.LabelFetchingMetadata
      }
    },
    uploadProgressPercent() {
      if (this.uploadProgress.total === 0) return 0
      return Math.min(100, Math.round((this.uploadProgress.loaded / this.uploadProgress.total) * 100))
    },
    uploadProgressText() {
      const loaded = this.$bytesPretty(this.uploadProgress.loaded)
      const total = this.$bytesPretty(this.uploadProgress.total)
      return `${this.uploadProgressPercent}% (${loaded} / ${total})`
    }
  },
  methods: {
    setUploadStatus(status) {
      this.isUploading = status === 'uploading'
      this.uploadFailed = status === 'failed'
      this.uploadSuccess = status === 'success'

      if (status !== 'uploading') {
        this.uploadProgress = {
          loaded: 0,
          total: 0
        }
      }
    },
    setUploadProgress(progress) {
      if (this.isUploading && progress) {
        this.uploadProgress = {
          loaded: progress.loaded || 0,
          total: progress.total || 0
        }
      }
    },
    titleUpdated() {
      this.error = ''
    },
    async fetchMetadata() {
      if (!this.itemData.title.trim().length) {
        return
      }

      this.isFetchingMetadata = true
      this.error = ''

      try {
        // Wait for the local audio duration so Audible results are ranked by runtime (same as the Match tab)
        if (this.durationPromise) await this.durationPromise
        // Wait for embedded EPUB title/author so the search doesn't use a junk filename
        if (this.epubMetadataPromise) await this.epubMetadataPromise
        const searchQueryString = new URLSearchParams({
          title: this.itemData.title,
          author: this.itemData.author || '',
          provider: this.provider
        })
        if (this.audioDuration > 0) searchQueryString.set('duration', Math.round(this.audioDuration))
        const results = await this.$axios.$get(`/api/search/books?${searchQueryString}`, { timeout: 20000 })
        this.matches = Array.isArray(results) ? results.filter((r) => r && r.title) : []
        this.selectedMatchIndex = -1

        if (this.matches.length) {
          this.selectMatch(0)
        } else {
          this.error = this.$strings.ErrorUploadFetchMetadataNoResults
        }
      } catch (e) {
        console.error('Failed', e)
        this.error = this.$strings.ErrorUploadFetchMetadataAPI
      } finally {
        this.isFetchingMetadata = false
      }
    },
    selectMatch(index) {
      const match = this.matches[index]
      if (!match) return
      this.selectedMatchIndex = index
      this.error = ''
      this.itemData = {
        ...this.itemData,
        title: match.title,
        author: match.author || '',
        series: (match.series || [])[0]?.series || ''
      }
    },
    readFileDuration(file) {
      return new Promise((resolve) => {
        const url = URL.createObjectURL(file)
        const audio = document.createElement('audio')
        let done = false
        const finish = (duration) => {
          if (done) return
          done = true
          clearTimeout(timer)
          audio.removeAttribute('src')
          URL.revokeObjectURL(url)
          resolve(isFinite(duration) ? duration : 0)
        }
        const timer = setTimeout(() => finish(0), 15000)
        audio.preload = 'metadata'
        audio.onloadedmetadata = () => finish(audio.duration)
        audio.onerror = () => finish(0)
        audio.src = url
      })
    },
    async computeAudioDuration() {
      const audioFiles = (this.item?.itemFiles || []).filter((f) => f.filetype === 'audio' && f instanceof Blob)
      const durations = await Promise.all(audioFiles.map((f) => this.readFileDuration(f)))
      this.audioDuration = durations.reduce((sum, d) => sum + d, 0)
    },
    async readEpubMetadata() {
      const epubFile = (this.item?.itemFiles || []).find((f) => f instanceof Blob && Path.extname(f.name || '').toLowerCase() === '.epub')
      if (!epubFile) return
      const initialTitle = this.itemData.title
      const initialAuthor = this.itemData.author

      let book = null
      try {
        const { default: ePub } = await import('epubjs')
        const buffer = await epubFile.arrayBuffer()
        book = ePub(buffer)
        const metadata = await Promise.race([book.loaded.metadata, new Promise((resolve) => setTimeout(() => resolve(null), 10000))])
        if (!metadata) return

        const clean = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
        const isJunk = (v) => !v || /^(unknown|untitled|anonymous)$/i.test(v)
        const title = clean(metadata.title)
        const author = clean(metadata.creator)

        // Only replace values derived from the filename; an Author folder means the structure is intentional.
        // Also skip if the user has already edited the fields.
        if (initialAuthor || this.itemData.title !== initialTitle || this.itemData.author !== initialAuthor) return
        if (!isJunk(title)) this.itemData.title = title
        if (!isJunk(author)) this.itemData.author = author
      } catch (error) {
        console.warn('Failed to read EPUB metadata', error)
      } finally {
        // epubjs keeps unpacking resources after metadata resolves; destroying mid-open throws, so wait for it
        if (book) {
          const destroy = () => {
            try {
              book.destroy()
            } catch (_) {}
          }
          book.opened.then(destroy, destroy)
        }
      }
    },
    getData() {
      if (!this.itemData.title) {
        this.error = this.$strings.ErrorUploadLacksTitle
        return null
      }
      this.error = ''
      var files = this.item.itemFiles.concat(this.item.otherFiles)
      return {
        index: this.item.index,
        directory: this.directory,
        ...this.itemData,
        files
      }
    }
  },
  mounted() {
    if (this.item) {
      this.itemData.title = this.item.title
      this.itemData.author = this.item.author
      this.itemData.series = this.item.series
      if (!this.isPodcast) {
        this.durationPromise = this.computeAudioDuration()
        this.epubMetadataPromise = this.readEpubMetadata()
      }
    }
  }
}
</script>
