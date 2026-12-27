<template>
  <div id="page-wrapper" class="page p-6 overflow-y-auto relative" :class="streamLibraryItem ? 'streaming' : ''">
    <div class="w-full max-w-4xl mx-auto">
      <h1 class="text-2xl">{{ $strings.HeaderWishList || 'Wish List' }}</h1>

      <div class="my-4">
        <!-- Google Books Search Bar -->
        <div class="relative mb-6">
          <div class="relative">
            <input v-model="searchQuery" @input="onSearchInput" type="text" placeholder="Search Google Books to add to your wishlist..." class="w-full px-4 py-3 pr-12 bg-bg border border-gray-500 rounded-lg text-white placeholder-gray-400 focus:outline-none focus:border-yellow-400 focus:ring-1 focus:ring-yellow-400" />
            <span class="absolute right-3 top-1/2 transform -translate-y-1/2 material-symbols text-gray-400">search</span>
          </div>

          <!-- Search Results Dropdown -->
          <div v-if="searchResults.length > 0" class="absolute z-50 w-full mt-1 bg-bg border border-gray-500 rounded-lg shadow-lg max-h-96 overflow-y-auto">
            <div v-for="book in searchResults" :key="book.id" class="p-3 hover:bg-primary/20 border-b border-gray-600 last:border-b-0 flex items-center space-x-3">
              <img :src="book.coverPath" :alt="book.title" class="w-12 h-16 object-cover rounded flex-shrink-0" @error="handleImageError" />
              <div class="flex-1 min-w-0">
                <h3 class="font-semibold text-white truncate">{{ book.title }}</h3>
                <p class="text-sm text-gray-300 truncate">{{ book.authors }}</p>
                <p v-if="book.publishedDate" class="text-xs text-gray-400">{{ book.publishedDate }}</p>
              </div>
              <div class="flex items-center space-x-2 flex-shrink-0">
                <div v-if="libraries.length > 0" class="flex items-center space-x-1">
                  <button
                    v-for="(library, index) in libraries"
                    :key="library.id"
                    @click="onLibraryClick(book, library.id)"
                    class="flex items-center space-x-1 px-2 py-1 rounded text-sm transition-colors"
                    :class="[index % 5 === 0 ? 'bg-purple-500 hover:bg-purple-400' : '', index % 5 === 1 ? 'bg-blue-500 hover:bg-blue-400' : '', index % 5 === 2 ? 'bg-green-500 hover:bg-green-400' : '', index % 5 === 3 ? 'bg-yellow-500 hover:bg-yellow-400' : '', index % 5 === 4 ? 'bg-red-500 hover:bg-red-400' : '']"
                  >
                    <ui-library-icon :icon="library.icon" :size="5" />
                    <span>{{ library.name }}</span>
                  </button>
                </div>
                <div v-else class="px-3 py-1 bg-gray-600 text-gray-300 text-xs rounded-md">
                  <span>No libraries available</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Loading indicator -->
          <div v-if="searchLoading" class="absolute z-50 w-full mt-1 bg-bg border border-gray-500 rounded-lg shadow-lg p-4 text-center">
            <span class="material-symbols animate-spin text-gray-400">hourglass_empty</span>
            <p class="text-gray-400 mt-2">Searching Google Books...</p>
          </div>
        </div>

        <div v-if="wishlistItems.length" class="bg-primary/20 rounded-lg overflow-hidden">
          <table class="w-full table-fixed">
            <thead class="bg-primary/40">
              <tr class="border-b border-gray-600">
                <th class="text-left px-2 py-3 text-sm font-semibold text-gray-200 w-12">Cover</th>
                <th class="text-left px-2 py-3 text-sm font-semibold text-gray-200 w-40">Title</th>
                <th class="text-left px-2 py-3 text-sm font-semibold text-gray-200 w-28">Author</th>
                <th class="text-left px-2 py-3 text-sm font-semibold text-gray-200 w-12">Year</th>
                <th class="text-left px-2 py-3 text-sm font-semibold text-gray-200 w-16">Library</th>
                <th v-if="userIsAdminOrUp" class="text-left px-2 py-3 text-sm font-semibold text-gray-200 w-24">Added By</th>
                <th class="text-left px-2 py-3 text-sm font-semibold text-gray-200 w-56">Progress</th>
                <th class="text-center px-2 py-3 text-sm font-semibold text-gray-200 w-28">Actions</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in wishlistItems" :key="item.id" class="border-b border-gray-600/50 hover:bg-primary/10 transition-colors">
                <td class="px-2 py-3 w-12">
                  <img v-if="item.coverPath" :src="item.coverPath" :alt="item.title" class="w-8 h-10 object-cover rounded shadow-sm" @error="handleImageError" />
                  <div v-else class="w-8 h-10 bg-gray-600 rounded flex items-center justify-center">
                    <span class="material-symbols text-gray-400 text-sm">book</span>
                  </div>
                </td>
                <td class="px-2 py-3 w-40">
                  <div class="flex items-center min-w-0">
                    <h3 class="font-medium text-white text-sm leading-tight truncate" :title="item.title">{{ item.title }}</h3>
                    <nuxt-link v-if="item.libraryMatches && item.libraryMatches.length" :to="`/item/${item.libraryMatches[0].libraryItemId}`" class="ml-1 shrink-0 flex items-center text-success hover:text-white" :title="'In library: ' + item.libraryMatches.map((m) => m.libraryName).join(', ')">
                      <span class="material-symbols text-base" aria-label="Already in a library">check_circle</span>
                    </nuxt-link>
                  </div>
                  <template v-if="fetchRequest(item)">
                    <p class="text-xs text-gray-400 truncate mt-0.5" :title="editionSummary(fetchRequest(item))">
                      <span v-if="fetchRequest(item).editionType === 'drama'" class="px-1 rounded bg-purple-600/40 text-purple-200 mr-1">Audio Drama</span>{{ editionSummary(fetchRequest(item)) }}
                    </p>
                  </template>
                  <button v-else-if="isFetchLibrary(item.libraryId)" class="text-xs text-yellow-400 hover:text-yellow-300 mt-0.5" @click="openEditionModal(item)">Choose edition</button>
                </td>
                <td class="px-2 py-3 w-28">
                  <p class="text-sm text-gray-300 truncate" :title="item.author || 'Unknown Author'">{{ item.author || 'Unknown Author' }}</p>
                </td>
                <td class="px-2 py-3 w-12">
                  <p class="text-sm text-gray-400">{{ item.publishedDate ? item.publishedDate.split('-')[0] : '-' }}</p>
                </td>
                <td class="px-2 py-3 w-16">
                  <div class="flex items-center space-x-1">
                    <span v-if="item.library" class="inline-flex items-center px-1 py-0.5 bg-purple-600/20 text-purple-300 text-xs rounded">
                      <ui-library-icon :icon="item.library.icon" class="mr-0.5" />
                      {{ item.library.name }}
                    </span>
                    <span v-else class="text-sm text-gray-400"> - </span>
                  </div>
                </td>
                <td v-if="userIsAdminOrUp" class="px-2 py-3 w-24">
                  <p class="text-sm text-gray-400 truncate" :title="item.user?.displayName || item.user?.username || '-'">
                    {{ item.user?.displayName || item.user?.username || '-' }}
                  </p>
                </td>
                <td class="px-2 py-3 w-56">
                  <div v-if="fetchRequest(item) && fetchRequest(item).status !== 'wanted'" class="w-full mb-1">
                    <div class="flex items-center text-xs">
                      <span class="px-1.5 py-0.5 rounded mr-1 shrink-0" :class="statusClass(fetchRequest(item).status)">{{ statusText(fetchRequest(item).status) }}</span>
                      <span class="text-gray-400 truncate" :title="fetchRequest(item).statusMessage || ''">{{ fetchRequest(item).statusMessage }}</span>
                    </div>
                    <div v-if="fetchRequest(item).status === 'downloading'" class="w-full bg-gray-700 rounded-full h-1 mt-1">
                      <div class="bg-green-500 h-1 rounded-full transition-all duration-300" :style="{ width: Math.round((fetchRequest(item).progress || 0) * 100) + '%' }"></div>
                    </div>
                    <p v-if="fetchRequest(item).release && fetchRequest(item).status !== 'done'" class="text-xs text-gray-500 truncate mt-0.5" :title="fetchRequest(item).release.title">{{ fetchRequest(item).release.indexer }}: {{ fetchRequest(item).release.title }}</p>
                    <nuxt-link v-if="fetchRequest(item).libraryItemId" :to="`/item/${fetchRequest(item).libraryItemId}`" class="text-xs text-success hover:underline">Open in library</nuxt-link>
                  </div>
                  <div class="w-full">
                    <div v-if="getDownloadProgress(item.id) && getDownloadProgress(item.id).length > 0" class="space-y-1">
                      <div v-for="download in getDownloadProgress(item.id)" :key="download.hash" class="space-y-1">
                        <div class="flex items-center justify-between text-xs">
                          <span class="text-gray-300 truncate flex-1 mr-1" :title="download.name">{{ download.name }}</span>
                          <div class="flex items-center space-x-1 flex-shrink-0">
                            <span class="text-gray-400 text-xs">{{ Math.round(download.progress * 100) }}%</span>
                            <button v-if="download.progress === 1" @click="importDownload(item, download)" :disabled="importingDownloads[download.hash]" class="text-green-400 hover:text-green-300 transition-colors" title="Import to library">
                              <span v-if="importingDownloads[download.hash]" class="material-symbols text-xs animate-spin">hourglass_empty</span>
                              <span v-else class="material-symbols text-xs">download_done</span>
                            </button>
                            <button v-else-if="download.state === 'queuedDL'" @click="forceStartDownload(item, download)" :disabled="forceStartingDownloads[download.hash]" class="text-yellow-400 hover:text-yellow-300 transition-colors" title="Force start download">
                              <span v-if="forceStartingDownloads[download.hash]" class="material-symbols text-xs animate-spin">hourglass_empty</span>
                              <span v-else class="material-symbols text-xs">fast_forward</span>
                            </button>
                            <button v-else @click="cancelSpecificDownload(item, download)" :disabled="cancellingDownloads[download.hash]" class="text-red-400 hover:text-red-300 transition-colors" title="Cancel this download">
                              <span v-if="cancellingDownloads[download.hash]" class="material-symbols text-xs animate-spin">hourglass_empty</span>
                              <span v-else class="material-symbols text-xs">cancel</span>
                            </button>
                          </div>
                        </div>
                        <div class="w-full bg-gray-700 rounded-full h-1">
                          <div class="bg-green-500 h-1 rounded-full transition-all duration-300" :style="{ width: Math.round(download.progress * 100) + '%' }"></div>
                        </div>
                        <div class="flex items-center justify-between text-xs text-gray-400">
                          <span class="truncate flex-1 mr-1">{{ getTorrentStateText(download.state) }}</span>
                          <span v-if="download.dlspeed > 0" class="flex-shrink-0 text-xs">{{ formatBytes(download.dlspeed) }}/s</span>
                        </div>
                        <div v-if="download.totalSize > 0" class="flex items-center justify-between text-xs text-gray-500">
                          <span class="truncate flex-1 mr-1">{{ formatBytes(download.downloaded || 0) }} / {{ formatBytes(download.totalSize) }}</span>
                          <span class="flex-shrink-0 text-xs">{{ (((download.downloaded || 0) / download.totalSize) * 100).toFixed(1) }}%</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </td>
                <td class="px-2 py-3 w-28">
                  <div class="flex items-center justify-center space-x-1 flex-shrink-0">
                    <template v-if="fetchRequest(item)">
                      <button v-if="['wanted', 'failed'].includes(fetchRequest(item).status)" @click="openReleasesModal(item)" class="text-yellow-400 hover:text-yellow-300 transition-colors p-1" title="Find releases">
                        <span class="material-symbols text-sm">travel_explore</span>
                      </button>
                      <button v-if="fetchRequest(item).status === 'failed' && fetchRequest(item).release" @click="retryFetch(item)" class="text-green-400 hover:text-green-300 transition-colors p-1" title="Retry">
                        <span class="material-symbols text-sm">refresh</span>
                      </button>
                      <button v-if="['grabbed', 'downloading', 'syncing', 'failed'].includes(fetchRequest(item).status) && fetchRequest(item).release" @click="resetFetch(item)" class="text-orange-400 hover:text-orange-300 transition-colors p-1" title="Give up on this release (blocklist it) and search again">
                        <span class="material-symbols text-sm">block</span>
                      </button>
                      <button v-if="['wanted', 'failed'].includes(fetchRequest(item).status)" @click="openEditionModal(item)" class="text-gray-400 hover:text-gray-200 transition-colors p-1" title="Change edition">
                        <span class="material-symbols text-sm">edit</span>
                      </button>
                    </template>
                    <button @click="searchAnnaArchive(item)" class="text-blue-400 hover:text-blue-300 transition-colors p-1" title="Search on Anna's Archive">
                      <span class="material-symbols text-sm">search</span>
                    </button>
                    <button v-if="jackettEnabled && userIsAdminOrUp" @click="searchJackett(item)" class="text-green-400 hover:text-green-300 transition-colors p-1" title="Search Jackett for downloads">
                      <span class="material-symbols text-sm">link</span>
                    </button>
                    <button @click="deleteWishlistItem(item)" class="text-red-400 hover:text-red-300 transition-colors p-1" title="Delete from wishlist">
                      <span class="material-symbols text-sm">delete</span>
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-else class="text-center py-8">
          <span class="material-symbols text-6xl text-gray-400 mb-4">bookmark_border</span>
          <p class="text-lg text-gray-300">{{ $strings.MessageNoWishListItems || 'Your wish list is empty. Add some books or audiobooks you want to read!' }}</p>
        </div>
      </div>
    </div>

    <modals-wishlist-edition-modal v-if="fetchConfig.enabled" v-model="editionModal.show" :book="editionModal.book" :library-id="editionModal.libraryId" :wishlist-item-id="editionModal.wishlistItemId" @chosen="onEditionChosen" />
    <modals-wishlist-releases-modal v-if="fetchConfig.enabled" v-model="releasesModal.show" :request="releasesModal.request" @updated="onRequestUpdated" />

    <!-- Jackett Search Modal -->
    <modals-modal v-if="jackettEnabled" v-model="showJackettModal" name="jackett-search" :width="1200" :height="'unset'">
      <template #outer>
        <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p class="text-3xl text-white truncate">Torrent Search</p>
        </div>
      </template>
      <div class="px-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden">
        <!-- Search Input -->
        <div class="mb-4">
          <div class="flex items-center space-x-2">
            <div class="flex-1">
              <ui-text-input v-model="jackettSearchQuery" placeholder="Enter search query..." :disabled="jackettSearching" />
            </div>
            <ui-btn @click="performJackettSearch" :loading="jackettSearching" :disabled="!jackettSearchQuery.trim()" color="primary"> Search </ui-btn>
          </div>
        </div>

        <div v-if="jackettSearching" class="text-center py-8">
          <span class="material-symbols animate-spin text-gray-400 text-4xl">hourglass_empty</span>
          <p class="text-gray-400 mt-4">Searching Jackett integrations for "{{ jackettSearchQuery }}"...</p>
        </div>

        <div v-else-if="jackettResults.length === 0 && !jackettSearchError && hasPerformedSearch" class="text-center py-8">
          <span class="material-symbols text-gray-400 text-4xl">search_off</span>
          <p class="text-gray-400 mt-4">No results found for "{{ jackettSearchQuery }}"</p>
          <p class="text-gray-500 text-xs mt-2">Try checking your Jackett integrations or search for a different term</p>
        </div>

        <div v-else-if="jackettSearchError" class="text-center py-8">
          <span class="material-symbols text-red-400 text-4xl">error</span>
          <p class="text-red-400 mt-4">Search Error</p>
          <p class="text-gray-400 text-sm mt-2">{{ jackettSearchError }}</p>
        </div>

        <div v-else-if="!jackettSearching && !hasPerformedSearch" class="text-center py-8">
          <span class="material-symbols text-gray-400 text-4xl">search</span>
          <p class="text-gray-400 mt-4">Enter a search query above to find torrents</p>
        </div>

        <div v-else class="overflow-y-auto max-h-96">
          <div class="mb-4">
            <p class="text-gray-300">
              Found {{ jackettResults.length }} results for "<strong>{{ jackettSearchQuery }}</strong
              >"
            </p>
            <p class="text-gray-400 text-xs mt-1">Showing {{ showingFrom }} to {{ showingTo }} of {{ jackettResults.length }} results</p>
          </div>

          <!-- Results Table -->
          <div class="overflow-x-auto">
            <table class="w-full">
              <thead>
                <tr class="border-b border-white/10">
                  <th class="text-left py-2 px-2 cursor-pointer hover:bg-white/5" @click="sortBy('title')">
                    <div class="flex items-center">
                      <span class="text-xs font-medium text-gray-300">Title</span>
                      <span class="material-symbols text-xs ml-1" :class="getSortIcon('title')">{{ getSortIcon('title') }}</span>
                    </div>
                  </th>
                  <th class="text-left py-2 px-2 cursor-pointer hover:bg-white/5" @click="sortBy('integration')">
                    <div class="flex items-center">
                      <span class="text-xs font-medium text-gray-300">Source</span>
                      <span class="material-symbols text-xs ml-1" :class="getSortIcon('integration')">{{ getSortIcon('integration') }}</span>
                    </div>
                  </th>
                  <th class="text-left py-2 px-2 cursor-pointer hover:bg-white/5" @click="sortBy('size')">
                    <div class="flex items-center">
                      <span class="text-xs font-medium text-gray-300">Size</span>
                      <span class="material-symbols text-xs ml-1" :class="getSortIcon('size')">{{ getSortIcon('size') }}</span>
                    </div>
                  </th>
                  <th class="text-left py-2 px-2 cursor-pointer hover:bg-white/5" @click="sortBy('seeders')">
                    <div class="flex items-center">
                      <span class="text-xs font-medium text-gray-300">Seeders</span>
                      <span class="material-symbols text-xs ml-1" :class="getSortIcon('seeders')">{{ getSortIcon('seeders') }}</span>
                    </div>
                  </th>
                  <th class="text-left py-2 px-2 cursor-pointer hover:bg-white/5" @click="sortBy('peers')">
                    <div class="flex items-center">
                      <span class="text-xs font-medium text-gray-300">Peers</span>
                      <span class="material-symbols text-xs ml-1" :class="getSortIcon('peers')">{{ getSortIcon('peers') }}</span>
                    </div>
                  </th>
                  <th class="text-left py-2 px-2 cursor-pointer hover:bg-white/5" @click="sortBy('pubDate')">
                    <div class="flex items-center">
                      <span class="text-xs font-medium text-gray-300">Date</span>
                      <span class="material-symbols text-xs ml-1" :class="getSortIcon('pubDate')">{{ getSortIcon('pubDate') }}</span>
                    </div>
                  </th>
                  <th class="text-left py-2 px-2">
                    <span class="text-xs font-medium text-gray-300">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="result in paginatedResults" :key="result.guid" class="border-b border-white/5 hover:bg-white/5">
                  <td class="py-2 px-2">
                    <div class="max-w-sm">
                      <p class="text-white text-xs font-medium truncate" :title="result.title">{{ result.title }}</p>
                      <p v-if="result.description" class="text-gray-500 text-xs truncate mt-1" :title="result.description">{{ result.description }}</p>
                    </div>
                  </td>
                  <td class="py-2 px-2">
                    <span class="text-gray-300 text-xs">{{ result.integration }}</span>
                  </td>
                  <td class="py-2 px-2">
                    <span class="text-gray-300 text-xs">{{ result.size && result.size > 0 ? formatFileSize(result.size) : '-' }}</span>
                  </td>
                  <td class="py-2 px-2">
                    <span class="text-green-400 text-xs">{{ result.seeders > 0 ? result.seeders : '-' }}</span>
                  </td>
                  <td class="py-2 px-2">
                    <span class="text-blue-400 text-xs">{{ result.peers > 0 ? result.peers : '-' }}</span>
                  </td>
                  <td class="py-2 px-2">
                    <span class="text-gray-300 text-xs">{{ result.pubDate ? formatDate(result.pubDate) : '-' }}</span>
                  </td>
                  <td class="py-2 px-2 text-right">
                    <div class="flex items-center justify-end space-x-2">
                      <button v-if="userIsAdminOrUp && (result.magnetUrl || result.downloadUrl)" @click="addToDownloadClient(result)" :disabled="downloadingTorrent === result.guid || isTorrentInPendingDownloads(result)" class="text-purple-400 hover:text-purple-300 transition-colors p-1" :title="isTorrentInPendingDownloads(result) ? 'Already in downloads' : 'Add to download client'">
                        <span v-if="downloadingTorrent === result.guid" class="material-symbols text-sm animate-spin">hourglass_empty</span>
                        <span v-else-if="isTorrentInPendingDownloads(result)" class="material-symbols text-sm animate-spin text-gray-400">sync</span>
                        <span v-else class="material-symbols text-sm">download</span>
                      </button>
                      <button v-if="userIsAdminOrUp && result.magnetUrl" @click="downloadMagnet(result.magnetUrl)" class="text-green-400 hover:text-green-300 transition-colors p-1" title="Download magnet link">
                        <span class="material-symbols text-sm">link</span>
                      </button>
                      <button v-if="userIsAdminOrUp && result.downloadUrl" @click="downloadTorrent(result.downloadUrl)" class="text-blue-400 hover:text-blue-300 transition-colors p-1" title="Download torrent file">
                        <span class="material-symbols text-sm">link</span>
                      </button>
                      <span v-if="!result.magnetUrl && !result.downloadUrl" class="text-gray-500 text-xs">N/A</span>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="flex items-center justify-between mt-4 pt-4 border-t border-white/10">
          <div class="flex items-center space-x-2">
            <span class="text-xs text-gray-400">Show:</span>
            <div class="w-16">
              <ui-dropdown v-model="itemsPerPage" :items="itemsPerPageOptions" @input="currentPage = 1" small />
            </div>
          </div>

          <div v-if="totalPages > 1" class="flex items-center space-x-2">
            <div class="flex items-center space-x-1">
              <button @click="currentPage = 1" :disabled="currentPage === 1" :class="currentPage === 1 ? 'text-gray-500 cursor-not-allowed' : 'text-gray-300 hover:text-white cursor-pointer'" class="p-1 text-xs transition-colors">
                <span class="material-symbols text-sm">keyboard_double_arrow_left</span>
              </button>
              <button @click="currentPage = currentPage - 1" :disabled="currentPage === 1" :class="currentPage === 1 ? 'text-gray-500 cursor-not-allowed' : 'text-gray-300 hover:text-white cursor-pointer'" class="p-1 text-xs transition-colors">
                <span class="material-symbols text-sm">keyboard_arrow_left</span>
              </button>
            </div>

            <div class="flex items-center">
              <span class="text-xs text-gray-400">Page {{ currentPage }} of {{ totalPages }}</span>
            </div>

            <div class="flex items-center space-x-1">
              <button @click="currentPage = currentPage + 1" :disabled="currentPage === totalPages" :class="currentPage === totalPages ? 'text-gray-500 cursor-not-allowed' : 'text-gray-300 hover:text-white cursor-pointer'" class="p-1 text-xs transition-colors">
                <span class="material-symbols text-sm">keyboard_arrow_right</span>
              </button>
              <button @click="currentPage = totalPages" :disabled="currentPage === totalPages" :class="currentPage === totalPages ? 'text-gray-500 cursor-not-allowed' : 'text-gray-300 hover:text-white cursor-pointer'" class="p-1 text-xs transition-colors">
                <span class="material-symbols text-sm">keyboard_double_arrow_right</span>
              </button>
            </div>
          </div>

          <ui-btn @click="closeJackettModal">Close</ui-btn>
        </div>
      </div>
    </modals-modal>
  </div>
</template>

<script>
import UiLibraryIcon from '~/components/ui/LibraryIcon.vue'

export default {
  components: {
    UiLibraryIcon
  },
  data() {
    return {
      loading: false,
      wishlistItems: [],
      searchQuery: '',
      searchResults: [],
      searchLoading: false,
      searchTimeout: null,
      // Jackett integration is disabled on the wishlist page.
      // Set to true to restore the torrent search button and modal.
      jackettEnabled: false,
      showJackettModal: false,
      jackettSearching: false,
      jackettResults: [],
      jackettSearchError: null,
      selectedBook: null,
      jackettSearchQuery: '',
      hasPerformedSearch: false,
      sortColumn: '',
      sortDirection: 'desc',
      currentPage: 1,
      itemsPerPage: 10,
      itemsPerPageOptions: [
        { text: '10', value: 10 },
        { text: '25', value: 25 },
        { text: '50', value: 50 },
        { text: '100', value: 100 }
      ],
      downloadClients: [],
      downloadingTorrent: null,
      downloadProgress: {},
      progressUpdateInterval: null,
      cancellingDownloads: {},
      importingDownloads: {},
      forceStartingDownloads: {},
      libraries: [],
      // Audiobook fetching (AudiobookFetchManager)
      fetchConfig: { enabled: false, libraryIds: [] },
      fetchRequests: {},
      editionModal: { show: false, book: null, libraryId: null, wishlistItemId: null },
      releasesModal: { show: false, request: null }
    }
  },
  computed: {
    streamLibraryItem() {
      return this.$store.state.streamLibraryItem
    },
    user() {
      return this.$store.state.user.user || null
    },
    currentUserId() {
      return this.user?.id || null
    },
    userIsAdminOrUp() {
      return this.$store.getters['user/getIsAdminOrUp']
    },
    sortedResults() {
      if (!this.jackettResults || !this.jackettResults.length) return []

      let results = [...this.jackettResults]

      if (this.sortColumn) {
        results.sort((a, b) => {
          let aVal = a[this.sortColumn]
          let bVal = b[this.sortColumn]

          // Handle special cases
          if (this.sortColumn === 'size' || this.sortColumn === 'seeders' || this.sortColumn === 'peers') {
            aVal = parseInt(aVal) || 0
            bVal = parseInt(bVal) || 0
          } else if (this.sortColumn === 'pubDate') {
            aVal = new Date(aVal || 0).getTime()
            bVal = new Date(bVal || 0).getTime()
          } else if (typeof aVal === 'string' && typeof bVal === 'string') {
            aVal = aVal.toLowerCase()
            bVal = bVal.toLowerCase()
          }

          if (this.sortDirection === 'desc') {
            return bVal > aVal ? 1 : bVal < aVal ? -1 : 0
          } else {
            return aVal > bVal ? 1 : aVal < bVal ? -1 : 0
          }
        })
      }

      return results
    },
    paginatedResults() {
      const start = (this.currentPage - 1) * this.itemsPerPage
      const end = start + this.itemsPerPage
      return this.sortedResults.slice(start, end)
    },
    totalPages() {
      return Math.ceil(this.sortedResults.length / this.itemsPerPage)
    },
    showingFrom() {
      return this.sortedResults.length === 0 ? 0 : (this.currentPage - 1) * this.itemsPerPage + 1
    },
    showingTo() {
      return Math.min(this.currentPage * this.itemsPerPage, this.sortedResults.length)
    }
  },
  methods: {
    isFetchLibrary(libraryId) {
      return this.fetchConfig.enabled && this.fetchConfig.libraryIds.includes(libraryId)
    },
    fetchRequest(item) {
      return this.fetchRequests[item.id] || null
    },
    editionSummary(request) {
      const e = request.edition || {}
      const parts = []
      if (e.narrator) parts.push(e.narrator)
      if (e.duration) parts.push(`${Math.floor(e.duration / 60)}h ${e.duration % 60}m`)
      if (e.abridged) parts.push('Abridged')
      if (e.publisher) parts.push(e.publisher)
      return parts.join(' · ')
    },
    statusText(status) {
      return { grabbed: 'Grabbed', downloading: 'Downloading', syncing: 'Syncing', importing: 'Importing', done: 'In library', failed: 'Failed' }[status] || status
    },
    statusClass(status) {
      if (status === 'done') return 'bg-green-600/40 text-green-200'
      if (status === 'failed') return 'bg-red-600/40 text-red-200'
      return 'bg-blue-600/40 text-blue-200'
    },
    async loadFetchConfig() {
      try {
        this.fetchConfig = await this.$axios.$get('/api/audiobook-fetch/config')
        if (this.fetchConfig.enabled) await this.loadFetchRequests()
      } catch (error) {
        this.fetchConfig = { enabled: false, libraryIds: [] }
      }
    },
    async loadFetchRequests() {
      try {
        const data = await this.$axios.$get('/api/audiobook-fetch/requests')
        const map = {}
        for (const r of data.requests || []) map[r.wishlistItemId] = r
        this.fetchRequests = map
      } catch (error) {
        console.error('Failed to load audiobook requests', error)
      }
    },
    onLibraryClick(book, libraryId) {
      if (this.isFetchLibrary(libraryId)) {
        this.editionModal = { show: true, book: { title: book.title, author: book.authors }, libraryId, wishlistItemId: null }
        this.searchResults = []
      } else {
        this.addBookFromSearch(book, libraryId)
      }
    },
    openEditionModal(item) {
      this.editionModal = { show: true, book: { title: item.title, author: item.author }, libraryId: item.libraryId, wishlistItemId: item.id }
    },
    onEditionChosen({ wishlistItem, request }) {
      const index = this.wishlistItems.findIndex((i) => i.id === wishlistItem.id)
      if (index === -1) this.wishlistItems.unshift(wishlistItem)
      else this.$set(this.wishlistItems, index, { ...this.wishlistItems[index], ...wishlistItem })
      this.onRequestUpdated(request)
      this.searchQuery = ''
      this.searchResults = []
    },
    onRequestUpdated(request) {
      if (request) this.$set(this.fetchRequests, request.wishlistItemId, request)
    },
    openReleasesModal(item) {
      this.releasesModal = { show: true, request: this.fetchRequest(item) }
    },
    async retryFetch(item) {
      try {
        const data = await this.$axios.$post(`/api/audiobook-fetch/requests/${this.fetchRequest(item).id}/retry`)
        this.onRequestUpdated(data.request)
      } catch (error) {
        this.$toast.error(error.response?.data?.error || 'Retry failed')
      }
    },
    async resetFetch(item) {
      const request = this.fetchRequest(item)
      if (!confirm(`Give up on "${request.release?.title}"? It will be removed from the seedbox and never offered again for this book.`)) return
      try {
        const data = await this.$axios.$post(`/api/audiobook-fetch/requests/${request.id}/reset`)
        this.onRequestUpdated(data.request)
        this.$toast.success('Release blocklisted - search again to pick another')
      } catch (error) {
        this.$toast.error(error.response?.data?.error || 'Could not reset')
      }
    },
    async deleteWishlistItem(item) {
      try {
        console.log('Deleting wishlist item:', item)
        await this.$axios.$delete(`/api/wishlist/${item.id}`)

        const index = this.wishlistItems.findIndex((i) => i.id === item.id)
        if (index !== -1) {
          this.wishlistItems.splice(index, 1)
        }

        this.$toast.success('Item removed from wishlist')
      } catch (error) {
        console.error('Error deleting wishlist item:', error)
        this.$toast.error(error.response?.data?.error || 'Failed to delete item')
      }
    },
    async loadWishlistItems() {
      try {
        this.loading = true
        console.log('Loading wishlist items from API...')
        const response = await this.$axios.$get('/api/wishlist')
        this.wishlistItems = response.wishlistItems || []
        console.log('Loaded wishlist items:', this.wishlistItems.length, 'items')
        console.log('Items:', this.wishlistItems)
      } catch (error) {
        console.error('Error loading wishlist items:', error)
        this.$toast.error('Failed to load wishlist items')
      } finally {
        this.loading = false
      }
    },
    onSearchInput() {
      // Clear previous timeout
      if (this.searchTimeout) {
        clearTimeout(this.searchTimeout)
      }

      // Clear results if search is empty
      if (!this.searchQuery.trim()) {
        this.searchResults = []
        return
      }

      // Debounce search to avoid too many API calls
      this.searchTimeout = setTimeout(() => {
        this.searchGoogleBooks()
      }, 500)
    },
    async searchGoogleBooks() {
      if (!this.searchQuery.trim()) return

      this.searchLoading = true
      this.searchResults = []

      try {
        // Proxied through the server so the Google Books API key stays server-side
        const data = await this.$axios.$get(`/api/wishlist/search?q=${encodeURIComponent(this.searchQuery)}&maxResults=8`)
        this.searchResults = (data.results || []).map((result) => ({
          ...result,
          coverPath: result.coverPath || '/default-book-cover.jpg'
        }))
      } catch (error) {
        // Surface the real reason instead of silently showing no results
        const message = error.response?.data?.error || 'Error searching Google Books. Please try again.'
        console.error('Error searching Google Books:', error)
        this.$toast.error(message)
      } finally {
        this.searchLoading = false
      }
    },
    handleLibrarySelection(book, event) {
      const libraryId = event.target.value
      if (libraryId) {
        this.addBookFromSearch(book, libraryId)
        event.target.value = '' // Reset dropdown
      }
    },
    async addBookFromSearch(book, libraryId) {
      try {
        const response = await this.$axios.$post('/api/wishlist', {
          title: book.title,
          author: book.authors,
          notes: '',
          coverPath: book.coverPath,
          publishedDate: book.publishedDate,
          description: book.description,
          isbn: book.isbn,
          pageCount: book.pageCount,
          categories: book.categories,
          libraries: [libraryId]
        })

        if (response.wishlistItems && response.wishlistItems.length > 0) {
          // Add the new items to the beginning of the list
          response.wishlistItems.forEach((item) => {
            this.wishlistItems.unshift(item)
          })

          const library = this.libraries.find((lib) => lib.id === libraryId)
          const libraryName = library ? library.name : 'Unknown Library'

          if (response.wishlistItems.length === 1) {
            this.$toast.success(`"${book.title}" added to your wishlist in ${libraryName}!`)
          } else {
            this.$toast.success(`"${book.title}" added to your wishlist with ${response.wishlistItems.length} libraries!`)
          }
        } else {
          this.$toast.success(response.message || 'Item already exists in wishlist')
        }

        // Clear search
        this.searchQuery = ''
        this.searchResults = []
      } catch (error) {
        console.error('Error adding book to wishlist:', error)
        this.$toast.error(error.response?.data?.error || 'Failed to add book to wishlist')
      }
    },
    handleImageError(event) {
      // Set a default image if book cover fails to load
      event.target.src = '/default-book-cover.jpg'
    },
    searchAnnaArchive(item) {
      // Construct the search query with title and author
      const query = `${item.title} ${item.author || ''}`.trim()
      const encodedQuery = encodeURIComponent(query)
      const annaArchiveUrl = `https://annas-archive.gl/search?q=${encodedQuery}`

      // Open Anna's Archive in a new tab
      window.open(annaArchiveUrl, '_blank', 'noopener,noreferrer')
    },
    async searchJackett(item) {
      // Jackett integration is disabled on this page
      if (!this.jackettEnabled) return

      // Check if user has admin permissions
      if (!this.userIsAdminOrUp) {
        this.$toast.error('Only administrators can access Jackett search')
        return
      }

      this.selectedBook = item
      this.showJackettModal = true
      this.jackettSearchQuery = `${item.title} ${item.author || ''}`.trim()
      this.hasPerformedSearch = false
      this.jackettResults = []
      this.jackettSearchError = null
      this.sortColumn = ''
      this.sortDirection = 'desc'
      this.currentPage = 1

      // Load download clients for the modal
      await this.loadDownloadClients()

      // Auto-trigger search
      this.$nextTick(() => {
        this.performJackettSearch()
      })
    },
    async performJackettSearch() {
      if (!this.jackettSearchQuery.trim()) return

      this.jackettSearching = true
      this.jackettResults = []
      this.jackettSearchError = null
      this.currentPage = 1 // Reset pagination

      try {
        const response = await this.$axios.$post('/api/jackett/search', {
          query: this.jackettSearchQuery.trim()
        })

        this.jackettResults = response.results || []
        this.hasPerformedSearch = true

        if (response.errors && response.errors.length > 0) {
          console.warn('Some Jackett integrations failed:', response.errors)
        }
      } catch (error) {
        console.error('Jackett search failed:', error)
        this.jackettSearchError = error.response?.data?.error || error.message || 'Search failed'
        this.hasPerformedSearch = true
      } finally {
        this.jackettSearching = false
      }
    },
    sortBy(column) {
      if (this.sortColumn === column) {
        this.sortDirection = this.sortDirection === 'desc' ? 'asc' : 'desc'
      } else {
        this.sortColumn = column
        this.sortDirection = 'desc'
      }
      this.currentPage = 1 // Reset to first page when sorting
    },
    getSortIcon(column) {
      if (this.sortColumn !== column) return 'unfold_more'
      return this.sortDirection === 'desc' ? 'keyboard_arrow_down' : 'keyboard_arrow_up'
    },
    formatDate(dateString) {
      if (!dateString) return ''
      try {
        const date = new Date(dateString)
        return date.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric'
        })
      } catch {
        return ''
      }
    },
    closeJackettModal() {
      this.showJackettModal = false
      this.selectedBook = null
      this.jackettResults = []
      this.jackettSearchError = null
      this.jackettSearchQuery = ''
      this.hasPerformedSearch = false
      this.sortColumn = ''
      this.sortDirection = 'desc'
      this.currentPage = 1
      this.itemsPerPage = 10
    },
    downloadMagnet(magnetUrl) {
      if (!magnetUrl) {
        this.$toast.error('No magnet link available')
        return
      }

      // Create a temporary anchor element to trigger the magnet link
      const link = document.createElement('a')
      link.href = magnetUrl
      link.rel = 'noopener noreferrer'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)

      this.$toast.success('Magnet link opened')
    },
    downloadTorrent(downloadUrl) {
      if (!downloadUrl) {
        this.$toast.error('No download URL available')
        return
      }

      // Replace host.docker.internal with localhost for client-side requests
      const processedUrl = downloadUrl.replace(/host\.docker\.internal/g, 'localhost')

      // Open download URL in new tab
      const link = document.createElement('a')
      link.href = processedUrl
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)

      this.$toast.success('Download started')
    },
    formatFileSize(bytes) {
      if (bytes === 0) return '0 Bytes'
      const k = 1024
      const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB']
      const i = Math.floor(Math.log(bytes) / Math.log(k))
      return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
    },
    handleClickOutside(event) {
      // Close search results when clicking outside the search area
      const searchContainer = event.target.closest('.relative')
      if (!searchContainer || !searchContainer.querySelector('input[v-model="searchQuery"]')) {
        this.searchResults = []
      }
    },
    async loadDownloadClients() {
      if (!this.userIsAdminOrUp) return

      try {
        const response = await this.$axios.$get('/api/download-clients')
        this.downloadClients = response.clients || []
      } catch (error) {
        console.error('Failed to load download clients:', error)
      }
    },
    async loadLibraries() {
      try {
        const response = await this.$axios.$get('/api/libraries')
        this.libraries = response.libraries || []
      } catch (error) {
        console.error('Failed to load libraries:', error)
      }
    },
    async addToDownloadClient(result) {
      if (!this.userIsAdminOrUp) {
        this.$toast.error('Only administrators can use download clients')
        return
      }

      if (!result.magnetUrl && !result.downloadUrl) {
        this.$toast.error('No download URL available for this torrent')
        return
      }

      // Get enabled download clients
      const enabledClients = this.downloadClients.filter((client) => client.enabled)

      if (enabledClients.length === 0) {
        this.$toast.error('No download clients configured. Please add a download client in settings.')
        return
      }

      let selectedClient
      if (enabledClients.length === 1) {
        // Use the only available client
        selectedClient = enabledClients[0]
      } else {
        // Show selection dialog for multiple clients
        const clientNames = enabledClients.map((client) => client.name)
        const selectedIndex = await this.showClientSelectionDialog(clientNames)
        if (selectedIndex === -1) return // User cancelled
        selectedClient = enabledClients[selectedIndex]
      }

      this.downloadingTorrent = result.guid

      try {
        const payload = {
          magnetUrl: result.magnetUrl,
          downloadUrl: result.downloadUrl,
          wishlistItemId: this.selectedBook?.id
        }

        await this.$axios.$post(`/api/download-clients/${selectedClient.id}/add-torrent`, payload)
        this.$toast.success(`Torrent added to ${selectedClient.name}`)

        // Start progress monitoring
        this.startProgressMonitoring()
      } catch (error) {
        console.error('Failed to add torrent to download client:', error)
        const errorMessage = error.response?.data?.message || 'Failed to add torrent to download client'
        this.$toast.error(errorMessage)
      } finally {
        this.downloadingTorrent = null
      }
    },
    async showClientSelectionDialog(clientNames) {
      return new Promise((resolve) => {
        // Create a selection dialog using a simple prompt for now
        // In a production app, this would be a proper modal component
        let message = 'Multiple download clients available. Select one:\n\n'
        clientNames.forEach((name, index) => {
          message += `${index + 1}. ${name}\n`
        })
        message += '\nEnter the number of your choice (1-' + clientNames.length + '), or press Cancel:'

        const input = prompt(message)
        if (input === null || input.trim() === '') {
          resolve(-1) // User cancelled
          return
        }

        const selection = parseInt(input.trim()) - 1
        if (selection >= 0 && selection < clientNames.length) {
          resolve(selection)
        } else {
          this.$toast.error(`Invalid selection. Please enter a number between 1 and ${clientNames.length}`)
          resolve(-1)
        }
      })
    },
    getDownloadProgress(wishlistItemId) {
      return this.downloadProgress[wishlistItemId] || []
    },
    async fetchDownloadProgress() {
      if (!this.userIsAdminOrUp) return

      try {
        const response = await this.$axios.$get('/api/download-clients/progress')

        // The API now returns progress data already mapped by wishlist item ID
        this.downloadProgress = response.progressByWishlistItem || {}
      } catch (error) {
        console.error('Failed to fetch download progress:', error)
        this.downloadProgress = {}
      }
    },
    startProgressMonitoring() {
      if (this.progressUpdateInterval) {
        clearInterval(this.progressUpdateInterval)
      }

      // Initial fetch
      this.fetchDownloadProgress()

      // Set up periodic updates every 5 seconds
      this.progressUpdateInterval = setInterval(() => {
        this.fetchDownloadProgress()
      }, 5000)
    },
    stopProgressMonitoring() {
      if (this.progressUpdateInterval) {
        clearInterval(this.progressUpdateInterval)
        this.progressUpdateInterval = null
      }
    },
    formatBytes(bytes) {
      if (bytes === 0) return '0 B'
      const k = 1024
      const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
      const i = Math.floor(Math.log(bytes) / Math.log(k))
      return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
    },
    async cancelSpecificDownload(item, download) {
      if (!this.userIsAdminOrUp) {
        this.$toast.error('Only administrators can cancel downloads')
        return
      }

      this.$set(this.cancellingDownloads, download.hash, true)

      try {
        await this.$axios.$delete(`/api/download-clients/${download.clientId}/torrents/${download.hash}?wishlistItemId=${item.id}`)

        this.$toast.success(`Download cancelled: "${download.name}"`)

        // Refresh progress data to update the UI
        this.fetchDownloadProgress()
      } catch (error) {
        console.error('Failed to cancel download:', error)
        const errorMessage = error.response?.data?.message || 'Failed to cancel download'
        this.$toast.error(errorMessage)
      } finally {
        this.$delete(this.cancellingDownloads, download.hash)
      }
    },
    async importDownload(item, download) {
      if (!this.userIsAdminOrUp) {
        this.$toast.error('Only administrators can import downloads')
        return
      }

      console.log('Importing download:', { item, download })
      this.$set(this.importingDownloads, download.hash, true)

      try {
        console.log('Making import request:', `/api/download-clients/import/${item.id}`, { hash: download.hash })
        await this.$axios.$post(`/api/download-clients/import/${item.id}`, {
          hash: download.hash
        })

        this.$toast.success(`Successfully imported "${download.name}" to library`)

        // Refresh progress data to update the UI
        this.fetchDownloadProgress()
      } catch (error) {
        console.error('Failed to import download:', error)
        console.error('Error details:', error.response?.data || error.message)
        const errorMessage = error.response?.data?.message || 'Failed to import download'
        this.$toast.error(errorMessage)
      } finally {
        this.$delete(this.importingDownloads, download.hash)
      }
    },
    // Update method to check if a torrent is already in the download client
    isTorrentInPendingDownloads(result) {
      console.log('Checking if torrent is in download client:', {
        result: {
          title: result.title,
          magnetUrl: result.magnetUrl,
          downloadUrl: result.downloadUrl
        }
      })

      // Get all downloads from the download progress data
      const allDownloads = Object.values(this.downloadProgress).flat()
      console.log('All active downloads:', allDownloads)

      // Check if any download matches this torrent's name
      const isInDownloads = allDownloads.some((download) => {
        console.log('Comparing download:', {
          downloadName: download.name,
          torrentTitle: result.title
        })
        // Compare the torrent name/title with existing downloads
        return download.name.toLowerCase().includes(result.title.toLowerCase()) || result.title.toLowerCase().includes(download.name.toLowerCase())
      })

      console.log('Is torrent in downloads:', isInDownloads)
      return isInDownloads
    },
    getTorrentStateText(state) {
      const stateMap = {
        error: 'Error occurred',
        pausedUP: 'Completed and paused',
        pausedDL: 'Download paused',
        queuedUP: 'Queued for upload',
        queuedDL: 'Queued for download',
        uploading: 'Seeding',
        stalledUP: 'Seeding stalled',
        checkingUP: 'Checking completed files',
        checkingDL: 'Checking files',
        downloading: 'Downloading',
        stalledDL: 'Download stalled',
        stoppedDL: 'Download stopped'
      }
      return stateMap[state] || state
    },
    async forceStartDownload(item, download) {
      if (!this.userIsAdminOrUp) {
        this.$toast.error('Only administrators can force start downloads')
        return
      }

      this.$set(this.forceStartingDownloads, download.hash, true)

      try {
        await this.$axios.$post(`/api/download-clients/${download.clientId}/torrents/${download.hash}/force-start?wishlistItemId=${item.id}`)

        this.$toast.success(`Force started download: "${download.name}"`)

        // Refresh progress data to update the UI
        this.fetchDownloadProgress()
      } catch (error) {
        console.error('Failed to force start download:', error)
        const errorMessage = error.response?.data?.message || 'Failed to force start download'
        this.$toast.error(errorMessage)
      } finally {
        this.$delete(this.forceStartingDownloads, download.hash)
      }
    }
  },
  mounted() {
    console.log('Component mounted - wishlist items:', this.wishlistItems.length)
    this.loadWishlistItems()
    this.loadDownloadClients()
    this.loadLibraries()
    this.loadFetchConfig()
    this.$root.socket?.on('audiobook_request_updated', this.onRequestUpdated)

    // Start progress monitoring if user is admin
    if (this.userIsAdminOrUp) {
      this.startProgressMonitoring()
    }

    // Add click outside handler to close search results
    document.addEventListener('click', this.handleClickOutside)
  },
  beforeDestroy() {
    // Stop progress monitoring
    this.stopProgressMonitoring()
    this.$root.socket?.off('audiobook_request_updated', this.onRequestUpdated)

    // Remove click outside handler
    document.removeEventListener('click', this.handleClickOutside)
  }
}
</script> 