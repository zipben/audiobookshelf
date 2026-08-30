<template>
  <div>
    <app-settings-content :header-text="$strings.HeaderTaskConsole" :description="$strings.MessageTaskConsoleDescription">
      <div v-if="!tasks.length" class="py-8 text-center">
        <p class="text-xl text-gray-200">{{ $strings.MessageNoTasksRunning }}</p>
      </div>

      <template v-else>
        <!-- One tab per task, so a scan and a match can be watched separately -->
        <div class="flex flex-wrap gap-2 mb-2">
          <button
            v-for="task in tasks"
            :key="task.id"
            type="button"
            class="px-3 py-1 rounded-md text-xs border"
            :class="task.id === selectedTaskId ? 'bg-primary border-white/20 text-white' : 'bg-primary/40 border-white/10 text-gray-300 hover:bg-primary/60'"
            @click="selectTask(task.id)"
          >
            {{ taskTitle(task) }}
            <span v-if="task.isFinished" class="material-symbols text-sm align-middle" :class="task.isFailed ? 'text-red-500' : 'text-green-500'">{{ task.isFailed ? 'error' : 'done' }}</span>
          </button>
        </div>

        <p v-if="selectedTask && selectedTaskDescription" class="text-sm text-gray-300 mb-2 font-mono">{{ selectedTaskDescription }}</p>

        <div class="relative">
          <div ref="container" id="task-console" class="relative w-full bg-primary border-bg overflow-x-auto overflow-y-auto shadow-inner rounded-md p-2" @scroll="onScroll">
            <p v-for="(log, index) in logs" :key="index" class="font-mono text-xs whitespace-pre text-gray-200 leading-5">
              <span class="text-gray-500">{{ formatTime(log.timestamp) }}</span>
              {{ log.message }}
            </p>
            <p v-if="!logs.length" class="font-mono text-xs text-gray-500">{{ $strings.MessageNoTaskOutput }}</p>
          </div>

          <div class="flex items-center justify-end mt-2">
            <ui-checkbox v-model="autoScroll" :label="$strings.LabelAutoScroll" small checkbox-bg="bg" label-class="pl-2 text-sm" />
          </div>
        </div>
      </template>
    </app-settings-content>
  </div>
</template>

<script>
export default {
  asyncData({ store, redirect }) {
    if (!store.getters['user/getIsAdminOrUp']) {
      redirect('/')
    }
  },
  data() {
    return {
      selectedTaskId: null,
      autoScroll: true
    }
  },
  watch: {
    logs() {
      if (this.autoScroll) this.$nextTick(this.scrollToBottom)
    },
    tasks(newVal) {
      // Keep a selection pinned to a live task as tasks come and go
      if (!newVal.some((t) => t.id === this.selectedTaskId)) {
        this.selectedTaskId = newVal.length ? newVal[0].id : null
      }
    }
  },
  computed: {
    tasks() {
      return this.$store.state.tasks.tasks || []
    },
    selectedTask() {
      return this.tasks.find((t) => t.id === this.selectedTaskId)
    },
    selectedTaskDescription() {
      const task = this.selectedTask
      if (!task) return ''
      if (task.descriptionKey && this.$strings[task.descriptionKey]) {
        return this.$getString(task.descriptionKey, task.descriptionSubs)
      }
      return task.description || ''
    },
    logs() {
      return this.$store.getters['tasks/getTaskLogs'](this.selectedTaskId)
    }
  },
  methods: {
    taskTitle(task) {
      if (task.titleKey && this.$strings[task.titleKey]) {
        return this.$getString(task.titleKey, task.titleSubs)
      }
      return task.title || task.action
    },
    formatTime(timestamp) {
      return new Date(timestamp).toLocaleTimeString()
    },
    selectTask(taskId) {
      this.selectedTaskId = taskId
      this.autoScroll = true
      this.$nextTick(this.scrollToBottom)
    },
    onScroll() {
      const el = this.$refs.container
      if (!el) return
      // Turn auto-scroll off as soon as the user scrolls up, back on at the bottom
      this.autoScroll = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    },
    scrollToBottom() {
      const el = this.$refs.container
      if (el) el.scrollTop = el.scrollHeight
    },
    async loadTaskLogs() {
      const data = await this.$axios.$get('/api/tasks?include=logs').catch((error) => {
        console.error('Failed to load tasks', error)
        this.$toast.error(this.$strings.ToastFailedToLoadData)
        return null
      })
      if (!data?.tasks) return

      // Seed the buffers with what the server already has, then live lines append via socket
      for (const task of data.tasks) {
        this.$store.commit('tasks/setTaskLogs', { taskId: task.id, logs: task.logs || [] })
      }
      if (!this.selectedTaskId && data.tasks.length) {
        this.selectedTaskId = data.tasks[0].id
      }
      this.$nextTick(this.scrollToBottom)
    }
  },
  mounted() {
    this.loadTaskLogs()
  }
}
</script>

<style scoped>
#task-console {
  height: calc(100vh - 340px);
  min-height: 400px;
}
</style>
