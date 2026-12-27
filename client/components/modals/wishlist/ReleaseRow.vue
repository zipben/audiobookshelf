<template>
  <div class="flex items-start py-2 border-b border-white/10 last:border-b-0">
      <div class="w-10 shrink-0 text-center">
        <span class="inline-block px-1.5 py-0.5 rounded text-xs font-semibold" :class="release.rejected ? 'bg-error/40' : release.score >= 75 ? 'bg-success/60' : release.score >= 55 ? 'bg-warning/50' : 'bg-white/10'">{{ release.score }}</span>
      </div>
      <div class="flex-grow min-w-0 px-2">
        <p class="text-sm truncate" :title="release.title">{{ release.title }}</p>
        <p class="text-xs text-white/60">{{ release.indexer }} &middot; {{ size(release.size) }} &middot; {{ release.seeders }} seeders</p>
        <p class="text-xs mt-0.5">
          <span v-for="(reason, i) in release.reasons" :key="i" class="mr-2" :class="reason.good ? 'text-success' : 'text-warning'">{{ reason.text }}</span>
        </p>
      </div>
      <ui-btn small color="bg-success" :loading="grabbing" :disabled="disabled" @click="$emit('grab')">Grab</ui-btn>
    </div>
</template>

<script>
export default {
  props: {
    release: Object,
    grabbing: Boolean,
    disabled: Boolean
  },
  methods: {
    size(bytes) {
      if (!bytes) return '?'
      const gb = bytes / 1024 ** 3
      return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`
    }
  }
}
</script>
