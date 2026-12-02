const THEME_KEY = 'indexraum.theme';
const HANDLE_DATABASE = 'indexraum-settings';
const HANDLE_STORE = 'handles';
const HANDLE_KEY = 'data-file';
const languageCatalog = window.INDEXRAUM_LANGUAGE;
const locale = languageCatalog.locale;
const messages = languageCatalog.messages;
const defaultData = {
  categories: [],
  links: [],
  trash: []
};

const tree = document.querySelector('#categoryTree');
const tabs = document.querySelector('#categoryTabs');
const grid = document.querySelector('#linkGrid');
const linkDialog = document.querySelector('#linkDialog');
const categoryDialog = document.querySelector('#categoryDialog');
const categoryDeleteDialog = document.querySelector('#categoryDeleteDialog');
const dataFileDialog = document.querySelector('#dataFileDialog');
const trashDialog = document.querySelector('#trashDialog');
const linkForm = document.querySelector('#linkForm');
const categoryForm = document.querySelector('#categoryForm');
const categoryIconPicker = document.querySelector('#categoryIconPicker');
const toast = document.querySelector('#toast');
const DEFAULT_CATEGORY_ICON = '▦';
const CATEGORY_ICONS = ['▦', '▤', '✳', '⌘', '▧', '⌂', '☆', '♡', '◉', '⚑', '☼', '♫', '✓', '⌁'];
let data = clone(defaultData);
let activeCategory = 'all';
let editingLinkId = null;
let editingCategoryId = null;
let selectedCategoryIcon = DEFAULT_CATEGORY_ICON;
let searchTerm = '';
let draggingLinkId = null;
let toastTimer;
let dataFileHandle = null;
let saveQueue = Promise.resolve();

function translate(key, values = {}) {
  const template = messages[key];
  if (typeof template !== 'string') throw new Error(`Missing language key: ${key}`);
  return template.replace(/\{(\w+)\}/g, (_match, name) => String(values[name] ?? `{${name}}`));
}

function applyStaticTranslations() {
  document.documentElement.lang = locale;
  document.querySelectorAll('[data-i18n]').forEach((element) => {
    element.textContent = translate(element.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((element) => {
    element.placeholder = translate(element.dataset.i18nPlaceholder);
  });
  document.querySelectorAll('[data-i18n-title]').forEach((element) => {
    element.title = translate(element.dataset.i18nTitle);
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((element) => {
    element.setAttribute('aria-label', translate(element.dataset.i18nAriaLabel));
  });
  document.title = translate('appTitle');
}

applyStaticTranslations();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function validateData(value) {
  if (!Array.isArray(value?.categories) || !Array.isArray(value?.links)) {
    throw new Error(translate('invalidDataStructure'));
  }
  const categories = value.categories.filter((category) => category?.id !== 'all').map((category) => {
    if (typeof category?.id !== 'string' || !category.id || typeof category.name !== 'string' || !category.name.trim() || typeof category.icon !== 'string') {
      throw new Error(translate('invalidCategory'));
    }
    return { id: category.id, name: category.name, icon: category.icon };
  });
  const categoryIds = new Set(categories.map((category) => category.id));
  if (categoryIds.size !== categories.length) throw new Error(translate('duplicateCategoryIds'));
  const linkIds = new Set();
  function validateLink(link, allowedCategories, requireCategory) {
    if (typeof link?.id !== 'string' || !link.id || typeof link.name !== 'string' || !link.name.trim() || typeof link.url !== 'string' || typeof link.category !== 'string') {
      throw new Error(translate('invalidLink'));
    }
    if (link.description !== undefined && typeof link.description !== 'string') {
      throw new Error(translate('invalidLinkDescription', { name: link.name }));
    }
    if (requireCategory && (!allowedCategories.has(link.category) || link.category === 'all')) {
      throw new Error(translate('unknownLinkCategory', { name: link.name }));
    }
    const url = normalizeUrl(link.url);
    return {
      id: link.id,
      name: link.name,
      url,
      category: link.category,
      ...(typeof link.description === 'string' && link.description.trim() ? { description: link.description } : {})
    };
  }
  const links = value.links.map((link) => {
    const validatedLink = validateLink(link, categoryIds, true);
    if (linkIds.has(validatedLink.id)) throw new Error(translate('duplicateLinkIds'));
    linkIds.add(validatedLink.id);
    return validatedLink;
  });
  if (value.trash !== undefined && !Array.isArray(value.trash)) {
    throw new Error(translate('invalidTrashFormat'));
  }
  const trashIds = new Set();
  const trash = (value.trash ?? []).map((entry) => {
    if (typeof entry?.id !== 'string' || !entry.id || typeof entry.deletedAt !== 'string') {
      throw new Error(translate('invalidTrashEntry'));
    }
    if (trashIds.has(entry.id)) throw new Error(translate('duplicateTrashIds'));
    trashIds.add(entry.id);
    if (entry.type === 'link') {
      return { id: entry.id, type: 'link', deletedAt: entry.deletedAt, link: validateLink(entry.link, categoryIds, false) };
    }
    if (entry.type === 'category') {
      const category = entry.category;
      if (typeof category?.id !== 'string' || !category.id || category.id === 'all'
        || typeof category.name !== 'string' || !category.name.trim() || typeof category.icon !== 'string'
        || !Array.isArray(entry.links)) {
        throw new Error(translate('invalidTrashCategory'));
      }
      const categoryLinks = entry.links.map((link) => {
        const validatedLink = validateLink(link, new Set([category.id]), true);
        if (validatedLink.category !== category.id) throw new Error(translate('trashCategoryLinkMismatch', { name: link.name }));
        return validatedLink;
      });
      return {
        id: entry.id,
        type: 'category',
        deletedAt: entry.deletedAt,
        category: { id: category.id, name: category.name, icon: category.icon },
        links: categoryLinks
      };
    }
    throw new Error(translate('unknownTrashType'));
  });
  return { categories, links, trash };
}

function serializeData(value) {
  return [
    '# IndexRaum Data',
    '',
    '> This file contains categories, links, and trash entries for IndexRaum.',
    '',
    '## Categories',
    '',
    '```json',
    JSON.stringify(value.categories, null, 2),
    '```',
    '',
    '## Trash',
    '',
    '```json',
    JSON.stringify(value.trash, null, 2),
    '```',
    '',
    '## Links',
    '',
    '```json',
    JSON.stringify(value.links, null, 2),
    '```',
    ''
  ].join('\n');
}

function parseDataFile(markdown) {
  function readSection(title, legacyTitle = title, optional = false) {
    const headers = [...new Set([`## ${title}`, `## ${legacyTitle}`])];
    const matchingHeader = headers
      .map((header) => ({ header, index: markdown.indexOf(header) }))
      .filter(({ index }) => index >= 0)
      .sort((a, b) => a.index - b.index)[0];
    const sectionLabels = {
      Categories: translate('categorySection'),
      Links: translate('linksSection'),
      Trash: translate('trashSection')
    };
    const section = sectionLabels[title] ?? title;
    const sectionStart = matchingHeader?.index ?? -1;
    if (sectionStart < 0 && optional) return [];
    if (sectionStart < 0) throw new Error(translate('missingMarkdownSection', { section }));
    const codeStart = markdown.indexOf('```json', sectionStart + matchingHeader.header.length);
    if (codeStart < 0) throw new Error(translate('missingJsonBlock', { section }));
    const contentStart = markdown.indexOf('\n', codeStart) + 1;
    const contentEnd = markdown.indexOf('```', contentStart);
    if (contentEnd < 0) throw new Error(translate('unclosedJsonBlock', { section }));
    return JSON.parse(markdown.slice(contentStart, contentEnd).trim());
  }

  return validateData({
    categories: readSection('Categories', 'Kategorien'),
    links: readSection('Links'),
    trash: readSection('Trash', 'Papierkorb', true)
  });
}

function setStorageStatus(message, state = 'disconnected') {
  const note = document.querySelector('.storage-note');
  note.classList.toggle('disconnected', state === 'disconnected');
  note.classList.toggle('error', state === 'error');
  document.querySelector('#storageStatus').textContent = message;
  document.querySelector('#dataFileButton').textContent = dataFileHandle
    ? translate('dataFileSwitch')
    : translate('dataFileSelect');
}

async function saveData() {
  if (!dataFileHandle) {
    showToast(translate('selectDataToast'));
    return false;
  }
  const markdown = serializeData(data);
  const handle = dataFileHandle;
  const write = saveQueue.then(async () => {
    const writable = await handle.createWritable();
    try {
      await writable.write(markdown);
      await writable.close();
    } catch (error) {
      try {
        await writable.abort();
      } catch (abortError) {
        console.error('Der Schreibvorgang konnte nicht abgebrochen werden:', abortError);
      }
      throw error;
    }
  });
  saveQueue = write.catch((error) => {
    console.error('IndexRaum Markdown file could not be saved:', error);
    setStorageStatus(translate('saveFailedStatus'), 'error');
    showToast(translate('saveFailedToast'));
  });
  try {
    await write;
    setStorageStatus(dataFileHandle.name, 'connected');
    return true;
  } catch (error) {
    console.error('The change was not saved to the Markdown file:', error);
    return false;
  }
}

function openHandleDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(HANDLE_DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(HANDLE_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeDataFileHandle(handle) {
  const database = await openHandleDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(HANDLE_STORE, 'readwrite');
      transaction.objectStore(HANDLE_STORE).put(handle, HANDLE_KEY);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

async function getStoredDataFileHandle() {
  const database = await openHandleDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(HANDLE_STORE, 'readonly');
      const request = transaction.objectStore(HANDLE_STORE).get(HANDLE_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

async function connectDataFile(handle, remember = true) {
  const permission = await handle.queryPermission({ mode: 'readwrite' });
  if (permission !== 'granted') throw new Error(translate('writePermissionRequired'));
  const file = await handle.getFile();
  const loadedData = parseDataFile(await file.text());
  dataFileHandle = handle;
  data = loadedData;
  activeCategory = 'all';
  searchTerm = '';
  document.querySelector('#searchInput').value = '';
  setStorageStatus(handle.name, 'connected');
  render();
  if (remember) {
    try {
      await storeDataFileHandle(handle);
    } catch (error) {
      console.error('The data file could not be remembered for the next launch:', error);
      showToast(translate('reopenFileToast'));
    }
  }
}

async function createDataFile() {
  if (!('showSaveFilePicker' in window)) {
    throw new Error(translate('saveUnsupported'));
  }
  const handle = await window.showSaveFilePicker({
    suggestedName: 'IndexRaum.md',
    types: [{ description: translate('markdownFileType'), accept: { 'text/markdown': ['.md'] } }]
  });
  const previousState = { data, dataFileHandle, activeCategory, searchTerm };
  dataFileHandle = handle;
  data = clone(defaultData);
  activeCategory = 'all';
  searchTerm = '';
  document.querySelector('#searchInput').value = '';
  const saved = await saveData();
  if (!saved) {
    ({ data, dataFileHandle, activeCategory, searchTerm } = previousState);
    document.querySelector('#searchInput').value = searchTerm;
    setStorageStatus(dataFileHandle?.name ?? translate('storageDisconnected'), dataFileHandle ? 'connected' : 'disconnected');
    render();
    throw new Error(translate('newFileWriteFailed'));
  }
  try {
    await storeDataFileHandle(handle);
  } catch (error) {
    console.error('The data file could not be remembered for the next launch:', error);
    showToast(translate('savedNotRememberedToast'));
  }
  dataFileDialog.close();
  render();
}

async function openDataFile() {
  if (!('showOpenFilePicker' in window)) {
    throw new Error(translate('openUnsupported'));
  }
  const [handle] = await window.showOpenFilePicker({
    multiple: false,
    types: [{ description: translate('markdownFileType'), accept: { 'text/markdown': ['.md'] } }]
  });
  let permission = await handle.queryPermission({ mode: 'readwrite' });
  if (permission !== 'granted') permission = await handle.requestPermission({ mode: 'readwrite' });
  if (permission !== 'granted') throw new Error(translate('writePermissionForSaving'));
  await connectDataFile(handle);
  dataFileDialog.close();
}

function showFileDialogError(error) {
  if (error?.name === 'AbortError') return;
  console.error('The Markdown file could not be opened:', error);
  const message = document.querySelector('#fileDialogError');
  message.textContent = error instanceof SyntaxError
    ? translate('invalidMarkdownJson')
    : error.message || translate('markdownOpenFailed');
  message.hidden = false;
}

async function restoreDataFile() {
  try {
    const handle = await getStoredDataFileHandle();
    if (!handle) return;
    const permission = await handle.queryPermission({ mode: 'readwrite' });
    if (permission === 'granted') {
      await connectDataFile(handle, false);
    } else {
      setStorageStatus(translate('lastFilePermissionRequired'), 'disconnected');
    }
  } catch (error) {
    console.error('The last-used Markdown file could not be restored:', error);
    setStorageStatus(translate('selectMarkdownAgain'), 'error');
    showToast(translate('lastFileRestoreToast'));
  }
}

function categoryName(id) {
  return data.categories.find((category) => category.id === id)?.name ?? translate('uncategorized');
}

function maskDescription(text) {
  return text.replace(/--(.*?)--/gs, (_, hiddenText) => '*'.repeat(Array.from(hiddenText).length));
}

function visibleLinks() {
  return data.links.filter((link) => {
    const inCategory = activeCategory === 'all' || link.category === activeCategory;
    const query = searchTerm.toLocaleLowerCase(locale);
    return inCategory && (!query || `${link.name} ${link.url} ${link.description ?? ''} ${categoryName(link.category)}`.toLocaleLowerCase(locale).includes(query));
  });
}

function render() {
  if (!data.categories.some((category) => category.id === activeCategory)) activeCategory = 'all';
  renderTree();
  renderTabs();
  renderLinks();
  const selected = data.categories.find((category) => category.id === activeCategory);
  const isAll = activeCategory === 'all';
  document.querySelector('#breadcrumbName').textContent = selected?.name ?? translate('overview');
  const dashboardTitle = document.querySelector('#dashboardTitle');
  dashboardTitle.textContent = isAll ? translate('allLinks') : selected?.name ?? translate('yourIndex');
  const dashboardDescription = document.querySelector('#dashboardDescription');
  dashboardDescription.textContent = !dataFileHandle
    ? translate('missingFileDescription')
    : '';
  dashboardDescription.hidden = !dashboardDescription.textContent;
  document.querySelector('#renameCategoryButton').hidden = isAll;
  document.querySelector('#deleteCategoryButton').hidden = isAll;
  document.querySelector('#linkTotal').textContent = String(data.links.length);
  updateEditControls();
  updateTrashButton();
}

function updateEditControls() {
  const enabled = Boolean(dataFileHandle);
  const hasCategories = data.categories.length > 0;
  document.querySelector('#addCategoryButton').disabled = !enabled;
  document.querySelector('#addLinkButton').disabled = !enabled || !hasCategories;
  document.querySelector('#emptyAddLinkButton').disabled = !enabled || !hasCategories;
  document.querySelector('#renameCategoryButton').disabled = !enabled;
  document.querySelector('#deleteCategoryButton').disabled = !enabled;
}

function updateTrashButton() {
  const count = data.trash.length;
  document.querySelector('#trashCount').textContent = String(count);
  document.querySelector('#trashButton').disabled = !dataFileHandle || count === 0;
  document.querySelector('#emptyTrashButton').disabled = count === 0;
}

function renderTree() {
  tree.replaceChildren();
  const navigationCategories = [{ id: 'all', name: translate('allLinks'), icon: '⌂' }, ...data.categories];
  for (const category of navigationCategories) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `tree-item${activeCategory === category.id ? ' active' : ''}`;
    button.dataset.categoryId = category.id;
    button.setAttribute('aria-current', activeCategory === category.id ? 'page' : 'false');
    button.innerHTML = `<span class="tree-icon" aria-hidden="true"></span><span class="tree-label"></span><span class="tree-count"></span>`;
    button.querySelector('.tree-icon').textContent = category.icon;
    button.querySelector('.tree-label').textContent = category.name;
    const count = category.id === 'all' ? data.links.length : data.links.filter((link) => link.category === category.id).length;
    button.querySelector('.tree-count').textContent = String(count);
    button.addEventListener('click', () => selectCategory(category.id));
    button.addEventListener('dragover', (event) => {
      if (draggingLinkId && category.id !== 'all') {
        event.preventDefault();
        button.classList.add('drop-target');
      }
    });
    button.addEventListener('dragleave', () => button.classList.remove('drop-target'));
    button.addEventListener('drop', (event) => {
      event.preventDefault();
      button.classList.remove('drop-target');
      if (draggingLinkId && category.id !== 'all') moveLink(draggingLinkId, category.id);
    });
    tree.append(button);
  }
}

function renderTabs() {
  tabs.replaceChildren();
  const navigationCategories = [{ id: 'all', name: translate('allLinks'), icon: '⌂' }, ...data.categories];
  for (const category of navigationCategories) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `category-tab${activeCategory === category.id ? ' active' : ''}`;
    button.dataset.categoryId = category.id;
    button.append(document.createTextNode(category.name));
    const count = document.createElement('span');
    count.textContent = String(category.id === 'all' ? data.links.length : data.links.filter((link) => link.category === category.id).length);
    button.append(count);
    button.addEventListener('click', () => selectCategory(category.id));
    tabs.append(button);
  }
}

function makeFavicon(link) {
  const wrap = document.createElement('a');
  wrap.className = 'favicon-wrap';
  wrap.href = link.url;
  wrap.target = '_blank';
  wrap.rel = 'noopener noreferrer';
  wrap.setAttribute('aria-label', `${link.name}: ${link.url}`);
  const image = document.createElement('img');
  const fallback = document.createElement('span');
  fallback.className = 'favicon-fallback';
  fallback.textContent = link.name.trim().charAt(0).toLocaleUpperCase(locale) || '↗';
  image.alt = '';
  image.loading = 'lazy';
  image.referrerPolicy = 'no-referrer';
  image.src = `https://www.google.com/s2/favicons?domain_url=${encodeURIComponent(link.url)}&sz=64`;
  image.addEventListener('error', () => image.replaceWith(fallback), { once: true });
  wrap.append(image);
  return wrap;
}

function renderLinks() {
  const links = visibleLinks();
  grid.replaceChildren();
  for (const link of links) {
    const card = document.createElement('article');
    card.className = 'link-card';
    card.draggable = Boolean(dataFileHandle);
    card.dataset.linkId = link.id;
    card.addEventListener('dragstart', (event) => {
      draggingLinkId = link.id;
      card.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', link.id);
    });
    card.addEventListener('dragend', () => {
      draggingLinkId = null;
      card.classList.remove('dragging');
      document.querySelectorAll('.drop-target').forEach((element) => element.classList.remove('drop-target'));
    });
    card.addEventListener('dragover', (event) => {
      if (draggingLinkId && draggingLinkId !== link.id) {
        event.preventDefault();
        card.classList.add('drop-target');
      }
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop-target'));
    card.addEventListener('drop', (event) => {
      event.preventDefault();
      card.classList.remove('drop-target');
      const draggedId = event.dataTransfer.getData('text/plain') || draggingLinkId;
      if (draggedId && draggedId !== link.id) reorderLinks(draggedId, link.id);
    });

    const actions = document.createElement('div');
    actions.className = 'card-actions';
    actions.append(actionButton('✎', translate('editLinkAction'), () => openEditLink(link), '', !dataFileHandle));
    actions.append(actionButton('×', translate('deleteLinkAction'), () => deleteLink(link), 'delete', !dataFileHandle));

    const titleRow = document.createElement('div');
    titleRow.className = 'card-title-row';
    const favicon = makeFavicon(link);
    titleRow.append(favicon);
    const title = document.createElement('h2');
    title.className = 'card-title';
    title.dataset.linkUrl = link.url;
    const titleLink = document.createElement('a');
    titleLink.className = 'card-title-link';
    titleLink.href = link.url;
    titleLink.target = '_blank';
    titleLink.rel = 'noopener noreferrer';
    titleLink.textContent = link.name;
    titleLink.setAttribute('aria-label', `${link.name}: ${link.url}`);
    const tooltipTargets = [favicon, titleLink];
    let tooltipHideTimer;
    const showLinkTooltip = () => {
      clearTimeout(tooltipHideTimer);
      title.classList.add('show-link-tooltip');
      card.classList.add('link-tooltip-active');
    };
    const hideLinkTooltip = () => {
      clearTimeout(tooltipHideTimer);
      tooltipHideTimer = setTimeout(() => {
        if (tooltipTargets.some((target) => target.matches(':hover, :focus'))) return;
        title.classList.remove('show-link-tooltip');
        card.classList.remove('link-tooltip-active');
      }, 100);
    };
    title.append(titleLink);
    titleRow.append(title);
    card.append(titleRow);
    if (link.description?.trim()) {
      const description = document.createElement('a');
      description.className = 'card-description';
      description.href = link.url;
      description.target = '_blank';
      description.rel = 'noopener noreferrer';
      description.textContent = maskDescription(link.description);
      tooltipTargets.push(description);
      card.append(description);
    }
    for (const target of tooltipTargets) {
      target.addEventListener('mouseenter', showLinkTooltip);
      target.addEventListener('mouseleave', hideLinkTooltip);
      target.addEventListener('focus', showLinkTooltip);
      target.addEventListener('blur', hideLinkTooltip);
    }

    const bottom = document.createElement('div');
    bottom.className = 'card-bottom';
    const category = document.createElement('span');
    category.className = 'card-category';
    category.textContent = categoryName(link.category);
    bottom.append(category);
    bottom.append(actions);
    card.append(bottom);
    grid.append(card);
  }

  const empty = links.length === 0;
  const connected = Boolean(dataFileHandle);
  const hasCategories = data.categories.length > 0;
  document.querySelector('#emptyState').hidden = !empty;
  document.querySelector('#linkGrid').hidden = empty;
  document.querySelector('#emptyTitle').textContent = searchTerm
    ? translate('emptySearchTitle')
    : !connected ? translate('emptyNoFileTitle')
      : !hasCategories ? translate('emptyNoCategoriesTitle')
        : activeCategory === 'all' ? translate('emptyAllLinksTitle') : translate('emptyCategoryTitle');
  document.querySelector('#emptyDescription').textContent = searchTerm
    ? translate('emptySearchDescription')
    : !connected ? translate('emptyNoFileDescription')
      : !hasCategories ? translate('emptyNoCategoriesDescription')
        : activeCategory === 'all' ? translate('emptyLinksDescription') : translate('emptyCategoryDescription');
  document.querySelector('#emptyAddLinkButton').hidden = !connected || !hasCategories;
}

function actionButton(icon, label, action, extraClass = '', disabled = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `card-action${extraClass ? ` ${extraClass}` : ''}`;
  button.textContent = icon;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.disabled = disabled;
  button.addEventListener('click', action);
  return button;
}

function getDisplayUrl(value) {
  try {
    return new URL(value).hostname.replace(/^www\./, '');
  } catch {
    return value;
  }
}

function selectCategory(id) {
  activeCategory = id;
  render();
}

function openNewLink() {
  if (!data.categories.length) {
    showToast(translate('createCategoryFirst'));
    return;
  }
  editingLinkId = null;
  linkForm.reset();
  document.querySelector('#linkDialogTitle').textContent = translate('newLinkTitle');
  document.querySelector('#linkSubmitButton').textContent = translate('saveLink');
  document.querySelector('#linkFormError').hidden = true;
  const select = document.querySelector('#linkCategoryInput');
  fillCategorySelect(select);
  select.value = activeCategory === 'all' ? data.categories[0].id : activeCategory;
  document.querySelector('#linkDescriptionInput').value = '';
  linkDialog.showModal();
  document.querySelector('#linkNameInput').focus();
}

function openEditLink(link) {
  editingLinkId = link.id;
  fillCategorySelect(document.querySelector('#linkCategoryInput'));
  document.querySelector('#linkNameInput').value = link.name;
  document.querySelector('#linkUrlInput').value = link.url;
  document.querySelector('#linkDescriptionInput').value = link.description ?? '';
  document.querySelector('#linkCategoryInput').value = link.category;
  document.querySelector('#linkDialogTitle').textContent = translate('editLinkTitle');
  document.querySelector('#linkSubmitButton').textContent = translate('saveChanges');
  document.querySelector('#linkFormError').hidden = true;
  linkDialog.showModal();
  document.querySelector('#linkNameInput').focus();
}

function fillCategorySelect(select) {
  select.replaceChildren();
  for (const category of data.categories.filter((entry) => entry.id !== 'all')) {
    const option = document.createElement('option');
    option.value = category.id;
    option.textContent = category.name;
    select.append(option);
  }
}

function normalizeUrl(value) {
  const trimmed = value.trim();
  const url = new URL(/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(translate('invalidUrlProtocol'));
  return url.href;
}

function namesMatch(first, second) {
  return first.trim().toLocaleLowerCase(locale) === second.trim().toLocaleLowerCase(locale);
}

linkForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = document.querySelector('#linkNameInput').value.trim();
  const category = document.querySelector('#linkCategoryInput').value;
  const description = document.querySelector('#linkDescriptionInput').value.trim();
  const error = document.querySelector('#linkFormError');
  let url;
  try {
    url = normalizeUrl(document.querySelector('#linkUrlInput').value);
  } catch {
    error.textContent = translate('invalidUrl');
    error.hidden = false;
    return;
  }
  if (!name || !category) {
    error.textContent = translate('requiredFields');
    error.hidden = false;
    return;
  }
  if (!editingLinkId && data.links.some((link) => namesMatch(link.name, name))) {
    error.textContent = translate('duplicateLinkName');
    error.hidden = false;
    return;
  }
  if (editingLinkId) {
    const link = data.links.find((entry) => entry.id === editingLinkId);
    if (link) {
      Object.assign(link, { name, url, category });
      if (description) link.description = description;
      else delete link.description;
    }
  } else {
    data.links.unshift({ id: createId(), name, url, category, ...(description ? { description } : {}) });
  }
  const saved = await saveData();
  linkDialog.close();
  selectCategory(category);
  if (saved) showToast(translate(editingLinkId ? 'linkUpdated' : 'linkAdded'));
});

function openCategoryDialog(category = null) {
  editingCategoryId = category?.id ?? null;
  categoryForm.reset();
  selectedCategoryIcon = category?.icon || DEFAULT_CATEGORY_ICON;
  document.querySelector('#categoryDialogTitle').textContent = translate(category ? 'editCategoryTitle' : 'newCategoryTitle');
  document.querySelector('#categoryDialogDescription').textContent = category
    ? translate('editCategoryDescription')
    : translate('newCategoryDescription');
  document.querySelector('#categoryNameInput').value = category?.name ?? '';
  document.querySelector('#categoryFormError').hidden = true;
  renderCategoryIconPicker();
  categoryDialog.showModal();
  document.querySelector('#categoryNameInput').focus();
}

function renderCategoryIconPicker() {
  categoryIconPicker.replaceChildren();
  for (const icon of new Set([...CATEGORY_ICONS, selectedCategoryIcon])) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'category-icon-option';
    button.textContent = icon;
    button.setAttribute('aria-label', translate('iconOption', { icon }));
    button.setAttribute('aria-pressed', String(icon === selectedCategoryIcon));
    button.addEventListener('click', () => {
      selectedCategoryIcon = icon;
      for (const option of categoryIconPicker.children) {
        option.setAttribute('aria-pressed', String(option === button));
      }
    });
    categoryIconPicker.append(button);
  }
}

categoryForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = document.querySelector('#categoryNameInput').value.trim();
  if (!name) return;
  if (!editingCategoryId && data.categories.some((category) => namesMatch(category.name, name))) {
    const error = document.querySelector('#categoryFormError');
    error.textContent = translate('duplicateCategoryName');
    error.hidden = false;
    return;
  }
  if (editingCategoryId) {
    const category = data.categories.find((entry) => entry.id === editingCategoryId);
    if (category) Object.assign(category, { name, icon: selectedCategoryIcon });
  } else {
    const category = { id: createId(), name, icon: selectedCategoryIcon };
    data.categories.push(category);
    activeCategory = category.id;
  }
  const saved = await saveData();
  categoryDialog.close();
  render();
  if (saved) showToast(translate(editingCategoryId ? 'categoryUpdated' : 'categoryCreated'));
});

async function deleteLink(link) {
  if (!confirm(translate('confirmMoveLinkToTrash', { name: link.name }))) return;
  const previousData = clone(data);
  data.links = data.links.filter((entry) => entry.id !== link.id);
  data.trash.push({
    id: createId(),
    type: 'link',
    deletedAt: new Date().toISOString(),
    link
  });
  const saved = await saveData();
  if (!saved) data = previousData;
  render();
  if (trashDialog.open) renderTrash();
  if (saved) showToast(translate('linkMovedToTrash'));
}

function openDeleteCategoryDialog() {
  const category = data.categories.find((entry) => entry.id === activeCategory);
  if (!category || category.id === 'all') return;
  const links = data.links.filter((link) => link.category === category.id);
  document.querySelector('#categoryDeleteDescription').textContent = translate('confirmMoveCategoryToTrash', {
    name: category.name,
    count: links.length
  });
  categoryDeleteDialog.showModal();
}

async function deleteCategory() {
  const category = data.categories.find((entry) => entry.id === activeCategory);
  if (!category || category.id === 'all') return;
  categoryDeleteDialog.close();
  const links = data.links.filter((link) => link.category === category.id);
  const previousData = clone(data);
  data.trash.push({
    id: createId(),
    type: 'category',
    deletedAt: new Date().toISOString(),
    category,
    links
  });
  data.links = data.links.filter((link) => link.category !== category.id);
  data.categories = data.categories.filter((entry) => entry.id !== category.id);
  activeCategory = 'all';
  const saved = await saveData();
  if (!saved) data = previousData;
  render();
  if (trashDialog.open) renderTrash();
  if (saved) showToast(translate('categoryMovedToTrash'));
}

function renderTrash() {
  const container = document.querySelector('#trashItems');
  container.replaceChildren();
  if (!data.trash.length) {
    const empty = document.createElement('p');
    empty.className = 'trash-empty';
    empty.textContent = translate('trashEmpty');
    container.append(empty);
    updateTrashButton();
    return;
  }
  for (const entry of data.trash) {
    const item = document.createElement('article');
    item.className = 'trash-item';
    const info = document.createElement('div');
    info.className = 'trash-item-info';
    const title = document.createElement('h3');
    title.className = 'trash-item-title';
    const description = document.createElement('p');
    description.className = 'trash-item-description';
    const deletedAt = new Date(entry.deletedAt);
    const dateLabel = Number.isNaN(deletedAt.getTime()) ? entry.deletedAt : deletedAt.toLocaleString(locale);
    const canRestore = entry.type === 'category'
      ? !data.categories.some((category) => category.id === entry.category.id)
        && !entry.links.some((link) => data.links.some((activeLink) => activeLink.id === link.id))
      : data.categories.some((category) => category.id === entry.link.category)
        && !data.links.some((activeLink) => activeLink.id === entry.link.id);

    if (entry.type === 'category') {
      title.textContent = entry.category.name;
      description.textContent = translate('trashCategoryDetails', { count: entry.links.length, date: dateLabel });
    } else {
      title.textContent = entry.link.name;
      description.textContent = translate('trashLinkDetails', { host: getDisplayUrl(entry.link.url), date: dateLabel });
    }
    info.append(title, description);
    const actions = document.createElement('div');
    actions.className = 'trash-item-actions';
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'button button-secondary';
    restore.textContent = translate('restore');
    restore.disabled = !canRestore;
    restore.title = translate(canRestore ? 'restoreEntryTitle' : 'restoreUnavailableTitle');
    restore.addEventListener('click', () => restoreTrashEntry(entry.id));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button button-danger';
    remove.textContent = translate('permanentlyDelete');
    remove.addEventListener('click', () => permanentlyDeleteTrashEntry(entry.id));
    actions.append(restore, remove);
    item.append(info, actions);
    container.append(item);
  }
  updateTrashButton();
}

async function restoreTrashEntry(id) {
  const entry = data.trash.find((item) => item.id === id);
  if (!entry) return;
  const previousData = clone(data);
  if (entry.type === 'category') {
    if (data.categories.some((category) => category.id === entry.category.id)
      || entry.links.some((link) => data.links.some((activeLink) => activeLink.id === link.id))) {
      showToast(translate('restoreConflict'));
      return;
    }
    data.categories.push(entry.category);
    data.links.push(...entry.links);
    activeCategory = entry.category.id;
  } else {
    if (!data.categories.some((category) => category.id === entry.link.category)) {
      showToast(translate('restoreCategoryFirst'));
      return;
    }
    if (data.links.some((link) => link.id === entry.link.id)) {
      showToast(translate('restoreLinkConflict'));
      return;
    }
    data.links.push(entry.link);
    activeCategory = entry.link.category;
  }
  data.trash = data.trash.filter((item) => item.id !== id);
  const saved = await saveData();
  if (!saved) data = previousData;
  render();
  renderTrash();
  if (saved) showToast(translate('itemRestored'));
}

async function permanentlyDeleteTrashEntry(id) {
  const entry = data.trash.find((item) => item.id === id);
  if (!entry) return;
  const label = entry.type === 'category'
    ? translate('categoryTrashLabel', { name: entry.category.name })
    : translate('linkTrashLabel', { name: entry.link.name });
  if (!confirm(translate('confirmPermanentlyDelete', { label }))) return;
  const previousData = clone(data);
  data.trash = data.trash.filter((item) => item.id !== id);
  const saved = await saveData();
  if (!saved) data = previousData;
  render();
  renderTrash();
  if (saved) showToast(translate('itemPermanentlyDeleted'));
}

async function emptyTrash() {
  if (!data.trash.length) return;
  if (!confirm(translate('confirmEmptyTrash', { count: data.trash.length }))) return;
  const previousData = clone(data);
  data.trash = [];
  const saved = await saveData();
  if (!saved) data = previousData;
  render();
  renderTrash();
  if (saved) showToast(translate('trashEmptied'));
}

async function moveLink(linkId, categoryId) {
  const link = data.links.find((entry) => entry.id === linkId);
  if (!link || link.category === categoryId) return;
  link.category = categoryId;
  const saved = await saveData();
  render();
  if (saved) showToast(translate('linkMovedToCategory', { category: categoryName(categoryId) }));
}

async function reorderLinks(sourceId, targetId) {
  const source = data.links.find((link) => link.id === sourceId);
  const target = data.links.find((link) => link.id === targetId);
  if (!source || !target || source.category !== target.category) {
    if (source && target) await moveLink(sourceId, target.category);
    return;
  }
  const sourceIndex = data.links.indexOf(source);
  data.links.splice(sourceIndex, 1);
  const targetIndex = data.links.indexOf(target);
  data.links.splice(targetIndex, 0, source);
  await saveData();
  render();
}

function createId() {
  return globalThis.crypto?.randomUUID?.() ?? `link-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2400);
}

document.querySelector('#addLinkButton').addEventListener('click', openNewLink);
document.querySelector('#emptyAddLinkButton').addEventListener('click', openNewLink);
document.querySelector('#addCategoryButton').addEventListener('click', () => openCategoryDialog());
document.querySelector('#renameCategoryButton').addEventListener('click', () => openCategoryDialog(data.categories.find((category) => category.id === activeCategory)));
document.querySelector('#deleteCategoryButton').addEventListener('click', openDeleteCategoryDialog);
document.querySelector('#confirmCategoryDeleteButton').addEventListener('click', deleteCategory);
document.querySelector('#trashButton').addEventListener('click', () => {
  if (!dataFileHandle) return;
  renderTrash();
  trashDialog.showModal();
});
document.querySelector('#emptyTrashButton').addEventListener('click', emptyTrash);
document.querySelector('#dataFileButton').addEventListener('click', () => {
  document.querySelector('#fileDialogError').hidden = true;
  dataFileDialog.showModal();
});
document.querySelector('#createDataFileButton').addEventListener('click', async () => {
  document.querySelector('#fileDialogError').hidden = true;
  try {
    await createDataFile();
  } catch (error) {
    showFileDialogError(error);
  }
});
document.querySelector('#openDataFileButton').addEventListener('click', async () => {
  document.querySelector('#fileDialogError').hidden = true;
  try {
    await openDataFile();
  } catch (error) {
    showFileDialogError(error);
  }
});
document.querySelector('#searchInput').addEventListener('input', (event) => {
  searchTerm = event.target.value.trim();
  render();
});
document.querySelector('#themeToggleButton').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  document.querySelector('#themeToggleButton .theme-icon').textContent = next === 'dark' ? '☀' : '☾';
  document.querySelector('.theme-state').textContent = translate(next === 'dark' ? 'themeDark' : 'themeLight');
  document.querySelector('#themeToggleButton').setAttribute('aria-label', translate(next === 'dark' ? 'themeEnableLight' : 'themeEnableDark'));
  document.querySelector('meta[name="theme-color"]').content = next === 'dark' ? '#101b2c' : '#f5f8fc';
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch (error) {
    console.error('Theme could not be saved:', error);
  }
});
document.querySelector('#homeButton').addEventListener('click', (event) => {
  event.preventDefault();
  selectCategory('all');
  document.querySelector('#searchInput').value = '';
  searchTerm = '';
  render();
});
document.querySelectorAll('[data-close]').forEach((button) => {
  button.addEventListener('click', () => document.getElementById(button.dataset.close).close());
});
document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    document.querySelector('#searchInput').focus();
  }
  if (event.key === 'Escape') {
    document.querySelectorAll('dialog[open]').forEach((dialog) => dialog.close());
  }
});

try {
  const theme = localStorage.getItem(THEME_KEY);
  if (theme === 'dark') document.querySelector('#themeToggleButton').click();
} catch (error) {
  console.error('Theme could not be loaded:', error);
}
setStorageStatus(translate('storageDisconnected'), 'disconnected');
render();
void restoreDataFile();
