<template>
  <modals-modal v-model="show" name="batch-move-library" :processing="processing" :width="500" :height="'unset'">
    <template #outer>
      <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
        <p class="text-3xl text-white truncate">{{ $strings.HeaderMoveItems }}</p>
      </div>
    </template>

    <div ref="container" class="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden" style="max-height: 80vh">
      <div v-if="show" class="w-full h-full py-4">
        <p class="text-base px-8 pb-1">{{ $getString('MessageItemsSelected', [numSelected]) }}</p>
        <p class="text-sm px-8 pb-4 text-gray-300">{{ $strings.MessageMoveItemsDescription }}</p>

        <div class="px-8 pb-2">
          <ui-dropdown :label="$strings.LabelTargetLibrary" v-model="targetLibraryId" :items="targetLibraryItems" :disabled="processing" small @input="targetLibraryChanged" />
        </div>
        <div v-if="targetFolderItems.length > 1" class="px-8 pb-2">
          <ui-dropdown :label="$strings.LabelTargetFolder" v-model="targetFolderId" :items="targetFolderItems" :disabled="processing" small />
        </div>
        <p v-if="!targetLibraryItems.length" class="text-sm px-8 py-2 text-warning">{{ $strings.MessageNoOtherBookLibraries }}</p>

        <div class="mt-4 pt-4 text-white/80 border-t border-white/5">
          <div class="flex items-center px-4">
            <ui-btn type="button" :disabled="processing" @click="show = false">{{ $strings.ButtonCancel }}</ui-btn>
            <div class="grow" />
            <ui-btn color="bg-success" :disabled="!canMove" :loading="processing" @click="moveSelected">{{ $strings.ButtonMoveToLibrary }}</ui-btn>
          </div>
        </div>
      </div>
    </div>
  </modals-modal>
</template>

<script>
export default {
  props: {
    value: Boolean,
    selectedMediaItems: {
      type: Array,
      default: () => []
    },
    // Library the items are in, when it isn't the one being browsed (e.g. from an item page)
    sourceLibraryId: {
      type: String,
      default: null
    }
  },
  data() {
    return {
      processing: false,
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
    numSelected() {
      return this.selectedMediaItems.length
    },
    currentLibraryId() {
      return this.sourceLibraryId || this.$store.state.libraries.currentLibraryId
    },
    bookLibraries() {
      return this.$store.state.libraries.libraries.filter((lib) => lib.mediaType === 'book')
    },
    targetLibraryItems() {
      return this.bookLibraries.filter((lib) => lib.id !== this.currentLibraryId).map((lib) => ({ text: lib.name, value: lib.id }))
    },
    targetLibrary() {
      return this.bookLibraries.find((lib) => lib.id === this.targetLibraryId)
    },
    targetFolderItems() {
      if (!this.targetLibrary) return []
      return (this.targetLibrary.folders || []).map((f) => ({ text: f.fullPath, value: f.id }))
    },
    canMove() {
      return !this.processing && !!this.targetLibraryId && this.numSelected > 0
    }
  },
  methods: {
    init() {
      // Default to the first library that isn't the one being viewed
      if (!this.targetLibraryId || this.targetLibraryId === this.currentLibraryId || !this.targetLibraryItems.some((li) => li.value === this.targetLibraryId)) {
        this.targetLibraryId = this.targetLibraryItems.length ? this.targetLibraryItems[0].value : null
      }
      this.targetLibraryChanged()
    },
    targetLibraryChanged() {
      this.targetFolderId = this.targetFolderItems.length ? this.targetFolderItems[0].value : null
    },
    async moveSelected() {
      if (!this.canMove) return

      const payload = {
        libraryItemIds: this.selectedMediaItems.map((i) => i.id),
        libraryId: this.targetLibraryId
      }
      if (this.targetFolderId) payload.libraryFolderId = this.targetFolderId

      this.processing = true
      this.$store.commit('setProcessingBatch', true)
      try {
        const data = await this.$axios.$post('/api/items/batch/move', payload)
        const movedCount = data.movedCount || 0
        const failed = (data.results || []).filter((r) => !r.success)
        if (movedCount) {
          this.$toast.success(this.$getString('ToastItemsMovedSuccess', [movedCount]))
        }
        if (failed.length) {
          const firstError = failed[0].error || this.$strings.ToastFailedToUpdate
          this.$toast.error(this.$getString('ToastItemsMoveFailed', [failed.length, firstError]))
        }
        this.show = false
        if (movedCount) this.$emit('itemsMoved')
      } catch (error) {
        console.error('Failed to move items', error)
        const errorMsg = error.response?.data
        this.$toast.error(typeof errorMsg === 'string' && errorMsg ? errorMsg : this.$strings.ToastFailedToUpdate)
      } finally {
        this.processing = false
        this.$store.commit('setProcessingBatch', false)
      }
    }
  }
}
</script>
