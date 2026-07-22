import { uploadBusyRetryDelay, uploadWorkersToStart } from './upload-policy.js';

const state = {
  photos: [],
  tags: [],
  jobs: [],
  status: null,
  loaded: false,
  search: '',
  selectedTagIds: new Set(),
  selectedPhotoIds: new Set(),
  untaggedOnly: false,
  suggestionsOnly: false,
  activePhotoId: null,
  uploadQueue: [],
  jobSnapshot: new Map(),
  jobTimer: null,
  toastTimer: null,
  previousFocus: null,
  inspectorTagSaveRunning: false,
  inspectorPendingTags: null,
  inspectorSavePromise: Promise.resolve(),
  suggestionActionRunning: false,
  jobMutationRevision: 0,
  jobRequestSequence: 0,
  libraryMutationRevision: 0,
  libraryRequestSequence: 0,
  uploadWorkQueue: [],
  uploadWorkers: 0,
  uploadPausedForAuth: false,
  tagDialogReturnFocus: null,
  loadError: null
};

const elements = Object.fromEntries([
  'gallery', 'libraryTitle', 'librarySummary', 'searchInput', 'tagFilterList', 'activeFilters',
  'untaggedFilter', 'suggestionsFilter', 'storageStatus', 'comfyStatus', 'uploadButton', 'fileInput',
  'dropZone', 'dropOverlay', 'bulkBar', 'selectedCount', 'bulkTagSelect', 'bulkAddTag', 'bulkRemoveTag',
  'bulkAutoTag', 'clearSelection', 'inspector', 'inspectorContent', 'previousPhoto', 'nextPhoto',
  'uploadTray', 'uploadList', 'closeUploadTray', 'loginDialog', 'loginForm', 'passwordInput',
  'loginError', 'tagDialog', 'tagForm', 'editingTagId', 'tagNameInput', 'tagColorInput',
  'tagSubmitButton', 'cancelTagEdit', 'tagFormError', 'manageTagList', 'manageTagsButton',
  'jobsButton', 'jobBadge', 'jobsDialog', 'jobsList', 'confirmDialog', 'confirmTitle',
  'confirmMessage', 'confirmButton', 'toast', 'refreshButton', 'mobileStorageStatus', 'mobileComfyStatus'
].map((id) => [id, document.getElementById(id)]));

const icon = {
  sparkle: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m12 3 1.3 4.2L17 9l-3.7 1.8L12 15l-1.3-4.2L7 9l3.7-1.8L12 3Zm6 10 .8 2.2L21 16l-2.2.8L18 19l-.8-2.2L15 16l2.2-.8L18 13Z"/></svg>',
  check: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg>',
  close: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg>',
  upload: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M5 15v4h14v-4"/></svg>',
  tag: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 13 13 20 4 11V4h7l9 9ZM8 8h.01"/></svg>',
  clock: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"/></svg>',
  warning: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 9v4m0 4h.01M10.3 4.8 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.8a2 2 0 0 0-3.4 0Z"/></svg>'
};

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function formatBytes(bytes) {
  if (!Number.isFinite(Number(bytes))) return '—';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / 1024 ** 2).toFixed(1)} МБ`;
}

function formatDate(value, long = false) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('ru-RU', long
    ? { dateStyle: 'medium', timeStyle: 'short' }
    : { day: '2-digit', month: 'short' }
  ).format(new Date(value));
}

function errorFromResponse(response, payload) {
  const error = new Error(payload?.error?.message || `Ошибка HTTP ${response.status}`);
  error.code = payload?.error?.code || 'HTTP_ERROR';
  error.status = response.status;
  return error;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof Blob) && typeof options.body === 'string'
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...options.headers
    }
  });
  const text = await response.text();
  let payload = {};
  try { payload = text ? JSON.parse(text) : {}; } catch { /* handled by status */ }
  if (!response.ok) {
    if (response.status === 401 && !options.skipAuthHandling) {
      showLogin();
    }
    throw errorFromResponse(response, payload);
  }
  return payload;
}

function showToast(message, tone = 'normal') {
  clearTimeout(state.toastTimer);
  elements.toast.textContent = message;
  elements.toast.dataset.tone = tone;
  elements.toast.hidden = false;
  state.toastTimer = setTimeout(() => { elements.toast.hidden = true; }, 4200);
}

function showLogin() {
  if (!elements.loginDialog.open) {
    elements.loginDialog.showModal();
    setTimeout(() => elements.passwordInput.focus(), 50);
  }
}

function photoById(id) {
  return state.photos.find((photo) => photo.id === id);
}

function tagById(id) {
  return state.tags.find((tag) => tag.id === id);
}

function replacePhoto(photo) {
  const index = state.photos.findIndex((item) => item.id === photo.id);
  if (index >= 0) state.photos[index] = photo;
  else state.photos.unshift(photo);
}

function markLibraryMutation() {
  state.libraryMutationRevision += 1;
}

async function fetchStableLibrarySnapshot() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const revision = state.libraryMutationRevision;
    const [photos, tags] = await Promise.all([api('/api/photos'), api('/api/tags')]);
    if (revision === state.libraryMutationRevision) {
      return { photos: photos.photos, tags: tags.tags, revision };
    }
  }
  return null;
}

function filteredPhotos() {
  const query = state.search.trim().toLocaleLowerCase('ru-RU');
  return state.photos.filter((photo) => {
    if (state.untaggedOnly && photo.tags.length > 0) return false;
    if (state.suggestionsOnly && photo.suggestions.length === 0) return false;
    if ([...state.selectedTagIds].some((tagId) => !photo.tags.some((tag) => tag.id === tagId))) return false;
    if (!query) return true;
    const haystack = [
      photo.originalName,
      ...photo.tags.map((tag) => tag.name),
      ...photo.suggestions.map((suggestion) => suggestion.name)
    ].join(' ').toLocaleLowerCase('ru-RU');
    return haystack.includes(query);
  });
}

function renderStatus() {
  const storage = state.status?.storage;
  const comfy = state.status?.comfy;
  if (storage) {
    const local = storage.provider === 'local';
    const tone = storage.connected ? (local ? 'warning' : 'success') : 'danger';
    const label = storage.connected ? (local ? 'Локальное хранилище' : storage.folderName || 'Google Drive') : 'Drive недоступен';
    const title = storage.connected
      ? (local ? 'Режим разработки: файлы лежат локально' : `Google Drive: ${storage.folderName || 'подключено'}`)
      : `Хранилище недоступно: ${storage.reason || 'ошибка подключения'}`;
    for (const element of [elements.storageStatus, elements.mobileStorageStatus]) {
      element.dataset.tone = tone;
      element.querySelector('span:last-child').textContent = label;
      element.title = title;
      element.setAttribute('aria-label', title);
    }
  }
  if (comfy) {
    const tone = comfy.connected ? 'success' : (comfy.configured ? 'danger' : 'warning');
    const label = comfy.connected
      ? 'ComfyUI доступен'
      : (comfy.configured ? 'ComfyUI недоступен' : 'ComfyUI не настроен');
    const title = comfy.connected
      ? `ComfyUI подключён${comfy.version ? ` • ${comfy.version}` : ''}`
      : (comfy.configured ? `Ошибка: ${comfy.reason || 'нет соединения'}` : 'Задайте COMFYUI_* в окружении');
    for (const element of [elements.comfyStatus, elements.mobileComfyStatus]) {
      element.dataset.tone = tone;
      element.querySelector('span:last-child').textContent = label;
      element.title = title;
      element.setAttribute('aria-label', title);
    }
  }
  const autoEnabled = Boolean(comfy?.configured);
  elements.bulkAutoTag.disabled = !autoEnabled;
}

function renderTagFilters() {
  const focused = elements.tagFilterList.contains(document.activeElement) ? document.activeElement : null;
  const focusedTagId = focused?.dataset?.tagFilter;
  const focusedClear = focused?.hasAttribute?.('data-clear-tags');
  const buttons = [
    `<button class="tag-filter" type="button" data-clear-tags aria-pressed="${state.selectedTagIds.size === 0}">
      <span class="tag-dot" style="--tag-color:#8c8f98"></span><span class="tag-name">Все фото</span><span class="tag-count">${state.photos.length}</span>
    </button>`
  ];
  for (const tag of state.tags) {
    buttons.push(`<button class="tag-filter" type="button" data-tag-filter="${tag.id}" aria-pressed="${state.selectedTagIds.has(tag.id)}" title="${escapeHtml(tag.name)}">
      <span class="tag-dot" style="--tag-color:${tag.color}"></span><span class="tag-name">${escapeHtml(tag.name)}</span><span class="tag-count">${tag.usageCount}</span>
    </button>`);
  }
  elements.tagFilterList.innerHTML = buttons.join('');

  const active = [...state.selectedTagIds].map((id) => tagById(id)).filter(Boolean);
  elements.activeFilters.hidden = active.length === 0;
  elements.activeFilters.innerHTML = active.map((tag) => `<button class="active-filter" type="button" data-remove-filter="${tag.id}">
    ${escapeHtml(tag.name)} ${icon.close}
  </button>`).join('');
  if (focusedTagId || focusedClear) {
    requestAnimationFrame(() => elements.tagFilterList.querySelector(focusedTagId
      ? `[data-tag-filter="${CSS.escape(focusedTagId)}"]`
      : '[data-clear-tags]')?.focus());
  }
}

function emptyState(filtered) {
  if (state.loadError && state.photos.length === 0) {
    return `<div class="empty-state"><div>
      <div class="empty-state-visual" aria-hidden="true"><span></span><span></span><span></span></div>
      <h2>Библиотека временно недоступна</h2>
      <p>${escapeHtml(state.loadError)}</p>
      <button class="secondary-button" type="button" data-retry-library>Попробовать снова</button>
    </div></div>`;
  }
  const hasFilters = state.search || state.selectedTagIds.size || state.untaggedOnly || state.suggestionsOnly;
  if (hasFilters) {
    return `<div class="empty-state"><div>
      <div class="empty-state-visual" aria-hidden="true"><span></span><span></span><span></span></div>
      <h2>Ничего не совпало</h2>
      <p>Попробуйте изменить поиск или снять часть фильтров. В библиотеке ${state.photos.length} фото.</p>
      <button class="secondary-button" type="button" data-reset-filters>Сбросить фильтры</button>
    </div></div>`;
  }
  return `<div class="empty-state"><div>
    <div class="empty-state-visual" aria-hidden="true"><span></span><span></span><span></span></div>
    <h2>Здесь появится ваша фототека</h2>
    <p>Загрузите первые фотографии. Оригиналы отправятся в выбранное хранилище, а теги останутся независимыми от Google.</p>
    <button class="primary-button" type="button" data-empty-upload>${icon.upload} Загрузить фотографии</button>
  </div></div>`;
}

function renderGallery() {
  if (!state.loaded) {
    elements.gallery.innerHTML = Array.from({ length: 8 }, () => '<div class="skeleton-card" aria-hidden="true"></div>').join('');
    elements.gallery.setAttribute('aria-busy', 'true');
    return;
  }
  const focused = elements.gallery.contains(document.activeElement) ? document.activeElement : null;
  const focusAttribute = ['data-select-photo', 'data-open-photo', 'data-auto-photo'].find((name) => focused?.hasAttribute?.(name));
  const focusValue = focusAttribute ? focused.getAttribute(focusAttribute) : null;
  const restoreGalleryFocus = () => {
    if (focusAttribute && focusValue) {
      requestAnimationFrame(() => elements.gallery.querySelector(`[${focusAttribute}="${CSS.escape(focusValue)}"]`)?.focus());
    }
  };
  const photos = filteredPhotos();
  elements.gallery.setAttribute('aria-busy', 'false');
  elements.libraryTitle.textContent = state.selectedTagIds.size || state.untaggedOnly || state.suggestionsOnly ? 'Отобранные кадры' : 'Все фотографии';
  elements.librarySummary.textContent = photos.length === state.photos.length
    ? `${state.photos.length} ${plural(state.photos.length, ['фотография', 'фотографии', 'фотографий'])} в библиотеке`
    : `${photos.length} из ${state.photos.length} фото по текущему фильтру`;
  if (photos.length === 0) {
    elements.gallery.innerHTML = emptyState(photos);
    renderBulkBar();
    restoreGalleryFocus();
    return;
  }

  const autoConfigured = Boolean(state.status?.comfy?.configured);
  elements.gallery.innerHTML = photos.map((photo) => {
    const tags = photo.tags.slice(0, 3).map((tag) => `<span class="tag-pill" style="--tag-color:${tag.color}" title="${escapeHtml(tag.name)}"><span>${escapeHtml(tag.name)}</span></span>`);
    if (photo.tags.length > 3) tags.push(`<span class="tag-pill more">+${photo.tags.length - 3}</span>`);
    return `<article class="photo-card${state.selectedPhotoIds.has(photo.id) ? ' is-selected' : ''}" data-photo-id="${photo.id}">
      <button class="select-photo" type="button" data-select-photo="${photo.id}" aria-pressed="${state.selectedPhotoIds.has(photo.id)}" aria-label="${state.selectedPhotoIds.has(photo.id) ? 'Снять выбор' : 'Выбрать'} ${escapeHtml(photo.originalName)}">${icon.check}</button>
      <button class="card-auto" type="button" data-auto-photo="${photo.id}" aria-label="Запустить автотеги для ${escapeHtml(photo.originalName)}" title="Автотеги" ${autoConfigured ? '' : 'disabled'}>${icon.sparkle}</button>
      <button class="photo-preview" type="button" data-open-photo="${photo.id}" aria-label="Открыть ${escapeHtml(photo.originalName)}">
        <img src="${photo.thumbnailUrl || photo.contentUrl}" alt="${escapeHtml(photo.originalName)}" loading="lazy" decoding="async">
        ${photo.suggestions.length ? `<span class="suggestion-badge">${icon.sparkle}<span>${photo.suggestions.length} предлож.</span></span>` : ''}
      </button>
      <div class="photo-meta">
        <div class="photo-title-row"><h2 class="photo-title" title="${escapeHtml(photo.originalName)}">${escapeHtml(photo.originalName)}</h2><span class="photo-date">${formatDate(photo.createdAt)}</span></div>
        <div class="card-tags">${tags.length ? tags.join('') : '<span class="no-tags">Пока без тегов</span>'}</div>
      </div>
    </article>`;
  }).join('');
  renderBulkBar();
  restoreGalleryFocus();
}

function plural(number, forms) {
  const abs = Math.abs(number) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (last > 1 && last < 5) return forms[1];
  if (last === 1) return forms[0];
  return forms[2];
}

function renderBulkBar() {
  const validIds = new Set(state.photos.map((photo) => photo.id));
  state.selectedPhotoIds = new Set([...state.selectedPhotoIds].filter((id) => validIds.has(id)));
  const count = state.selectedPhotoIds.size;
  elements.bulkBar.hidden = count === 0;
  elements.selectedCount.textContent = count;
  const currentValue = elements.bulkTagSelect.value;
  elements.bulkTagSelect.innerHTML = '<option value="">Выберите тег…</option>' + state.tags.map((tag) => `<option value="${tag.id}">${escapeHtml(tag.name)}</option>`).join('');
  if (state.tags.some((tag) => tag.id === currentValue)) elements.bulkTagSelect.value = currentValue;
}

function renderInspector() {
  const photo = photoById(state.activePhotoId);
  if (!photo) {
    closeInspector();
    return;
  }
  const focusedTagId = elements.inspectorContent.contains(document.activeElement)
    ? document.activeElement?.dataset?.inspectorTag
    : null;
  const tagChecks = state.tags.length
    ? state.tags.map((tag) => `<label class="tag-check"><input type="checkbox" data-inspector-tag="${tag.id}" ${photo.tags.some((item) => item.id === tag.id) ? 'checked' : ''} ${state.suggestionActionRunning ? 'disabled' : ''}><span style="--tag-color:${tag.color}">${escapeHtml(tag.name)}</span></label>`).join('')
    : '<span class="no-tags">Создайте первый тег, чтобы применить его к фото.</span>';
  const suggestions = photo.suggestions.map((item) => `<div class="suggestion-row">
    ${icon.sparkle}<span>${escapeHtml(item.name)}</span><button type="button" data-accept-suggestion="${escapeHtml(item.name)}" ${state.suggestionActionRunning ? 'disabled' : ''}>Принять</button>
  </div>`).join('');
  const autoConfigured = Boolean(state.status?.comfy?.configured);
  elements.inspectorContent.innerHTML = `
    <img class="inspector-image" src="${photo.contentUrl}" alt="${escapeHtml(photo.originalName)}">
    <h2 class="inspector-title">${escapeHtml(photo.originalName)}</h2>
    <p class="inspector-subtitle">${formatBytes(photo.size)} · добавлено ${formatDate(photo.createdAt, true)}</p>
    <section class="inspector-section">
      <div class="section-title"><h3>Мои теги</h3><button class="row-action" type="button" data-create-tag>+ Новый тег</button></div>
      <div class="tag-checks">${tagChecks}</div>
    </section>
    <section class="inspector-section">
      <div class="section-title"><h3>Предложения ComfyUI</h3>${photo.autoTaggedAt ? `<span class="eyebrow">${formatDate(photo.autoTaggedAt)}</span>` : ''}</div>
      ${suggestions || '<p class="no-tags">Предложений пока нет. Запустите workflow автотеггера.</p>'}
      ${suggestions ? `<div class="suggestion-actions"><button class="secondary-button" type="button" data-accept-all ${state.suggestionActionRunning ? 'disabled' : ''}>${icon.check} Принять все</button><button class="ghost-button" type="button" data-reject-all ${state.suggestionActionRunning ? 'disabled' : ''}>Отклонить</button></div>` : ''}
    </section>
    <section class="inspector-section inspector-actions">
      <button class="primary-button" type="button" data-inspector-auto ${autoConfigured ? '' : 'disabled'}>${icon.sparkle} ${photo.autoTaggedAt ? 'Запустить снова' : 'Запустить автотеги'}</button>
      <button class="danger-link" type="button" data-delete-photo>Удалить фото</button>
    </section>`;
  const visible = filteredPhotos();
  const index = visible.findIndex((item) => item.id === photo.id);
  elements.previousPhoto.disabled = index <= 0;
  elements.nextPhoto.disabled = index < 0 || index >= visible.length - 1;
  if (focusedTagId) {
    requestAnimationFrame(() => elements.inspectorContent.querySelector(`[data-inspector-tag="${CSS.escape(focusedTagId)}"]`)?.focus());
  }
}

function openInspector(id) {
  state.activePhotoId = id;
  state.previousFocus = document.activeElement;
  renderInspector();
  elements.inspector.setAttribute('aria-hidden', 'false');
  document.getElementById('appShell').inert = true;
  elements.bulkBar.inert = true;
  elements.uploadTray.inert = true;
  document.body.style.overflow = 'hidden';
  setTimeout(() => elements.inspector.querySelector('[data-close-inspector]')?.focus(), 30);
}

function closeInspector() {
  const closingPhotoId = state.activePhotoId;
  elements.inspector.setAttribute('aria-hidden', 'true');
  document.getElementById('appShell').inert = false;
  elements.bulkBar.inert = false;
  elements.uploadTray.inert = false;
  document.body.style.overflow = '';
  state.activePhotoId = null;
  const fallback = document.querySelector(`[data-open-photo="${closingPhotoId}"]`) || elements.uploadButton;
  (state.previousFocus?.isConnected ? state.previousFocus : fallback)?.focus?.();
}

function moveInspector(direction) {
  const photos = filteredPhotos();
  const index = photos.findIndex((photo) => photo.id === state.activePhotoId);
  const target = photos[index + direction];
  if (target) {
    state.activePhotoId = target.id;
    renderInspector();
  }
}

function renderManageTags() {
  elements.manageTagList.innerHTML = state.tags.length ? state.tags.map((tag) => `<div class="manage-tag-row">
    <span class="tag-dot" style="--tag-color:${tag.color}"></span>
    <div class="manage-tag-copy"><strong>${escapeHtml(tag.name)}</strong><small>${tag.usageCount} ${plural(tag.usageCount, ['фото', 'фото', 'фото'])}</small></div>
    <button class="row-action" type="button" data-edit-tag="${tag.id}">Изменить</button>
    <button class="row-action danger" type="button" data-delete-tag="${tag.id}">Удалить</button>
  </div>`).join('') : '<div class="empty-state"><div><h2>Тегов ещё нет</h2><p>Создайте первый собственный тег выше.</p></div></div>';
}

function openTagDialog() {
  if (!elements.tagDialog.open) state.tagDialogReturnFocus = document.activeElement;
  resetTagForm();
  renderManageTags();
  if (!elements.tagDialog.open) elements.tagDialog.showModal();
  setTimeout(() => elements.tagNameInput.focus(), 40);
}

function resetTagForm() {
  elements.editingTagId.value = '';
  elements.tagNameInput.value = '';
  elements.tagColorInput.value = '#5d5fef';
  elements.tagSubmitButton.textContent = 'Создать';
  elements.cancelTagEdit.hidden = true;
  elements.tagFormError.textContent = '';
}

function renderJobs() {
  const statusText = {
    queued: 'Ожидает запуска', running: 'Выполняется', completed: 'Готово', failed: 'Ошибка'
  };
  elements.jobsList.innerHTML = state.jobs.length ? state.jobs.map((job) => {
    const photo = photoById(job.photoId);
    const detail = job.status === 'failed' ? job.error : (job.result?.tags?.length ? `${job.result.tags.length} предложений` : statusText[job.status]);
    return `<div class="job-row" data-status="${job.status}">
      <span class="job-icon">${job.status === 'completed' ? icon.check : job.status === 'failed' ? icon.warning : icon.clock}</span>
      <div class="job-copy"><strong>${escapeHtml(photo?.originalName || 'Фотография')}</strong><span title="${escapeHtml(detail)}">${escapeHtml(detail)}</span></div>
      <span class="job-time">${formatDate(job.updatedAt)}</span>
    </div>`;
  }).join('') : '<div class="empty-state"><div><h2>Очередь пуста</h2><p>Запустите автотеггинг на карточке фотографии.</p></div></div>';
  const active = state.jobs.filter((job) => ['queued', 'running'].includes(job.status)).length;
  elements.jobBadge.hidden = active === 0;
  elements.jobBadge.textContent = active;
}

function renderUploads() {
  elements.uploadList.innerHTML = state.uploadQueue.map((item) => {
    const status = {
      queued: item.busyRetryCount ? `Сервер занят · повтор ${item.busyRetryCount}/24` : 'Ожидает',
      uploading: 'Загружается',
      done: 'Готово',
      error: item.error || 'Ошибка'
    }[item.status];
    const symbol = item.status === 'done' ? '✓' : item.status === 'error' ? '!' : item.status === 'uploading' ? '↑' : '…';
    return `<div class="upload-item" data-status="${item.status}">
      <span class="upload-thumb">${item.preview ? `<img src="${item.preview}" alt="">` : icon.upload}</span>
      <div class="upload-info"><span class="upload-name" title="${escapeHtml(item.file.name)}">${escapeHtml(item.file.name)}</span>
        <div class="upload-state"><span>${escapeHtml(status)}</span><span>${item.progress}%</span></div>
        <div class="progress" role="progressbar" aria-label="Загрузка ${escapeHtml(item.file.name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${item.progress}"><i style="--progress:${item.progress}%"></i></div>
      </div><span class="upload-status-icon">${symbol}</span>
    </div>`;
  }).join('');
}

function renderAll() {
  renderStatus();
  renderTagFilters();
  renderGallery();
  renderJobs();
  if (elements.inspector.getAttribute('aria-hidden') === 'false') renderInspector();
}

async function refreshStatus() {
  try {
    state.status = await api('/api/status');
    renderStatus();
    renderGallery();
    if (elements.inspector.getAttribute('aria-hidden') === 'false') renderInspector();
    pumpUploadQueue();
  } catch (error) {
    showToast(error.message, 'error');
  }
}

async function loadLibrary({ skeleton = false } = {}) {
  const requestSequence = ++state.libraryRequestSequence;
  const jobRevision = state.jobMutationRevision;
  if (skeleton) {
    state.loaded = false;
    renderGallery();
  }
  try {
    const jobs = await api('/api/jobs?limit=1000');
    const snapshot = await fetchStableLibrarySnapshot();
    if (requestSequence !== state.libraryRequestSequence) return;
    if (!snapshot || snapshot.revision !== state.libraryMutationRevision) {
      throw new Error('Библиотека изменилась во время обновления. Повторите запрос.');
    }
    state.photos = snapshot.photos;
    state.tags = snapshot.tags;
    if (jobRevision === state.jobMutationRevision) state.jobs = jobs.jobs;
    state.loaded = true;
    state.loadError = null;
    state.jobSnapshot = new Map(state.jobs.map((job) => [job.id, job.status]));
    renderAll();
    scheduleJobPoll();
    refreshStatus();
  } catch (error) {
    if (requestSequence !== state.libraryRequestSequence) return;
    state.loaded = true;
    state.loadError = error.message;
    renderAll();
    throw error;
  }
}

async function refreshJobs({ notify = true } = {}) {
  const requestSequence = ++state.jobRequestSequence;
  const mutationRevision = state.jobMutationRevision;
  try {
    const payload = await api('/api/jobs?limit=1000');
    if (requestSequence !== state.jobRequestSequence || mutationRevision !== state.jobMutationRevision) {
      return;
    }
    let shouldRefresh = false;
    for (const job of payload.jobs) {
      const previous = state.jobSnapshot.get(job.id);
      if (previous && previous !== job.status && ['completed', 'failed'].includes(job.status)) {
        shouldRefresh = true;
        if (notify) showToast(job.status === 'completed' ? 'ComfyUI подготовил предложения тегов' : `Автотеггер: ${job.error}`, job.status === 'failed' ? 'error' : 'normal');
      }
    }
    state.jobs = payload.jobs;
    state.jobSnapshot = new Map(state.jobs.map((job) => [job.id, job.status]));
    renderJobs();
    if (shouldRefresh) {
      const snapshot = await fetchStableLibrarySnapshot();
      if (snapshot && snapshot.revision === state.libraryMutationRevision && requestSequence === state.jobRequestSequence) {
        state.photos = snapshot.photos;
        state.tags = snapshot.tags;
        renderAll();
      }
    }
  } catch (error) {
    if (notify) showToast(`Не удалось обновить очередь: ${error.message}`, 'error');
  } finally {
    scheduleJobPoll();
  }
}

function scheduleJobPoll() {
  clearTimeout(state.jobTimer);
  if (state.jobs.some((job) => ['queued', 'running'].includes(job.status))) {
    state.jobTimer = setTimeout(() => refreshJobs(), 1800);
  }
}

async function startAutoTag(photoId) {
  try {
    const { job } = await api(`/api/photos/${photoId}/auto-tag`, { method: 'POST' });
    const existing = state.jobs.findIndex((item) => item.id === job.id);
    if (existing >= 0) state.jobs[existing] = job;
    else state.jobs.unshift(job);
    state.jobMutationRevision += 1;
    state.jobSnapshot.set(job.id, job.status);
    renderJobs();
    scheduleJobPoll();
    showToast('Фото добавлено в очередь ComfyUI');
  } catch (error) {
    showToast(error.message, 'error');
  }
}

function queueInspectorTagSave() {
  const photo = photoById(state.activePhotoId);
  if (!photo) return;
  const tagIds = [...elements.inspectorContent.querySelectorAll('[data-inspector-tag]:checked')].map((input) => input.dataset.inspectorTag);
  state.inspectorPendingTags = { photoId: photo.id, tagIds };
  if (!state.inspectorTagSaveRunning) state.inspectorSavePromise = processInspectorTagSave();
}

async function processInspectorTagSave() {
  if (state.inspectorTagSaveRunning) return;
  state.inspectorTagSaveRunning = true;
  let failed = false;
  try {
    while (state.inspectorPendingTags) {
      const pending = state.inspectorPendingTags;
      state.inspectorPendingTags = null;
      const { photo: updated } = await api(`/api/photos/${pending.photoId}`, {
        method: 'PATCH',
        body: JSON.stringify({ tagIds: pending.tagIds })
      });
      markLibraryMutation();
      replacePhoto(updated);
    }
    state.tags = (await api('/api/tags')).tags;
  } catch (error) {
    failed = true;
    state.inspectorPendingTags = null;
    showToast(error.message, 'error');
  } finally {
    state.inspectorTagSaveRunning = false;
    renderAll();
    if (failed) renderInspector();
    if (state.inspectorPendingTags) state.inspectorSavePromise = processInspectorTagSave();
  }
}

async function waitForInspectorTagSaves() {
  while (state.inspectorTagSaveRunning || state.inspectorPendingTags) {
    await state.inspectorSavePromise;
  }
}

async function acceptSuggestions(names) {
  if (state.suggestionActionRunning) return;
  const photoId = state.activePhotoId;
  if (!photoId) return;
  state.suggestionActionRunning = true;
  elements.inspectorContent.querySelectorAll('[data-inspector-tag],[data-accept-suggestion],[data-accept-all],[data-reject-all]').forEach((control) => { control.disabled = true; });
  try {
    await waitForInspectorTagSaves();
    const { photo } = await api(`/api/photos/${photoId}/suggestions/accept`, {
      method: 'POST', body: JSON.stringify(names ? { names } : {})
    });
    markLibraryMutation();
    replacePhoto(photo);
    state.tags = (await api('/api/tags')).tags;
    renderAll();
    showToast(names?.length === 1 ? 'Тег принят' : 'Предложения добавлены в ваши теги');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    state.suggestionActionRunning = false;
    if (state.activePhotoId) renderInspector();
  }
}

async function rejectSuggestions() {
  if (state.suggestionActionRunning) return;
  const photoId = state.activePhotoId;
  if (!photoId) return;
  state.suggestionActionRunning = true;
  elements.inspectorContent.querySelectorAll('[data-inspector-tag],[data-accept-suggestion],[data-accept-all],[data-reject-all]').forEach((control) => { control.disabled = true; });
  try {
    await waitForInspectorTagSaves();
    const { photo } = await api(`/api/photos/${photoId}/suggestions`, { method: 'DELETE' });
    markLibraryMutation();
    replacePhoto(photo);
    renderAll();
    showToast('Предложения отклонены');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    state.suggestionActionRunning = false;
    if (state.activePhotoId) renderInspector();
  }
}

async function confirmAction({ title, message, confirmText = 'Удалить' }) {
  elements.confirmTitle.textContent = title;
  elements.confirmMessage.textContent = message;
  elements.confirmButton.textContent = confirmText;
  elements.confirmDialog.returnValue = '';
  elements.confirmDialog.showModal();
  return new Promise((resolve) => {
    elements.confirmDialog.addEventListener('close', () => resolve(elements.confirmDialog.returnValue === 'confirm'), { once: true });
  });
}

async function deleteActivePhoto() {
  const photo = photoById(state.activePhotoId);
  if (!photo) return;
  const confirmed = await confirmAction({
    title: 'Удалить фотографию?',
    message: `«${photo.originalName}» будет перемещена в корзину хранилища. Связи с тегами удалятся.`,
    confirmText: 'Удалить фото'
  });
  if (!confirmed) return;
  try {
    await waitForInspectorTagSaves();
    await api(`/api/photos/${photo.id}`, { method: 'DELETE' });
    markLibraryMutation();
    state.photos = state.photos.filter((item) => item.id !== photo.id);
    if (state.activePhotoId === photo.id) closeInspector();
    state.tags = (await api('/api/tags')).tags;
    renderAll();
    showToast('Фотография перемещена в корзину');
  } catch (error) { showToast(error.message, 'error'); }
}

async function submitTagForm(event) {
  event.preventDefault();
  elements.tagFormError.textContent = '';
  const id = elements.editingTagId.value;
  const body = JSON.stringify({ name: elements.tagNameInput.value, color: elements.tagColorInput.value });
  try {
    if (id) await api(`/api/tags/${id}`, { method: 'PATCH', body });
    else await api('/api/tags', { method: 'POST', body });
    markLibraryMutation();
    const [tags, photos] = await Promise.all([api('/api/tags'), api('/api/photos')]);
    state.tags = tags.tags;
    state.photos = photos.photos;
    resetTagForm();
    renderManageTags();
    renderAll();
  } catch (error) {
    elements.tagFormError.textContent = error.message;
  }
}

async function deleteTag(id) {
  const tag = tagById(id);
  if (!tag) return;
  const confirmed = await confirmAction({
    title: `Удалить тег «${tag.name}»?`,
    message: tag.usageCount ? `Он будет снят с ${tag.usageCount} фото. Сами фотографии останутся.` : 'Тег пока не используется.',
    confirmText: 'Удалить тег'
  });
  if (!confirmed) return;
  try {
    await api(`/api/tags/${id}`, { method: 'DELETE' });
    markLibraryMutation();
    state.selectedTagIds.delete(id);
    const [tags, photos] = await Promise.all([api('/api/tags'), api('/api/photos')]);
    state.tags = tags.tags;
    state.photos = photos.photos;
    renderManageTags();
    renderAll();
  } catch (error) { showToast(error.message, 'error'); }
}

function uploadFile(item) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
    const fail = (message, outcome = 'error') => {
      if (settled) return;
      item.status = 'error';
      item.error = message;
      if (item.preview) URL.revokeObjectURL(item.preview);
      item.preview = '';
      item.file = { name: item.file.name };
      renderUploads();
      finish(outcome);
    };
    xhr.open('POST', `/api/photos?name=${encodeURIComponent(item.file.name)}`);
    xhr.withCredentials = true;
    xhr.timeout = 600_000;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) {
        item.progress = Math.round((event.loaded / event.total) * 100);
        renderUploads();
      }
    });
    xhr.addEventListener('load', () => {
      let payload = {};
      try { payload = JSON.parse(xhr.responseText); } catch { /* handled below */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        item.status = 'done';
        item.progress = 100;
        markLibraryMutation();
        replacePhoto(payload.photo);
        if (item.preview) URL.revokeObjectURL(item.preview);
        item.preview = '';
        item.file = { name: item.file.name };
      } else if (xhr.status === 401) {
        item.status = 'queued';
        item.progress = 0;
        state.uploadPausedForAuth = true;
        showLogin();
        renderUploads();
        finish('unauthorized');
        return;
      } else if (xhr.status === 429 && payload.error?.code === 'UPLOAD_BUSY') {
        const retryDelay = uploadBusyRetryDelay(item.busyRetryCount);
        if (retryDelay !== null) {
          item.busyRetryCount += 1;
          item.status = 'queued';
          item.progress = 0;
          renderUploads();
          setTimeout(() => {
            state.uploadWorkQueue.push(item);
            pumpUploadQueue();
          }, retryDelay);
          finish('retrying');
          return;
        }
        fail(payload.error?.message || 'Сервер долго занят загрузкой файлов');
        return;
      } else {
        fail(payload.error?.message || `Ошибка ${xhr.status}`);
        return;
      }
      renderUploads();
      renderGallery();
      finish('done');
    });
    xhr.addEventListener('error', () => fail('Сеть недоступна'));
    xhr.addEventListener('timeout', () => fail('Превышено время загрузки'));
    xhr.addEventListener('abort', () => fail('Загрузка отменена'));
    item.status = 'uploading';
    renderUploads();
    xhr.send(item.file);
  });
}

function pumpUploadQueue() {
  if (state.uploadPausedForAuth) return;
  let workersToStart = uploadWorkersToStart(state.status, state.uploadWorkers, state.uploadWorkQueue.length);
  while (workersToStart > 0) {
    workersToStart -= 1;
    state.uploadWorkers += 1;
    (async () => {
      while (!state.uploadPausedForAuth && state.uploadWorkQueue.length > 0) {
        const item = state.uploadWorkQueue.shift();
        const outcome = await uploadFile(item);
        if (outcome === 'unauthorized') {
          state.uploadWorkQueue.unshift(item);
          break;
        }
        if (outcome !== 'retrying') item.resolveDone();
      }
    })().finally(() => {
      state.uploadWorkers -= 1;
      pumpUploadQueue();
    });
  }
}

async function uploadFiles(fileList) {
  const supportedTypes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif']);
  const files = [...fileList];
  if (!files.length) {
    return;
  }
  const maxBytes = state.status?.limits?.maxUploadBytes ?? 25 * 1024 * 1024;
  const items = files.map((file) => {
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    const supported = supportedTypes.has(file.type) || /\.(jpe?g|png|gif|webp|avif)$/iu.test(file.name);
    const tooLarge = file.size > maxBytes;
    const error = !supported ? 'Нужен JPG, PNG, WebP, GIF или AVIF' : (tooLarge ? `Файл больше ${formatBytes(maxBytes)}` : '');
    return {
      id: crypto.randomUUID(), file: error ? { name: file.name } : file,
      preview: error ? '' : URL.createObjectURL(file), progress: 0,
      status: error ? 'error' : 'queued',
      busyRetryCount: 0,
      error,
      done,
      resolveDone
    };
  });
  state.uploadQueue = state.uploadQueue.filter((item) => ['queued', 'uploading'].includes(item.status));
  state.uploadQueue.push(...items);
  elements.uploadTray.setAttribute('aria-hidden', 'false');
  renderUploads();
  const pending = items.filter((item) => item.status === 'queued');
  items.filter((item) => item.status === 'error').forEach((item) => item.resolveDone());
  state.uploadWorkQueue.push(...pending);
  pumpUploadQueue();
  await Promise.all(items.map((item) => item.done));
  const tags = await api('/api/tags').catch(() => null);
  if (tags) state.tags = tags.tags;
  renderAll();
  const failed = items.filter((item) => item.status === 'error').length;
  showToast(failed ? `${items.length - failed} загружено, ${failed} с ошибкой` : `${items.length} ${plural(items.length, ['фото загружено', 'фото загружены', 'фото загружены'])}`, failed ? 'error' : 'normal');
}

async function bulkTag(mode) {
  const tagId = elements.bulkTagSelect.value;
  if (!tagId) {
    showToast('Сначала выберите тег', 'error');
    return;
  }
  try {
    const { photos } = await api('/api/bulk/tags', {
      method: 'POST',
      body: JSON.stringify({ photoIds: [...state.selectedPhotoIds], tagIds: [tagId], mode })
    });
    markLibraryMutation();
    photos.forEach(replacePhoto);
    state.tags = (await api('/api/tags')).tags;
    renderAll();
    showToast(mode === 'add' ? 'Тег добавлен к выбранным фото' : 'Тег снят с выбранных фото');
  } catch (error) { showToast(error.message, 'error'); }
}

async function bulkAutoTag() {
  const ids = [...state.selectedPhotoIds];
  for (const id of ids) await startAutoTag(id);
}

elements.loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  elements.loginError.textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ password: elements.passwordInput.value }), skipAuthHandling: true });
    elements.passwordInput.value = '';
    elements.loginDialog.close();
    state.uploadPausedForAuth = false;
    pumpUploadQueue();
  } catch (error) {
    elements.loginError.textContent = error.message;
    return;
  }
  try {
    await loadLibrary({ skeleton: true });
  } catch (error) {
    showToast(`Вход выполнен, но библиотека не загрузилась: ${error.message}`, 'error');
  }
});

elements.searchInput.addEventListener('input', () => { state.search = elements.searchInput.value; renderGallery(); });
elements.uploadButton.addEventListener('click', () => elements.fileInput.click());
elements.fileInput.addEventListener('change', () => { uploadFiles(elements.fileInput.files); elements.fileInput.value = ''; });
elements.refreshButton.addEventListener('click', () => loadLibrary({ skeleton: true }).catch((error) => showToast(error.message, 'error')));
elements.manageTagsButton.addEventListener('click', openTagDialog);
elements.tagForm.addEventListener('submit', submitTagForm);
elements.cancelTagEdit.addEventListener('click', resetTagForm);
elements.jobsButton.addEventListener('click', () => { renderJobs(); elements.jobsDialog.showModal(); });
elements.closeUploadTray.addEventListener('click', () => {
  elements.uploadTray.setAttribute('aria-hidden', 'true');
});
elements.untaggedFilter.addEventListener('click', () => { state.untaggedOnly = !state.untaggedOnly; elements.untaggedFilter.setAttribute('aria-pressed', state.untaggedOnly); renderGallery(); });
elements.suggestionsFilter.addEventListener('click', () => { state.suggestionsOnly = !state.suggestionsOnly; elements.suggestionsFilter.setAttribute('aria-pressed', state.suggestionsOnly); renderGallery(); });
elements.clearSelection.addEventListener('click', () => { state.selectedPhotoIds.clear(); renderGallery(); });
elements.bulkAddTag.addEventListener('click', () => bulkTag('add'));
elements.bulkRemoveTag.addEventListener('click', () => bulkTag('remove'));
elements.bulkAutoTag.addEventListener('click', bulkAutoTag);
elements.previousPhoto.addEventListener('click', () => moveInspector(-1));
elements.nextPhoto.addEventListener('click', () => moveInspector(1));
elements.storageStatus.addEventListener('click', () => showToast(elements.storageStatus.title));
elements.comfyStatus.addEventListener('click', () => showToast(elements.comfyStatus.title, state.status?.comfy?.configured && !state.status?.comfy?.connected ? 'error' : 'normal'));
elements.mobileStorageStatus.addEventListener('click', () => showToast(elements.mobileStorageStatus.title));
elements.mobileComfyStatus.addEventListener('click', () => showToast(elements.mobileComfyStatus.title, state.status?.comfy?.configured && !state.status?.comfy?.connected ? 'error' : 'normal'));

elements.tagFilterList.addEventListener('click', (event) => {
  const tagButton = event.target.closest('[data-tag-filter]');
  if (tagButton) {
    const id = tagButton.dataset.tagFilter;
    state.selectedTagIds.has(id) ? state.selectedTagIds.delete(id) : state.selectedTagIds.add(id);
    renderTagFilters(); renderGallery(); return;
  }
  if (event.target.closest('[data-clear-tags]')) {
    state.selectedTagIds.clear(); renderTagFilters(); renderGallery();
  }
});

elements.activeFilters.addEventListener('click', (event) => {
  const button = event.target.closest('[data-remove-filter]');
  if (button) { state.selectedTagIds.delete(button.dataset.removeFilter); renderTagFilters(); renderGallery(); }
});

elements.gallery.addEventListener('click', (event) => {
  const select = event.target.closest('[data-select-photo]');
  if (select) {
    const id = select.dataset.selectPhoto;
    state.selectedPhotoIds.has(id) ? state.selectedPhotoIds.delete(id) : state.selectedPhotoIds.add(id);
    renderGallery(); return;
  }
  const auto = event.target.closest('[data-auto-photo]');
  if (auto) { startAutoTag(auto.dataset.autoPhoto); return; }
  const open = event.target.closest('[data-open-photo]');
  if (open) { openInspector(open.dataset.openPhoto); return; }
  if (event.target.closest('[data-empty-upload]')) elements.fileInput.click();
  if (event.target.closest('[data-retry-library]')) loadLibrary({ skeleton: true }).catch((error) => showToast(error.message, 'error'));
  if (event.target.closest('[data-reset-filters]')) {
    state.search = ''; elements.searchInput.value = ''; state.selectedTagIds.clear(); state.untaggedOnly = false; state.suggestionsOnly = false;
    elements.untaggedFilter.setAttribute('aria-pressed', 'false'); elements.suggestionsFilter.setAttribute('aria-pressed', 'false'); renderAll();
  }
});

elements.inspector.addEventListener('click', (event) => {
  if (event.target.closest('[data-close-inspector]')) closeInspector();
});

elements.inspectorContent.addEventListener('change', (event) => {
  if (event.target.matches('[data-inspector-tag]')) queueInspectorTagSave();
});

elements.inspectorContent.addEventListener('click', (event) => {
  const suggestion = event.target.closest('[data-accept-suggestion]');
  if (suggestion) return acceptSuggestions([suggestion.dataset.acceptSuggestion]);
  if (event.target.closest('[data-accept-all]')) return acceptSuggestions();
  if (event.target.closest('[data-reject-all]')) return rejectSuggestions();
  if (event.target.closest('[data-inspector-auto]')) return startAutoTag(state.activePhotoId);
  if (event.target.closest('[data-delete-photo]')) return deleteActivePhoto();
  if (event.target.closest('[data-create-tag]')) return openTagDialog();
});

elements.manageTagList.addEventListener('click', (event) => {
  const edit = event.target.closest('[data-edit-tag]');
  if (edit) {
    const tag = tagById(edit.dataset.editTag);
    elements.editingTagId.value = tag.id;
    elements.tagNameInput.value = tag.name;
    elements.tagColorInput.value = tag.color;
    elements.tagSubmitButton.textContent = 'Сохранить';
    elements.cancelTagEdit.hidden = false;
    elements.tagNameInput.focus();
    return;
  }
  const remove = event.target.closest('[data-delete-tag]');
  if (remove) deleteTag(remove.dataset.deleteTag);
});

document.querySelectorAll('[data-close-dialog]').forEach((button) => button.addEventListener('click', () => {
  document.getElementById(button.dataset.closeDialog)?.close();
}));
elements.loginDialog.addEventListener('cancel', (event) => event.preventDefault());
elements.tagDialog.addEventListener('close', () => {
  requestAnimationFrame(() => {
    if (elements.inspector.getAttribute('aria-hidden') === 'false') {
      elements.inspectorContent.querySelector('[data-create-tag]')?.focus();
    } else if (state.tagDialogReturnFocus?.isConnected) {
      state.tagDialogReturnFocus.focus();
    } else {
      elements.manageTagsButton.focus();
    }
    state.tagDialogReturnFocus = null;
  });
});

let dragDepth = 0;
window.addEventListener('dragenter', (event) => {
  if ([...event.dataTransfer?.types || []].includes('Files')) {
    dragDepth += 1; elements.dropOverlay.classList.add('is-visible');
  }
});
window.addEventListener('dragover', (event) => { if ([...event.dataTransfer?.types || []].includes('Files')) event.preventDefault(); });
window.addEventListener('dragleave', () => { dragDepth -= 1; if (dragDepth <= 0) { dragDepth = 0; elements.dropOverlay.classList.remove('is-visible'); } });
window.addEventListener('drop', (event) => {
  event.preventDefault(); dragDepth = 0; elements.dropOverlay.classList.remove('is-visible');
  if (event.dataTransfer?.files?.length) uploadFiles(event.dataTransfer.files);
});

document.addEventListener('keydown', (event) => {
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (document.querySelector('dialog[open]')) return;
  if (event.key === '/' && !typing) { event.preventDefault(); elements.searchInput.focus(); }
  if (event.key.toLowerCase() === 't' && !typing && !elements.tagDialog.open) openTagDialog();
  if (elements.inspector.getAttribute('aria-hidden') === 'false') {
    if (event.key === 'Escape') closeInspector();
    if (event.key === 'ArrowLeft' && !typing) moveInspector(-1);
    if (event.key === 'ArrowRight' && !typing) moveInspector(1);
  }
});

async function init() {
  renderGallery();
  try {
    const session = await api('/api/session', { skipAuthHandling: true });
    if (!session.authenticated) {
      showLogin();
      return;
    }
    await loadLibrary({ skeleton: true });
  } catch (error) {
    showToast(`Не удалось запустить приложение: ${error.message}`, 'error');
  }
}

init();
