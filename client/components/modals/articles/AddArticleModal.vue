<template>
  <modals-modal v-model="show" name="add-article" :processing="processing" :width="560" :height="'unset'">
    <template #outer>
      <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
        <p class="text-3xl text-white truncate">{{ $strings.HeaderAddArticle }}</p>
      </div>
    </template>

    <div class="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden p-4" style="max-height: 80vh">
      <form @submit.prevent="captureUrl">
        <ui-text-input-with-label v-model.trim="url" :label="$strings.LabelArticleUrl" placeholder="https://" :disabled="processing" />
        <div class="flex justify-end mt-2">
          <ui-btn type="submit" color="bg-success" small :disabled="!url || processing">{{ $strings.ButtonCapture }}</ui-btn>
        </div>
      </form>

      <p class="text-center text-sm text-white/60 my-4">{{ $strings.MessageOr }}</p>

      <form @submit.prevent="uploadPdf">
        <label class="px-1 text-sm font-semibold">{{ $strings.LabelPdfEssay }}</label>
        <input ref="pdfInput" type="file" accept=".pdf,application/pdf" class="block w-full text-sm my-1" :disabled="processing" @change="pdfChanged" />
        <div class="flex -mx-1">
          <ui-text-input-with-label v-model.trim="pdf.title" :label="$strings.LabelTitle" class="px-1 w-1/3" :disabled="processing" />
          <ui-text-input-with-label v-model.trim="pdf.author" :label="$strings.LabelAuthor" class="px-1 w-1/3" :disabled="processing" />
          <ui-text-input-with-label v-model.trim="pdf.site" :label="$strings.LabelSite" placeholder="Essays" class="px-1 w-1/3" :disabled="processing" />
        </div>
        <div class="flex justify-end mt-2">
          <ui-btn type="submit" color="bg-success" small :disabled="!pdf.file || processing">{{ $strings.ButtonUpload }}</ui-btn>
        </div>
      </form>

      <p v-if="processing" class="text-sm text-white/70 mt-4">{{ $strings.MessageCapturingArticle }}</p>
      <p v-if="error" class="text-sm text-error mt-4">{{ error }}</p>
      <p v-if="result" class="text-sm text-success mt-4">
        {{ result.existing ? $strings.MessageArticleAlreadySaved : $strings.MessageArticleSaved }}
        <nuxt-link :to="`/item/${result.libraryItemId}`" class="underline" @click.native="show = false">{{ result.title || $strings.ButtonOpen }}</nuxt-link>
      </p>
    </div>
  </modals-modal>
</template>

<script>
export default {
  props: {
    value: Boolean,
    libraryId: String
  },
  data() {
    return {
      processing: false,
      url: '',
      pdf: { file: null, title: '', author: '', site: '' },
      error: '',
      result: null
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
    value(newVal) {
      if (newVal) this.reset()
    }
  },
  methods: {
    reset() {
      this.url = ''
      this.pdf = { file: null, title: '', author: '', site: '' }
      this.error = ''
      this.result = null
      if (this.$refs.pdfInput) this.$refs.pdfInput.value = ''
    },
    pdfChanged(e) {
      const file = e.target.files?.[0] || null
      this.pdf.file = file
      if (file && !this.pdf.title) this.pdf.title = file.name.replace(/\.pdf$/i, '').replace(/[-_]+/g, ' ').trim()
    },
    async captureUrl() {
      if (!this.url) return
      await this.run(() => this.$axios.$post(`/api/libraries/${this.libraryId}/articles`, { url: this.url }, { timeout: 180000 }))
      if (this.result) this.url = ''
    },
    async uploadPdf() {
      if (!this.pdf.file) return
      const form = new FormData()
      form.set('file', this.pdf.file)
      form.set('title', this.pdf.title)
      form.set('author', this.pdf.author)
      form.set('site', this.pdf.site)
      await this.run(() => this.$axios.$post(`/api/libraries/${this.libraryId}/articles/pdf`, form, { timeout: 180000 }))
      if (this.result) {
        this.pdf = { file: null, title: '', author: '', site: '' }
        if (this.$refs.pdfInput) this.$refs.pdfInput.value = ''
      }
    },
    async run(request) {
      this.processing = true
      this.error = ''
      this.result = null
      try {
        this.result = await request()
      } catch (error) {
        console.error('Article capture failed', error)
        this.error = (typeof error.response?.data === 'string' && error.response.data) || error.message
      } finally {
        this.processing = false
      }
    }
  }
}
</script>
