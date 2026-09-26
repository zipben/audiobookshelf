/**
 * The current user's to-read list.
 *
 * Only the library item ids are held here, loaded once on app start, so that
 * every book card and item page can show "add" or "remove" without a request
 * of its own. The full list is fetched by the to-read page when it opens.
 */
export const state = () => ({
  libraryItemIds: [],
  loaded: false
})

export const getters = {
  isInToRead: (state) => (libraryItemId) => {
    return state.libraryItemIds.includes(libraryItemId)
  },
  getCount: (state) => {
    return state.libraryItemIds.length
  }
}

export const actions = {
  load({ commit }) {
    return this.$axios
      .$get('/api/to-read/ids')
      .then((data) => {
        commit('setLibraryItemIds', data.libraryItemIds || [])
      })
      .catch((error) => {
        console.error('Failed to load to-read list', error)
      })
  },
  add({ commit }, libraryItemId) {
    // Add locally first so the menu flips immediately, and roll back if the
    // request fails
    commit('addLibraryItemId', libraryItemId)
    return this.$axios.$post('/api/to-read', { libraryItemId }).catch((error) => {
      commit('removeLibraryItemId', libraryItemId)
      throw error
    })
  },
  remove({ commit }, libraryItemId) {
    commit('removeLibraryItemId', libraryItemId)
    return this.$axios.$delete(`/api/to-read/${libraryItemId}`).catch((error) => {
      commit('addLibraryItemId', libraryItemId)
      throw error
    })
  }
}

export const mutations = {
  setLibraryItemIds(state, libraryItemIds) {
    state.libraryItemIds = libraryItemIds
    state.loaded = true
  },
  addLibraryItemId(state, libraryItemId) {
    if (state.libraryItemIds.includes(libraryItemId)) return
    state.libraryItemIds = [libraryItemId, ...state.libraryItemIds]
  },
  removeLibraryItemId(state, libraryItemId) {
    state.libraryItemIds = state.libraryItemIds.filter((id) => id !== libraryItemId)
  }
}
